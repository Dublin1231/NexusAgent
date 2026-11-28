import type { AgentEvent, AgentItemKind, PermissionResolvedDecision } from '../types';
import {
  addTokenCounts,
  emptyTokenCounts,
  isFiniteNonNegativeNumber,
  isNonEmptyString,
  isPlainObject,
  normalizeUnknownEventType,
  resolveTimestamp,
  tokenCountsEqual,
  type AppServerDecoderState,
  type CodexDecodeDiagnostic,
  type CodexDecoderLineResult,
  type CodexDecoderOptions,
  type CodexFailedCommandRecord,
  type CodexTokenCounts,
} from './codexProtocolTypes';

interface PendingApprovalRecord {
  requestId: number | string;
  callId: string;
  method: string;
  itemId?: string;
}

interface RecordedApprovalDecision {
  decision: PermissionResolvedDecision;
  rawDecision: string;
  message?: string;
}

/**
 * 忽略的 client->server 控制面消息与非运行 server->client 通知。
 * 依据：BE-313 任务 2.a（忽略 client->server 与 initialize/initialized/configWarning 等非运行事件）。
 */
const IGNORED_NON_RUNTIME_METHODS = new Set<string>([
  'initialize',
  'initialized',
  'configWarning',
  'warning',
  'mcpServer/startupStatus/updated',
  'thread/readState/changed',
]);

function mapAppItemKind(rawType: unknown): AgentItemKind {
  switch (rawType) {
    case 'commandExecution':
      return 'command';
    case 'fileChange':
      return 'file_change';
    case 'mcpToolCall':
    case 'toolCall':
    case 'webSearch':
      return 'tool';
    case 'agentMessage':
    case 'userMessage':
    case 'reasoning':
    default:
      return 'message';
  }
}

function parseTokenBucket(raw: unknown): CodexTokenCounts | null {
  if (!isPlainObject(raw)) return null;
  const inputTokens = raw.inputTokens;
  const outputTokens = raw.outputTokens;
  if (!isFiniteNonNegativeNumber(inputTokens) || !isFiniteNonNegativeNumber(outputTokens)) {
    return null;
  }
  const cachedInputTokens = isFiniteNonNegativeNumber(raw.cachedInputTokens) ? raw.cachedInputTokens : 0;
  const cacheWriteInputTokens = isFiniteNonNegativeNumber(raw.cacheWriteInputTokens) ? raw.cacheWriteInputTokens : 0;
  const reasoningOutputTokens = isFiniteNonNegativeNumber(raw.reasoningOutputTokens) ? raw.reasoningOutputTokens : 0;
  const totalTokens = isFiniteNonNegativeNumber(raw.totalTokens)
    ? raw.totalTokens
    : inputTokens + outputTokens;
  return {
    totalTokens,
    inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    outputTokens,
    reasoningOutputTokens,
  };
}

function extractTextFromContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const entry of content) {
    if (isPlainObject(entry) && typeof entry.text === 'string') {
      parts.push(entry.text);
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

function summarizeChangesPaths(changes: unknown): string[] {
  if (!Array.isArray(changes)) return [];
  const paths: string[] = [];
  for (const ch of changes) {
    if (isPlainObject(ch) && isNonEmptyString(ch.path)) {
      paths.push(ch.path);
    }
  }
  return paths;
}

function normalizeClientDecision(raw: unknown): RecordedApprovalDecision | null {
  if (!isPlainObject(raw)) return null;
  const rawDecision = raw.decision;
  if (typeof rawDecision === 'string') {
    if (rawDecision === 'accept' || rawDecision === 'allow' || rawDecision === 'acceptForSession') {
      return { decision: 'allow', rawDecision };
    }
    if (rawDecision === 'decline' || rawDecision === 'cancel' || rawDecision === 'deny') {
      return { decision: 'deny', rawDecision, message: rawDecision };
    }
  }
  if (isPlainObject(rawDecision) && 'acceptWithExecpolicyAmendment' in rawDecision) {
    return { decision: 'allow', rawDecision: 'acceptWithExecpolicyAmendment' };
  }
  return null;
}

function normalizeApprovalActionPaths(params: Record<string, unknown>): string[] | undefined {
  const paths: string[] = [];
  if (Array.isArray(params.commandActions)) {
    for (const act of params.commandActions) {
      if (isPlainObject(act) && isNonEmptyString(act.path)) {
        paths.push(act.path);
      }
    }
  }
  if (isNonEmptyString(params.grantRoot)) {
    paths.push(params.grantRoot);
  }
  return paths.length > 0 ? paths : undefined;
}

export interface AppServerProtocolDecoder {
  pushLine(line: string): CodexDecoderLineResult;
  pushRecord(record: unknown, lineNumber?: number): CodexDecoderLineResult;
  recordApprovalDecision(requestId: number | string, decision: string, message?: string): void;
  finish(processExitCode?: number | null): CodexDecoderLineResult;
  getState(): AppServerDecoderState;
}

/**
 * 创建 Codex app-server（换行分隔 JSON）流式解码器。
 * 支持回放录包格式 `{ seq, ts, dir, message }` 与实时 `server->client` 原始消息对象。
 */
export function createAppServerDecoder(options: CodexDecoderOptions = {}): AppServerProtocolDecoder {
  const clock = options.clock ?? (() => new Date().toISOString());
  let nextSequence = options.startSequence ?? 1;
  let lineCounter = 0;

  let threadId: string | null = null;
  let turnId: string | null = null;
  let model: string | null = options.defaultModel ?? null;
  let modelProvider: string | null = null;
  let cwd: string | null = null;
  let sandbox: Record<string, unknown> | null = null;
  let threadStatus: string | null = null;
  let turnStarted = false;
  let turnEnded = false;
  let usageCount = 0;
  let usageSumLast = emptyTokenCounts();
  let usageFinalTotal: CodexTokenCounts | null = null;
  let usageReconciliationChecked = false;
  let usageReconciliationMatched = true;

  const clientRequestMethodById = new Map<string, string>();
  const startedItemsById = new Map<string, Record<string, unknown>>();
  const pendingApprovalByRequestId = new Map<string, PendingApprovalRecord>();
  const recordedDecisionByRequestId = new Map<string, RecordedApprovalDecision>();
  const failedCommands: CodexFailedCommandRecord[] = [];
  const diagnostics: CodexDecodeDiagnostic[] = [];
  let missingModelDiagnosed = false;

  const emit = (type: string, at: string, payload: Record<string, unknown>): AgentEvent => ({
    sequence: nextSequence++,
    type,
    at,
    payload,
  });

  const addDiag = (
    diagOut: CodexDecodeDiagnostic[],
    kind: CodexDecodeDiagnostic['kind'],
    reason: string,
    extra: { lineNumber?: number; method?: string; raw?: unknown } = {}
  ) => {
    const d: CodexDecodeDiagnostic = {
      kind,
      protocol: 'app-server',
      reason,
      ...extra,
    };
    diagnostics.push(d);
    diagOut.push(d);
  };

  function handleClientToServer(
    message: Record<string, unknown>,
    lineNumber: number | undefined,
    diagOut: CodexDecodeDiagnostic[]
  ): void {
    const reqId = message.id;
    const idKey = reqId !== undefined && reqId !== null ? String(reqId) : null;

    if (typeof message.method === 'string') {
      if (idKey !== null) {
        clientRequestMethodById.set(idKey, message.method);
      }
      return;
    }

    if (idKey !== null && 'result' in message) {
      const parsedDecision = normalizeClientDecision(message.result);
      if (parsedDecision) {
        recordedDecisionByRequestId.set(idKey, parsedDecision);
      } else if (pendingApprovalByRequestId.has(idKey)) {
        addDiag(diagOut, 'invalid_payload', `审批响应缺少可识别的 decision 字段（requestId=${idKey}）`, {
          lineNumber,
          method: 'client->server:RESPONSE',
          raw: message,
        });
      }
    }
  }

  function handleServerResponse(
    message: Record<string, unknown>,
    lineNumber: number | undefined,
    diagOut: CodexDecodeDiagnostic[]
  ): void {
    const reqId = message.id;
    const idKey = reqId !== undefined && reqId !== null ? String(reqId) : null;
    const reqMethod = idKey !== null ? clientRequestMethodById.get(idKey) : undefined;

    if ('error' in message && message.error !== undefined && message.error !== null) {
      addDiag(diagOut, 'rpc_error', `Codex app-server 请求返回错误（method=${reqMethod ?? 'unknown'}, id=${idKey ?? 'null'}）`, {
        lineNumber,
        method: reqMethod,
        raw: message.error,
      });
      return;
    }

    const result = message.result;
    if (!isPlainObject(result)) return;

    if (isPlainObject(result.thread) || reqMethod === 'thread/start' || reqMethod === 'thread/resume') {
      if (isPlainObject(result.thread) && isNonEmptyString(result.thread.id)) {
        threadId = result.thread.id;
      }
      if (isNonEmptyString(result.model)) {
        model = result.model;
      } else if (isPlainObject(result.thread) && isNonEmptyString(result.thread.model)) {
        model = result.thread.model;
      }
      if (isNonEmptyString(result.modelProvider)) {
        modelProvider = result.modelProvider;
      }
      if (isNonEmptyString(result.cwd)) {
        cwd = result.cwd;
      }
      if (isPlainObject(result.sandbox)) {
        sandbox = result.sandbox;
      }
    }
  }

  function buildItemTitle(rawType: unknown, item: Record<string, unknown>): string | undefined {
    if (rawType === 'commandExecution' && isNonEmptyString(item.command)) {
      return item.command;
    }
    if (rawType === 'fileChange') {
      const paths = summarizeChangesPaths(item.changes);
      return paths.length > 0 ? paths.join(', ') : 'fileChange';
    }
    if (rawType === 'agentMessage') return 'assistant';
    if (rawType === 'userMessage') return 'user';
    if (rawType === 'reasoning') return 'reasoning';
    if (isNonEmptyString(item.name)) return item.name;
    return typeof rawType === 'string' ? rawType : undefined;
  }

  function handleServerNotificationOrRequest(
    message: Record<string, unknown>,
    at: string,
    lineNumber: number | undefined,
    eventsOut: AgentEvent[],
    diagOut: CodexDecodeDiagnostic[]
  ): void {
    const method = message.method;
    if (!isNonEmptyString(method)) {
      addDiag(diagOut, 'invalid_record', 'server->client 消息既无 method 也无 id/result/error', {
        lineNumber,
        raw: message,
      });
      return;
    }

    if (IGNORED_NON_RUNTIME_METHODS.has(method)) {
      return;
    }

    const params = isPlainObject(message.params) ? message.params : {};

    switch (method) {
      case 'turn/started': {
        const turnObj = isPlainObject(params.turn) ? params.turn : null;
        if (isNonEmptyString(params.threadId)) threadId = params.threadId;
        if (turnObj && isNonEmptyString(turnObj.id)) turnId = turnObj.id;
        turnStarted = true;
        eventsOut.push(emit('turn.status', at, { status: 'started' }));
        return;
      }

      case 'turn/completed': {
        const turnObj = isPlainObject(params.turn) ? params.turn : null;
        if (!turnObj || !isNonEmptyString(turnObj.status)) {
          addDiag(diagOut, 'invalid_payload', 'turn/completed 缺少合法的 turn.status 字段', {
            lineNumber,
            method,
            raw: message,
          });
          return;
        }
        if (isNonEmptyString(params.threadId)) threadId = params.threadId;
        if (isNonEmptyString(turnObj.id)) turnId = turnObj.id;

        if (turnEnded) {
          addDiag(diagOut, 'invalid_payload', '同一运行收到重复的 turn/completed 事件', {
            lineNumber,
            method,
            raw: message,
          });
          return;
        }

        // 若存在 usage 通知，按架构 §8.1 核对 sum(last) 与 final total
        if (usageCount > 0 && usageFinalTotal) {
          usageReconciliationChecked = true;
          usageReconciliationMatched = tokenCountsEqual(usageSumLast, usageFinalTotal);
          if (!usageReconciliationMatched) {
            addDiag(
              diagOut,
              'usage_mismatch',
              `thread/tokenUsage/updated last 累加与末条 total 不一致（sum=${JSON.stringify(usageSumLast)}, total=${JSON.stringify(usageFinalTotal)}）`,
              { lineNumber, method }
            );
          }
        }

        const codexStatus = turnObj.status;
        turnEnded = true;

        if (codexStatus === 'completed') {
          const rawExitCode =
            typeof turnObj.exitCode === 'number' && Number.isInteger(turnObj.exitCode)
              ? turnObj.exitCode
              : 0;
          eventsOut.push(
            emit('turn.status', at, {
              status: 'completed',
              exitCode: rawExitCode,
            })
          );
          return;
        }

        if (codexStatus === 'interrupted') {
          // 依据 types.ts / runEventValidator.ts：TurnStatusPayload.status 仅允许 started/running/completed/failed，
          // 因此在保留 outcome='interrupted' 供上层识别中断态的同时归一化为 failed + exitCode=null（fail-closed）
          eventsOut.push(
            emit('turn.status', at, {
              status: 'failed',
              exitCode: null,
              message: 'interrupted',
              outcome: 'interrupted',
              codexStatus: 'interrupted',
            })
          );
          return;
        }

        if (codexStatus === 'failed') {
          const errMsg =
            isPlainObject(turnObj.error) && isNonEmptyString(turnObj.error.message)
              ? turnObj.error.message
              : 'turn failed';
          const lastFailedExit =
            failedCommands.length > 0 && typeof failedCommands[failedCommands.length - 1].exitCode === 'number'
              ? failedCommands[failedCommands.length - 1].exitCode
              : null;
          eventsOut.push(
            emit('turn.status', at, {
              status: 'failed',
              exitCode: lastFailedExit,
              message: errMsg,
              codexStatus: 'failed',
            })
          );
          return;
        }

        // 未识别的 turn.status 终态按 fail-closed 映射为 failed + 诊断
        addDiag(diagOut, 'invalid_payload', `未识别的 turn/completed status：${codexStatus}`, {
          lineNumber,
          method,
          raw: message,
        });
        eventsOut.push(
          emit('turn.status', at, {
            status: 'failed',
            exitCode: null,
            message: `unknown turn status: ${codexStatus}`,
            codexStatus,
          })
        );
        return;
      }

      case 'thread/status/changed': {
        const statusObj = isPlainObject(params.status) ? params.status : null;
        if (!statusObj || !isNonEmptyString(statusObj.type)) {
          addDiag(diagOut, 'invalid_payload', 'thread/status/changed 缺少 status.type', {
            lineNumber,
            method,
            raw: message,
          });
          return;
        }
        threadStatus = statusObj.type;
        if (!turnStarted || turnEnded) {
          return;
        }
        if (statusObj.type === 'active') {
          const flags = Array.isArray(statusObj.activeFlags)
            ? statusObj.activeFlags.filter((f): f is string => typeof f === 'string')
            : [];
          eventsOut.push(
            emit('turn.status', at, {
              status: 'running',
              message: flags.length > 0 ? flags.join(',') : 'active',
            })
          );
        } else if (statusObj.type === 'systemError') {
          eventsOut.push(
            emit('turn.status', at, {
              status: 'running',
              message: 'systemError',
            })
          );
        }
        return;
      }

      case 'item/started': {
        const item = isPlainObject(params.item) ? params.item : null;
        if (!item || !isNonEmptyString(item.id)) {
          addDiag(diagOut, 'invalid_payload', 'item/started 缺少合法的 item.id', {
            lineNumber,
            method,
            raw: message,
          });
          return;
        }
        startedItemsById.set(item.id, item);
        const kind = mapAppItemKind(item.type);
        const title = buildItemTitle(item.type, item);
        eventsOut.push(
          emit('item.started', at, {
            itemId: item.id,
            kind,
            ...(title !== undefined ? { title } : {}),
            detail: {
              rawType: item.type,
              ...(item.command !== undefined ? { command: item.command } : {}),
              ...(item.changes !== undefined ? { changes: item.changes } : {}),
              ...(item.phase !== undefined ? { phase: item.phase } : {}),
              ...(item.status !== undefined ? { rawStatus: item.status } : {}),
            },
          })
        );
        return;
      }

      case 'item/completed': {
        const item = isPlainObject(params.item) ? params.item : null;
        if (!item || !isNonEmptyString(item.id)) {
          addDiag(diagOut, 'invalid_payload', 'item/completed 缺少合法的 item.id', {
            lineNumber,
            method,
            raw: message,
          });
          return;
        }
        const kind = mapAppItemKind(item.type);
        const title = buildItemTitle(item.type, item);
        const rawStatus = typeof item.status === 'string' ? item.status : undefined;
        const exitCode = typeof item.exitCode === 'number' && Number.isInteger(item.exitCode) ? item.exitCode : null;

        let status: 'completed' | 'failed' = 'completed';
        if (rawStatus === 'failed' || rawStatus === 'declined' || rawStatus === 'cancelled') {
          status = 'failed';
        } else if (item.type === 'commandExecution' && exitCode !== null && exitCode !== 0) {
          status = 'failed';
        }

        if (item.type === 'commandExecution' && status === 'failed') {
          failedCommands.push({
            itemId: item.id,
            command: typeof item.command === 'string' ? item.command : '',
            exitCode,
            status: rawStatus ?? 'failed',
            aggregatedOutput: typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : undefined,
          });
        }

        let summary: string | undefined;
        if (item.type === 'agentMessage' && typeof item.text === 'string') {
          summary = item.text;
        } else if (item.type === 'userMessage') {
          summary = extractTextFromContent(item.content);
        } else if (item.type === 'reasoning' && Array.isArray(item.summary)) {
          const joined = item.summary.filter((s): s is string => typeof s === 'string').join('\n');
          if (joined) summary = joined;
        }

        eventsOut.push(
          emit('item.completed', at, {
            itemId: item.id,
            kind,
            ...(title !== undefined ? { title } : {}),
            ...(summary !== undefined ? { summary } : {}),
            status,
            detail: {
              rawType: item.type,
              ...(rawStatus !== undefined ? { rawStatus } : {}),
              ...(item.command !== undefined ? { command: item.command } : {}),
              ...(item.exitCode !== undefined ? { exitCode: item.exitCode } : {}),
              ...(item.aggregatedOutput !== undefined ? { aggregatedOutput: item.aggregatedOutput } : {}),
              ...(item.changes !== undefined ? { changes: item.changes } : {}),
              ...(item.phase !== undefined ? { phase: item.phase } : {}),
            },
          })
        );
        return;
      }

      case 'item/agentMessage/delta': {
        if (typeof params.delta !== 'string') {
          addDiag(diagOut, 'invalid_payload', 'item/agentMessage/delta 缺少字符串字段 delta', {
            lineNumber,
            method,
            raw: message,
          });
          return;
        }
        eventsOut.push(
          emit('item.text.delta', at, {
            channel: 'assistant',
            text: params.delta,
            ...(isNonEmptyString(params.itemId) ? { itemId: params.itemId } : {}),
          })
        );
        return;
      }

      case 'item/reasoning/summaryTextDelta': {
        if (typeof params.delta !== 'string') {
          addDiag(diagOut, 'invalid_payload', 'item/reasoning/summaryTextDelta 缺少字符串字段 delta', {
            lineNumber,
            method,
            raw: message,
          });
          return;
        }
        eventsOut.push(
          emit('item.text.delta', at, {
            channel: 'reasoning_summary',
            text: params.delta,
            ...(isNonEmptyString(params.itemId) ? { itemId: params.itemId } : {}),
          })
        );
        return;
      }

      case 'item/commandExecution/requestApproval': {
        const requestId = message.id;
        if (requestId === undefined || requestId === null) {
          addDiag(diagOut, 'invalid_payload', 'item/commandExecution/requestApproval 缺少请求 id', {
            lineNumber,
            method,
            raw: message,
          });
          return;
        }
        const callId = isNonEmptyString(params.itemId) ? params.itemId : `codex-req-${String(requestId)}`;
        const idKey = String(requestId);
        pendingApprovalByRequestId.set(idKey, {
          requestId: requestId as number | string,
          callId,
          method,
          itemId: isNonEmptyString(params.itemId) ? params.itemId : undefined,
        });
        const paths = normalizeApprovalActionPaths(params);
        eventsOut.push(
          emit('permission.requested', at, {
            callId,
            tool: 'commandExecution',
            ...(typeof params.command === 'string' ? { command: params.command } : {}),
            ...(paths ? { paths } : {}),
            raw: {
              requestId,
              method,
              threadId: params.threadId,
              turnId: params.turnId,
              itemId: params.itemId,
              cwd: params.cwd,
              reason: params.reason,
              commandActions: params.commandActions,
              availableDecisions: params.availableDecisions,
            },
          })
        );
        return;
      }

      case 'item/fileChange/requestApproval': {
        const requestId = message.id;
        if (requestId === undefined || requestId === null) {
          addDiag(diagOut, 'invalid_payload', 'item/fileChange/requestApproval 缺少请求 id', {
            lineNumber,
            method,
            raw: message,
          });
          return;
        }
        const itemId = isNonEmptyString(params.itemId) ? params.itemId : undefined;
        const callId = itemId ?? `codex-req-${String(requestId)}`;
        const idKey = String(requestId);
        pendingApprovalByRequestId.set(idKey, {
          requestId: requestId as number | string,
          callId,
          method,
          itemId,
        });

        // 依据 VR-202 / 架构 §5.3：fileChange/requestApproval 不带路径与 diff，按 itemId 关联先到的 item/started
        const cachedItem = itemId ? startedItemsById.get(itemId) : undefined;
        const paths = cachedItem ? summarizeChangesPaths(cachedItem.changes) : [];
        if (isNonEmptyString(params.grantRoot) && !paths.includes(params.grantRoot)) {
          paths.push(params.grantRoot);
        }

        eventsOut.push(
          emit('permission.requested', at, {
            callId,
            tool: 'fileChange',
            ...(paths.length > 0 ? { paths } : {}),
            raw: {
              requestId,
              method,
              threadId: params.threadId,
              turnId: params.turnId,
              itemId: params.itemId,
              reason: params.reason,
              grantRoot: params.grantRoot,
              changes: cachedItem?.changes,
            },
          })
        );
        return;
      }

      case 'serverRequest/resolved': {
        const requestId = params.requestId;
        if (requestId === undefined || requestId === null) {
          addDiag(diagOut, 'invalid_payload', 'serverRequest/resolved 缺少 requestId 字段', {
            lineNumber,
            method,
            raw: message,
          });
          return;
        }
        const idKey = String(requestId);
        const pending = pendingApprovalByRequestId.get(idKey);
        const recorded = recordedDecisionByRequestId.get(idKey);
        pendingApprovalByRequestId.delete(idKey);
        recordedDecisionByRequestId.delete(idKey);

        const callId = pending?.callId ?? `codex-req-${idKey}`;
        if (!pending) {
          addDiag(diagOut, 'unresolved_approval', `收到未匹配前置 requestApproval 的 serverRequest/resolved（requestId=${idKey}）`, {
            lineNumber,
            method,
            raw: message,
          });
        }

        if (!recorded) {
          addDiag(
            diagOut,
            'unresolved_approval',
            `serverRequest/resolved 未找到对应的 client 审批决策（requestId=${idKey}），按 fail-closed 记为 deny`,
            { lineNumber, method, raw: message }
          );
          eventsOut.push(
            emit('permission.resolved', at, {
              callId,
              decision: 'deny',
              message: '未记录审批决定（fail-closed）',
            })
          );
          return;
        }

        eventsOut.push(
          emit('permission.resolved', at, {
            callId,
            decision: recorded.decision,
            ...(recorded.message ? { message: recorded.message } : {}),
          })
        );
        return;
      }

      case 'thread/tokenUsage/updated': {
        const tokenUsage = isPlainObject(params.tokenUsage) ? params.tokenUsage : null;
        const last = parseTokenBucket(tokenUsage?.last);
        const total = parseTokenBucket(tokenUsage?.total);
        if (!last) {
          addDiag(diagOut, 'invalid_payload', 'thread/tokenUsage/updated 缺少合法的 tokenUsage.last 字段', {
            lineNumber,
            method,
            raw: message,
          });
          return;
        }

        usageCount += 1;
        usageSumLast = addTokenCounts(usageSumLast, last);
        if (total) usageFinalTotal = total;

        let resolvedModel = model;
        if (!isNonEmptyString(resolvedModel)) {
          resolvedModel = 'codex-unknown';
          if (!missingModelDiagnosed) {
            missingModelDiagnosed = true;
            addDiag(
              diagOut,
              'missing_model',
              'thread/tokenUsage/updated 到达前未收到 thread/start.model，已使用占位模型名 codex-unknown',
              { lineNumber, method }
            );
          }
        }

        eventsOut.push(
          emit('usage.delta', at, {
            model: resolvedModel,
            inputTokens: last.inputTokens,
            cachedInputTokens: last.cachedInputTokens,
            outputTokens: last.outputTokens,
            source: 'agent_event',
            isFinalAdjustment: false,
          })
        );
        return;
      }

      case 'turn/diff/updated': {
        if (typeof params.diff !== 'string') {
          addDiag(diagOut, 'invalid_payload', 'turn/diff/updated 缺少字符串字段 diff', {
            lineNumber,
            method,
            raw: message,
          });
          return;
        }
        const diffTurnId = isNonEmptyString(params.turnId) ? params.turnId : turnId ?? 'current';
        eventsOut.push(
          emit('artifact.created', at, {
            name: `turn-${diffTurnId}.patch`,
            kind: 'diff',
            content: params.diff,
          })
        );
        return;
      }

      case 'thread/started': {
        if (isPlainObject(params.thread) && isNonEmptyString(params.thread.id)) {
          threadId = params.thread.id;
        }
        eventsOut.push(
          emit(normalizeUnknownEventType('codex', method), at, {
            unknown: true,
            protocol: 'app-server',
            method,
            params,
          })
        );
        return;
      }

      default: {
        // 其余未映射到的运行期事件 / 未知方法：保留原文并标记 unknown=true，不丢弃（与 RunEventValidator 一致）
        eventsOut.push(
          emit(normalizeUnknownEventType('codex', method), at, {
            unknown: true,
            protocol: 'app-server',
            method,
            params,
          })
        );
      }
    }
  }

  function pushRecord(record: unknown, lineNumber?: number): CodexDecoderLineResult {
    const eventsOut: AgentEvent[] = [];
    const diagOut: CodexDecodeDiagnostic[] = [];

    if (!isPlainObject(record)) {
      addDiag(diagOut, 'invalid_record', '记录不是 JSON 对象', { lineNumber, raw: record });
      return { events: eventsOut, diagnostics: diagOut };
    }

    // 形态 A：录包信封 { seq, ts, dir, message }
    if ('dir' in record && 'message' in record) {
      const dir = record.dir;
      const msg = record.message;
      const at = resolveTimestamp(record.ts, clock);

      if (!isPlainObject(msg)) {
        addDiag(diagOut, 'invalid_record', '录包信封 message 不是对象', { lineNumber, raw: record });
        return { events: eventsOut, diagnostics: diagOut };
      }
      if (dir === 'client->server') {
        handleClientToServer(msg, lineNumber, diagOut);
        return { events: eventsOut, diagnostics: diagOut };
      }
      if (dir === 'server->client') {
        if (!('method' in msg) && ('id' in msg || 'result' in msg || 'error' in msg)) {
          handleServerResponse(msg, lineNumber, diagOut);
          return { events: eventsOut, diagnostics: diagOut };
        }
        handleServerNotificationOrRequest(msg, at, lineNumber, eventsOut, diagOut);
        return { events: eventsOut, diagnostics: diagOut };
      }

      addDiag(diagOut, 'invalid_record', `未知的录包方向 dir=${String(dir)}`, { lineNumber, raw: record });
      return { events: eventsOut, diagnostics: diagOut };
    }

    // 形态 B：实时 stdout 直接输出的 server->client JSON 对象（无 {seq, ts, dir, message} 包装）
    if (isNonEmptyString(record.method) || ('id' in record && ('result' in record || 'error' in record))) {
      const at = resolveTimestamp(record.ts, clock);
      if (!('method' in record)) {
        handleServerResponse(record, lineNumber, diagOut);
        return { events: eventsOut, diagnostics: diagOut };
      }
      handleServerNotificationOrRequest(record, at, lineNumber, eventsOut, diagOut);
      return { events: eventsOut, diagnostics: diagOut };
    }

    addDiag(diagOut, 'invalid_record', '无法识别的 app-server 记录结构（缺少 dir/message 或 method）', {
      lineNumber,
      raw: record,
    });
    return { events: eventsOut, diagnostics: diagOut };
  }

  function pushLine(line: string): CodexDecoderLineResult {
    lineCounter += 1;
    const trimmed = line.trim();
    if (!trimmed) {
      return { events: [], diagnostics: [] };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const d: CodexDecodeDiagnostic = {
        kind: 'parse_error',
        protocol: 'app-server',
        lineNumber: lineCounter,
        reason: `JSON 解析失败：${(err as Error).message}`,
        raw: trimmed,
      };
      diagnostics.push(d);
      return { events: [], diagnostics: [d] };
    }
    return pushRecord(parsed, lineCounter);
  }

  function recordApprovalDecision(requestId: number | string, decision: string, message?: string): void {
    const normalized = normalizeClientDecision({ decision });
    const key = String(requestId);
    if (normalized) {
      recordedDecisionByRequestId.set(key, {
        ...normalized,
        ...(message !== undefined ? { message } : {}),
      });
    } else {
      recordedDecisionByRequestId.set(key, {
        decision: 'deny',
        rawDecision: decision,
        message: message ?? `未识别的审批决定(${decision})，按 fail-closed 拒绝`,
      });
    }
  }

  function finish(processExitCode?: number | null): CodexDecoderLineResult {
    const eventsOut: AgentEvent[] = [];
    const diagOut: CodexDecodeDiagnostic[] = [];
    if (turnStarted && !turnEnded) {
      addDiag(diagOut, 'unexpected_eof', 'app-server 流在 turn/completed 之前结束');
      if (options.emitTerminalOnEof !== false) {
        turnEnded = true;
        const exitCode =
          typeof processExitCode === 'number' && Number.isInteger(processExitCode) && processExitCode !== 0
            ? processExitCode
            : null;
        eventsOut.push(
          emit('turn.status', clock(), {
            status: 'failed',
            exitCode,
            message: 'stream ended before turn/completed',
          })
        );
      }
    }
    return { events: eventsOut, diagnostics: diagOut };
  }

  function getState(): AppServerDecoderState {
    return {
      protocol: 'app-server',
      threadId,
      turnId,
      model,
      modelProvider,
      cwd,
      sandbox,
      threadStatus,
      turnStarted,
      turnEnded,
      lastSequence: nextSequence - 1,
      usageCount,
      usageSumLast: { ...usageSumLast },
      usageFinalTotal: usageFinalTotal ? { ...usageFinalTotal } : null,
      usageReconciliation: {
        checked: usageReconciliationChecked,
        matched: usageReconciliationMatched,
        sumLast: { ...usageSumLast },
        finalTotal: usageFinalTotal ? { ...usageFinalTotal } : null,
      },
      failedCommands: [...failedCommands],
      diagnostics: [...diagnostics],
    };
  }

  return {
    pushLine,
    pushRecord,
    recordApprovalDecision,
    finish,
    getState,
  };
}

export function decodeAppServerLines(
  lines: Iterable<string>,
  options: CodexDecoderOptions = {}
): { events: AgentEvent[]; diagnostics: CodexDecodeDiagnostic[]; state: AppServerDecoderState } {
  const decoder = createAppServerDecoder(options);
  const events: AgentEvent[] = [];
  for (const line of lines) {
    const res = decoder.pushLine(line);
    events.push(...res.events);
  }
  const tail = decoder.finish(options.processExitCode);
  events.push(...tail.events);
  const state = decoder.getState();
  return { events, diagnostics: state.diagnostics, state };
}
