import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { resolveDataDir, type AgentAuthMode } from '../../config';
import { buildAgentEnv } from '../../process/envWhitelist';
import {
  AgentProcessTreeLeakError,
  ExecutableResolutionError,
  ProcessTreeUnverifiedError,
} from '../../process/errors';
import {
  ProcessManager,
  type ManagedAgentProcess,
  type SpawnLike,
} from '../../process/processManager';
import {
  createProcessIdentityApi,
  createProcessIdentityWatcher,
  type ProcessIdentityApi,
} from '../../process/processIdentity';
import { resolveNativeExecutable } from '../../process/resolveExecutable';
import {
  collectProcessTreePids,
  isPidAlive,
  terminateProcess,
  type ProcessIdentity,
  type ProcessSnapshot,
} from '../../process/windowsProcess';
import { detectAgent } from '../detect';
import { AdapterRegistry, DEFAULT_CAPABILITIES_PATH } from '../registry';
import {
  AgentAdapterError,
  type AgentAdapter,
  type AgentCapabilities,
  type AgentDetectResult,
  type AgentEnvInjector,
  type AgentEvent,
  type AgentSession,
  type AgentStartOptions,
  type CapabilityVerificationEntry,
  type PermissionDecision,
  type PermissionRequest,
  type SessionHooks,
  type StopReason,
} from '../types';
import {
  createAgentSdkDecoder,
  type AgentSdkProtocolDecoder,
} from './agentSdkProtocol';
import {
  extractPermissionTarget,
  isNonEmptyString,
  isPlainObject,
  type ClaudeDecoderState,
} from './claudeProtocolTypes';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROCGUARD_PATH = path.resolve(
  MODULE_DIR,
  '../../../tools/procguard/bin/nexus-procguard.exe'
);
const DEFAULT_GATEWAY_CHECK_TIMEOUT_MS = 5_000;
const DEFAULT_KILL_CONFIRM_MS = 15_000;
const DEFAULT_JOB_INFO_TIMEOUT_MS = 10_000;
const DEFAULT_STDIN_END_WAIT_MS = 3_000;
const MAX_STDERR_LINES = 50;

const DEFAULT_CLAUDE_CAPABILITIES: AgentCapabilities = {
  headless: true,
  customGateway: true,
  structuredEvents: true,
  approvalControl: true,
  loginDetection: true,
  worktreeCompatible: true,
  processTreeKill: true,
  steer: true,
  usage: true,
  resume: true,
};

export interface ProcguardJobInfo {
  rootPid: number;
  parentPid?: number;
  limitFlags?: string;
  limitFlagsInt?: number;
  hasKillOnJobClose: boolean;
  hasBreakawayOk: boolean;
  hasSilentBreakawayOk: boolean;
  rootInJob: boolean;
}

export interface ClaudeUserInputMessage {
  type: 'user';
  message: {
    role: 'user';
    content: string;
  };
  parent_tool_use_id: string | null;
  session_id: string;
}

export interface ClaudeSdkSpawnOptions {
  command: string;
  args: string[];
  cwd?: string;
  env: Record<string, string | undefined>;
  signal: AbortSignal;
}

export type ClaudeSdkCanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: {
    signal: AbortSignal;
    blockedPath?: string;
    toolUseID: string;
    requestId?: string;
  }
) => Promise<
  | { behavior: 'allow'; updatedInput?: Record<string, unknown>; toolUseID?: string }
  | { behavior: 'deny'; message: string; interrupt?: boolean; toolUseID?: string }
>;

export interface ClaudeSdkQueryOptions {
  cwd: string;
  model?: string;
  permissionMode: 'default';
  settingSources: string[];
  includePartialMessages?: boolean;
  pathToClaudeCodeExecutable?: string;
  disallowedTools?: string[];
  resume?: string;
  env: Record<string, string | undefined>;
  abortController?: AbortController;
  spawnClaudeCodeProcess: (options: ClaudeSdkSpawnOptions) => ChildProcess;
  canUseTool: ClaudeSdkCanUseTool;
}

export interface ClaudeSdkQueryHandle extends AsyncIterable<unknown> {
  interrupt(opts?: { cancelQueued?: boolean }): Promise<unknown>;
  close?(): void;
}

export type ClaudeSdkQueryFn = (params: {
  prompt: AsyncIterable<ClaudeUserInputMessage> | string;
  options: ClaudeSdkQueryOptions;
}) => ClaudeSdkQueryHandle;

export interface ClaudeCodeAdapterOptions {
  dataDir?: string;
  authMode?: AgentAuthMode;
  processManager?: ProcessManager;
  procguardPath?: string;
  capabilitiesPath?: string;
  registry?: AdapterRegistry;
  executablePath?: string;
  fetchFn?: typeof fetch;
  sdkQueryFn?: ClaudeSdkQueryFn;
  platform?: NodeJS.Platform;
  spawnFn?: SpawnLike;
  detectFn?: (opts?: { timeoutMs?: number; env?: NodeJS.ProcessEnv }) => Promise<AgentDetectResult>;
  killConfirmMs?: number;
  gatewayCheckTimeoutMs?: number;
  clock?: () => string;
  envInjector?: AgentEnvInjector;
  terminateProcessFn?: (pid: number) => void;
  isPidAliveFn?: (pid: number) => boolean;
  listProcessSnapshotsFn?: () => ProcessSnapshot[];
}

class AsyncPushQueue<T> implements AsyncIterable<T> {
  private readonly items: T[] = [];
  private readonly waiters: Array<{
    resolve: (res: IteratorResult<T>) => void;
    reject: (err: Error) => void;
  }> = [];
  private closed = false;
  private failure: Error | null = null;

  get isClosed(): boolean {
    return this.closed;
  }

  push(item: T): void {
    if (this.closed) {
      throw new Error('队列已关闭，无法推入新元素');
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve({ value: item, done: false });
      return;
    }
    this.items.push(item);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()!.resolve({ value: undefined, done: true });
    }
  }

  fail(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.failure = err;
    while (this.waiters.length > 0) {
      this.waiters.shift()!.reject(err);
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.items.length > 0) {
          return Promise.resolve({ value: this.items.shift()!, done: false });
        }
        if (this.failure) {
          const err = this.failure;
          this.failure = null;
          return Promise.reject(err);
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve, reject) => {
          this.waiters.push({ resolve, reject });
        });
      },
    };
  }
}

interface PendingApprovalEntry {
  callId: string;
  toolName: string;
  cancel: (reason: string) => void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readEnvCaseInsensitive(env: Record<string, string | undefined>, name: string): string | undefined {
  if (env[name] !== undefined) return env[name];
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && v !== undefined) {
      return v;
    }
  }
  return undefined;
}

