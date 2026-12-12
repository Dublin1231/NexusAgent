import type { AgentEvent, AgentItemKind } from '../types';

export type ClaudeProtocolKind = 'agent-sdk' | 'stream-json';

export type ClaudeDecodeDiagnosticKind =
  | 'parse_error'
  | 'invalid_record'
  | 'invalid_payload'
  | 'usage_mismatch'
  | 'missing_model'
  | 'unresolved_approval'
  | 'sdk_error'
  | 'unexpected_eof';

export interface ClaudeDecodeDiagnostic {
  kind: ClaudeDecodeDiagnosticKind;
  protocol: ClaudeProtocolKind;
  lineNumber?: number;
  rawType?: string;
  reason: string;
  raw?: unknown;
}

export interface ClaudeTokenCounts {
  inputTokens: number;
  cachedInputTokens: number;
  cacheCreationInputTokens: number;
  outputTokens: number;
}

export interface ClaudeModelUsageEntry extends ClaudeTokenCounts {
  costUsd?: number;
  canonicalModel?: string;
}

export interface ClaudeUsageReconciliation {
  checked: boolean;
  matched: boolean;
  hasStreamDeltas: boolean;
  interrupted: boolean;
  sumDeltas: ClaudeTokenCounts;
  finalModelUsage: Record<string, ClaudeModelUsageEntry>;
  finalTotal: ClaudeTokenCounts | null;
}

export interface ClaudeDecoderLineResult {
  events: AgentEvent[];
  diagnostics: ClaudeDecodeDiagnostic[];
}

export interface ClaudeDecoderOptions {
  /** 起始 sequence（默认 1，严格递增） */
  startSequence?: number;
  /** 未提供事件时间戳时的时钟函数 */
  clock?: () => string;
  /** 流中未出现模型名时的回退模型名 */
  defaultModel?: string;
  /** 进程退出码（如由适配器在收尾时传入） */
  processExitCode?: number | null;
  /** 是否已由上层主动触发中断（如调用 interrupt() 前置 true） */
  stopRequested?: boolean;
  /** 流结束但尚未收到 result 时是否由 finish() 补发终态，默认 true */
  emitTerminalOnEof?: boolean;
}

export type ClaudeTerminationReason = 'completed' | 'user_interrupt' | 'api_error' | 'failed';

export interface ClaudeDecoderState {
  protocol: ClaudeProtocolKind;
  sessionId: string | null;
  pid: number | null;
  model: string | null;
  cwd: string | null;
  permissionMode: string | null;
  tools: string[];
  stopRequested: boolean;
  interrupted: boolean;
  terminationReason: ClaudeTerminationReason | null;
  turnStarted: boolean;
  turnEnded: boolean;
  lastSequence: number;
  deltaUsageCount: number;
  usageReconciliation: ClaudeUsageReconciliation;
  diagnostics: ClaudeDecodeDiagnostic[];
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

export function emptyClaudeTokenCounts(): ClaudeTokenCounts {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationInputTokens: 0,
    outputTokens: 0,
  };
}

export function addClaudeTokenCounts(acc: ClaudeTokenCounts, delta: ClaudeTokenCounts): ClaudeTokenCounts {
  return {
    inputTokens: acc.inputTokens + delta.inputTokens,
    cachedInputTokens: acc.cachedInputTokens + delta.cachedInputTokens,
    cacheCreationInputTokens: acc.cacheCreationInputTokens + delta.cacheCreationInputTokens,
    outputTokens: acc.outputTokens + delta.outputTokens,
  };
}

export function claudeTokenCountsEqual(a: ClaudeTokenCounts, b: ClaudeTokenCounts): boolean {
  return (
    a.inputTokens === b.inputTokens &&
    a.cachedInputTokens === b.cachedInputTokens &&
    a.cacheCreationInputTokens === b.cacheCreationInputTokens &&
    a.outputTokens === b.outputTokens
  );
}

