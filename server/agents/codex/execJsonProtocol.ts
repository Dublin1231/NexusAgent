import type { AgentEvent, AgentItemKind } from '../types';
import {
  isFiniteNonNegativeNumber,
  isNonEmptyString,
  isPlainObject,
  normalizeUnknownEventType,
  resolveTimestamp,
  type CodexDecodeDiagnostic,
  type CodexDecoderLineResult,
  type CodexDecoderOptions,
  type CodexExecFalseSuccessInfo,
  type CodexFailedCommandRecord,
  type CodexTokenCounts,
  type ExecJsonDecoderState,
} from './codexProtocolTypes';

function mapExecItemKind(rawType: unknown): AgentItemKind {
  switch (rawType) {
    case 'command_execution':
      return 'command';
    case 'file_change':
      return 'file_change';
    case 'mcp_tool_call':
    case 'tool_call':
    case 'web_search':
      return 'tool';
    case 'agent_message':
    case 'reasoning':
    case 'user_message':
    case 'error':
    default:
      return 'message';
  }
}

function summarizeExecChangesPaths(changes: unknown): string[] {
  if (!Array.isArray(changes)) return [];
  const paths: string[] = [];
  for (const ch of changes) {
    if (isPlainObject(ch) && isNonEmptyString(ch.path)) {
      paths.push(ch.path);
    }
  }
  return paths;
}