function deleteEnvCaseInsensitive(env: Record<string, string | undefined>, name: string): void {
  const lower = name.toLowerCase();
  for (const k of Object.keys(env)) {
    if (k.toLowerCase() === lower) {
      delete env[k];
    }
  }
}

function mergeNoProxy(existing: string | undefined): string {
  const parts = new Set(
    (existing ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  parts.add('127.0.0.1');
  parts.add('localhost');
  return [...parts].join(',');
}

/**
 * S2 隔离策略：
 * - settingSources: [] 固定生效，绝不读取用户全局 ~/.claude 配置；
 * - 网关模式下注入假 ANTHROPIC_API_KEY（未传时默认 'magpie'）、清掉 ANTHROPIC_AUTH_TOKEN、设 NO_PROXY/no_proxy；
 * - 不触碰任何真实凭据文件。
 */
export function prepareClaudeExplicitEnv(
  callerEnv: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(callerEnv)) {
    if (v !== undefined) out[k] = v;
  }

  const baseUrl = readEnvCaseInsensitive(out, 'ANTHROPIC_BASE_URL')?.trim();
  const mergedNoProxy = mergeNoProxy(
    readEnvCaseInsensitive(out, 'NO_PROXY') ?? readEnvCaseInsensitive(out, 'no_proxy')
  );
  deleteEnvCaseInsensitive(out, 'NO_PROXY');
  deleteEnvCaseInsensitive(out, 'no_proxy');
  out.NO_PROXY = mergedNoProxy;
  out.no_proxy = mergedNoProxy;

  if (baseUrl) {
    deleteEnvCaseInsensitive(out, 'ANTHROPIC_BASE_URL');
    out.ANTHROPIC_BASE_URL = baseUrl;

    deleteEnvCaseInsensitive(out, 'ANTHROPIC_AUTH_TOKEN');

    const existingKey = readEnvCaseInsensitive(out, 'ANTHROPIC_API_KEY')?.trim();
    deleteEnvCaseInsensitive(out, 'ANTHROPIC_API_KEY');
    out.ANTHROPIC_API_KEY = existingKey || 'magpie';
  }

  return out;
}

/** cli 模式：子进程与登录探测都不得携带网关地址或任何 API key / auth token。 */
export function clearClaudeGatewayEnv(env: Record<string, string | undefined>): void {
  deleteEnvCaseInsensitive(env, 'ANTHROPIC_BASE_URL');
  deleteEnvCaseInsensitive(env, 'ANTHROPIC_API_KEY');
  deleteEnvCaseInsensitive(env, 'ANTHROPIC_AUTH_TOKEN');
}

export function buildModelsUrl(baseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch (err) {
    throw new AgentAdapterError(
      'GATEWAY_UNREACHABLE',
      `无效的 ANTHROPIC_BASE_URL：${baseUrl}（${(err as Error).message}）`
    );
  }
  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  if (trimmedPath === '' || trimmedPath === '/v1') {
    parsed.pathname = '/v1/models';
  } else if (trimmedPath.endsWith('/v1')) {
    parsed.pathname = `${trimmedPath}/models`;
  } else {
    parsed.pathname = `${trimmedPath}/v1/models`;
  }
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

/**
 * S3 启动前零消耗校验：走网关调 GET /v1/models 确认目标模型存在，缺失即 fail-closed。
 */
function describeFetchErrorCause(err: unknown): string {
  const cause = (err as { cause?: unknown }).cause;
  if (!isPlainObject(cause)) return '';
  const parts = [cause.name, cause.code, cause.message].filter(
    (part): part is string => typeof part === 'string' && part.length > 0
  );
  return parts.length > 0 ? `（cause: ${parts.join(' / ')}）` : '';
}

export async function verifyGatewayModels(
  fetchFn: typeof fetch,
  gatewayBaseUrl: string,
  targetModel: string | undefined,
  timeoutMs: number
): Promise<{ modelsUrl: string; modelIds: string[] }> {
  const modelsUrl = buildModelsUrl(gatewayBaseUrl);
  let res: Response;
  try {
    res = await fetchFn(modelsUrl, {
      method: 'GET',
      headers: { Accept: 'application/json', Connection: 'close' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AgentAdapterError(
      'GATEWAY_UNREACHABLE',
      `网关 /v1/models 校验失败（${modelsUrl}）：${(err as Error).message}${describeFetchErrorCause(err)}`
    );
  }

  if (!res.ok) {
    throw new AgentAdapterError(
      'GATEWAY_UNREACHABLE',
      `网关 /v1/models 返回 HTTP ${res.status}（${modelsUrl}）`
    );
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch (err) {
    throw new AgentAdapterError(
      'GATEWAY_UNREACHABLE',
      `网关 /v1/models 响应不是合法 JSON：${(err as Error).message}`
    );
  }

  const rawData = isPlainObject(body) && Array.isArray(body.data) ? body.data : null;
  if (!rawData) {
    throw new AgentAdapterError(
      'GATEWAY_UNREACHABLE',
      '网关 /v1/models 响应缺少 data 数组'
    );
  }

  const modelIds = rawData
    .map((entry) => (isPlainObject(entry) && isNonEmptyString(entry.id) ? entry.id.trim() : null))
    .filter((id): id is string => id !== null);

  if (isNonEmptyString(targetModel)) {
    const normalizedTarget = targetModel.trim();
    if (!modelIds.includes(normalizedTarget)) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        `目标模型未在网关 /v1/models 列表中：${normalizedTarget}（零消耗拦截，可用模型数 ${modelIds.length}）`
      );
    }
  } else if (modelIds.length === 0) {
    throw new AgentAdapterError(
      'AGENT_START_FAILED',
      '网关 /v1/models 返回空模型列表（零消耗拦截）'
    );
  }

  return { modelsUrl, modelIds };
}

function validateExtraArgs(extraArgs: readonly string[] | undefined): string[] {
  if (!extraArgs || extraArgs.length === 0) return [];
  for (const arg of extraArgs) {
    const lower = arg.trim().toLowerCase();
    if (
      lower === '--dangerously-skip-permissions' ||
      lower === '--allow-dangerously-skip-permissions' ||
      lower.startsWith('--setting-sources') ||
      lower.startsWith('--permission-mode')
    ) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        `禁止通过额外启动参数覆盖安全隔离选项：${arg}`
      );
    }
  }
  return [...extraArgs];
}

export function buildClaudeCliArgs(opts: AgentStartOptions): string[] {
  const extra = validateExtraArgs(opts.args);
  const args = [
    ...extra,
    '--output-format',
    'stream-json',
    '--verbose',
    '--input-format',
    'stream-json',
    '--permission-mode',
    'default',
    '--permission-prompt-tool=stdio',
    '--setting-sources=',
    '--include-partial-messages',
  ];
  if (isNonEmptyString(opts.task.model)) {
    args.push('--model', opts.task.model.trim());
  }
  if (isNonEmptyString(opts.resumeSessionRef)) {
    args.push('--resume', opts.resumeSessionRef.trim());
  }
  return args;
}

function validateJobInfo(raw: unknown, jobInfoPath: string): ProcguardJobInfo {
  if (!isPlainObject(raw)) {
    throw new ProcessTreeUnverifiedError(
      `nexus-procguard.exe job-info 格式非法（fail-closed）：${jobInfoPath}`
    );
  }
  if (
    typeof raw.rootPid !== 'number' ||
    !Number.isInteger(raw.rootPid) ||
    raw.rootPid <= 0 ||
    raw.rootInJob !== true ||
    raw.hasKillOnJobClose !== true ||
    raw.hasBreakawayOk !== false ||
    raw.hasSilentBreakawayOk !== false
  ) {
    throw new ProcessTreeUnverifiedError(
      `nexus-procguard.exe Job 校验未通过（fail-closed）：${JSON.stringify(raw)}`
    );
  }
  return {
    rootPid: raw.rootPid,
    ...(typeof raw.parentPid === 'number' ? { parentPid: raw.parentPid } : {}),
    ...(typeof raw.limitFlags === 'string' ? { limitFlags: raw.limitFlags } : {}),
    ...(typeof raw.limitFlagsInt === 'number' ? { limitFlagsInt: raw.limitFlagsInt } : {}),
    hasKillOnJobClose: raw.hasKillOnJobClose,
    hasBreakawayOk: raw.hasBreakawayOk,
    hasSilentBreakawayOk: raw.hasSilentBreakawayOk,
    rootInJob: raw.rootInJob,
  };
}

async function awaitJobInfoFile(
  guardChild: ChildProcess,
  jobInfoPath: string,
  timeoutMs = DEFAULT_JOB_INFO_TIMEOUT_MS
): Promise<ProcguardJobInfo> {
  const deadline = Date.now() + timeoutMs;
  let spawnErr: Error | null = null;
  const onError = (err: Error) => {
    spawnErr = err;
  };
  guardChild.once('error', onError);

  try {
    while (Date.now() < deadline) {
      if (spawnErr) {
        throw new ProcessTreeUnverifiedError(
          `nexus-procguard.exe 启动失败（fail-closed）：${(spawnErr as Error).message}`
        );
      }
      if (fs.existsSync(jobInfoPath)) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(fs.readFileSync(jobInfoPath, 'utf8'));
        } catch (err) {
          throw new ProcessTreeUnverifiedError(
            `nexus-procguard.exe job-info 解析失败（fail-closed）：${(err as Error).message}`
          );
        }
        return validateJobInfo(parsed, jobInfoPath);
      }
      if (guardChild.exitCode !== null || guardChild.signalCode !== null) {
        throw new ProcessTreeUnverifiedError(
          `nexus-procguard.exe 在验证 Job 前退出（code=${guardChild.exitCode}），拒绝降级 spawn`
        );
      }
      await sleep(20);
    }
    throw new ProcessTreeUnverifiedError('等待 nexus-procguard.exe Job 校验超时（fail-closed）');
  } finally {
    guardChild.removeListener('error', onError);
  }
}

