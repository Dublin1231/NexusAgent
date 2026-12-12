import type { AgentEvent } from '../types';
import {
  addClaudeTokenCounts,
  buildClaudeToolTitle,
  claudeTokenCountsEqual,
  emptyClaudeTokenCounts,
  extractPermissionTarget,
  isClaudeInterruptErrorMessage,
  isFiniteNonNegativeNumber,
  isNonEmptyString,
  isPlainObject,
  mapClaudeToolKind,
  normalizeUnknownClaudeEventType,
  parseClaudeUsageBucket,
  resolveClaudeTimestamp,
  type ClaudeDecodeDiagnostic,
  type ClaudeDecoderLineResult,
  type ClaudeDecoderOptions,
  type ClaudeDecoderState,
  type ClaudeModelUsageEntry,
  type ClaudeProtocolKind,
  type ClaudeTerminationReason,
  type ClaudeTokenCounts,
} from './claudeProtocolTypes';

interface CachedToolCall {
  id: string;
  name: string;
  input: unknown;
  completed: boolean;
}

interface PendingPermission {
  callId: string;
  toolName: string;
  at: string;
}

interface ActiveContentBlock {
  type: string;
  id?: string;
  name?: string;
}

export interface StreamJsonProtocolDecoder {
  pushLine(line: string): ClaudeDecoderLineResult;
  push(record: unknown, lineNumber?: number): ClaudeDecoderLineResult;
  pushRecord(record: unknown, lineNumber?: number): ClaudeDecoderLineResult;
  markStopRequested(): void;
  pushError(err: unknown, at?: string): ClaudeDecoderLineResult;
  finish(processExitCode?: number | null): ClaudeDecoderLineResult;
  getState(): ClaudeDecoderState;
}

export interface ClaudeCoreSessionContext extends StreamJsonProtocolDecoder {
  readonly protocol: ClaudeProtocolKind;
  recordSpawnPid(pid: number): void;
  recordCanUseToolRequest(req: {
    toolName: string;
    input: unknown;
    toolUseID?: unknown;
    blockedPath?: unknown;
    raw?: unknown;
    at?: string;
    lineNumber?: number;
  }): ClaudeDecoderLineResult;
  recordCanUseToolResponse(res: {
    toolName?: string;
    toolUseID?: unknown;
    decision?: unknown;
    allow?: boolean;
    reason?: string;
    at?: string;
    lineNumber?: number;
  }): ClaudeDecoderLineResult;
  pushSdkMessage(
    msg: unknown,
    atOverride?: string,
    lineNumber?: number
  ): ClaudeDecoderLineResult;
  addDiagnostic(
    diagOut: ClaudeDecodeDiagnostic[],
    kind: ClaudeDecodeDiagnostic['kind'],
    reason: string,
    extra?: { lineNumber?: number; rawType?: string; raw?: unknown }
  ): void;
}

/**
 * 共享 Claude SDKMessage 状态机：同时支撑 stream-json NDJSON 与 Agent SDK 两条路径，
 * 避免重复实现 system / stream_event / assistant / user / result / 用量对账逻辑。
 */