function parseSnakeTokenBucket(raw: unknown): CodexTokenCounts | null {
  if (!isPlainObject(raw)) return null;
  const inputTokens = raw.input_tokens;
  const outputTokens = raw.output_tokens;
  if (!isFiniteNonNegativeNumber(inputTokens) || !isFiniteNonNegativeNumber(outputTokens)) {
    return null;
  }
  const cachedInputTokens = isFiniteNonNegativeNumber(raw.cached_input_tokens) ? raw.cached_input_tokens : 0;
  const cacheWriteInputTokens = isFiniteNonNegativeNumber(raw.cache_write_input_tokens)
    ? raw.cache_write_input_tokens
    : 0;
  const reasoningOutputTokens = isFiniteNonNegativeNumber(raw.reasoning_output_tokens)
    ? raw.reasoning_output_tokens
    : 0;
  const totalTokens = isFiniteNonNegativeNumber(raw.total_tokens)
    ? raw.total_tokens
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

function buildExecItemTitle(rawType: unknown, item: Record<string, unknown>): string | undefined {
  if (rawType === 'command_execution' && isNonEmptyString(item.command)) {
    return item.command;
  }
  if (rawType === 'file_change') {
    const paths = summarizeExecChangesPaths(item.changes);
    return paths.length > 0 ? paths.join(', ') : 'file_change';
  }
  if (rawType === 'agent_message') return 'assistant';
  if (rawType === 'reasoning') return 'reasoning';
  if (rawType === 'error') return 'error';
  if (typeof rawType === 'string') return rawType;
  return undefined;
}

export interface ExecJsonProtocolDecoder {
  pushLine(line: string): CodexDecoderLineResult;
  pushRecord(record: unknown, lineNumber?: number): CodexDecoderLineResult;
  finish(processExitCode?: number | null): CodexDecoderLineResult;
  getState(): ExecJsonDecoderState;
}

/**
 * 创建 `codex exec --json` 回退路径解码器（每行 `{ type, ... }` JSON）。
 * 内置 VR-201 假成功识别：当内部 `command_execution` 出现 `exit_code != 0`（如 128）
 * 或 `status === 'failed'` 但 `turn.completed` 未报错 / CLI 退出码为 0 时，fail-closed 判失败并记诊断。
 */
export function createExecJsonDecoder(options: CodexDecoderOptions = {}): ExecJsonProtocolDecoder {
  const clock = options.clock ?? (() => new Date().toISOString());
  let nextSequence = options.startSequence ?? 1;
  let lineCounter = 0;

  let threadId: string | null = null;
  let model: string | null = options.defaultModel ?? null;
  let turnStarted = false;
  let turnEnded = false;
  let usageFinal: CodexTokenCounts | null = null;
  let falseSuccessDetected = false;
  let cliExitCodeSeen: number | null = options.processExitCode ?? null;

  const failedCommands: CodexFailedCommandRecord[] = [];
  const diagnostics: CodexDecodeDiagnostic[] = [];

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
      protocol: 'exec-json',
      reason,
      ...extra,
    };
    diagnostics.push(d);
    diagOut.push(d);
  };

  function pushRecord(record: unknown, lineNumber?: number): CodexDecoderLineResult {
    const eventsOut: AgentEvent[] = [];
    const diagOut: CodexDecodeDiagnostic[] = [];

    if (!isPlainObject(record) || !isNonEmptyString(record.type)) {
      addDiag(diagOut, 'invalid_record', 'exec-json 记录缺少非空字符串 type 字段', {
        lineNumber,
        raw: record,
      });
      return { events: eventsOut, diagnostics: diagOut };
    }

    const evType = record.type;
    const at = resolveTimestamp(record.ts ?? record.timestamp, clock);
    if (isNonEmptyString(record.model)) {
      model = record.model;
    }

    switch (evType) {
      case 'thread.started': {
        if (isNonEmptyString(record.thread_id)) {
          threadId = record.thread_id;
        }
        eventsOut.push(
          emit('codex.exec.thread.started', at, {
            unknown: true,
            protocol: 'exec-json',
            rawType: evType,
            threadId: record.thread_id ?? null,
            raw: record,
          })
        );
        return { events: eventsOut, diagnostics: diagOut };
      }

      case 'turn.started': {
        turnStarted = true;
        eventsOut.push(emit('turn.status', at, { status: 'started' }));
        return { events: eventsOut, diagnostics: diagOut };
      }

      case 'item.started': {
        const item = isPlainObject(record.item) ? record.item : null;
        if (!item || !isNonEmptyString(item.id)) {
          addDiag(diagOut, 'invalid_payload', 'exec-json item.started 缺少合法 item.id', {
            lineNumber,
            method: evType,
            raw: record,
          });
          return { events: eventsOut, diagnostics: diagOut };
        }
        const kind = mapExecItemKind(item.type);
        const title = buildExecItemTitle(item.type, item);
        eventsOut.push(
          emit('item.started', at, {
            itemId: item.id,
            kind,
            ...(title !== undefined ? { title } : {}),
            detail: {
              rawType: item.type,
              ...(item.command !== undefined ? { command: item.command } : {}),
              ...(item.changes !== undefined ? { changes: item.changes } : {}),
              ...(item.status !== undefined ? { rawStatus: item.status } : {}),
            },
          })
        );
        return { events: eventsOut, diagnostics: diagOut };
      }

      case 'item.completed': {
        const item = isPlainObject(record.item) ? record.item : null;
        if (!item || !isNonEmptyString(item.id)) {
          addDiag(diagOut, 'invalid_payload', 'exec-json item.completed 缺少合法 item.id', {
            lineNumber,
            method: evType,
            raw: record,
          });
          return { events: eventsOut, diagnostics: diagOut };
        }
        const kind = mapExecItemKind(item.type);
        const title = buildExecItemTitle(item.type, item);
        const rawStatus = typeof item.status === 'string' ? item.status : undefined;
        const exitCode =
          typeof item.exit_code === 'number' && Number.isInteger(item.exit_code) ? item.exit_code : null;

        let status: 'completed' | 'failed' = 'completed';
        if (item.type === 'error' || rawStatus === 'failed') {
          status = 'failed';
        } else if (item.type === 'command_execution' && exitCode !== null && exitCode !== 0) {
          status = 'failed';
        }

        if (item.type === 'command_execution' && status === 'failed') {
          failedCommands.push({
            itemId: item.id,
            command: typeof item.command === 'string' ? item.command : '',
            exitCode,
            status: rawStatus ?? 'failed',
            aggregatedOutput: typeof item.aggregated_output === 'string' ? item.aggregated_output : undefined,
          });
        }

        let summary: string | undefined;
        if (typeof item.text === 'string') {
          summary = item.text;
        } else if (typeof item.message === 'string') {
          summary = item.message;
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
              ...(item.exit_code !== undefined ? { exitCode: item.exit_code } : {}),
              ...(item.aggregated_output !== undefined ? { aggregatedOutput: item.aggregated_output } : {}),
              ...(item.changes !== undefined ? { changes: item.changes } : {}),
              ...(item.message !== undefined ? { message: item.message } : {}),
            },
          })
        );
        return { events: eventsOut, diagnostics: diagOut };
      }

      case 'turn.completed':
      case 'turn.failed': {
        if (turnEnded) {
          addDiag(diagOut, 'invalid_payload', `收到重复的结束事件 ${evType}`, {
            lineNumber,
            method: evType,
            raw: record,
          });
          return { events: eventsOut, diagnostics: diagOut };
        }

        if (record.usage !== undefined) {
          const parsedUsage = parseSnakeTokenBucket(record.usage);
          if (parsedUsage) {
            usageFinal = parsedUsage;
            eventsOut.push(
              emit('usage.delta', at, {
                model: model ?? 'codex-exec',
                inputTokens: parsedUsage.inputTokens,
                cachedInputTokens: parsedUsage.cachedInputTokens,
                outputTokens: parsedUsage.outputTokens,
                source: 'agent_event',
                isFinalAdjustment: false,
              })
            );
          } else {
            addDiag(diagOut, 'invalid_payload', 'exec-json turn.completed.usage 字段格式非法', {
              lineNumber,
              method: evType,
              raw: record.usage,
            });
          }
        }

        turnEnded = true;
        const explicitErrMsg =
          isPlainObject(record.error) && isNonEmptyString(record.error.message)
            ? record.error.message
            : typeof record.message === 'string'
              ? record.message
              : undefined;

        if (evType === 'turn.failed' || explicitErrMsg) {
          const firstFailedExit = failedCommands.find((c) => c.exitCode !== null)?.exitCode ?? 1;
          eventsOut.push(
            emit('turn.status', at, {
              status: 'failed',
              exitCode: firstFailedExit,
              message: explicitErrMsg ?? 'codex exec turn failed',
            })
          );
          return { events: eventsOut, diagnostics: diagOut };
        }

        // 对照 VR-201：exec 内部命令 exit_code != 0（如 128）失败，但 CLI 自身仍可能返回退出码 0（假成功）
        const nonZeroCmd = failedCommands.find((c) => typeof c.exitCode === 'number' && c.exitCode !== 0);
        if (failedCommands.length > 0) {
          falseSuccessDetected = true;
          const innerExit = nonZeroCmd?.exitCode ?? 1;
          const msg = `exec 内部命令失败（item=${failedCommands[0].itemId}, exit_code=${innerExit}），CLI 退出码 ${cliExitCodeSeen ?? 0} 判定为假成功`;
          addDiag(diagOut, 'exec_false_success', msg, {
            lineNumber,
            method: evType,
            raw: failedCommands,
          });
          eventsOut.push(
            emit('turn.status', at, {
              status: 'failed',
              exitCode: innerExit,
              message: msg,
              falseSuccessDetected: true,
            })
          );
          return { events: eventsOut, diagnostics: diagOut };
        }

        if (typeof cliExitCodeSeen === 'number' && cliExitCodeSeen !== 0) {
          eventsOut.push(
            emit('turn.status', at, {
              status: 'failed',
              exitCode: cliExitCodeSeen,
              message: `codex exec exited with code ${cliExitCodeSeen}`,
            })
          );
          return { events: eventsOut, diagnostics: diagOut };
        }

        eventsOut.push(
          emit('turn.status', at, {
            status: 'completed',
            exitCode: 0,
          })
        );
        return { events: eventsOut, diagnostics: diagOut };
      }

      default: {
        eventsOut.push(
          emit(normalizeUnknownEventType('codex.exec', evType), at, {
            unknown: true,
            protocol: 'exec-json',
            rawType: evType,
            raw: record,
          })
        );
        return { events: eventsOut, diagnostics: diagOut };
      }
    }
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
        protocol: 'exec-json',
        lineNumber: lineCounter,
        reason: `JSON 解析失败：${(err as Error).message}`,
        raw: trimmed,
      };
      diagnostics.push(d);
      return { events: [], diagnostics: [d] };
    }
    return pushRecord(parsed, lineCounter);
  }

  function finish(processExitCode?: number | null): CodexDecoderLineResult {
    if (processExitCode !== undefined) {
      cliExitCodeSeen = processExitCode;
    }
    const eventsOut: AgentEvent[] = [];
    const diagOut: CodexDecodeDiagnostic[] = [];

    if (turnStarted && !turnEnded) {
      addDiag(diagOut, 'unexpected_eof', 'exec-json 流在 turn.completed 之前结束');
      if (options.emitTerminalOnEof !== false) {
        turnEnded = true;
        const innerExit = failedCommands.find((c) => typeof c.exitCode === 'number' && c.exitCode !== 0)?.exitCode;
        const exitCode = innerExit ?? (typeof cliExitCodeSeen === 'number' && cliExitCodeSeen !== 0 ? cliExitCodeSeen : null);
        eventsOut.push(
          emit('turn.status', clock(), {
            status: 'failed',
            exitCode,
            message: 'exec-json stream ended before turn.completed',
          })
        );
      }
    }

    return { events: eventsOut, diagnostics: diagOut };
  }

  function getState(): ExecJsonDecoderState {
    const execFalseSuccess: CodexExecFalseSuccessInfo = {
      detected: falseSuccessDetected,
      cliExitCode: cliExitCodeSeen,
      failedCommands: [...failedCommands],
    };
    return {
      protocol: 'exec-json',
      threadId,
      model,
      turnStarted,
      turnEnded,
      lastSequence: nextSequence - 1,
      usageFinal: usageFinal ? { ...usageFinal } : null,
      failedCommands: [...failedCommands],
      execFalseSuccess,
      diagnostics: [...diagnostics],
    };
  }

  return {
    pushLine,
    pushRecord,
    finish,
    getState,
  };
}

export function decodeExecJsonLines(
  lines: Iterable<string>,
  options: CodexDecoderOptions = {}
): { events: AgentEvent[]; diagnostics: CodexDecodeDiagnostic[]; state: ExecJsonDecoderState } {
  const decoder = createExecJsonDecoder(options);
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