function attachStderrDrain(stream: NodeJS.ReadableStream | null, target: string[]): void {
  if (!stream) return;
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (target.length >= MAX_STDERR_LINES) target.shift();
    target.push(trimmed);
  });
}

function toPermissionDecisionPayload(
  decision: PermissionDecision,
  input: unknown,
  toolUseID: unknown
): Record<string, unknown> {
  const baseId = isNonEmptyString(toolUseID) ? { toolUseID } : {};
  if (decision.behavior === 'allow') {
    return {
      behavior: 'allow',
      updatedInput: isPlainObject(input) ? input : {},
      ...baseId,
    };
  }
  return {
    behavior: 'deny',
    message: decision.message,
    ...(decision.interrupt !== undefined ? { interrupt: decision.interrupt } : {}),
    ...baseId,
  };
}

function buildPermissionRequest(
  callId: string,
  toolName: string,
  input: unknown,
  blockedPath: unknown,
  raw: unknown
): PermissionRequest {
  const target = extractPermissionTarget(toolName, input, blockedPath);
  return {
    callId,
    tool: toolName,
    ...target,
    raw,
  };
}

/**
 * S5 挂起审批协调器：approvalCallbacksAreLiveOnly=true，子进程退出时立即作废所有挂起审批。
 */
class LiveApprovalCoordinator {
  private readonly pending = new Map<string, PendingApprovalEntry>();
  private dead = false;
  private deadReason = '子进程已退出';

  get isDead(): boolean {
    return this.dead;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  markProcessDead(reason: string): Array<{ callId: string; toolName: string }> {
    if (this.dead) return [];
    this.dead = true;
    this.deadReason = reason;
    const cancelled: Array<{ callId: string; toolName: string }> = [];
    for (const entry of this.pending.values()) {
      cancelled.push({ callId: entry.callId, toolName: entry.toolName });
      entry.cancel(reason);
    }
    this.pending.clear();
    return cancelled;
  }

  awaitDecision(
    callId: string,
    toolName: string,
    hookPromise: Promise<PermissionDecision>,
    externalSignal?: AbortSignal
  ): Promise<{ kind: 'decided'; decision: PermissionDecision } | { kind: 'cancelled'; reason: string }> {
    if (this.dead) {
      return Promise.resolve({ kind: 'cancelled', reason: this.deadReason });
    }
    if (externalSignal?.aborted) {
      return Promise.resolve({ kind: 'cancelled', reason: '审批请求已被上游取消' });
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (
        result: { kind: 'decided'; decision: PermissionDecision } | { kind: 'cancelled'; reason: string }
      ) => {
        if (settled) return;
        settled = true;
        this.pending.delete(callId);
        externalSignal?.removeEventListener('abort', onExternalAbort);
        resolve(result);
      };

      const onExternalAbort = () => finish({ kind: 'cancelled', reason: '审批请求已被上游取消' });
      externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

      this.pending.set(callId, {
        callId,
        toolName,
        cancel: (reason) => finish({ kind: 'cancelled', reason }),
      });

      hookPromise.then(
        (decision) => {
          if (this.dead) {
            finish({ kind: 'cancelled', reason: this.deadReason });
            return;
          }
          finish({ kind: 'decided', decision });
        },
        (err) => {
          if (this.dead) {
            finish({ kind: 'cancelled', reason: this.deadReason });
            return;
          }
          finish({
            kind: 'decided',
            decision: {
              behavior: 'deny',
              message: `审批回调失败（fail-closed）：${err instanceof Error ? err.message : String(err)}`,
              interrupt: true,
            },
          });
        }
      );
    });
  }
}

