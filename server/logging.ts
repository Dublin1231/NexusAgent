import fs from 'node:fs';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import { resolveDataDir } from './config';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type ClockFn = () => Date | number;

export interface RedactRule {
  readonly name: string;
  readonly description: string;
  readonly pattern: RegExp;
  readonly replace: (match: string, ...groups: string[]) => string;
}

const LOG_LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/** 架构 §3.6：服务日志默认保留 14 天 */
export const DEFAULT_LOG_RETENTION_DAYS = 14;
export const DEFAULT_RUN_OUTPUT_FILENAME = 'stdout.jsonl';

/**
 * 敏感字段名匹配（覆盖 apiKey / api_key / token / secret / password / authorization / cookie 等）
 * 与非敏感计数/展示字段豁免清单。
 */
const SENSITIVE_KEY_PATTERN =
  /(api[_-]?key|private[_-]?key|access[_-]?key|secret|password|passwd|authorization|set[_-]?cookie|cookie|token)/i;

const SAFE_KEY_EXCEPTIONS =
  /^(?:api[_-]?key[_-]?last4|has[_-]?api[_-]?key|.*tokens|.*token[_-]?(?:count|usage|limit|budget))$/i;

const SENSITIVE_URL_PARAM_PATTERN =
  /^(?:key|api[_-]?key|private[_-]?key|access[_-]?key|secret|client[_-]?secret|password|passwd|.*token.*)$/i;

export function isSensitiveKeyName(key: string): boolean {
  if (!key || SAFE_KEY_EXCEPTIONS.test(key)) return false;
  return SENSITIVE_KEY_PATTERN.test(key);
}

function isSensitiveUrlParamName(name: string): boolean {
  if (!name || SAFE_KEY_EXCEPTIONS.test(name)) return false;
  return SENSITIVE_URL_PARAM_PATTERN.test(name);
}

/**
 * 保留可识别前缀的打码格式（例如 sk-****、sk-ant-****、Bearer ****），其余统一替换为 ****。
 */
export function maskSecretValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '****';
  if (trimmed === '****') return '****';
  if (/^Bearer\s+/i.test(trimmed)) return 'Bearer ****';
  if (/^(?:sk-(?:ant-|proj-|svcacct-|live-|test-)?|gh[pousr]_|AIza|xox[baprs]-)\*{4}$/.test(trimmed)) {
    return trimmed;
  }
  const skMatch = /^(sk-(?:ant-|proj-|svcacct-|live-|test-)?)[A-Za-z0-9_-]+/.exec(trimmed);
  if (skMatch) return `${skMatch[1]}****`;
  const ghMatch = /^(gh[pousr]_)[A-Za-z0-9_]+/.exec(trimmed);
  if (ghMatch) return `${ghMatch[1]}****`;
  const aizaMatch = /^(AIza)[A-Za-z0-9_-]+/.exec(trimmed);
  if (aizaMatch) return `${aizaMatch[1]}****`;
  const xoxMatch = /^(xox[baprs]-)[A-Za-z0-9-]+/.exec(trimmed);
  if (xoxMatch) return `${xoxMatch[1]}****`;
  return '****';
}

function maskQuotedOrRawValue(rawVal: string): string {
  if (rawVal.length >= 2) {
    const first = rawVal[0];
    const last = rawVal[rawVal.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return `${first}${maskSecretValue(rawVal.slice(1, -1))}${last}`;
    }
  }
  return maskSecretValue(rawVal);
}

const HTTP_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-nexus-local-token',
  'x-api-key',
]);

/**
 * 文本脱敏规则数据表（按顺序执行）：
 * 1. JSON 字符串字段（"apiKey": "..." 等）
 * 2. HTTP 报文头（Authorization / Cookie / Set-Cookie / X-Nexus-Local-Token / X-Api-Key）
 * 3. URL 查询参数（?key=... / &token=... 等）
 * 4. .env / set / export / 行内 KEY=VALUE（KEY 命中敏感名）
 * 5. Bearer token
 * 6. API Key 前缀模式（sk- / sk-ant- / AIza / ghp_ / xoxb- 等）
 */