export function createClaudeCoreDecoder(
  protocol: ClaudeProtocolKind,
  options: ClaudeDecoderOptions = {}
): ClaudeCoreSessionContext {
  const clock = options.clock ?? (() => new Date().toISOString());
  let nextSequence = options.startSequence ?? 1;
  let lineCounter = 0;

  let sessionId: string | null = null;
  let pid: number | null = null;
  let sessionModel: string | null = options.defaultModel ?? null;
  let messageModel: string | null = null;
  let cwd: string | null = null;
  let permissionMode: string | null = null;
  let tools: string[] = [];

  let stopRequested = Boolean(options.stopRequested);
  let interrupted = false;
  let userInterruptTextSeen = false;
  let terminationReason: ClaudeTerminationReason | null = null;
  let turnStarted = false;
  let turnEnded = false;
  let processExitCodeSeen: number | null = options.processExitCode ?? null;

  let currentMessageId: string | null = null;
  const activeBlocks = new Map<number, ActiveContentBlock>();
  const streamedTextMessageIds = new Set<string>();
  const streamedThinkingMessageIds = new Set<string>();
  const startedToolIds = new Set<string>();
  const toolCallsById = new Map<string, CachedToolCall>();
  const pendingPermissions = new Map<string, PendingPermission>();

  let deltaUsageCount = 0;
  const emittedUsageByModel = new Map<string, ClaudeTokenCounts>();
  let sumDeltas = emptyClaudeTokenCounts();
  let finalModelUsage: Record<string, ClaudeModelUsageEntry> = {};
  let finalTotal: ClaudeTokenCounts | null = null;
  let usageChecked = false;
  let usageMatched = true;
  let missingModelDiagnosed = false;

  const diagnostics: ClaudeDecodeDiagnostic[] = [];

  const emit = (type: string, at: string, payload: Record<string, unknown>): AgentEvent => ({
    sequence: nextSequence++,
    type,
    at,
    payload,
  });

  const addDiagnostic = (
    diagOut: ClaudeDecodeDiagnostic[],
    kind: ClaudeDecodeDiagnostic['kind'],
    reason: string,
    extra: { lineNumber?: number; rawType?: string; raw?: unknown } = {}
  ): void => {
    const d: ClaudeDecodeDiagnostic = {
      kind,
      protocol,
      reason,
      ...extra,
    };
    diagnostics.push(d);
    diagOut.push(d);
  };

  function resolveEffectiveModel(): string | null {
    return sessionModel ?? messageModel ?? options.defaultModel ?? null;
  }

  function extractTextSummary(content: unknown): string | undefined {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      const parts: string[] = [];
      for (const item of content) {
        if (typeof item === 'string') {
          parts.push(item);
        } else if (isPlainObject(item) && typeof item.text === 'string') {
          parts.push(item.text);
        }
      }
      return parts.length > 0 ? parts.join('\n') : undefined;
    }
    return undefined;
  }

  function resolvePermissionCallId(toolName: string, explicitId: unknown): string {
    if (isNonEmptyString(explicitId)) return explicitId;
    // 部分 P2b 录包（如 vr211b）的 canUseTool 不带 toolUseID，从最近未完成的同名 tool_use 反查
    const candidates = [...toolCallsById.values()].reverse();
    const matched = candidates.find((c) => !c.completed && c.name === toolName);
    if (matched) return matched.id;
    return `claude-perm-${nextSequence}`;
  }

  function ensureStartedToolItem(
    toolId: string,
    toolName: string,
    input: unknown,
    at: string,
    eventsOut: AgentEvent[]
  ): void {
    toolCallsById.set(toolId, {
      id: toolId,
      name: toolName,
      input,
      completed: toolCallsById.get(toolId)?.completed ?? false,
    });
    if (startedToolIds.has(toolId)) return;
    startedToolIds.add(toolId);
    eventsOut.push(
      emit('item.started', at, {
        itemId: toolId,
        kind: mapClaudeToolKind(toolName),
        title: buildClaudeToolTitle(toolName, input),
        detail: {
          tool: toolName,
          ...(input !== undefined ? { input } : {}),
        },
      })
    );
  }

  function handleSystemMessage(
    msg: Record<string, unknown>,
    at: string,
    lineNumber: number | undefined,
    eventsOut: AgentEvent[],
    diagOut: ClaudeDecodeDiagnostic[]
  ): void {
    if (isNonEmptyString(msg.session_id)) {
      sessionId = msg.session_id;
    }
    const subtype = isNonEmptyString(msg.subtype) ? msg.subtype : 'unknown';

    switch (subtype) {
      case 'init': {
        if (isNonEmptyString(msg.cwd)) cwd = msg.cwd;
        if (isNonEmptyString(msg.model)) sessionModel = msg.model;
        if (isNonEmptyString(msg.permissionMode)) permissionMode = msg.permissionMode;
        if (Array.isArray(msg.tools)) {
          tools = msg.tools.filter((t): t is string => typeof t === 'string');
        }
        if (turnEnded) return;
        const status = turnStarted ? 'running' : 'started';
        turnStarted = true;
        eventsOut.push(
          emit('turn.status', at, {
            status,
            message: 'session initialized',
            ...(sessionId ? { sessionId } : {}),
            ...(sessionModel ? { model: sessionModel } : {}),
            ...(cwd ? { cwd } : {}),
            ...(permissionMode ? { permissionMode } : {}),
          })
        );
        return;
      }

      case 'status': {
        if (turnEnded) return;
        const statusText = isNonEmptyString(msg.status) ? msg.status : 'status';
        if (!turnStarted) {
          turnStarted = true;
          eventsOut.push(emit('turn.status', at, { status: 'started', message: statusText }));
        } else {
          eventsOut.push(emit('turn.status', at, { status: 'running', message: statusText }));
        }
        return;
      }

      case 'thinking_tokens': {
        if (turnEnded) return;
        const payload: Record<string, unknown> = {
          message: 'thinking_tokens',
        };
        if (isFiniteNonNegativeNumber(msg.estimated_tokens)) {
          payload.estimatedTokens = msg.estimated_tokens;
        }
        if (isFiniteNonNegativeNumber(msg.estimated_tokens_delta)) {
          payload.estimatedTokensDelta = msg.estimated_tokens_delta;
        }
        eventsOut.push(emit('heartbeat', at, payload));
        return;
      }

      case 'hook_started':
      case 'hook_response':
      case 'commands_changed':
      case 'informational': {
        if (turnEnded) return;
        eventsOut.push(
          emit(normalizeUnknownClaudeEventType('claude.system', subtype), at, {
            unknown: true,
            protocol,
            rawType: `system:${subtype}`,
            raw: msg,
          })
        );
        return;
      }

      default: {
        if (turnEnded) {
          addDiagnostic(diagOut, 'invalid_payload', `终态后收到 system:${subtype}`, {
            lineNumber,
            rawType: `system:${subtype}`,
            raw: msg,
          });
          return;
        }
        eventsOut.push(
          emit(normalizeUnknownClaudeEventType('claude.system', subtype), at, {
            unknown: true,
            protocol,
            rawType: `system:${subtype}`,
            raw: msg,
          })
        );
      }
    }
  }

  function handleStreamEvent(
    msg: Record<string, unknown>,
    at: string,
    lineNumber: number | undefined,
    eventsOut: AgentEvent[],
    diagOut: ClaudeDecodeDiagnostic[]
  ): void {
    if (isNonEmptyString(msg.session_id)) {
      sessionId = msg.session_id;
    }
    if (turnEnded) return;

    const ev = isPlainObject(msg.event) ? msg.event : null;
    if (!ev || !isNonEmptyString(ev.type)) {
      addDiagnostic(diagOut, 'invalid_payload', 'stream_event 缺少 event.type', {
        lineNumber,
        rawType: 'stream_event',
        raw: msg,
      });
      return;
    }

    switch (ev.type) {
      case 'message_start': {
        const inner = isPlainObject(ev.message) ? ev.message : null;
        if (inner) {
          if (isNonEmptyString(inner.id)) currentMessageId = inner.id;
          if (isNonEmptyString(inner.model)) messageModel = inner.model;
        }
        activeBlocks.clear();
        return;
      }

      case 'content_block_start': {
        const index = typeof ev.index === 'number' && Number.isInteger(ev.index) ? ev.index : -1;
        const block = isPlainObject(ev.content_block) ? ev.content_block : null;
        if (!block || !isNonEmptyString(block.type)) return;
        if (index >= 0) {
          activeBlocks.set(index, {
            type: block.type,
            id: isNonEmptyString(block.id) ? block.id : undefined,
            name: isNonEmptyString(block.name) ? block.name : undefined,
          });
        }
        if (block.type === 'tool_use' && isNonEmptyString(block.id) && isNonEmptyString(block.name)) {
          ensureStartedToolItem(block.id, block.name, block.input, at, eventsOut);
        }
        return;
      }

      case 'content_block_delta': {
        const delta = isPlainObject(ev.delta) ? ev.delta : null;
        if (!delta || !isNonEmptyString(delta.type)) return;
        const itemId = isNonEmptyString(msg.api_message_id) ? msg.api_message_id : currentMessageId;

        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          if (itemId) streamedTextMessageIds.add(itemId);
          eventsOut.push(
            emit('item.text.delta', at, {
              channel: 'assistant',
              text: delta.text,
              ...(itemId ? { itemId } : {}),
            })
          );
          return;
        }

        if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          if (itemId) streamedThinkingMessageIds.add(itemId);
          eventsOut.push(
            emit('item.text.delta', at, {
              channel: 'reasoning_summary',
              text: delta.thinking,
              ...(itemId ? { itemId } : {}),
            })
          );
          return;
        }

        if (delta.type === 'input_json_delta') {
          return;
        }

        eventsOut.push(
          emit(normalizeUnknownClaudeEventType('claude.stream_delta', delta.type), at, {
            unknown: true,
            protocol,
            rawType: `stream_event.content_block_delta.${delta.type}`,
            raw: msg,
          })
        );
        return;
      }

      case 'content_block_stop': {
        if (typeof ev.index === 'number') {
          activeBlocks.delete(ev.index);
        }
        return;
      }

      case 'message_delta': {
        const bucket = parseClaudeUsageBucket(ev.usage);
        if (!bucket) return;

        let model = resolveEffectiveModel();
        if (!isNonEmptyString(model)) {
          model = 'claude-unknown';
          if (!missingModelDiagnosed) {
            missingModelDiagnosed = true;
            addDiagnostic(
              diagOut,
              'missing_model',
              'message_delta.usage 到达前未获知模型名，已使用占位模型名 claude-unknown',
              { lineNumber, rawType: 'stream_event.message_delta' }
            );
          }
        }
        deltaUsageCount += 1;
        sumDeltas = addClaudeTokenCounts(sumDeltas, bucket);
        emittedUsageByModel.set(
          model,
          addClaudeTokenCounts(emittedUsageByModel.get(model) ?? emptyClaudeTokenCounts(), bucket)
        );

        eventsOut.push(
          emit('usage.delta', at, {
            model,
            inputTokens: bucket.inputTokens,
            cachedInputTokens: bucket.cachedInputTokens,
            outputTokens: bucket.outputTokens,
            source: 'agent_event',
            isFinalAdjustment: false,
            ...(bucket.cacheCreationInputTokens > 0
              ? { cacheCreationInputTokens: bucket.cacheCreationInputTokens }
              : {}),
          })
        );
        return;
      }

      case 'message_stop': {
        activeBlocks.clear();
        return;
      }

      default: {
        eventsOut.push(
          emit(normalizeUnknownClaudeEventType('claude.stream', ev.type), at, {
            unknown: true,
            protocol,
            rawType: `stream_event.${ev.type}`,
            raw: msg,
          })
        );
      }
    }
  }

  function handleAssistantMessage(
    msg: Record<string, unknown>,
    at: string,
    lineNumber: number | undefined,
    eventsOut: AgentEvent[],
    diagOut: ClaudeDecodeDiagnostic[]
  ): void {
    if (isNonEmptyString(msg.session_id)) sessionId = msg.session_id;
    if (turnEnded) return;

    const inner = isPlainObject(msg.message) ? msg.message : null;
    if (!inner) {
      addDiagnostic(diagOut, 'invalid_payload', 'assistant 消息缺少 message 对象', {
        lineNumber,
        rawType: 'assistant',
        raw: msg,
      });
      return;
    }

    const msgId = isNonEmptyString(inner.id)
      ? inner.id
      : isNonEmptyString(msg.uuid)
        ? msg.uuid
        : `assistant-${nextSequence}`;
    if (isNonEmptyString(inner.model) && inner.model !== '<synthetic>') {
      messageModel = inner.model;
    }

    // 注意：依据 VR-204 与 ARCHITECTURE §5.4/§8.1，assistant.message.usage 实测全 0，严禁入账

    const blocks = Array.isArray(inner.content) ? inner.content : [];
    const hasApiError = Boolean(msg.is_api_error_message) || isNonEmptyString(msg.error);
    const isAborted = Boolean(msg.aborted);

    for (let i = 0; i < blocks.length; i += 1) {
      const blk = blocks[i];
      if (!isPlainObject(blk) || !isNonEmptyString(blk.type)) continue;

      if (blk.type === 'thinking') {
        const thinkingText = typeof blk.thinking === 'string' ? blk.thinking : '';
        if (thinkingText.length > 0 && !streamedThinkingMessageIds.has(msgId)) {
          eventsOut.push(
            emit('item.text.delta', at, {
              channel: 'reasoning_summary',
              text: thinkingText,
              itemId: msgId,
            })
          );
        }
        continue;
      }

      if (blk.type === 'text') {
        const text = typeof blk.text === 'string' ? blk.text : '';
        if (text.length > 0 && !streamedTextMessageIds.has(msgId)) {
          eventsOut.push(
            emit('item.text.delta', at, {
              channel: 'assistant',
              text,
              itemId: msgId,
            })
          );
        }
        eventsOut.push(
          emit('item.completed', at, {
            itemId: blocks.length > 1 ? `${msgId}-text-${i}` : msgId,
            kind: 'message',
            title: 'assistant',
            summary: text,
            status: hasApiError || isAborted ? 'failed' : 'completed',
            detail: {
              ...(isNonEmptyString(inner.model) ? { model: inner.model } : {}),
              ...(isNonEmptyString(msg.error) ? { error: msg.error } : {}),
              ...(msg.api_error_status !== undefined ? { apiErrorStatus: msg.api_error_status } : {}),
              ...(isNonEmptyString(msg.api_error_type) ? { apiErrorType: msg.api_error_type } : {}),
              ...(isAborted ? { aborted: true } : {}),
            },
          })
        );
        continue;
      }

      if (blk.type === 'tool_use') {
        const toolId = isNonEmptyString(blk.id) ? blk.id : `${msgId}-tool-${i}`;
        const toolName = isNonEmptyString(blk.name) ? blk.name : 'unknown_tool';
        ensureStartedToolItem(toolId, toolName, blk.input, at, eventsOut);
        continue;
      }

      eventsOut.push(
        emit(normalizeUnknownClaudeEventType('claude.content_block', blk.type), at, {
          unknown: true,
          protocol,
          rawType: `assistant.content.${blk.type}`,
          raw: blk,
        })
      );
    }
  }

  function handleUserMessage(
    msg: Record<string, unknown>,
    at: string,
    lineNumber: number | undefined,
    eventsOut: AgentEvent[],
    diagOut: ClaudeDecodeDiagnostic[]
  ): void {
    if (isNonEmptyString(msg.session_id)) sessionId = msg.session_id;
    if (turnEnded) return;

    const inner = isPlainObject(msg.message) ? msg.message : null;
    if (!inner) {
      addDiagnostic(diagOut, 'invalid_payload', 'user 消息缺少 message 对象', {
        lineNumber,
        rawType: 'user',
        raw: msg,
      });
      return;
    }

    const blocks = Array.isArray(inner.content) ? inner.content : [];
    for (let i = 0; i < blocks.length; i += 1) {
      const blk = blocks[i];
      if (!isPlainObject(blk) || !isNonEmptyString(blk.type)) continue;

      if (blk.type === 'tool_result') {
        const toolUseId = isNonEmptyString(blk.tool_use_id) ? blk.tool_use_id : `tool-result-${nextSequence}`;
        const cached = toolCallsById.get(toolUseId);
        if (cached) cached.completed = true;
        const kind = cached ? mapClaudeToolKind(cached.name) : 'tool';
        const title = cached ? buildClaudeToolTitle(cached.name, cached.input) : undefined;
        const summary = extractTextSummary(blk.content);
        const status: 'completed' | 'failed' = blk.is_error === true ? 'failed' : 'completed';

        eventsOut.push(
          emit('item.completed', at, {
            itemId: toolUseId,
            kind,
            ...(title !== undefined ? { title } : {}),
            ...(summary !== undefined ? { summary } : {}),
            status,
            detail: {
              ...(cached ? { tool: cached.name } : {}),
              toolUseId,
              isError: blk.is_error === true,
              ...(msg.tool_use_result !== undefined ? { toolUseResult: msg.tool_use_result } : {}),
              ...(msg.tool_result_meta !== undefined ? { toolResultMeta: msg.tool_result_meta } : {}),
            },
          })
        );
        continue;
      }

      if (blk.type === 'text') {
        const text = typeof blk.text === 'string' ? blk.text : '';
        if (text.toLowerCase().includes('interrupted by user')) {
          userInterruptTextSeen = true;
        }
        const itemId = isNonEmptyString(msg.uuid) ? msg.uuid : `user-msg-${nextSequence}`;
        eventsOut.push(
          emit('item.completed', at, {
            itemId,
            kind: 'message',
            title: 'user',
            summary: text,
            status: 'completed',
          })
        );
        continue;
      }

      eventsOut.push(
        emit(normalizeUnknownClaudeEventType('claude.user_block', blk.type), at, {
          unknown: true,
          protocol,
          rawType: `user.content.${blk.type}`,
          raw: blk,
        })
      );
    }
  }

  function handleResultMessage(
    msg: Record<string, unknown>,
    at: string,
    lineNumber: number | undefined,
    eventsOut: AgentEvent[],
    diagOut: ClaudeDecodeDiagnostic[]
  ): void {
    if (isNonEmptyString(msg.session_id)) sessionId = msg.session_id;
    if (turnEnded) {
      addDiagnostic(diagOut, 'invalid_payload', '收到重复的 result 结束消息', {
        lineNumber,
        rawType: 'result',
        raw: msg,
      });
      return;
    }

    const subtype = isNonEmptyString(msg.subtype) ? msg.subtype : 'unknown';
    const terminalReasonRaw = isNonEmptyString(msg.terminal_reason) ? msg.terminal_reason : undefined;
    const isInterrupted =
      stopRequested ||
      terminalReasonRaw === 'aborted_streaming' ||
      userInterruptTextSeen ||
      (typeof msg.result === 'string' && isClaudeInterruptErrorMessage(msg.result));

    const isApiError =
      terminalReasonRaw === 'api_error' ||
      msg.api_error_status !== undefined && msg.api_error_status !== null;
    const isError = msg.is_error === true || subtype !== 'success' || isApiError;

    // 1. 提取权威累计 result.modelUsage（或回退 result.usage）
    const modelUsageObj = isPlainObject(msg.modelUsage) ? msg.modelUsage : null;
    const parsedEntries: Array<{ modelName: string; entry: ClaudeModelUsageEntry }> = [];
    let totalFinal = emptyClaudeTokenCounts();

    if (modelUsageObj) {
      for (const [modelKey, rawEntry] of Object.entries(modelUsageObj)) {
        const bucket = parseClaudeUsageBucket(rawEntry);
        if (!bucket) continue;
        const rawObj = isPlainObject(rawEntry) ? rawEntry : {};
        const costUsd = isFiniteNonNegativeNumber(rawObj.costUSD) ? rawObj.costUSD : undefined;
        const canonicalModel = isNonEmptyString(rawObj.canonicalModel) ? rawObj.canonicalModel : modelKey;
        const entry: ClaudeModelUsageEntry = {
          ...bucket,
          ...(costUsd !== undefined ? { costUsd } : {}),
          canonicalModel,
        };
        finalModelUsage[modelKey] = entry;
        parsedEntries.push({ modelName: modelKey, entry });
        totalFinal = addClaudeTokenCounts(totalFinal, bucket);
      }
    }

    if (parsedEntries.length > 0) {
      finalTotal = totalFinal;
    } else {
      const fallbackUsage = parseClaudeUsageBucket(msg.usage);
      if (
        fallbackUsage &&
        (fallbackUsage.inputTokens > 0 ||
          fallbackUsage.outputTokens > 0 ||
          fallbackUsage.cachedInputTokens > 0 ||
          fallbackUsage.cacheCreationInputTokens > 0)
      ) {
        const fallbackModel = resolveEffectiveModel() ?? 'claude-unknown';
        const costUsd = isFiniteNonNegativeNumber(msg.total_cost_usd) ? msg.total_cost_usd : undefined;
        const entry: ClaudeModelUsageEntry = {
          ...fallbackUsage,
          ...(costUsd !== undefined ? { costUsd } : {}),
          canonicalModel: fallbackModel,
        };
        finalModelUsage[fallbackModel] = entry;
        parsedEntries.push({ modelName: fallbackModel, entry });
        finalTotal = fallbackUsage;
      }
    }

    // 2. 用量口径（ARCHITECTURE §8.1 + types.ts isFinalAdjustment + BE-313 usage_mismatch 约束）：
    //    - usage.delta 永远是增量；被中断时以已发 message_delta 为准，不补发 final；
    //    - 非中断结束时，按 canonical 模型分别计算 result.modelUsage − 已发增量；
    //      字段差额下限为 0，正常差额作为 isFinalAdjustment=true 补发，负数差额记 usage_mismatch；
    //    - 没有流式增量时，final 就是全量，保留 costUsd；已有增量时 final 不携带累计 costUsd。
    if (!isInterrupted && parsedEntries.length > 0) {
      const emittedByCanonical = new Map<string, ClaudeTokenCounts>();
      for (const [emittedModel, emitted] of emittedUsageByModel) {
        let target = parsedEntries.find(
          ({ modelName, entry }) => modelName === emittedModel || entry.canonicalModel === emittedModel
        );
        if (!target) {
          const effectiveModel = resolveEffectiveModel();
          if (effectiveModel) {
            target = parsedEntries.find(
              ({ modelName, entry }) =>
                modelName === effectiveModel || entry.canonicalModel === effectiveModel
            );
          }
        }
        if (!target) {
          target = parsedEntries[0];
          addDiagnostic(
            diagOut,
            'usage_mismatch',
            `未在 result.modelUsage 中找到已发增量模型 ${emittedModel}，已归入 ${target.entry.canonicalModel ?? target.modelName}`,
            {
              lineNumber,
              rawType: 'result',
              raw: {
                emittedModel,
                fallbackModel: target.entry.canonicalModel ?? target.modelName,
                emitted,
              },
            }
          );
        }
        const canonicalModel = target.entry.canonicalModel ?? target.modelName;
        emittedByCanonical.set(
          canonicalModel,
          addClaudeTokenCounts(
            emittedByCanonical.get(canonicalModel) ?? emptyClaudeTokenCounts(),
            emitted
          )
        );
      }

      for (const { modelName, entry } of parsedEntries) {
        const canonicalModel = entry.canonicalModel ?? modelName;
        const emitted = emittedByCanonical.get(canonicalModel) ?? emptyClaudeTokenCounts();
        const adjustment: ClaudeTokenCounts = {
          inputTokens: Math.max(0, entry.inputTokens - emitted.inputTokens),
          cachedInputTokens: Math.max(0, entry.cachedInputTokens - emitted.cachedInputTokens),
          cacheCreationInputTokens: Math.max(
            0,
            entry.cacheCreationInputTokens - emitted.cacheCreationInputTokens
          ),
          outputTokens: Math.max(0, entry.outputTokens - emitted.outputTokens),
        };
        const hasNegativeAdjustment =
          deltaUsageCount > 0 &&
          (entry.inputTokens < emitted.inputTokens ||
            entry.cachedInputTokens < emitted.cachedInputTokens ||
            entry.cacheCreationInputTokens < emitted.cacheCreationInputTokens ||
            entry.outputTokens < emitted.outputTokens);
        if (hasNegativeAdjustment) {
          addDiagnostic(
            diagOut,
            'usage_mismatch',
            `模型 ${canonicalModel} 的流式增量超过权威终值，负数差额按 0 补发`,
            {
              lineNumber,
              rawType: 'result',
              raw: {
                model: canonicalModel,
                final: {
                  inputTokens: entry.inputTokens,
                  cachedInputTokens: entry.cachedInputTokens,
                  cacheCreationInputTokens: entry.cacheCreationInputTokens,
                  outputTokens: entry.outputTokens,
                },
                emitted: {
                  inputTokens: emitted.inputTokens,
                  cachedInputTokens: emitted.cachedInputTokens,
                  cacheCreationInputTokens: emitted.cacheCreationInputTokens,
                  outputTokens: emitted.outputTokens,
                },
                adjustment,
              },
            }
          );
        }

        const adjustmentTotal =
          adjustment.inputTokens +
          adjustment.cachedInputTokens +
          adjustment.cacheCreationInputTokens +
          adjustment.outputTokens;
        if (deltaUsageCount === 0 || adjustmentTotal > 0) {
          eventsOut.push(
            emit('usage.delta', at, {
              model: canonicalModel,
              inputTokens: adjustment.inputTokens,
              cachedInputTokens: adjustment.cachedInputTokens,
              outputTokens: adjustment.outputTokens,
              source: 'agent_event',
              isFinalAdjustment: true,
              ...(deltaUsageCount === 0 && entry.costUsd !== undefined
                ? { costUsd: entry.costUsd }
                : {}),
              ...(adjustment.cacheCreationInputTokens > 0
                ? { cacheCreationInputTokens: adjustment.cacheCreationInputTokens }
                : {}),
            })
          );
        }
      }

      if (deltaUsageCount > 0 && finalTotal) {
        usageChecked = true;
        usageMatched = claudeTokenCountsEqual(sumDeltas, finalTotal);
        if (!usageMatched) {
          addDiagnostic(
            diagOut,
            'usage_mismatch',
            `流式 message_delta 加总 (${JSON.stringify(sumDeltas)}) 与 result.modelUsage 权威累计 (${JSON.stringify(finalTotal)}) 不一致`,
            { lineNumber, rawType: 'result', raw: { sumDeltas, finalTotal } }
          );
        }
      }
    }

    // 3. 发射唯一终态 turn.status
    turnStarted = true;
    turnEnded = true;

    if (isInterrupted) {
      interrupted = true;
      terminationReason = 'user_interrupt';
      eventsOut.push(
        emit('turn.status', at, {
          status: 'failed',
          exitCode: processExitCodeSeen,
          message: 'interrupted by user',
          outcome: 'interrupted',
          stopReason: 'user',
          subtype,
          ...(terminalReasonRaw ? { terminalReason: terminalReasonRaw } : {}),
        })
      );
      return;
    }

    if (isError) {
      terminationReason = isApiError ? 'api_error' : 'failed';
      const errMessage = isNonEmptyString(msg.result)
        ? msg.result
        : terminalReasonRaw ?? (subtype !== 'success' ? subtype : 'claude execution failed');
      eventsOut.push(
        emit('turn.status', at, {
          status: 'failed',
          exitCode: processExitCodeSeen,
          message: errMessage,
          outcome: isApiError ? 'api_error' : 'failed',
          subtype,
          ...(terminalReasonRaw ? { terminalReason: terminalReasonRaw } : {}),
          ...(msg.api_error_status !== undefined ? { apiErrorStatus: msg.api_error_status } : {}),
          ...(isNonEmptyString(msg.api_error_type) ? { apiErrorType: msg.api_error_type } : {}),
        })
      );
      return;
    }

    if (typeof processExitCodeSeen === 'number' && processExitCodeSeen !== 0) {
      terminationReason = 'failed';
      eventsOut.push(
        emit('turn.status', at, {
          status: 'failed',
          exitCode: processExitCodeSeen,
          message: `claude exited with code ${processExitCodeSeen}`,
          outcome: 'failed',
          subtype,
        })
      );
      return;
    }

    terminationReason = 'completed';
    eventsOut.push(
      emit('turn.status', at, {
        status: 'completed',
        exitCode: 0,
        ...(isNonEmptyString(msg.result) ? { message: msg.result } : {}),
      })
    );
  }

  function pushSdkMessage(
    msg: unknown,
    atOverride?: string,
    lineNumber?: number
  ): ClaudeDecoderLineResult {
    const eventsOut: AgentEvent[] = [];
    const diagOut: ClaudeDecodeDiagnostic[] = [];

    if (!isPlainObject(msg) || !isNonEmptyString(msg.type)) {
      addDiagnostic(diagOut, 'invalid_record', 'Claude 消息缺少合法的 type 字段', {
        lineNumber,
        raw: msg,
      });
      return { events: eventsOut, diagnostics: diagOut };
    }

    const at = resolveClaudeTimestamp(atOverride ?? msg.timestamp, clock);
    switch (msg.type) {
      case 'system':
        handleSystemMessage(msg, at, lineNumber, eventsOut, diagOut);
        return { events: eventsOut, diagnostics: diagOut };
      case 'stream_event':
        handleStreamEvent(msg, at, lineNumber, eventsOut, diagOut);
        return { events: eventsOut, diagnostics: diagOut };
      case 'assistant':
        handleAssistantMessage(msg, at, lineNumber, eventsOut, diagOut);
        return { events: eventsOut, diagnostics: diagOut };
      case 'user':
        handleUserMessage(msg, at, lineNumber, eventsOut, diagOut);
        return { events: eventsOut, diagnostics: diagOut };
      case 'result':
        handleResultMessage(msg, at, lineNumber, eventsOut, diagOut);
        return { events: eventsOut, diagnostics: diagOut };
      default: {
        if (!turnEnded) {
          eventsOut.push(
            emit(normalizeUnknownClaudeEventType('claude', msg.type), at, {
              unknown: true,
              protocol,
              rawType: msg.type,
              raw: msg,
            })
          );
        }
        return { events: eventsOut, diagnostics: diagOut };
      }
    }
  }

  function recordSpawnPid(newPid: number): void {
    if (Number.isInteger(newPid) && newPid > 0) {
      pid = newPid;
    }
  }

  function recordCanUseToolRequest(req: {
    toolName: string;
    input: unknown;
    toolUseID?: unknown;
    blockedPath?: unknown;
    raw?: unknown;
    at?: string;
    lineNumber?: number;
  }): ClaudeDecoderLineResult {
    const eventsOut: AgentEvent[] = [];
    const diagOut: ClaudeDecodeDiagnostic[] = [];
    if (turnEnded) return { events: eventsOut, diagnostics: diagOut };

    if (!isNonEmptyString(req.toolName)) {
      addDiagnostic(diagOut, 'invalid_payload', 'canUseTool 请求缺少 toolName', {
        lineNumber: req.lineNumber,
        rawType: 'canUseTool_request',
        raw: req.raw ?? req,
      });
      return { events: eventsOut, diagnostics: diagOut };
    }

    const at = resolveClaudeTimestamp(req.at, clock);
    const callId = resolvePermissionCallId(req.toolName, req.toolUseID);
    const target = extractPermissionTarget(req.toolName, req.input, req.blockedPath);
    pendingPermissions.set(callId, { callId, toolName: req.toolName, at });

    eventsOut.push(
      emit('permission.requested', at, {
        callId,
        tool: req.toolName,
        ...target,
        raw: req.raw ?? req,
      })
    );
    return { events: eventsOut, diagnostics: diagOut };
  }

  function recordCanUseToolResponse(res: {
    toolName?: string;
    toolUseID?: unknown;
    decision?: unknown;
    allow?: boolean;
    reason?: string;
    at?: string;
    lineNumber?: number;
  }): ClaudeDecoderLineResult {
    const eventsOut: AgentEvent[] = [];
    const diagOut: ClaudeDecodeDiagnostic[] = [];
    if (turnEnded) return { events: eventsOut, diagnostics: diagOut };

    const at = resolveClaudeTimestamp(res.at, clock);
    const decisionObj = isPlainObject(res.decision) ? res.decision : null;
    const explicitId = res.toolUseID ?? decisionObj?.toolUseID;
    const toolName = isNonEmptyString(res.toolName) ? res.toolName : '';

    let callId: string;
    if (isNonEmptyString(explicitId)) {
      callId = explicitId;
    } else if (pendingPermissions.size > 0) {
      const pendingMatch = [...pendingPermissions.values()].find(
        (p) => !toolName || p.toolName === toolName
      );
      callId = pendingMatch?.callId ?? resolvePermissionCallId(toolName, undefined);
    } else {
      callId = resolvePermissionCallId(toolName, undefined);
    }

    if (!pendingPermissions.has(callId)) {
      addDiagnostic(
        diagOut,
        'unresolved_approval',
        `收到未匹配前置 canUseTool 请求的响应（callId=${callId}）`,
        { lineNumber: res.lineNumber, rawType: 'canUseTool_response', raw: res }
      );
    } else {
      pendingPermissions.delete(callId);
    }

    let normalizedDecision: 'allow' | 'deny' = 'deny';
    let message: string | undefined = isNonEmptyString(res.reason) ? res.reason : undefined;
    let interruptFlag: boolean | undefined;

    if (decisionObj) {
      if (decisionObj.behavior === 'allow') {
        normalizedDecision = 'allow';
      } else if (decisionObj.behavior === 'deny') {
        normalizedDecision = 'deny';
        if (isNonEmptyString(decisionObj.message)) message = decisionObj.message;
        if (typeof decisionObj.interrupt === 'boolean') interruptFlag = decisionObj.interrupt;
      }
    } else if (typeof res.allow === 'boolean') {
      normalizedDecision = res.allow ? 'allow' : 'deny';
    } else {
      addDiagnostic(diagOut, 'invalid_payload', 'canUseTool 响应缺少 decision.behavior 或 allow，按 fail-closed 记为 deny', {
        lineNumber: res.lineNumber,
        rawType: 'canUseTool_response',
        raw: res,
      });
    }

    eventsOut.push(
      emit('permission.resolved', at, {
        callId,
        decision: normalizedDecision,
        ...(message !== undefined ? { message } : {}),
        ...(interruptFlag !== undefined ? { interrupt: interruptFlag } : {}),
      })
    );
    return { events: eventsOut, diagnostics: diagOut };
  }

  function markStopRequested(): void {
    stopRequested = true;
  }

  function pushError(err: unknown, atOverride?: string): ClaudeDecoderLineResult {
    const eventsOut: AgentEvent[] = [];
    const diagOut: ClaudeDecodeDiagnostic[] = [];
    const at = resolveClaudeTimestamp(atOverride, clock);
    const errMsg = err instanceof Error ? err.message : isPlainObject(err) && isNonEmptyString(err.message) ? err.message : String(err);

    const isExpectedInterrupt =
      stopRequested || interrupted || isClaudeInterruptErrorMessage(errMsg);

    if (isExpectedInterrupt) {
      interrupted = true;
      if (!terminationReason) terminationReason = 'user_interrupt';
      if (!turnEnded && options.emitTerminalOnEof !== false) {
        turnStarted = true;
        turnEnded = true;
        eventsOut.push(
          emit('turn.status', at, {
            status: 'failed',
            exitCode: processExitCodeSeen,
            message: 'interrupted by user',
            outcome: 'interrupted',
            stopReason: 'user',
          })
        );
      }
      return { events: eventsOut, diagnostics: diagOut };
    }

    addDiagnostic(diagOut, 'sdk_error', errMsg, { rawType: 'error', raw: err });
    if (!turnEnded && options.emitTerminalOnEof !== false) {
      turnStarted = true;
      turnEnded = true;
      terminationReason = 'failed';
      eventsOut.push(
        emit('turn.status', at, {
          status: 'failed',
          exitCode: processExitCodeSeen,
          message: errMsg,
          outcome: 'failed',
        })
      );
    }
    return { events: eventsOut, diagnostics: diagOut };
  }

  function pushRecord(record: unknown, lineNumber?: number): ClaudeDecoderLineResult {
    return pushSdkMessage(record, undefined, lineNumber);
  }

  function pushLine(line: string): ClaudeDecoderLineResult {
    lineCounter += 1;
    const trimmed = line.trim();
    if (!trimmed) {
      return { events: [], diagnostics: [] };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const d: ClaudeDecodeDiagnostic = {
        kind: 'parse_error',
        protocol,
        lineNumber: lineCounter,
        reason: `JSON 解析失败：${(err as Error).message}`,
        raw: trimmed,
      };
      diagnostics.push(d);
      return { events: [], diagnostics: [d] };
    }
    return pushRecord(parsed, lineCounter);
  }

  function finish(processExitCode?: number | null): ClaudeDecoderLineResult {
    if (processExitCode !== undefined) {
      processExitCodeSeen = processExitCode;
    }
    const eventsOut: AgentEvent[] = [];
    const diagOut: ClaudeDecodeDiagnostic[] = [];

    if (turnStarted && !turnEnded) {
      if (stopRequested || interrupted) {
        interrupted = true;
        terminationReason = 'user_interrupt';
        if (options.emitTerminalOnEof !== false) {
          turnEnded = true;
          eventsOut.push(
            emit('turn.status', clock(), {
              status: 'failed',
              exitCode: processExitCodeSeen,
              message: 'interrupted by user',
              outcome: 'interrupted',
              stopReason: 'user',
            })
          );
        }
      } else {
        addDiagnostic(diagOut, 'unexpected_eof', `${protocol} 流在 result 结束事件之前结束`);
        if (options.emitTerminalOnEof !== false) {
          turnEnded = true;
          terminationReason = 'failed';
          eventsOut.push(
            emit('turn.status', clock(), {
              status: 'failed',
              exitCode: processExitCodeSeen,
              message: `${protocol} stream ended before result`,
            })
          );
        }
      }
    }

    return { events: eventsOut, diagnostics: diagOut };
  }

  function getState(): ClaudeDecoderState {
    return {
      protocol,
      sessionId,
      pid,
      model: resolveEffectiveModel(),
      cwd,
      permissionMode,
      tools: [...tools],
      stopRequested,
      interrupted,
      terminationReason,
      turnStarted,
      turnEnded,
      lastSequence: nextSequence - 1,
      deltaUsageCount,
      usageReconciliation: {
        checked: usageChecked,
        matched: usageMatched,
        hasStreamDeltas: deltaUsageCount > 0,
        interrupted,
        sumDeltas: { ...sumDeltas },
        finalModelUsage: { ...finalModelUsage },
        finalTotal: finalTotal ? { ...finalTotal } : null,
      },
      diagnostics: [...diagnostics],
    };
  }

  return {
    protocol,
    pushLine,
    push: pushRecord,
    pushRecord,
    markStopRequested,
    pushError,
    finish,
    getState,
    recordSpawnPid,
    recordCanUseToolRequest,
    recordCanUseToolResponse,
    pushSdkMessage,
    addDiagnostic,
  };
}

export function createStreamJsonDecoder(options: ClaudeDecoderOptions = {}): StreamJsonProtocolDecoder {
  const core = createClaudeCoreDecoder('stream-json', options);
  return {
    pushLine: core.pushLine,
    push: core.push,
    pushRecord: core.pushRecord,
    markStopRequested: core.markStopRequested,
    pushError: core.pushError,
    finish: core.finish,
    getState: core.getState,
  };
}

export function decodeStreamJsonLines(
  lines: Iterable<string>,
  options: ClaudeDecoderOptions = {}
): { events: AgentEvent[]; diagnostics: ClaudeDecodeDiagnostic[]; state: ClaudeDecoderState } {
  const decoder = createStreamJsonDecoder(options);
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