export class ClaudeCodeSession implements AgentSession {
  readonly stderrLines: string[] = [];

  protected eventsConsumed = false;
  protected readonly eventQueue = new AsyncPushQueue<AgentEvent>();
  protected readonly promptQueue = new AsyncPushQueue<ClaudeUserInputMessage>();
  protected readonly approvals = new LiveApprovalCoordinator();

  private _pid: number | null;
  private _guardPid: number | null;
  private _jobInfo: ProcguardJobInfo | null;
  private stopPromise: Promise<{ leaked: number[] }> | null = null;

  constructor(
    protected readonly decoder: AgentSdkProtocolDecoder,
    initialPid: number | null,
    initialGuardPid: number | null,
    initialJobInfo: ProcguardJobInfo | null,
    private readonly initialSessionRef: string | null,
    private readonly onSteerPush: (msg: ClaudeUserInputMessage) => Promise<void>,
    private readonly onInterruptCall: () => Promise<void>,
    private readonly onStopCall: (reason: StopReason, graceMs: number) => Promise<{ leaked: number[] }>
  ) {
    this._pid = initialPid;
    this._guardPid = initialGuardPid;
    this._jobInfo = initialJobInfo;
  }

  get pid(): number | null {
    return this._pid;
  }

  get guardPid(): number | null {
    return this._guardPid;
  }

  get jobInfo(): ProcguardJobInfo | null {
    return this._jobInfo;
  }

  get sessionRef(): string | null {
    return this.decoder.getState().sessionId ?? this.initialSessionRef;
  }

  get decoderState(): ClaudeDecoderState {
    return this.decoder.getState();
  }

  get pendingApprovalCount(): number {
    return this.approvals.pendingCount;
  }

  protected updateRuntimeProcess(pid: number | null, guardPid: number | null, jobInfo: ProcguardJobInfo | null): void {
    this._pid = pid;
    this._guardPid = guardPid;
    this._jobInfo = jobInfo;
  }

  events(): AsyncIterable<AgentEvent> {
    if (this.eventsConsumed) {
      throw new AgentAdapterError('AGENT_UNSUPPORTED', 'AgentSession.events() 只能消费一次');
    }
    this.eventsConsumed = true;
    return this.eventQueue;
  }

  async steer(text: string): Promise<void> {
    if (!isNonEmptyString(text)) {
      throw new AgentAdapterError('AGENT_UNSUPPORTED', 'steer 文本不能为空');
    }
    if (this.approvals.isDead || this.promptQueue.isClosed) {
      throw new AgentAdapterError('AGENT_START_FAILED', '会话已结束或输入流已关闭，无法执行 steer');
    }
    await this.onSteerPush({
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
      session_id: this.sessionRef ?? '',
    });
  }

  async interrupt(): Promise<void> {
    this.decoder.markStopRequested();
    await this.onInterruptCall();
  }

  stop(reason: StopReason, graceMs: number): Promise<{ leaked: number[] }> {
    if (!this.stopPromise) {
      this.decoder.markStopRequested();
      this.cancelPendingApprovals(`会话终止（reason=${reason}），挂起审批作废`);
      this.stopPromise = this.onStopCall(reason, graceMs);
    }
    return this.stopPromise;
  }

  protected emitDecoderEvents(events: readonly AgentEvent[]): void {
    if (this.eventQueue.isClosed) return;
    for (const ev of events) {
      this.eventQueue.push(ev);
    }
  }

  protected cancelPendingApprovals(reason: string): void {
    const cancelled = this.approvals.markProcessDead(reason);
    for (const item of cancelled) {
      if (this.decoder.getState().turnEnded || this.eventQueue.isClosed) continue;
      const res = this.decoder.recordCanUseToolResponse({
        toolName: item.toolName,
        toolUseID: item.callId,
        decision: {
          behavior: 'deny',
          message: `${reason}（approvalCallbacksAreLiveOnly=true）`,
          interrupt: true,
        },
      });
      this.emitDecoderEvents(res.events);
    }
  }
}