export const REDACT_RULES: readonly RedactRule[] = [
  {
    name: 'json-sensitive-kv',
    description: 'JSON 中敏感 key（apiKey/api_key/token/secret/password/authorization/cookie）的字符串值',
    pattern: /("([A-Za-z0-9_.-]+)")(\s*:\s*)("(?:\\.|[^"\\])*")/g,
    replace: (full, quotedKey, keyName, sep, quotedVal) =>
      isSensitiveKeyName(keyName) ? `${quotedKey}${sep}${maskQuotedOrRawValue(quotedVal)}` : full,
  },
  {
    name: 'http-auth-cookie-header',
    description: 'Authorization / Proxy-Authorization / Cookie / Set-Cookie / X-Nexus-Local-Token / X-Api-Key 请求响应头',
    pattern:
      /(?<![A-Za-z0-9_-])((?:Proxy-)?Authorization|Set-Cookie|Cookie|X-Nexus-Local-Token|X-Api-Key)(\s*:\s*)("(?:\\.|[^"\\])*"|'[^']*'|[^\r\n]+)/gi,
    replace: (_full, headerName, sep, val) => `${headerName}${sep}${maskQuotedOrRawValue(val)}`,
  },
  {
    name: 'url-query-secret',
    description: 'URL 查询参数中的 key / apiKey / token / secret / password',
    pattern: /([?&]([A-Za-z0-9_.-]+)=)([^&#\s"']+)/gi,
    replace: (full, prefix, paramName, val) =>
      isSensitiveUrlParamName(paramName) ? `${prefix}${maskSecretValue(val)}` : full,
  },
  {
    name: 'env-or-kv-assignment',
    description: '.env / Windows set KEY=VALUE / POSIX export KEY=VALUE / key: value 敏感赋值',
    pattern:
      /(?<![A-Za-z0-9_.-])((?:export\s+|set\s+)?["']?([A-Za-z_][A-Za-z0-9_.-]*)["']?(\s*[:=]\s*))("(?:\\.|[^"\\])*"|'[^']*'|[^\s"'`,;)}\]]+)/gi,
    replace: (full, prefix, keyName, sep, val) => {
      // HTTP 报文头（如 Authorization: Bearer ****）已由 http-auth-cookie-header 处理，避免把 Bearer 误改写
      if (sep.includes(':') && HTTP_HEADER_NAMES.has(keyName.toLowerCase())) {
        return full;
      }
      return isSensitiveKeyName(keyName) ? `${prefix}${maskQuotedOrRawValue(val)}` : full;
    },
  },
  {
    name: 'bearer-token',
    description: 'Bearer token 凭证',
    pattern: /\b(Bearer\s+)([A-Za-z0-9._~+\/-]+=*)/gi,
    replace: (_full, prefix) => `${prefix}****`,
  },
  {
    name: 'sk-api-key',
    description: 'sk- / sk-ant- / sk-proj- 等 API Key 前缀（带边界防误伤 task-123 / skeleton，且幂等）',
    pattern: /(?<![A-Za-z0-9_-])(sk-[A-Za-z0-9_-]+)(?:\*{4})?/g,
    replace: (full, token) => {
      if (full.endsWith('****') || token.length < 6) return full;
      return maskSecretValue(token);
    },
  },
  {
    name: 'google-api-key',
    description: 'Google AIza API Key 前缀',
    pattern: /(?<![A-Za-z0-9_-])(AIza[A-Za-z0-9_-]{16,})(?:\*{4})?/g,
    replace: (full, token) => (full.endsWith('****') ? full : maskSecretValue(token)),
  },
  {
    name: 'github-token',
    description: 'GitHub ghp_/gho_/ghu_/ghs_/ghr_ 令牌前缀',
    pattern: /(?<![A-Za-z0-9_-])(gh[pousr]_[A-Za-z0-9_]{16,})(?:\*{4})?/g,
    replace: (full, token) => (full.endsWith('****') ? full : maskSecretValue(token)),
  },
  {
    name: 'slack-token',
    description: 'Slack xoxb-/xoxp-/xoxa- 令牌前缀',
    pattern: /(?<![A-Za-z0-9_-])(xox[baprs]-[A-Za-z0-9-]{10,})(?:\*{4})?/g,
    replace: (full, token) => (full.endsWith('****') ? full : maskSecretValue(token)),
  },
];

/** 对纯文本按规则表执行脱敏，保留前缀 */
export function redactText(text: string): string {
  let out = text;
  for (const rule of REDACT_RULES) {
    out = out.replace(rule.pattern, rule.replace);
  }
  return out;
}

function redactError(err: Error, ancestors: WeakSet<object>): Record<string, unknown> {
  ancestors.add(err);
  try {
    const out: Record<string, unknown> = {
      name: err.name,
      message: redactText(err.message),
    };
    if (typeof err.stack === 'string') {
      out.stack = redactText(err.stack);
    }
    const errWithCause = err as Error & { cause?: unknown };
    if ('cause' in errWithCause && errWithCause.cause !== undefined) {
      out.cause = redactInternal(errWithCause.cause, ancestors);
    }
    for (const [k, v] of Object.entries(err)) {
      if (k === 'name' || k === 'message' || k === 'stack' || k === 'cause') continue;
      out[k] = redactKeyValue(k, v, ancestors);
    }
    return out;
  } finally {
    ancestors.delete(err);
  }
}

function redactKeyValue(key: string, value: unknown, ancestors: WeakSet<object>): unknown {
  if (isSensitiveKeyName(key)) {
    return typeof value === 'string' ? maskSecretValue(value) : '****';
  }
  return redactInternal(value, ancestors);
}

function redactInternal(value: unknown, ancestors: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return redactText(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (ancestors.has(value)) {
    return '[Circular]';
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (value instanceof RegExp) {
    return new RegExp(value.source, value.flags);
  }
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
    const buf = Buffer.isBuffer(value)
      ? value
      : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    return redactText(buf.toString('utf8'));
  }
  if (value instanceof Error) {
    return redactError(value, ancestors);
  }
  if (Array.isArray(value)) {
    ancestors.add(value);
    try {
      return value.map((item) => redactInternal(item, ancestors));
    } finally {
      ancestors.delete(value);
    }
  }
  if (value instanceof Set) {
    ancestors.add(value);
    try {
      return Array.from(value, (item) => redactInternal(item, ancestors));
    } finally {
      ancestors.delete(value);
    }
  }
  if (value instanceof Map) {
    ancestors.add(value);
    try {
      const out: Record<string, unknown> = {};
      for (const [k, v] of value.entries()) {
        const keyStr = String(k);
        out[keyStr] = redactKeyValue(keyStr, v, ancestors);
      }
      return out;
    } finally {
      ancestors.delete(value);
    }
  }

  ancestors.add(value);
  try {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactKeyValue(k, v, ancestors);
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * 对任意值（字符串、嵌套对象、数组、Error 含 message/stack/cause、循环引用）递归脱敏，不修改入参。
 */
export function redact<T = unknown>(value: T): unknown {
  return redactInternal(value, new WeakSet<object>());
}

function toDate(clock: ClockFn): Date {
  const v = clock();
  return v instanceof Date ? v : new Date(v);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 本地日期 YYYYMMDD（用于架构 §3.6 server-YYYYMMDD.log 文件名） */
export function formatLocalDateCompact(date: Date): string {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
}

/** 本地日期天数索引（UTC 零点对齐，消除夏令时导致的 23h/25h 误差） */
function localDayNumber(year: number, month: number, day: number): number {
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

const LOG_FILENAME_DATE_PATTERN = /^(?:server|nexus)-(\d{4})-?(\d{2})-?(\d{2})\.(?:log|jsonl)$/i;

function parseLogFilenameDate(filename: string): { year: number; month: number; day: number } | null {
  const m = LOG_FILENAME_DATE_PATTERN.exec(filename);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

function safeJsonStringify(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

function defaultStderrWrite(line: string): void {
  try {
    process.stderr.write(line);
  } catch {
    // 忽略 stderr 自身写入异常，保证调用方永不因日志失败而崩溃
  }
}

export interface LogContextFields {
  component?: string;
  runId?: string;
  goalId?: string;
  taskId?: string;
  [key: string]: unknown;
}

export interface LoggerOptions {
  /** 直接指定日志目录；未指定时取 path.join(dataDir ?? resolveDataDir(env), 'logs') */
  logDir?: string;
  /** 可注入数据目录（测试隔离用） */
  dataDir?: string;
  /** 环境变量（默认 process.env） */
  env?: Record<string, string | undefined>;
  /** 保留天数（默认 14 天，见架构 §3.6） */
  retentionDays?: number;
  /** 最低日志级别（默认 debug） */
  minLevel?: LogLevel;
  /** 默认附带的上下文字段 */
  defaultFields?: LogContextFields;
  /** 可注入时钟（便于测试跨天与过期清理） */
  now?: ClockFn;
  /** 自定义文件名生成函数（默认 server-YYYYMMDD.log） */
  filenameForDate?: (date: Date) => string;
  /** 写盘失败时的降级输出钩子（默认写入 process.stderr） */
  stderrWrite?: (line: string) => void;
}

export interface StructuredLogger {
  readonly logDir: string;
  readonly retentionDays: number;
  log(level: LogLevel, msg: string, fields?: LogContextFields): void;
  debug(msg: string, fields?: LogContextFields): void;
  info(msg: string, fields?: LogContextFields): void;
  warn(msg: string, fields?: LogContextFields): void;
  error(msg: string, fields?: LogContextFields): void;
  child(fields: LogContextFields): StructuredLogger;
  getCurrentLogFile(): string;
  cleanup(): number;
}

/**
 * 创建按本地日期滚动的 JSON Lines 结构化日志器：
 * - 写入前一律经过 redact()
 * - 默认写入 <dataDir>/logs/server-YYYYMMDD.log（架构 §3.6）
 * - 启动与跨天切换时自动清理超过 retentionDays 的旧日志文件
 * - 写盘失败绝不向调用方抛错，降级输出单行提示到 stderr
 */
export function createLogger(options: LoggerOptions = {}): StructuredLogger {
  const env = options.env ?? process.env;
  const baseDataDir = options.dataDir ?? resolveDataDir(env);
  const logDir = path.resolve(options.logDir ?? path.join(baseDataDir, 'logs'));
  const retentionDays =
    typeof options.retentionDays === 'number' && Number.isFinite(options.retentionDays)
      ? Math.max(1, Math.floor(options.retentionDays))
      : DEFAULT_LOG_RETENTION_DAYS;
  const minPriority = LOG_LEVEL_PRIORITY[options.minLevel ?? 'debug'];
  const clock: ClockFn = options.now ?? (() => new Date());
  const stderrWrite = options.stderrWrite ?? defaultStderrWrite;
  const filenameForDate = options.filenameForDate ?? ((d: Date) => `server-${formatLocalDateCompact(d)}.log`);
  const baseDefaultFields = options.defaultFields ? { ...options.defaultFields } : undefined;

  let activeDateKey: string | null = null;

  function reportDegradedWrite(action: string, target: string, err: unknown): void {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = redactText(rawMsg).replace(/[\r\n]+/g, ' ');
    stderrWrite(`[NexusAgent logger] ${action} failed (${target}): ${safeMsg}\n`);
  }

  function cleanupExpired(referenceDate: Date): number {
    let removed = 0;
    try {
      if (!fs.existsSync(logDir) || !fs.statSync(logDir).isDirectory()) return 0;
      const todayIdx = localDayNumber(
        referenceDate.getFullYear(),
        referenceDate.getMonth() + 1,
        referenceDate.getDate()
      );
      for (const name of fs.readdirSync(logDir)) {
        const parsed = parseLogFilenameDate(name);
        if (!parsed) continue;
        const fileDayIdx = localDayNumber(parsed.year, parsed.month, parsed.day);
        if (todayIdx - fileDayIdx >= retentionDays) {
          const fullPath = path.join(logDir, name);
          try {
            fs.rmSync(fullPath, { force: true });
            removed += 1;
          } catch (err) {
            reportDegradedWrite('cleanup', fullPath, err);
          }
        }
      }
    } catch (err) {
      reportDegradedWrite('cleanup-scan', logDir, err);
    }
    return removed;
  }

  function ensureDateRoll(currentDate: Date): string {
    const dateKey = formatLocalDateCompact(currentDate);
    if (activeDateKey !== dateKey) {
      activeDateKey = dateKey;
      cleanupExpired(currentDate);
    }
    return path.join(logDir, filenameForDate(currentDate));
  }

  // 启动时执行一次过期清理（遵循 2b：启动/切换时清理过期文件）
  cleanupExpired(toDate(clock));

  function writeWithContext(
    level: LogLevel,
    msg: string,
    boundFields: LogContextFields | undefined,
    fields?: LogContextFields
  ): void {
    if (LOG_LEVEL_PRIORITY[level] < minPriority) return;
    const currentDate = toDate(clock);
    const targetFile = ensureDateRoll(currentDate);

    const redactedBound = boundFields ? (redact(boundFields) as Record<string, unknown>) : undefined;
    const redactedCall = fields ? (redact(fields) as Record<string, unknown>) : undefined;
    const entry: Record<string, unknown> = {
      ...(redactedBound ?? {}),
      ...(redactedCall ?? {}),
      ts: currentDate.toISOString(),
      level,
      msg: redactText(String(msg)),
    };

    try {
      fs.mkdirSync(logDir, { recursive: true });
      fs.appendFileSync(targetFile, `${safeJsonStringify(entry)}\n`, 'utf8');
    } catch (err) {
      reportDegradedWrite('write', targetFile, err);
    }
  }

  function makeInstance(boundFields: LogContextFields | undefined): StructuredLogger {
    return {
      logDir,
      retentionDays,
      log(level, msg, fields) {
        writeWithContext(level, msg, boundFields, fields);
      },
      debug(msg, fields) {
        writeWithContext('debug', msg, boundFields, fields);
      },
      info(msg, fields) {
        writeWithContext('info', msg, boundFields, fields);
      },
      warn(msg, fields) {
        writeWithContext('warn', msg, boundFields, fields);
      },
      error(msg, fields) {
        writeWithContext('error', msg, boundFields, fields);
      },
      child(extra) {
        const merged: LogContextFields = { ...(boundFields ?? {}), ...extra };
        return makeInstance(merged);
      },
      getCurrentLogFile() {
        return path.join(logDir, filenameForDate(toDate(clock)));
      },
      cleanup() {
        return cleanupExpired(toDate(clock));
      },
    };
  }

  return makeInstance(baseDefaultFields);
}

export class RunOutputPathError extends Error {
  constructor(
    message: string,
    public readonly runId: string
  ) {
    super(message);
    this.name = 'RunOutputPathError';
  }
}

const SAFE_RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const WINDOWS_RESERVED_NAMES = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

function resolveRealWithMissingTail(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const missingTail: string[] = [];
  let cursor = resolved;

  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    missingTail.unshift(path.basename(cursor));
    cursor = parent;
  }

  const realBase = fs.existsSync(cursor) ? fs.realpathSync(cursor) : cursor;
  return missingTail.length > 0 ? path.join(realBase, ...missingTail) : realBase;
}

function normalizeForCompare(p: string, platform: NodeJS.Platform = process.platform): string {
  const clean = p.replace(/[\\/]+$/, '');
  return platform === 'win32' ? clean.toLowerCase() : clean;
}

/**
 * 校验 runId 并确认 <runsRoot>/<runId>/<filename> 严格位于 runsRoot 内部（防 .. 穿越与符号链接逃逸）。
 */
export function resolveSafeRunOutputPaths(
  runId: string,
  runsRoot: string,
  filename: string = DEFAULT_RUN_OUTPUT_FILENAME
): { runsRoot: string; runDir: string; filePath: string } {
  if (typeof runId !== 'string' || !runId) {
    throw new RunOutputPathError('runId 不能为空', String(runId));
  }
  if (runId.includes('\0') || runId.includes('/') || runId.includes('\\') || runId.includes('..')) {
    throw new RunOutputPathError(`runId 包含非法路径字符或 .. 穿越：${runId}`, runId);
  }
  if (runId === '.' || WINDOWS_RESERVED_NAMES.test(runId) || !SAFE_RUN_ID_PATTERN.test(runId)) {
    throw new RunOutputPathError(`runId 格式非法：${runId}`, runId);
  }
  if (!filename || filename.includes('\0') || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    throw new RunOutputPathError(`输出文件名非法：${filename}`, runId);
  }

  const resolvedRunsRoot = path.resolve(runsRoot);
  const realRunsRoot = resolveRealWithMissingTail(resolvedRunsRoot);
  const candidateRunDir = path.join(resolvedRunsRoot, runId);
  const realRunDir = resolveRealWithMissingTail(candidateRunDir);
  const candidateFile = path.join(candidateRunDir, filename);
  const realFile = resolveRealWithMissingTail(candidateFile);

  const normRoot = normalizeForCompare(realRunsRoot);
  const normRunDir = normalizeForCompare(realRunDir);
  const normFile = normalizeForCompare(realFile);
  const expectedPrefix = `${normRoot}${path.sep}`;

  if (normRunDir === normRoot || !normRunDir.startsWith(expectedPrefix) || !normFile.startsWith(expectedPrefix)) {
    throw new RunOutputPathError(`run 输出路径越出 runs 根目录（${resolvedRunsRoot}）：${candidateFile}`, runId);
  }

  return {
    runsRoot: resolvedRunsRoot,
    runDir: candidateRunDir,
    filePath: candidateFile,
  };
}

export interface RunOutputSinkOptions {
  dataDir?: string;
  runsDir?: string;
  env?: Record<string, string | undefined>;
  filename?: string;
  now?: ClockFn;
  stderrWrite?: (line: string) => void;
}

export type RunOutputStream = 'stdout' | 'stderr';

export interface RunOutputRecord {
  ts: string;
  stream: RunOutputStream;
  encoding: 'utf8' | 'utf8-lossy' | 'binary';
  byteLength: number;
  text: string;
}

export interface RunOutputSink {
  readonly runId: string;
  readonly runDir: string;
  readonly filePath: string;
  write(stream: RunOutputStream, chunk: string | Uint8Array): void;
  stdout(chunk: string | Uint8Array): void;
  stderr(chunk: string | Uint8Array): void;
  close(): void;
}

const fatalUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * 将原始字节或字符串解码并脱敏为可安全落盘的 JSONL 记录：
 * - 合法且不含 NUL 字节的 UTF-8 记为 encoding='utf8'
 * - 含非法 UTF-8 字节序列的块先以 UTF-8 有损解码（非法字节转为 U+FFFD），再对可见文本做 redactText()，不落原始未脱敏字节/base64，避免二进制混合段中的 ASCII 密钥泄露
 * - 含 NUL 字节的合法 UTF-8 二进制块同样经 redactText() 后记为 encoding='binary'
 */
function encodeRedactedChunk(
  stream: RunOutputStream,
  chunk: string | Uint8Array,
  ts: string
): RunOutputRecord {
  if (typeof chunk === 'string') {
    const hasNul = chunk.includes('\0');
    return {
      ts,
      stream,
      encoding: hasNul ? 'binary' : 'utf8',
      byteLength: Buffer.byteLength(chunk, 'utf8'),
      text: redactText(chunk),
    };
  }
  const buf = Buffer.isBuffer(chunk)
    ? chunk
    : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);

  let validUtf8 = true;
  try {
    fatalUtf8Decoder.decode(buf);
  } catch {
    validUtf8 = false;
  }
  const hasNul = buf.includes(0);
  const encoding: RunOutputRecord['encoding'] = !validUtf8
    ? 'utf8-lossy'
    : hasNul
      ? 'binary'
      : 'utf8';

  return {
    ts,
    stream,
    encoding,
    byteLength: buf.length,
    text: redactText(buf.toString('utf8')),
  };
}

/**
 * 创建运行原始输出落盘器：
 * - 默认写入 <dataDir>/runs/<runId>/stdout.jsonl（架构 §3.6），每条带 stream='stdout'|'stderr' 通道标记
 * - runId 必须合法且路径严格位于 runs 根目录内（否则立即抛出 RunOutputPathError）
 * - 写入前经 redactText() 脱敏；磁盘写入失败降级到 stderr，不向调用方抛错
 */
export function createRunOutputSink(runId: string, options: RunOutputSinkOptions = {}): RunOutputSink {
  const env = options.env ?? process.env;
  const baseDataDir = options.dataDir ?? resolveDataDir(env);
  const runsRoot = path.resolve(options.runsDir ?? path.join(baseDataDir, 'runs'));
  const { runDir, filePath } = resolveSafeRunOutputPaths(
    runId,
    runsRoot,
    options.filename ?? DEFAULT_RUN_OUTPUT_FILENAME
  );
  const clock: ClockFn = options.now ?? (() => new Date());
  const stderrWrite = options.stderrWrite ?? defaultStderrWrite;
  let closed = false;

  function write(stream: RunOutputStream, chunk: string | Uint8Array): void {
    if (closed) return;
    const record = encodeRedactedChunk(stream, chunk, toDate(clock).toISOString());
    try {
      fs.mkdirSync(runDir, { recursive: true });
      fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, 'utf8');
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg = redactText(rawMsg).replace(/[\r\n]+/g, ' ');
      stderrWrite(`[NexusAgent run-output] write failed (${filePath}): ${safeMsg}\n`);
    }
  }

  return {
    runId,
    runDir,
    filePath,
    write,
    stdout(chunk) {
      write('stdout', chunk);
    },
    stderr(chunk) {
      write('stderr', chunk);
    },
    close() {
      closed = true;
    },
  };
}
