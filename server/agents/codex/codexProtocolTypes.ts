import type { AgentEvent } from '../types';

export type CodexProtocolKind = 'app-server' | 'exec-json';

export type CodexDecodeDiagnosticKind =
  | 'parse_error'
  | 'invalid_record'
  | 'invalid_payload'
  | 'rpc_error'
  | 'usage_mismatch'
  | 'missing_model'
  | 'unresolved_approval'
  | 'exec_false_success'
  | 'unexpected_eof';

export interface CodexDecodeDiagnostic {
  kind: CodexDecodeDiagnosticKind;
  protocol: CodexProtocolKind;
  lineNumber?: number;
  method?: string;
  reason: string;
  raw?: unknown;
}

export interface CodexTokenCounts {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export interface CodexFailedCommandRecord {
  itemId: string;
  command: string;
  exitCode: number | null;
  status: string;
  aggregatedOutput?: string;
}

export interface CodexUsageReconciliation {
  checked: boolean;
  matched: boolean;
  sumLast: CodexTokenCounts;
  finalTotal: CodexTokenCounts | null;
}

export interface CodexExecFalseSuccessInfo {
  detected: boolean;
  cliExitCode: number | null;
  failedCommands: CodexFailedCommandRecord[];
}

export interface CodexDecoderLineResult {
  events: AgentEvent[];
  diagnostics: CodexDecodeDiagnostic[];
}

export interface CodexDecoderOptions {
  /** 起始 sequence（默认 1，严格递增） */
  startSequence?: number;
  /** 未提供事件时间戳时的时钟函数 */
  clock?: () => string;
  /** 若流中缺少 thread/start 响应或 exec-json 无模型字段时的回退模型名 */
  defaultModel?: string;
  /** 可选 CLI 进程退出码（供 exec-json 识别假成功） */
  processExitCode?: number | null;
  /** 流结束但尚未收到 turn/completed（或 turn.completed）时是否由 finish() 补发失败终态，默认 true */
  emitTerminalOnEof?: boolean;
}

export interface AppServerDecoderState {
  protocol: 'app-server';
  threadId: string | null;
  turnId: string | null;
  model: string | null;
  modelProvider: string | null;
  cwd: string | null;
  sandbox: Record<string, unknown> | null;
  threadStatus: string | null;
  turnStarted: boolean;
  turnEnded: boolean;
  lastSequence: number;
  usageCount: number;
  usageSumLast: CodexTokenCounts;
  usageFinalTotal: CodexTokenCounts | null;
  usageReconciliation: CodexUsageReconciliation;
  failedCommands: CodexFailedCommandRecord[];
  diagnostics: CodexDecodeDiagnostic[];
}

export interface ExecJsonDecoderState {
  protocol: 'exec-json';
  threadId: string | null;
  model: string | null;
  turnStarted: boolean;
  turnEnded: boolean;
  lastSequence: number;
  usageFinal: CodexTokenCounts | null;
  failedCommands: CodexFailedCommandRecord[];
  execFalseSuccess: CodexExecFalseSuccessInfo;
  diagnostics: CodexDecodeDiagnostic[];
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function emptyTokenCounts(): CodexTokenCounts {
  return {
    totalTokens: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
}

export function addTokenCounts(acc: CodexTokenCounts, delta: CodexTokenCounts): CodexTokenCounts {
  return {
    totalTokens: acc.totalTokens + delta.totalTokens,
    inputTokens: acc.inputTokens + delta.inputTokens,
    cachedInputTokens: acc.cachedInputTokens + delta.cachedInputTokens,
    cacheWriteInputTokens: acc.cacheWriteInputTokens + delta.cacheWriteInputTokens,
    outputTokens: acc.outputTokens + delta.outputTokens,
    reasoningOutputTokens: acc.reasoningOutputTokens + delta.reasoningOutputTokens,
  };
}

export function tokenCountsEqual(a: CodexTokenCounts, b: CodexTokenCounts): boolean {
  return (
    a.totalTokens === b.totalTokens &&
    a.inputTokens === b.inputTokens &&
    a.cachedInputTokens === b.cachedInputTokens &&
    a.cacheWriteInputTokens === b.cacheWriteInputTokens &&
    a.outputTokens === b.outputTokens &&
    a.reasoningOutputTokens === b.reasoningOutputTokens
  );
}

export function normalizeUnknownEventType(prefix: string, method: string): string {
  const cleaned = method
    .trim()
    .replace(/[^A-Za-z0-9_.-]+/g, '.')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+|\.+$/g, '');
  return cleaned ? `${prefix}.${cleaned}` : `${prefix}.unknown`;
}

export function resolveTimestamp(ts: unknown, clock: () => string): string {
  if (isNonEmptyString(ts)) return ts;
  return clock();
}