function createStdioSession(params: {
  managed: ManagedAgentProcess;
  jobInfo: ProcguardJobInfo;
  decoder: AgentSdkProtocolDecoder;
  hooks: SessionHooks;
  initialPrompt: string;
  resumeSessionRef: string | null;
  killConfirmMs: number;
}): ClaudeCodeSession {
  const { managed, jobInfo, decoder, hooks, initialPrompt, resumeSessionRef, killConfirmMs } = params;
  const child = managed.child;
  let stdinClosed = false;
  let stdoutDoneResolve!: () => void;
  const stdoutDone = new Promise<void>((resolve) => {
    stdoutDoneResolve = resolve;
  });

  const writeStdinLine = (payload: unknown): boolean => {
    if (stdinClosed || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
      return false;
    }
    child.stdin.write(`${JSON.stringify(payload)}\n`);
    return true;
  };

  let closePromptFn: () => void = () => {};
  const endStdin = (): void => {
    if (stdinClosed) return;
    stdinClosed = true;
    closePromptFn();
    if (child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
      child.stdin.end();
    }
  };

  const controlCancelSignals = new Map<string, AbortController>();
  let postResultKillTimer: NodeJS.Timeout | null = null;

  const session = new (class extends ClaudeCodeSession {
    constructor() {
      super(
        decoder,
        managed.pid,
        managed.guardPid,
        jobInfo,
        resumeSessionRef,
        async (msg) => {
          this.promptQueue.push(msg);
        },
        async () => {
          writeStdinLine({
            type: 'control_request',
            request_id: `int_${crypto.randomUUID().slice(0, 8)}`,
            request: { subtype: 'interrupt' },
          });
        },
        async (_reason, graceMs) => {
          try {
            const stopRes = await managed.stop({
              interrupt: () => {
                writeStdinLine({
                  type: 'control_request',
                  request_id: `int_${crypto.randomUUID().slice(0, 8)}`,
                  request: { subtype: 'interrupt' },
                });
                endStdin();
              },
              graceMs,
              confirmMs: killConfirmMs,
            });
            return { leaked: stopRes.leftoverPids };
          } catch (err) {
            if (err instanceof AgentProcessTreeLeakError) {
              return { leaked: err.leftoverPids };
            }
            throw err;
          }
        }
      );
      this.start();
    }

    private start(): void {
      closePromptFn = () => this.promptQueue.close();
      decoder.recordSpawnPid(managed.pid);
      attachStderrDrain(child.stderr, this.stderrLines);

      // 握手 initialize（不阻塞首条 user 消息，兼容极简桩脚本与真实 claude.exe）
      writeStdinLine({
        type: 'control_request',
        request_id: `init_${crypto.randomUUID().slice(0, 8)}`,
        request: { subtype: 'initialize' },
      });

      this.promptQueue.push({
        type: 'user',
        message: { role: 'user', content: initialPrompt },
        parent_tool_use_id: null,
        session_id: resumeSessionRef ?? '',
      });

      void (async () => {
        try {
          for await (const msg of this.promptQueue) {
            if (!writeStdinLine(msg)) break;
          }
        } catch {
          // 忽略关闭期间写入错误
        }
      })();

      if (child.stdout) {
        const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
        rl.on('line', (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          let parsed: unknown;
          try {
            parsed = JSON.parse(trimmed);
          } catch {
            const res = decoder.pushLine(line);
            this.emitDecoderEvents(res.events);
            return;
          }

          if (isPlainObject(parsed) && parsed.type === 'control_response') {
            return;
          }

          if (isPlainObject(parsed) && parsed.type === 'control_cancel_request') {
            if (isNonEmptyString(parsed.request_id)) {
              controlCancelSignals.get(parsed.request_id)?.abort();
              controlCancelSignals.delete(parsed.request_id);
            }
            return;
          }

          if (
            isPlainObject(parsed) &&
            parsed.type === 'control_request' &&
            isPlainObject(parsed.request) &&
            parsed.request.subtype === 'can_use_tool'
          ) {
            void this.handleCanUseTool(parsed);
            return;
          }

          const res = decoder.push(parsed);
          this.emitDecoderEvents(res.events);

          if (isPlainObject(parsed) && parsed.type === 'result') {
            endStdin();
            if (!postResultKillTimer) {
              postResultKillTimer = setTimeout(() => {
                void managed.forceKill();
              }, DEFAULT_STDIN_END_WAIT_MS);
            }
          }
        });
        rl.once('close', () => stdoutDoneResolve());
      } else {
        stdoutDoneResolve();
      }

      void (async () => {
        const exitInfo = await managed.exited;
        if (postResultKillTimer) {
          clearTimeout(postResultKillTimer);
          postResultKillTimer = null;
        }
        this.cancelPendingApprovals(`子进程已退出（code=${exitInfo.code ?? 'null'}）`);
        for (const ctrl of controlCancelSignals.values()) {
          ctrl.abort();
        }
        controlCancelSignals.clear();
        endStdin();
        await Promise.race([stdoutDone, sleep(1_500)]);
        if (!this.eventQueue.isClosed) {
          const tail = decoder.finish(exitInfo.code);
          this.emitDecoderEvents(tail.events);
          this.eventQueue.close();
        }
      })();
    }

    private async handleCanUseTool(envelope: Record<string, unknown>): Promise<void> {
      const requestId = isNonEmptyString(envelope.request_id)
        ? envelope.request_id
        : `req_${crypto.randomUUID().slice(0, 8)}`;
      const reqBody = isPlainObject(envelope.request) ? envelope.request : {};
      const toolName = isNonEmptyString(reqBody.tool_name) ? reqBody.tool_name : 'unknown_tool';
      const input = reqBody.input;
      const toolUseID = reqBody.tool_use_id;
      const blockedPath = reqBody.blocked_path;

      const reqEvents = decoder.recordCanUseToolRequest({
        toolName,
        input,
        toolUseID,
        blockedPath,
        raw: envelope,
      });
      this.emitDecoderEvents(reqEvents.events);

      const callId =
        reqEvents.events[0] && isNonEmptyString(reqEvents.events[0].payload.callId)
          ? reqEvents.events[0].payload.callId
          : requestId;

      const abortController = new AbortController();
      controlCancelSignals.set(requestId, abortController);

      const permReq = buildPermissionRequest(callId, toolName, input, blockedPath, {
        requestId,
        signal: abortController.signal,
        envelope,
      });

      let hookPromise: Promise<PermissionDecision>;
      try {
        hookPromise = Promise.resolve(hooks.onPermissionRequest(permReq));
      } catch (err) {
        hookPromise = Promise.reject(err);
      }

      const outcome = await this.approvals.awaitDecision(
        callId,
        toolName,
        hookPromise,
        abortController.signal
      );
      controlCancelSignals.delete(requestId);

      if (outcome.kind === 'cancelled') {
        return;
      }

      const resEvents = decoder.recordCanUseToolResponse({
        toolName,
        toolUseID: callId,
        decision: outcome.decision,
      });
      this.emitDecoderEvents(resEvents.events);

      writeStdinLine({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: requestId,
          response: toPermissionDecisionPayload(outcome.decision, input, toolUseID ?? callId),
        },
      });
    }
  })();

  return session;
}