/** 解析 snake_case（stream_event.usage / result.usage）或 camelCase（result.modelUsage[model]）用量桶 */
export function parseClaudeUsageBucket(raw: unknown): ClaudeTokenCounts | null {
  if (!isPlainObject(raw)) return null;
  const inputRaw = raw.input_tokens ?? raw.inputTokens;
  const outputRaw = raw.output_tokens ?? raw.outputTokens;
  if (!isFiniteNonNegativeNumber(inputRaw) || !isFiniteNonNegativeNumber(outputRaw)) {
    return null;
  }
  const cachedRaw = raw.cache_read_input_tokens ?? raw.cacheReadInputTokens;
  const cacheCreateRaw = raw.cache_creation_input_tokens ?? raw.cacheCreationInputTokens;
  return {
    inputTokens: inputRaw,
    cachedInputTokens: isFiniteNonNegativeNumber(cachedRaw) ? cachedRaw : 0,
    cacheCreationInputTokens: isFiniteNonNegativeNumber(cacheCreateRaw) ? cacheCreateRaw : 0,
    outputTokens: outputRaw,
  };
}

export function normalizeUnknownClaudeEventType(prefix: string, rawType: string): string {
  const cleaned = rawType
    .trim()
    .replace(/[^A-Za-z0-9_.-]+/g, '.')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+|\.+$/g, '');
  return cleaned ? `${prefix}.${cleaned}` : `${prefix}.unknown`;
}

export function resolveClaudeTimestamp(ts: unknown, clock: () => string): string {
  if (isNonEmptyString(ts)) return ts;
  return clock();
}

function isClaudeShellTool(toolName: string): boolean {
  return (
    toolName === 'Bash' ||
    toolName === 'bash' ||
    toolName === 'PowerShell' ||
    toolName === 'powershell' ||
    toolName === 'pwsh'
  );
}

export function mapClaudeToolKind(toolName: string): AgentItemKind {
  if (isClaudeShellTool(toolName)) return 'command';
  switch (toolName) {
    case 'KillShell':
      return 'command';
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return 'file_change';
    default:
      return 'tool';
  }
}

export function buildClaudeToolTitle(toolName: string, input: unknown): string {
  if (isPlainObject(input)) {
    if (isClaudeShellTool(toolName) && isNonEmptyString(input.command)) {
      return `${toolName}: ${input.command}`;
    }
    const filePath = input.file_path ?? input.path ?? input.notebook_path;
    if (isNonEmptyString(filePath)) {
      return `${toolName}: ${filePath}`;
    }
    if (isNonEmptyString(input.url)) {
      return `${toolName}: ${input.url}`;
    }
    if (isNonEmptyString(input.pattern)) {
      return `${toolName}: ${input.pattern}`;
    }
  }
  return toolName;
}

export function extractPermissionTarget(
  toolName: string,
  input: unknown,
  blockedPath?: unknown
): { command?: string; paths?: string[]; urls?: string[] } {
  const paths: string[] = [];
  const urls: string[] = [];
  let command: string | undefined;

  if (isPlainObject(input)) {
    if (isClaudeShellTool(toolName) && isNonEmptyString(input.command)) {
      command = input.command;
    }
    for (const key of ['file_path', 'path', 'notebook_path', 'target_file', 'cwd', 'directory']) {
      const val = input[key];
      if (isNonEmptyString(val) && !paths.includes(val)) {
        paths.push(val);
      }
    }
    if (Array.isArray(input.paths)) {
      for (const p of input.paths) {
        if (isNonEmptyString(p) && !paths.includes(p)) paths.push(p);
      }
    }
    if (isNonEmptyString(input.url) && !urls.includes(input.url)) {
      urls.push(input.url);
    }
  }

  if (isNonEmptyString(blockedPath) && !paths.includes(blockedPath)) {
    paths.push(blockedPath);
  }

  return {
    ...(command !== undefined ? { command } : {}),
    ...(paths.length > 0 ? { paths } : {}),
    ...(urls.length > 0 ? { urls } : {}),
  };
}

export function isClaudeInterruptErrorMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('[ede_diagnostic]') ||
    lower.includes('aborted_streaming') ||
    lower.includes('interrupted by user') ||
    lower.includes('aborterror') ||
    lower.includes('operation was aborted')
  );
}