function createSdkSession(params: {
  sdkQueryFn: ClaudeSdkQueryFn;
  nativeExecutable: string;
  procguardPath: string;
  dataDir: string;
  platform: NodeJS.Platform;
  spawnFn: SpawnLike;
  childEnv: NodeJS.ProcessEnv;
  decoder: AgentSdkProtocolDecoder;
  opts: AgentStartOptions & { hooks: SessionHooks };
  killConfirmMs: number;
  identityApi: ProcessIdentityApi;
  isPidAliveFn: (pid: number) => boolean;
  terminateProcessFn: (pid: number) => void;
}): ClaudeCodeSession {
  const {
    sdkQueryFn,
    nativeExecutable,
    procguardPath,
    dataDir,
    platform,
    spawnFn,
    childEnv,
    decoder,
    opts,
    killConfirmMs,
    identityApi,
    isPidAliveFn,
    terminateProcessFn,
  } = params;

  const cwd = isNonEmptyString(opts.task.workdir) ? opts.task.workdir : process.cwd();
  const abortController = new AbortController();
  let guardChild: ChildProcess | null = null;
  let currentRootPid: number | null = null;
  let currentGuardPid: number | null = null;
  let currentRootIdentity: ProcessIdentity | null = null;
  let currentGuardIdentity: ProcessIdentity | null = null;
  let childExited = false;
  let exitedResolve!: (code: number | null) => void;
  const exitedPromise = new Promise<number | null>((resolve) => {
    exitedResolve = resolve;
  });
  let jobInfoPromise: Promise<ProcguardJobInfo> | null = null;
  let queryHandle: ClaudeSdkQueryHandle;

  const session = new (class extends ClaudeCodeSession {
    constructor() {
      super(
        decoder,
        null,
        null,
        null,
        opts.resumeSessionRef ?? null,
        async (msg) => {
          this.promptQueue.push(msg);
        },
        async () => {
          this.promptQueue.close();
          if (queryHandle) {
            await queryHandle.interrupt();
          }
        },
        async (_reason, graceMs) => {
          try {
            await queryHandle.interrupt();
          } catch {
            // 中断失败仍继续等待或强杀
          }
          this.promptQueue.close();

          const exitedGracefully = await Promise.race([
            exitedPromise.then(() => true),
            sleep(graceMs).then(() => false),
          ]);
          if (exitedGracefully) {
            return { leaked: [] };
          }

          const watchedPids =
            platform === 'win32'
              ? [
                  ...new Set(
                    [
                      currentRootPid,
                      currentGuardPid,
                      ...(currentRootPid ? collectProcessTreePids(currentRootPid) : []),
                    ].filter((pid): pid is number => pid !== null)
                  ),
                ]
              : [currentRootPid].filter((pid): pid is number => pid !== null);
          const watchedIdentities =
            platform === 'win32'
              ? [
                  ...(currentGuardIdentity ? [currentGuardIdentity] : []),
                  ...(currentRootIdentity ? [currentRootIdentity] : []),
                  ...identityApi.capture(
                    watchedPids.filter(
                      (pid) => pid !== currentRootPid && pid !== currentGuardPid
                    )
                  ),
                ]
              : [];
          if (
            platform === 'win32' &&
            !childExited &&
            currentGuardIdentity === null &&
            currentRootIdentity === null
          ) {
            return { leaked: watchedPids };
          }

          if (platform === 'win32') {
            if (identityApi.isAlive(currentGuardIdentity)) {
              terminateProcessFn(currentGuardIdentity!.pid);
            } else if (identityApi.isAlive(currentRootIdentity)) {
              terminateProcessFn(currentRootIdentity!.pid);
            }
          } else if (currentRootPid !== null) {
            try {
              process.kill(-currentRootPid, 'SIGKILL');
            } catch {
              // ignore
            }
          }

          const deadline = Date.now() + killConfirmMs;
          const watcher = createProcessIdentityWatcher(identityApi, { isPidAliveFn });
          while (Date.now() < deadline) {
            const leftover =
              platform === 'win32'
                ? watcher.poll(watchedPids, watchedIdentities).map((identity) => identity.pid)
                : watchedPids.filter((pid) => isPidAliveFn(pid));
            if (leftover.length === 0) {
              return { leaked: [] };
            }
            await sleep(50);
          }
          return {
            leaked:
              platform === 'win32'
                ? watcher.poll(watchedPids, watchedIdentities).map((identity) => identity.pid)
                : watchedPids.filter((pid) => isPidAliveFn(pid)),
          };
        }
      );

      this.promptQueue.push({
        type: 'user',
        message: { role: 'user', content: opts.task.prompt },
        parent_tool_use_id: null,
        session_id: opts.resumeSessionRef ?? '',
      });

      queryHandle = sdkQueryFn({
        prompt: this.promptQueue,
        options: {
          cwd,
          ...(isNonEmptyString(opts.task.model) ? { model: opts.task.model.trim() } : {}),
          permissionMode: 'default',
          settingSources: [],
          includePartialMessages: true,
          pathToClaudeCodeExecutable: nativeExecutable,
          ...(isNonEmptyString(opts.resumeSessionRef) ? { resume: opts.resumeSessionRef.trim() } : {}),
          env: childEnv,
          abortController,
          spawnClaudeCodeProcess: (spawnOpts) => {
            if (platform === 'win32' && !fs.existsSync(procguardPath)) {
              throw new ProcessTreeUnverifiedError(
                `nexus-procguard.exe 不存在，拒绝拉起 Claude（fail-closed）：${procguardPath}`
              );
            }

            const runTag = `${opts.task.taskId.replace(/[^A-Za-z0-9._-]/g, '_')}-${crypto.randomUUID().slice(0, 8)}`;
            const jobInfoPath = path.join(dataDir, 'process-jobs', `${runTag}.json`);
            let spawnCmd = nativeExecutable;
            let spawnArgs = spawnOpts.args;
            if (platform === 'win32') {
              fs.mkdirSync(path.dirname(jobInfoPath), { recursive: true });
              fs.rmSync(jobInfoPath, { force: true });
              spawnCmd = procguardPath;
              spawnArgs = [
                '--parent-pid',
                String(process.pid),
                '--job-info-file',
                jobInfoPath,
                '--',
                nativeExecutable,
                ...spawnOpts.args,
              ];
            }

            const child = spawnFn(spawnCmd, spawnArgs, {
              cwd: spawnOpts.cwd || cwd,
              env: spawnOpts.env,
              signal: spawnOpts.signal,
              shell: false,
              windowsHide: true,
              stdio: ['pipe', 'pipe', 'pipe'],
              ...(platform !== 'win32' ? { detached: true } : {}),
            });
            guardChild = child;
            currentGuardPid = platform === 'win32' ? (child.pid ?? null) : null;
            if (currentGuardPid !== null) {
              try {
                currentGuardIdentity = identityApi.capture([currentGuardPid])[0] ?? null;
              } catch (err) {
                // fail-closed：读不到 guard 身份时立即终止刚拉起的 procguard，拒绝继续。
                terminateProcessFn(currentGuardPid);
                fs.rmSync(jobInfoPath, { force: true });
                throw new ProcessTreeUnverifiedError(
                  `无法读取进程快照，拒绝拉起 Claude（fail-closed）：${(err as Error).message}`,
                  { cause: err }
                );
              }
            }
            attachStderrDrain(child.stderr, this.stderrLines);

            child.once('close', (code) => {
              if (platform === 'win32') {
                fs.rmSync(jobInfoPath, { force: true });
              }
              this.cancelPendingApprovals(`子进程已退出（code=${code ?? 'null'}）`);
              this.promptQueue.close();
              childExited = true;
              exitedResolve(code);
            });

            if (platform === 'win32') {
              jobInfoPromise = awaitJobInfoFile(child, jobInfoPath).then((info) => {
                fs.rmSync(jobInfoPath, { force: true });
                currentRootPid = info.rootPid;
                currentRootIdentity = identityApi.capture([info.rootPid])[0] ?? null;
                decoder.recordSpawnPid(info.rootPid);
                this.updateRuntimeProcess(info.rootPid, currentGuardPid, info);
                return info;
              });
              jobInfoPromise.catch(() => {
                if (identityApi.isAlive(currentGuardIdentity)) {
                  terminateProcessFn(currentGuardIdentity!.pid);
                }
                fs.rmSync(jobInfoPath, { force: true });
              });
            } else if (child.pid !== undefined) {
              currentRootPid = child.pid;
              decoder.recordSpawnPid(child.pid);
              this.updateRuntimeProcess(child.pid, null, null);
            }

            return child;
          },
          canUseTool: async (toolName, input, canOpts) => {
            const reqEvents = decoder.recordCanUseToolRequest({
              toolName,
              input,
              toolUseID: canOpts.toolUseID,
              blockedPath: canOpts.blockedPath,
              raw: { toolName, input, ...canOpts },
            });
            this.emitDecoderEvents(reqEvents.events);

            const callId =
              reqEvents.events[0] && isNonEmptyString(reqEvents.events[0].payload.callId)
                ? reqEvents.events[0].payload.callId
                : canOpts.toolUseID;

            const permReq = buildPermissionRequest(callId, toolName, input, canOpts.blockedPath, {
              toolName,
              input,
              ...canOpts,
            });
            const hookPromise = Promise.resolve(opts.hooks.onPermissionRequest(permReq));
            const outcome = await this.approvals.awaitDecision(
              callId,
              toolName,
              hookPromise,
              canOpts.signal
            );

            if (outcome.kind === 'cancelled') {
              return {
                behavior: 'deny',
                message: `${outcome.reason}（approvalCallbacksAreLiveOnly=true）`,
                interrupt: true,
                toolUseID: canOpts.toolUseID,
              };
            }

            const resEvents = decoder.recordCanUseToolResponse({
              toolName,
              toolUseID: callId,
              decision: outcome.decision,
            });
            this.emitDecoderEvents(resEvents.events);

            if (outcome.decision.behavior === 'allow') {
              return {
                behavior: 'allow',
                updatedInput: input,
                toolUseID: canOpts.toolUseID,
              };
            }
            return {
              behavior: 'deny',
              message: outcome.decision.message,
              ...(outcome.decision.interrupt !== undefined ? { interrupt: outcome.decision.interrupt } : {}),
              toolUseID: canOpts.toolUseID,
            };
          },
        },
      });

      this.pumpSdkStream();
    }

    private pumpSdkStream(): void {
      void (async () => {
        try {
          for await (const msg of queryHandle) {
            if (jobInfoPromise) {
              await jobInfoPromise;
              jobInfoPromise = null;
            }
            const res = decoder.push(msg);
            this.emitDecoderEvents(res.events);
            if (isPlainObject(msg) && msg.type === 'result') {
              this.promptQueue.close();
            }
          }
          if (jobInfoPromise) {
            await jobInfoPromise;
          }
          const exitCode = guardChild ? await Promise.race([exitedPromise, sleep(DEFAULT_STDIN_END_WAIT_MS).then(() => null)]) : null;
          const tail = decoder.finish(exitCode);
          this.emitDecoderEvents(tail.events);
        } catch (err) {
          const errRes = decoder.pushError(err);
          this.emitDecoderEvents(errRes.events);
        } finally {
          this.promptQueue.close();
          this.eventQueue.close();
        }
      })();
    }
  })();

  return session;
}

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly id = 'claude-code' as const;
  readonly displayName = 'Claude Code';
  readonly capabilities: AgentCapabilities;

  private readonly registry: AdapterRegistry;
  private readonly dataDir: string;
  private readonly procguardPath: string;
  private readonly processManager: ProcessManager;
  private readonly platform: NodeJS.Platform;
  private readonly spawnFn: SpawnLike;
  private readonly fetchFn: typeof fetch;
  private readonly sdkQueryFn?: ClaudeSdkQueryFn;
  private readonly executablePath?: string;
  private readonly detectFn?: (opts?: { timeoutMs?: number; env?: NodeJS.ProcessEnv }) => Promise<AgentDetectResult>;
  private readonly killConfirmMs: number;
  private readonly gatewayCheckTimeoutMs: number;
  private readonly clock?: () => string;
  private readonly envInjector?: AgentEnvInjector;
  private readonly authMode: AgentAuthMode;
  private readonly identityApi: ProcessIdentityApi;
  private readonly isPidAliveFn: (pid: number) => boolean;
  private readonly terminateProcessFn: (pid: number) => void;

  constructor(options: ClaudeCodeAdapterOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.authMode = options.authMode ?? 'gateway';
    this.dataDir = options.dataDir ?? resolveDataDir(process.env, this.platform);
    this.procguardPath = options.procguardPath ?? DEFAULT_PROCGUARD_PATH;
    this.spawnFn = options.spawnFn ?? (nodeSpawn as SpawnLike);
    this.fetchFn = options.fetchFn ?? fetch;
    this.sdkQueryFn = options.sdkQueryFn;
    this.executablePath = options.executablePath;
    this.detectFn = options.detectFn;
    this.killConfirmMs = options.killConfirmMs ?? DEFAULT_KILL_CONFIRM_MS;
    this.gatewayCheckTimeoutMs = options.gatewayCheckTimeoutMs ?? DEFAULT_GATEWAY_CHECK_TIMEOUT_MS;
    this.clock = options.clock;
    this.envInjector = options.envInjector;
    this.identityApi = createProcessIdentityApi(options);
    this.isPidAliveFn = options.isPidAliveFn ?? isPidAlive;
    this.terminateProcessFn = options.terminateProcessFn ?? terminateProcess;

    this.registry =
      options.registry ??
      new AdapterRegistry({
        capabilitiesPath: options.capabilitiesPath ?? DEFAULT_CAPABILITIES_PATH,
      });

    this.capabilities =
      this.registry.getCapabilities('claude-code') ?? { ...DEFAULT_CLAUDE_CAPABILITIES };

    this.processManager =
      options.processManager ??
      new ProcessManager({
        dataDir: this.dataDir,
        procguardPath: this.procguardPath,
        platform: this.platform,
        spawnFn: this.spawnFn,
        isPidAliveFn: this.isPidAliveFn,
        listProcessSnapshotsFn: options.listProcessSnapshotsFn,
        terminateProcessFn: this.terminateProcessFn,
      });
  }

  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const statusMap = this.registry.getCapabilityStatus('claude-code');
    if (statusMap) return statusMap;
    return {
      headless: { status: 'verified' },
      customGateway: { status: 'verified' },
      structuredEvents: { status: 'verified' },
      approvalControl: { status: 'verified' },
      loginDetection: { status: 'verified' },
      worktreeCompatible: { status: 'verified' },
      processTreeKill: { status: 'verified' },
      steer: { status: 'verified' },
      usage: { status: 'verified' },
      resume: { status: 'verified' },
    };
  }

  async detect(opts?: { timeoutMs?: number }): Promise<AgentDetectResult> {
    const env =
      this.authMode === 'cli'
        ? (() => {
            const out = { ...process.env };
            clearClaudeGatewayEnv(out);
            return out;
          })()
        : undefined;
    if (this.detectFn) {
      return this.detectFn({ ...opts, env });
    }
    const entry = await detectAgent('claude-code', {
      timeoutMs: opts?.timeoutMs,
      platform: this.platform,
      registry: this.registry,
      ...(env ? { env } : {}),
    });
    return {
      installed: entry.installed,
      ...(entry.executablePath ? { executablePath: entry.executablePath } : {}),
      ...(entry.version ? { version: entry.version } : {}),
      loginState: entry.loginState,
      ...(entry.detail ? { detail: entry.detail } : {}),
    };
  }

  async createSession(opts: AgentStartOptions & { hooks: SessionHooks }): Promise<AgentSession> {
    if (isNonEmptyString(opts.task.workdir) && !fs.existsSync(opts.task.workdir)) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        `工作目录不存在：${opts.task.workdir}`
      );
    }

    const cliMode = this.authMode === 'cli';
    // S2：cli 模式使用本地登录态，不读取网关；网关模式的注入失败必须 fail closed
    const injection = cliMode
      ? undefined
      : this.envInjector?.forRun({
          adapterId: 'claude-code',
          baseEnv: process.env,
          callerEnv: opts.env ?? {},
          model: opts.task.model,
          taskId: opts.task.taskId,
          platform: this.platform,
        });
    if (injection && injection.kind !== 'claude-code') {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        `Claude envInjector 返回了不匹配的注入类型：${injection.kind}`
      );
    }
    const explicitEnv: Record<string, string> =
      injection?.kind === 'claude-code'
        ? { ...injection.env }
        : prepareClaudeExplicitEnv(opts.env ?? {});
    if (cliMode) clearClaudeGatewayEnv(explicitEnv);
    const gatewayBaseUrl = cliMode
      ? undefined
      : readEnvCaseInsensitive(explicitEnv, 'ANTHROPIC_BASE_URL');

    // S3：启动前零消耗校验 GET /v1/models
    if (!cliMode && isNonEmptyString(gatewayBaseUrl)) {
      await verifyGatewayModels(
        this.fetchFn,
        gatewayBaseUrl,
        opts.task.model,
        this.gatewayCheckTimeoutMs
      );
    }

    const childEnv = buildAgentEnv(explicitEnv, process.env, this.platform);
    if (cliMode) {
      const probe = this.detectFn
        ? await this.detectFn({ env: childEnv })
        : await detectAgent('claude-code', { platform: this.platform, env: childEnv });
      if (!probe.installed) {
        throw new AgentAdapterError(
          'AGENT_NOT_INSTALLED',
          `Claude Code 未安装或不可用${probe.detail ? `：${probe.detail}` : ''}`
        );
      }
      if (probe.loginState !== 'detected') {
        throw new AgentAdapterError(
          'AGENT_START_FAILED',
          `Claude Code 未登录（当前登录态：${probe.loginState}）。请先执行：claude auth login`
        );
      }
    }

    // 校验 extra args 并解析原生 claude.exe（不走 .cmd shim，禁止 shell:true）
    const cliArgs = buildClaudeCliArgs(opts);
    let nativeExecutable: string;
    try {
      nativeExecutable = resolveNativeExecutable(this.executablePath ?? 'claude', this.platform);
    } catch (err) {
      if (err instanceof ExecutableResolutionError) {
        throw new AgentAdapterError('AGENT_NOT_INSTALLED', err.message);
      }
      throw new AgentAdapterError('AGENT_START_FAILED', (err as Error).message);
    }

    const decoder = createAgentSdkDecoder({
      ...(this.clock ? { clock: this.clock } : {}),
      ...(isNonEmptyString(opts.task.model) ? { defaultModel: opts.task.model.trim() } : {}),
    });

    // 若调用方注入了 Agent SDK query() 且未强制 stream-json，走 SDK 路径（经 procguard spawnClaudeCodeProcess）
    const useSdk = Boolean(this.sdkQueryFn) && opts.protocolPreference !== 'stream-json';
    if (useSdk && this.sdkQueryFn) {
      return createSdkSession({
        sdkQueryFn: this.sdkQueryFn,
        nativeExecutable,
        procguardPath: this.procguardPath,
        dataDir: this.dataDir,
        platform: this.platform,
        spawnFn: this.spawnFn,
        childEnv,
        decoder,
        opts,
        killConfirmMs: this.killConfirmMs,
        identityApi: this.identityApi,
        isPidAliveFn: this.isPidAliveFn,
        terminateProcessFn: this.terminateProcessFn,
      });
    }

    // 默认原生 CLI 控制路径（零外部依赖）：经 ProcessManager -> nexus-procguard.exe 拉起 claude.exe
    const cwd = isNonEmptyString(opts.task.workdir) ? opts.task.workdir : process.cwd();
    const runId = `${opts.task.taskId}_${crypto.randomUUID().slice(0, 8)}`;
    let managed: ManagedAgentProcess;
    try {
      managed = await this.processManager.spawnAgent({
        runId,
        command: nativeExecutable,
        args: cliArgs,
        cwd,
        env: explicitEnv,
      });
    } catch (err) {
      if (err instanceof ProcessTreeUnverifiedError || err instanceof ExecutableResolutionError) {
        throw new AgentAdapterError('AGENT_START_FAILED', err.message);
      }
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        `拉起 Claude Code 子进程失败：${(err as Error).message}`
      );
    }

    const jobInfo: ProcguardJobInfo = {
      rootPid: managed.pid,
      parentPid: process.pid,
      hasKillOnJobClose: true,
      hasBreakawayOk: false,
      hasSilentBreakawayOk: false,
      rootInJob: this.platform === 'win32',
    };

    return createStdioSession({
      managed,
      jobInfo,
      decoder,
      hooks: opts.hooks,
      initialPrompt: opts.task.prompt,
      resumeSessionRef: opts.resumeSessionRef ?? null,
      killConfirmMs: this.killConfirmMs,
    });
  }
}

export function createClaudeCodeAdapter(options?: ClaudeCodeAdapterOptions): ClaudeCodeAdapter {
  return new ClaudeCodeAdapter(options);
}
