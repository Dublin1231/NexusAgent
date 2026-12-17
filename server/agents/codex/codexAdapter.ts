import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  evaluatePolicy,
  isPathInsideRoot,
  normalizePlatform,
  type PolicyDecision,
} from '../../orchestrator/policyEngine';
import { buildAgentEnv } from '../../process/envWhitelist';
import {
  AgentProcessTreeLeakError,
  ExecutableResolutionError,
  ProcessTreeUnverifiedError,
} from '../../process/errors';
import { safeRunId } from '../../process/pidFile';
import {
  createProcessIdentityApi,
  createProcessIdentityWatcher,
  type ProcessIdentityApi,
} from '../../process/processIdentity';
import { resolveNativeExecutable } from '../../process/resolveExecutable';
import type { AgentAuthMode } from '../../config';
import {
  collectProcessTreePids,
  isPidAlive,
  terminateProcess,
  type ProcessIdentity,
  type ProcessSnapshot,
} from '../../process/windowsProcess';
import { detectAgent } from '../detect';
import {
  AdapterRegistry,
  CAPABILITY_GATE_ERROR_CODE,
  DEFAULT_CAPABILITIES_PATH,
  type CapabilityStatusMap,
} from '../registry';
import {
  AgentAdapterError,
  type AgentAdapter,
  type AgentCapabilities,
  type AgentDetectResult,
  type AgentEnvInjector,
  type AgentEvent,
  type AgentStartOptions,
  type AgentSession,
  type CapabilityVerificationEntry,
  type PermissionDecision,
  type PermissionRequest,
  type SessionHooks,
  type StopReason,
} from '../types';
import {
  createCodexProtocolDecoder,
  type AppServerProtocolDecoder,
} from './codexProtocol';
import { isNonEmptyString, isPlainObject } from './codexProtocolTypes';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROCGUARD_PATH = path.resolve(MODULE_DIR, '../../../tools/procguard/bin/nexus-procguard.exe');
const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:3425';
const DEFAULT_MODEL_PROVIDER = 'magpie';
const DEFAULT_GATEWAY_ENV_KEY = 'MAGPIE_API_KEY';
const DEFAULT_GATEWAY_API_KEY = 'magpie';
const DEFAULT_SETUP_GRACE_MS = 15_000;
const DEFAULT_JOB_INFO_TIMEOUT_MS = 10_000;
const DEFAULT_RPC_TIMEOUT_MS = 30_000;
const DEFAULT_CONFIRM_KILL_MS = 15_000;
const CLI_SHARED_CODEX_HOME_SEGMENT = 'cli-shared';

export type CodexSpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcess;

export interface CodexCommandWhitelistOptions {
  /** 允许的绝对/相对目录或文件路径列表；未传时默认仅允许 task.workdir 内 */
  allowedPaths?: readonly string[];
  /** 允许的命令精确前缀或正则白名单；未传时走 PolicyEngine + S1 策略 */
  allowedCommands?: readonly (string | RegExp)[];
  /** 仅允许纯读写文件命令（S1 门禁模式） */
  fileWriteOnly?: boolean;
}

export interface CodexStartOptions extends AgentStartOptions {
  /**
   * S1 过渡期仅用于「单纯写文件」受限探针（关闭一般命令执行，仅允许 worktree 内文件写/fileChange）。
   */
  allowManagedFileWriteOnly?: boolean;
  /** commandExecution 白名单附加限制 */
  commandWhitelist?: CodexCommandWhitelistOptions;
  /** 覆盖网关 URL（如 http://127.0.0.1:3425） */
  gatewayBaseUrl?: string;
  /** 覆盖托管 CODEX_HOME（仍须通过 S2 非 %TEMP% 且位于 %LOCALAPPDATA% 校验） */
  codexHome?: string;
  /** 可选额外写入配置前校验：任何包含 %USERPROFILE% 或其祖先的 deny 路径一律拒绝 */
  denyPaths?: readonly string[];
  /** 可选自定义 sandbox 字符串校验（禁止 elevated） */
  windowsSandboxMode?: string;
}

export interface CodexCliAdapterOptions {
  capabilitiesPath?: string;
  rawCapabilities?: Record<string, unknown>;
  codexHome?: string;
  authMode?: AgentAuthMode;
  gatewayBaseUrl?: string;
  modelProvider?: string;
  gatewayEnvKey?: string;
  gatewayApiKey?: string;
  defaultModel?: string;
  procguardPath?: string;
  codexCommand?: string;
  setupGraceMs?: number;
  setupReadyFile?: string;
  runtimeDir?: string;
  baseEnv?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  fetchFn?: typeof fetch;
  spawnFn?: CodexSpawnFn;
  resolveExecutableFn?: (command: string, platform: NodeJS.Platform) => string;
  terminateProcessFn?: (pid: number) => void;
  isPidAliveFn?: (pid: number) => boolean;
  listProcessSnapshotsFn?: () => ProcessSnapshot[];
  collectProcessTreePidsFn?: (rootPid: number) => number[];
  clock?: () => string;
  rpcTimeoutMs?: number;
  jobInfoTimeoutMs?: number;
  confirmKillMs?: number;
  skipModelCheck?: boolean;
  envInjector?: AgentEnvInjector;
  detectFn?: (opts?: { timeoutMs?: number; env?: NodeJS.ProcessEnv }) => Promise<AgentDetectResult>;
}

export interface CodexProcguardJobInfo {
  rootPid: number;
  parentPid?: number;
  limitFlags?: string;
  limitFlagsInt?: number;
  hasKillOnJobClose: boolean;
  hasBreakawayOk: boolean;
  hasSilentBreakawayOk: boolean;
  rootInJob: boolean;
}

export class CodexCapabilityGateError extends AgentAdapterError {
  readonly gateCode = CAPABILITY_GATE_ERROR_CODE;

  constructor(
    message: string,
    public readonly missingCapabilities: Array<keyof AgentCapabilities>
  ) {
    super('AGENT_UNSUPPORTED', message);
    this.name = 'CodexCapabilityGateError';
  }
}

interface PendingRpcWaiter {
  method: string;
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActivePendingApproval {
  requestId: number | string;
  callId: string;
  method: string;
  abortReject: (err: Error) => void;
  settled: boolean;
}

class AsyncEventQueue<T> {
  private readonly buffer: T[] = [];
  private readonly waiters: Array<{
    resolve: (res: IteratorResult<T>) => void;
    reject: (err: Error) => void;
  }> = [];
  private closed = false;
  private failure: Error | null = null;

  push(item: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve({ value: item, done: false });
      return;
    }
    this.buffer.push(item);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()!.resolve({ value: undefined as unknown as T, done: true });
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

  async next(): Promise<IteratorResult<T>> {
    if (this.buffer.length > 0) {
      return { value: this.buffer.shift()!, done: false };
    }
    if (this.failure) {
      const err = this.failure;
      this.failure = null;
      throw err;
    }
    if (this.closed) {
      return { value: undefined as unknown as T, done: true };
    }
    return new Promise<IteratorResult<T>>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizePathForCompare(p: string, platform: NodeJS.Platform): string {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const resolved = pathImpl.resolve(p);
  if (platform === 'win32') {
    const clean = resolved.replace(/\//g, '\\');
    return /^[a-zA-Z]:\\$/.test(clean) ? clean.toLowerCase() : clean.replace(/\\+$/, '').toLowerCase();
  }
  return resolved.length > 1 ? resolved.replace(/\/+$/, '') : resolved;
}

function isSameOrSubPath(target: string, parent: string, platform: NodeJS.Platform): boolean {
  const normTarget = normalizePathForCompare(target, platform);
  const normParent = normalizePathForCompare(parent, platform);
  if (normTarget === normParent) return true;
  const sep = platform === 'win32' ? '\\' : '/';
  const prefix = normParent.endsWith(sep) ? normParent : normParent + sep;
  return normTarget.startsWith(prefix);
}

/**
 * 归一化网关根地址（去掉末尾 `/` 与末尾 `/v1`，避免拼出 `/v1/v1/models`）。
 */
export function normalizeGatewayRootUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (/\/v1$/i.test(trimmed)) {
    return trimmed.slice(0, -3);
  }
  return trimmed;
}

/**
 * S2：解析并强制校验托管 CODEX_HOME。
 * - Windows 必须位于 `%LOCALAPPDATA%` 下（默认 `%LOCALAPPDATA%\NexusAgent\codex-home\<taskSegment>`）；
 * - 严禁位于 `%TEMP%`、`%TMP%`、`os.tmpdir()` 或任何 `\Temp\` 临时目录；
 * - 严禁指向用户全局 `~/.codex`。
 */
export function resolveManagedCodexHome(options: {
  explicitCodexHome?: string;
  taskId?: string;
  baseEnv?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
}): string {
  const platform = options.platform ?? process.platform;
  const env = options.baseEnv ?? process.env;
  const homeDir = options.homeDir ?? env.USERPROFILE ?? env.HOME ?? os.homedir();
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;

  const localAppData =
    platform === 'win32'
      ? env.LOCALAPPDATA || env.LocalAppData || pathImpl.join(homeDir, 'AppData', 'Local')
      : env.XDG_DATA_HOME || pathImpl.join(homeDir, '.local', 'share');

  const segment = safeRunId(options.taskId || 'default');
  const candidate = options.explicitCodexHome?.trim()
    ? pathImpl.resolve(options.explicitCodexHome.trim())
    : pathImpl.join(localAppData, 'NexusAgent', 'codex-home', segment);

  const tempCandidates = [
    env.TEMP,
    env.TMP,
    env.TMPDIR,
    ...(!options.baseEnv || options.baseEnv === process.env ? [os.tmpdir()] : []),
  ]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => pathImpl.resolve(v.trim()));

  for (const tempDir of tempCandidates) {
    if (isSameOrSubPath(candidate, tempDir, platform)) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        `托管 CODEX_HOME 禁止位于临时目录（${tempDir}）：${candidate}`
      );
    }
  }

  const normalizedLower = candidate.replace(/\//g, '\\').toLowerCase();
  if (
    /(?:^|\\)(?:temp|tmp)(?:\\|$)/i.test(normalizedLower) ||
    /%temp%|%tmp%/i.test(options.explicitCodexHome ?? '')
  ) {
    throw new AgentAdapterError(
      'AGENT_START_FAILED',
      `托管 CODEX_HOME 路径命中临时目录关键字（禁止 %TEMP%）：${candidate}`
    );
  }

  const globalCodexDir = pathImpl.join(homeDir, '.codex');
  if (isSameOrSubPath(candidate, globalCodexDir, platform)) {
    throw new AgentAdapterError(
      'AGENT_START_FAILED',
      `托管 CODEX_HOME 禁止指向或位于用户全局 ${globalCodexDir}：${candidate}`
    );
  }

  if (platform === 'win32') {
    if (!localAppData) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        '缺少 LOCALAPPDATA 环境变量，无法构建托管 CODEX_HOME（fail closed）'
      );
    }
    if (!isSameOrSubPath(candidate, localAppData, platform)) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        `Windows 下托管 CODEX_HOME 必须位于 %LOCALAPPDATA%（${localAppData}）下：${candidate}`
      );
    }
  }

  return candidate;
}

/**
 * cli 模式的固定共享托管目录：默认 <LOCALAPPDATA>\NexusAgent\codex-home\cli-shared。
 * 显式 NEXUS_CODEX_HOME 仍走 resolveManagedCodexHome 的全量校验。
 */
export function resolveCliCodexHome(options: {
  explicitCodexHome?: string;
  baseEnv?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
}): string {
  return resolveManagedCodexHome({
    explicitCodexHome: options.explicitCodexHome,
    taskId: CLI_SHARED_CODEX_HOME_SEGMENT,
    baseEnv: options.baseEnv,
    platform: options.platform,
    homeDir: options.homeDir,
  });
}

/**
 * S2 / AGENTS.md 2026-11-26：禁止配置 elevated 与对 %USERPROFILE% 及其祖先配置 deny 路径。
 */
export function assertNoForbiddenCodexConfig(options: {
  windowsSandboxMode?: string;
  denyPaths?: readonly string[];
  baseEnv?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
}): void {
  const platform = options.platform ?? process.platform;
  const env = options.baseEnv ?? process.env;
  const homeDir = options.homeDir ?? env.USERPROFILE ?? env.HOME ?? os.homedir();

  if (options.windowsSandboxMode !== undefined && options.windowsSandboxMode !== 'unelevated') {
    throw new AgentAdapterError(
      'AGENT_UNSUPPORTED',
      `Codex Windows 沙箱仅允许 unelevated（elevated 不排期）：收到 ${options.windowsSandboxMode}`
    );
  }

  const denyPaths = options.denyPaths ?? [];
  if (denyPaths.length === 0) return;

  const userProfile = env.USERPROFILE || homeDir;
  const normProfile = normalizePathForCompare(userProfile, platform);

  for (const rawDeny of denyPaths) {
    const trimmed = rawDeny.trim();
    if (!trimmed) continue;
    if (
      /^~(?:[\\/])?$/i.test(trimmed) ||
      /%userprofile%/i.test(trimmed) ||
      /^\$env:userprofile$/i.test(trimmed) ||
      /^:root$/i.test(trimmed)
    ) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        `禁止对 %USERPROFILE% 及其祖先配置 deny 路径：${rawDeny}`
      );
    }
    const normDeny = normalizePathForCompare(trimmed, platform);
    // 如果 normProfile === normDeny 或 normProfile 位于 normDeny 之下（即 deny 是 userProfile 的祖先）
    if (isSameOrSubPath(normProfile, normDeny, platform)) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        `禁止对 %USERPROFILE%（${userProfile}）或其祖先配置 deny 路径：${rawDeny}`
      );
    }
  }
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * 生成托管 CODEX_HOME/config.toml：
 * 显式 [windows] sandbox = "unelevated" 与 [sandbox_workspace_write] exclude_tmpdir_env_var = true，
 * 不含任何 deny 路径或 elevated 配置。
 */
export function buildManagedCodexConfigToml(params: {
  model: string;
  gatewayBaseUrl: string;
  modelProvider?: string;
  envKey?: string;
}): string {
  const provider = params.modelProvider ?? DEFAULT_MODEL_PROVIDER;
  const envKey = params.envKey ?? DEFAULT_GATEWAY_ENV_KEY;
  const gatewayRoot = normalizeGatewayRootUrl(params.gatewayBaseUrl);
  const baseUrl = `${gatewayRoot}/v1`;

  return [
    `model = "${escapeTomlString(params.model)}"`,
    `model_provider = "${escapeTomlString(provider)}"`,
    '',
    '[windows]',
    'sandbox = "unelevated"',
    '',
    '[sandbox_workspace_write]',
    'exclude_tmpdir_env_var = true',
    '',
    `[model_providers.${provider}]`,
    `name = "${escapeTomlString(provider === 'magpie' ? 'Magpie' : provider)}"`,
    `base_url = "${escapeTomlString(baseUrl)}"`,
    `env_key = "${escapeTomlString(envKey)}"`,
    'wire_api = "responses"',
    'requires_openai_auth = false',
    'supports_websockets = false',
    '',
  ].join('\n');
}

/** cli 模式固定配置：只用 CLI 自身登录态，不写 provider / base_url / env_key / model。 */
export function buildCliCodexConfigToml(): string {
  return [
    '[windows]',
    'sandbox = "unelevated"',
    '',
    '[sandbox_workspace_write]',
    'exclude_tmpdir_env_var = true',
    '',
  ].join('\n');
}

/** 内容不同才写；同目录临时文件 + rename，不触碰同目录其他文件。 */
function writeCliCodexConfigToml(codexHome: string, content: string): void {
  const target = path.join(codexHome, 'config.toml');
  try {
    if (fs.readFileSync(target, 'utf8') === content) return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const temp = path.join(codexHome, `.config.toml.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(temp, content, 'utf8');
  fs.renameSync(temp, target);
}

function stripCodexCliSecrets(env: Record<string, string | undefined>): void {
  for (const key of Object.keys(env)) {
    if (/^openai_(api_key|base_url)$/i.test(key) || /^magpie_api_key$/i.test(key)) {
      delete env[key];
    }
  }
}

export function buildCodexCliChildEnv(params: {
  codexHome: string;
  callerEnv: Record<string, string>;
  baseEnv: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}): NodeJS.ProcessEnv {
  const explicit: Record<string, string> = {
    ...params.callerEnv,
    CODEX_HOME: params.codexHome,
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };
  const cleanBase: NodeJS.ProcessEnv = { ...params.baseEnv };
  stripCodexCliSecrets(explicit);
  stripCodexCliSecrets(cleanBase);
  const childEnv = buildAgentEnv(explicit, cleanBase, params.platform);
  stripCodexCliSecrets(childEnv);
  return childEnv;
}

function describeFetchErrorCause(err: unknown): string {
  const cause = (err as { cause?: unknown }).cause;
  if (!isPlainObject(cause)) return '';
  const parts = [cause.name, cause.code, cause.message].filter(
    (part): part is string => typeof part === 'string' && part.length > 0
  );
  return parts.length > 0 ? `（cause: ${parts.join(' / ')}）` : '';
}

/**
 * S3：启动子进程前零消耗校验目标模型存在于网关 GET /v1/models。
 */
export async function verifyModelInGateway(options: {
  gatewayBaseUrl: string;
  model: string;
  apiKey?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ modelIds: string[] }> {
  const fetchFn = options.fetchFn ?? fetch;
  const gatewayRoot = normalizeGatewayRootUrl(options.gatewayBaseUrl);
  const url = `${gatewayRoot}/v1/models`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), options.timeoutMs ?? 10_000);

  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Connection: 'close',
        ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
      },
      signal: ctrl.signal,
    });
  } catch (err) {
    throw new AgentAdapterError(
      'GATEWAY_UNREACHABLE',
      `启动前零消耗校验失败：无法连接网关 ${url}（${(err as Error).message}）${describeFetchErrorCause(err)}`
    );
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    throw new AgentAdapterError(
      'GATEWAY_UNREACHABLE',
      `启动前零消耗校验失败：GET ${url} 返回 HTTP ${res.status}`
    );
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch (err) {
    throw new AgentAdapterError(
      'GATEWAY_UNREACHABLE',
      `启动前零消耗校验失败：GET ${url} 响应非合法 JSON（${(err as Error).message}）`
    );
  }

  const rawList =
    isPlainObject(body) && Array.isArray(body.data)
      ? body.data
      : isPlainObject(body) && Array.isArray(body.models)
        ? body.models
        : null;

  if (!rawList) {
    throw new AgentAdapterError(
      'GATEWAY_UNREACHABLE',
      `启动前零消耗校验失败：GET ${url} 缺少 data/models 列表`
    );
  }

  const modelIds = rawList
    .map((entry) => (isPlainObject(entry) && typeof entry.id === 'string' ? entry.id : null))
    .filter((id): id is string => id !== null);

  if (!modelIds.includes(options.model)) {
    throw new AgentAdapterError(
      'AGENT_START_FAILED',
      `目标模型 "${options.model}" 不在网关 ${url} 返回的可用模型列表中（共 ${modelIds.length} 项），fail closed 拒绝启动子进程`
    );
  }

  return { modelIds };
}

/**
 * S2 / S7：校验 thread/start 或 thread/resume 返回的 sandbox 字段，不符立即 fail closed。
 */
export function verifyThreadStartSandbox(sandbox: unknown): {
  type: 'workspaceWrite';
  excludeTmpdirEnvVar: true;
} {
  if (!isPlainObject(sandbox)) {
    throw new AgentAdapterError(
      'AGENT_START_FAILED',
      `thread/start 响应缺少 sandbox 对象（fail closed），收到：${JSON.stringify(sandbox)}`
    );
  }
  if (sandbox.type !== 'workspaceWrite') {
    throw new AgentAdapterError(
      'AGENT_START_FAILED',
      `Codex 沙箱未处于 workspaceWrite（实际：${String(sandbox.type)}），可能已降级为只读，fail closed 拒绝继续`
    );
  }
  if (sandbox.excludeTmpdirEnvVar !== true) {
    throw new AgentAdapterError(
      'AGENT_START_FAILED',
      `Codex 沙箱 excludeTmpdirEnvVar 必须为 true（实际：${String(sandbox.excludeTmpdirEnvVar)}），fail closed 拒绝继续`
    );
  }
  return {
    type: 'workspaceWrite',
    excludeTmpdirEnvVar: true,
  };
}

/**
 * VR-202 / 架构 §5.3：availableDecisions 中有 decline 时返回 decline，否则回退 cancel。
 */
export function selectCodexDenyDecision(availableDecisions: unknown): 'decline' | 'cancel' {
  if (Array.isArray(availableDecisions) && availableDecisions.includes('decline')) {
    return 'decline';
  }
  return 'cancel';
}

function extractCommandActionPaths(params: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (Array.isArray(params.commandActions)) {
    for (const act of params.commandActions) {
      if (isPlainObject(act) && isNonEmptyString(act.path)) {
        out.push(act.path);
      }
    }
  }
  if (isNonEmptyString(params.grantRoot)) {
    out.push(params.grantRoot);
  }
  return out;
}

function isInsideGitMetadata(targetPath: string, workdir: string, platform: NodeJS.Platform): boolean {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const gitDir = pathImpl.join(workdir, '.git');
  return isSameOrSubPath(targetPath, gitDir, platform);
}

/**
 * BE-314：commandExecution 按路径与命令白名单审批（不假设写入一定走 fileChange）。
 */
export interface CodexCommandWhitelistResult {
  outcome: 'allow' | 'approval' | 'deny';
  /** 是否可以把请求交给钩子（allow 与 approval 均为 true） */
  allowed: boolean;
  reason: string;
  decision?: PolicyDecision['decision'];
  ruleId?: string;
  actionKind?: PolicyDecision['actionKind'];
  autoApproved?: boolean;
}

export function evaluateCodexCommandWhitelist(params: {
  command: string;
  requestCwd?: string;
  actionPaths?: readonly string[];
  worktreeRoot: string;
  approvalMode: 'on_request' | 'full_access';
  willExecuteCommand: boolean;
  codexHome?: string;
  whitelist?: CodexCommandWhitelistOptions;
  platform?: NodeJS.Platform;
}): CodexCommandWhitelistResult {
  const platform = params.platform ?? process.platform;
  const policyPlatform = normalizePlatform(platform);
  const worktreeRoot = params.worktreeRoot.trim();
  if (!worktreeRoot) {
    return {
      outcome: 'deny',
      allowed: false,
      reason: '缺少 workdir，fail closed 拒绝 commandExecution',
    };
  }

  const effectiveCwd = params.requestCwd?.trim() || worktreeRoot;
  const allowedRoots =
    params.whitelist?.allowedPaths && params.whitelist.allowedPaths.length > 0
      ? params.whitelist.allowedPaths
      : [worktreeRoot];

  // 所有允许路径仍必须在 worktreeRoot 内（防止错误配置放宽到工作区外）
  const cwdInWorktree = isPathInsideRoot(effectiveCwd, worktreeRoot, worktreeRoot, policyPlatform);
  const cwdInAllowedRoots = allowedRoots.some((root) =>
    isPathInsideRoot(effectiveCwd, root, worktreeRoot, policyPlatform)
  );
  if (!cwdInWorktree || !cwdInAllowedRoots) {
    return {
      outcome: 'deny',
      allowed: false,
      reason: `commandExecution cwd 超出工作区允许范围：${effectiveCwd}`,
    };
  }

  for (const p of params.actionPaths ?? []) {
    const insideWorktree = isPathInsideRoot(p, worktreeRoot, effectiveCwd, policyPlatform);
    const insideAllowed = allowedRoots.some((root) =>
      isPathInsideRoot(p, root, effectiveCwd, policyPlatform)
    );
    if (!insideWorktree || !insideAllowed) {
      return {
        outcome: 'deny',
        allowed: false,
        reason: `commandExecution 路径超出工作区允许范围：${p}`,
      };
    }
    const resolved = (platform === 'win32' ? path.win32 : path.posix).resolve(effectiveCwd, p);
    if (isInsideGitMetadata(resolved, worktreeRoot, platform)) {
      return {
        outcome: 'deny',
        allowed: false,
        reason: `commandExecution 禁止写入 .git 元数据目录（提交由平台完成）：${p}`,
      };
    }
  }

  const credentialDirs = params.codexHome ? [params.codexHome] : undefined;
  const policyRes = evaluatePolicy(
    {
      type: 'commandExecution',
      command: params.command,
      cwd: effectiveCwd,
    },
    {
      approvalMode: params.approvalMode,
      worktreeRoot,
      platform,
      credentialDirs,
    }
  );

  if (policyRes.decision === 'DENY') {
    return {
      outcome: 'deny',
      allowed: false,
      reason: `PolicyEngine 拒绝（${policyRes.ruleId}）：${policyRes.reason}`,
      decision: policyRes.decision,
      ruleId: policyRes.ruleId,
      actionKind: policyRes.actionKind,
    };
  }

  const fileWriteOnly = params.whitelist?.fileWriteOnly ?? !params.willExecuteCommand;
  if (fileWriteOnly) {
    if (policyRes.decision !== 'ALLOW' || policyRes.ruleId !== 'allow.worktree_read_write') {
      return {
        outcome: 'deny',
        allowed: false,
        reason: `S1 受限模式仅允许工作区内纯文件读写命令，拒绝一般命令执行（ruleId=${policyRes.ruleId}）：${policyRes.reason}`,
      };
    }
  }

  if (params.whitelist?.allowedCommands && params.whitelist.allowedCommands.length > 0) {
    const trimmedCmd = params.command.trim();
    const matched = params.whitelist.allowedCommands.some((pattern) => {
      if (typeof pattern === 'string') {
        return trimmedCmd === pattern || trimmedCmd.startsWith(pattern + ' ');
      }
      return pattern.test(trimmedCmd);
    });
    if (!matched) {
      return {
        outcome: 'deny',
        allowed: false,
        reason: `commandExecution 未匹配显式命令白名单：${params.command}`,
      };
    }
  }

  const approval = policyRes.decision === 'APPROVAL' || policyRes.decision === 'SENSITIVE';
  return {
    outcome: approval ? 'approval' : 'allow',
    allowed: true,
    reason: policyRes.reason,
    decision: policyRes.decision,
    ruleId: policyRes.ruleId,
    actionKind: policyRes.actionKind,
    autoApproved: policyRes.autoApproved,
  };
}

function buildProcguardLaunchArgs(params: {
  parentPid: number;
  setupGraceMs: number;
  setupReadyFile?: string;
  jobInfoPath: string;
  codexExecutable: string;
  codexArgs: readonly string[];
}): string[] {
  const args: string[] = [
    '--parent-pid',
    String(params.parentPid),
    '--setup-grace-ms',
    String(params.setupGraceMs),
  ];
  if (params.setupReadyFile) {
    args.push('--setup-ready-file', params.setupReadyFile);
  }
  args.push('--job-info-file', params.jobInfoPath, '--', params.codexExecutable, ...params.codexArgs);
  return args;
}

async function awaitProcguardJobInfo(options: {
  child: ChildProcess;
  jobInfoPath: string;
  timeoutMs: number;
}): Promise<CodexProcguardJobInfo> {
  const deadline = Date.now() + options.timeoutMs;
  let spawnError: Error | undefined;
  options.child.once('error', (err) => {
    spawnError = err;
  });

  while (Date.now() < deadline) {
    if (spawnError) {
      throw new ProcessTreeUnverifiedError(
        `nexus-procguard.exe 启动失败（fail-closed）：${spawnError.message}`,
        { cause: spawnError }
      );
    }
    if (fs.existsSync(options.jobInfoPath)) {
      let info: Partial<CodexProcguardJobInfo>;
      try {
        info = JSON.parse(fs.readFileSync(options.jobInfoPath, 'utf8')) as Partial<CodexProcguardJobInfo>;
      } catch (err) {
        throw new ProcessTreeUnverifiedError(
          `nexus-procguard.exe job-info 无法解析（fail-closed）：${options.jobInfoPath}`,
          { cause: err }
        );
      }
      if (
        typeof info.rootPid !== 'number' ||
        info.rootInJob !== true ||
        info.hasKillOnJobClose !== true ||
        info.hasBreakawayOk !== false ||
        info.hasSilentBreakawayOk !== false
      ) {
        throw new ProcessTreeUnverifiedError(
          `nexus-procguard.exe Job 校验未通过（fail-closed）：${JSON.stringify(info)}`
        );
      }
      return info as CodexProcguardJobInfo;
    }
    if (options.child.exitCode !== null || options.child.signalCode !== null) {
      throw new ProcessTreeUnverifiedError(
        `nexus-procguard.exe 在验证 Job 前退出（code=${options.child.exitCode}），拒绝降级 spawn`
      );
    }
    await sleep(20);
  }

  throw new ProcessTreeUnverifiedError('等待 nexus-procguard.exe Job 校验超时（fail-closed）');
}

export class CodexAgentSession implements AgentSession {
  readonly pid: number | null;
  readonly guardPid: number | null;
  readonly rootIdentity: ProcessIdentity | null;
  readonly guardIdentity: ProcessIdentity | null;
  readonly jobInfo: CodexProcguardJobInfo | null;
  readonly codexHome: string;

  private currentThreadId: string | null = null;
  private currentTurnId: string | null = null;
  private eventsConsumed = false;
  private childExited = false;
  private exitCode: number | null = null;
  private exitSignal: NodeJS.Signals | null = null;
  private stopRequested = false;
  private nextRpcId = 1;

  private readonly pendingRpc = new Map<string, PendingRpcWaiter>();
  private readonly pendingApprovals = new Map<string, ActivePendingApproval>();
  private readonly startedItemsById = new Map<string, Record<string, unknown>>();
  private readonly eventQueue = new AsyncEventQueue<AgentEvent>();
  private readonly stderrLines: string[] = [];
  private readonly exitPromise: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  private resolveExit!: (val: { code: number | null; signal: NodeJS.Signals | null }) => void;

  constructor(private readonly ctx: {
    child: ChildProcess;
    pid: number | null;
    guardPid: number | null;
    rootIdentity: ProcessIdentity | null;
    guardIdentity: ProcessIdentity | null;
    jobInfo: CodexProcguardJobInfo | null;
    codexHome: string;
    decoder: AppServerProtocolDecoder;
    hooks: SessionHooks;
    workdir: string;
    approvalMode: 'on_request' | 'full_access';
    willExecuteCommand: boolean;
    commandWhitelist?: CodexCommandWhitelistOptions;
    platform: NodeJS.Platform;
    rpcTimeoutMs: number;
    confirmKillMs: number;
    jobInfoPath: string | null;
    setupReadyFile: string | null;
    terminateProcessFn: (pid: number) => void;
    identityApi: ProcessIdentityApi;
    isPidAliveFn: (pid: number) => boolean;
    collectProcessTreePidsFn: (rootPid: number) => number[];
  }) {
    this.pid = ctx.pid;
    this.guardPid = ctx.guardPid;
    this.rootIdentity = ctx.rootIdentity;
    this.guardIdentity = ctx.guardIdentity;
    this.jobInfo = ctx.jobInfo;
    this.codexHome = ctx.codexHome;

    this.exitPromise = new Promise((resolve) => {
      this.resolveExit = resolve;
    });

    this.attachStreams();
  }

  get sessionRef(): string | null {
    return this.currentThreadId;
  }

  get turnId(): string | null {
    return this.currentTurnId;
  }

  get pendingApprovalCount(): number {
    return this.pendingApprovals.size;
  }

  getStderrLines(): string[] {
    return [...this.stderrLines];
  }

  getDecoderState() {
    return this.ctx.decoder.getState();
  }

  private attachStreams(): void {
    const { child } = this.ctx;

    if (child.stderr) {
      const rlErr = createInterface({ input: child.stderr, crlfDelay: Infinity });
      rlErr.on('line', (line) => {
        const trimmed = line.trim();
        if (trimmed) {
          this.stderrLines.push(trimmed);
        }
      });
    }

    if (child.stdout) {
      const rlOut = createInterface({ input: child.stdout, crlfDelay: Infinity });
      rlOut.on('line', (line) => {
        this.handleStdoutLine(line);
      });
    }

    const onClose = (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.childExited) return;
      this.childExited = true;
      this.exitCode = code;
      this.exitSignal = signal;

      this.cleanupTempFiles();

      // 1. Reject any in-flight RPC requests
      for (const [idKey, waiter] of this.pendingRpc) {
        clearTimeout(waiter.timer);
        this.pendingRpc.delete(idKey);
        waiter.reject(
          new AgentAdapterError(
            'AGENT_EXIT_NONZERO',
            `Codex 子进程在等待 ${waiter.method} 响应期间退出（code=${code}, signal=${signal}）`
          )
        );
      }

      // 2. S5: approvalCallbacksAreLiveOnly=true — 子进程死掉后，任何挂起的审批回调必须作废（不能悬挂）
      this.invalidatePendingApprovals(
        `Codex 子进程已退出（code=${code}, signal=${signal}），挂起的审批已作废（approvalCallbacksAreLiveOnly）`
      );

      // 3. Emit EOF diagnostic/terminal if turn started and not ended
      const tail = this.ctx.decoder.finish(code);
      for (const ev of tail.events) {
        this.eventQueue.push(ev);
      }

      this.eventQueue.close();
      this.resolveExit({ code, signal });
    };

    if (child.exitCode !== null || child.signalCode !== null) {
      onClose(child.exitCode, child.signalCode);
    } else {
      child.once('close', onClose);
      child.once('error', (err) => {
        this.stderrLines.push(err.message);
        onClose(child.exitCode ?? 1, child.signalCode);
      });
    }
  }

  private cleanupTempFiles(): void {
    if (this.ctx.jobInfoPath) {
      try {
        fs.rmSync(this.ctx.jobInfoPath, { force: true });
      } catch {
        // ignore
      }
    }
    if (this.ctx.setupReadyFile) {
      try {
        fs.rmSync(this.ctx.setupReadyFile, { force: true });
      } catch {
        // ignore
      }
    }
  }

  private invalidatePendingApprovals(reason: string): void {
    for (const [idKey, pending] of this.pendingApprovals) {
      if (pending.settled) continue;
      pending.settled = true;
      this.pendingApprovals.delete(idKey);

      this.ctx.decoder.recordApprovalDecision(pending.requestId, 'cancel', reason);
      const resolvedRes = this.ctx.decoder.pushRecord({
        method: 'serverRequest/resolved',
        params: { requestId: pending.requestId },
      });
      for (const ev of resolvedRes.events) {
        this.eventQueue.push(ev);
      }

      pending.abortReject(new AgentAdapterError('AGENT_EXIT_NONZERO', reason));
    }
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const res = this.ctx.decoder.pushLine(line);
      for (const ev of res.events) {
        this.eventQueue.push(ev);
      }
      return;
    }

    if (isPlainObject(parsed)) {
      // 跟踪 item/started，供 fileChange 审批提取 paths
      if (parsed.method === 'item/started' && isPlainObject(parsed.params) && isPlainObject(parsed.params.item)) {
        const item = parsed.params.item;
        if (isNonEmptyString(item.id)) {
          this.startedItemsById.set(item.id, item);
        }
      }
      if (parsed.method === 'turn/started' && isPlainObject(parsed.params)) {
        if (isNonEmptyString(parsed.params.threadId)) {
          this.currentThreadId = parsed.params.threadId;
        }
        if (isPlainObject(parsed.params.turn) && isNonEmptyString(parsed.params.turn.id)) {
          this.currentTurnId = parsed.params.turn.id;
        }
      }
    }

    const wasTurnEnded = this.ctx.decoder.getState().turnEnded;
    const decoded = this.ctx.decoder.pushRecord(parsed);
    for (const ev of decoded.events) {
      this.eventQueue.push(ev);
    }
    if (!wasTurnEnded && this.ctx.decoder.getState().turnEnded) {
      this.endStdinGracefully();
    }

    if (!isPlainObject(parsed)) return;

    // 1. Response to client->server RPC request
    if (parsed.id !== undefined && parsed.id !== null && !('method' in parsed)) {
      const idKey = String(parsed.id);
      const waiter = this.pendingRpc.get(idKey);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.pendingRpc.delete(idKey);
        if ('error' in parsed && parsed.error !== undefined && parsed.error !== null) {
          waiter.reject(
            new AgentAdapterError(
              'AGENT_START_FAILED',
              `Codex RPC ${waiter.method} 错误：${JSON.stringify(parsed.error)}`
            )
          );
        } else {
          waiter.resolve(parsed.result);
        }
      }
      return;
    }

    // 2. Server->client request (e.g. approval request)
    if (parsed.id !== undefined && parsed.id !== null && isNonEmptyString(parsed.method)) {
      void this.handleServerRequest(parsed.id as number | string, parsed.method, parsed.params);
    }
  }

  private endStdinGracefully(): void {
    try {
      if (this.ctx.child.stdin && !this.ctx.child.stdin.destroyed && this.ctx.child.stdin.writable) {
        this.ctx.child.stdin.end();
      }
    } catch {
      // ignore
    }
  }

  private writeJsonLine(obj: Record<string, unknown>): void {
    if (this.childExited || !this.ctx.child.stdin || this.ctx.child.stdin.destroyed || !this.ctx.child.stdin.writable) {
      throw new AgentAdapterError('AGENT_EXIT_NONZERO', 'Codex stdin 不可写，子进程已关闭');
    }
    this.ctx.decoder.pushRecord({ dir: 'client->server', message: obj });
    this.ctx.child.stdin.write(JSON.stringify(obj) + '\n');
  }

  sendNotification(method: string, params?: Record<string, unknown>): void {
    this.writeJsonLine(params !== undefined ? { method, params } : { method });
  }

  async sendRequest<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.childExited) {
      throw new AgentAdapterError('AGENT_EXIT_NONZERO', `Codex 子进程已退出，无法调用 ${method}`);
    }
    const id = this.nextRpcId++;
    const idKey = String(id);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(idKey);
        reject(
          new AgentAdapterError(
            'AGENT_TIMEOUT',
            `Codex RPC ${method} 超时（>${this.ctx.rpcTimeoutMs}ms）`
          )
        );
      }, this.ctx.rpcTimeoutMs);
      timer.unref?.();

      this.pendingRpc.set(idKey, {
        method,
        resolve: (result) => resolve(result as T),
        reject,
        timer,
      });

      try {
        this.writeJsonLine({ id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pendingRpc.delete(idKey);
        reject(err);
      }
    });
  }

  private async handleServerRequest(
    requestId: number | string,
    method: string,
    rawParams: unknown
  ): Promise<void> {
    const params = isPlainObject(rawParams) ? rawParams : {};
    const idKey = String(requestId);

    if (
      method !== 'item/commandExecution/requestApproval' &&
      method !== 'item/fileChange/requestApproval' &&
      method !== 'execCommandApproval' &&
      method !== 'applyPatchApproval'
    ) {
      if (!this.childExited) {
        try {
          this.writeJsonLine({
            id: requestId,
            error: { code: -32601, message: `Unsupported server request: ${method}` },
          });
        } catch {
          // ignore if child died concurrently
        }
      }
      return;
    }

    const itemId = isNonEmptyString(params.itemId) ? params.itemId : undefined;
    const callId = itemId ?? `codex-req-${idKey}`;

    if (method === 'item/commandExecution/requestApproval' || method === 'execCommandApproval') {
      const command = typeof params.command === 'string' ? params.command : '';
      const requestCwd = isNonEmptyString(params.cwd) ? params.cwd : undefined;
      const actionPaths = extractCommandActionPaths(params);

      const whitelistCheck = evaluateCodexCommandWhitelist({
        command,
        requestCwd,
        actionPaths,
        worktreeRoot: this.ctx.workdir,
        approvalMode: this.ctx.approvalMode,
        willExecuteCommand: this.ctx.willExecuteCommand,
        codexHome: this.codexHome,
        whitelist: this.ctx.commandWhitelist,
        platform: this.ctx.platform,
      });

      if (whitelistCheck.outcome === 'deny') {
        this.sendApprovalReply(
          requestId,
          params.availableDecisions,
          { behavior: 'deny', message: whitelistCheck.reason, interrupt: false },
          method
        );
        return;
      }

      const req: PermissionRequest = {
        callId,
        tool: 'commandExecution',
        command,
        ...(actionPaths.length > 0 ? { paths: actionPaths } : {}),
        ...(whitelistCheck.decision && whitelistCheck.ruleId
          ? {
              policy: {
                decision: whitelistCheck.decision,
                ruleId: whitelistCheck.ruleId,
                reason: whitelistCheck.reason,
                actionKind: whitelistCheck.actionKind,
                autoApproved: whitelistCheck.autoApproved,
              },
            }
          : {}),
        raw: { requestId, method, ...params },
      };
      await this.dispatchLiveApprovalHook(requestId, method, params.availableDecisions, req);
      return;
    }

    // fileChange / applyPatchApproval
    const cachedItem = itemId ? this.startedItemsById.get(itemId) : undefined;
    const paths: string[] = [];
    if (cachedItem && Array.isArray(cachedItem.changes)) {
      for (const ch of cachedItem.changes) {
        if (isPlainObject(ch) && isNonEmptyString(ch.path)) {
          paths.push(ch.path);
        }
      }
    }
    if (isNonEmptyString(params.grantRoot) && !paths.includes(params.grantRoot)) {
      paths.push(params.grantRoot);
    }

    for (const p of paths) {
      if (!isPathInsideRoot(p, this.ctx.workdir, this.ctx.workdir, normalizePlatform(this.ctx.platform))) {
        this.sendApprovalReply(
          requestId,
          params.availableDecisions,
          { behavior: 'deny', message: `fileChange 路径超出 worktree 范围：${p}`, interrupt: false },
          method
        );
        return;
      }
      const resolved = (this.ctx.platform === 'win32' ? path.win32 : path.posix).resolve(this.ctx.workdir, p);
      if (isInsideGitMetadata(resolved, this.ctx.workdir, this.ctx.platform)) {
        this.sendApprovalReply(
          requestId,
          params.availableDecisions,
          { behavior: 'deny', message: `fileChange 禁止修改 .git 目录：${p}`, interrupt: false },
          method
        );
        return;
      }
    }

    const req: PermissionRequest = {
      callId,
      tool: 'fileChange',
      ...(paths.length > 0 ? { paths } : {}),
      raw: { requestId, method, ...params, changes: cachedItem?.changes },
    };
    await this.dispatchLiveApprovalHook(requestId, method, params.availableDecisions, req);
  }

  private async dispatchLiveApprovalHook(
    requestId: number | string,
    method: string,
    availableDecisions: unknown,
    req: PermissionRequest
  ): Promise<void> {
    if (this.childExited || this.stopRequested) {
      return;
    }

    const idKey = String(requestId);
    let abortReject!: (err: Error) => void;
    const liveOnlyAbortPromise = new Promise<PermissionDecision>((_resolve, reject) => {
      abortReject = reject;
    });

    const entry: ActivePendingApproval = {
      requestId,
      callId: req.callId,
      method,
      abortReject,
      settled: false,
    };
    this.pendingApprovals.set(idKey, entry);

    const hookPromise = Promise.resolve().then(() => this.ctx.hooks.onPermissionRequest(req));
    // 防止子进程先退出导致 hookPromise 后续 reject 时出现 UnhandledPromiseRejection
    hookPromise.catch(() => {});

    let decision: PermissionDecision;
    try {
      decision = await Promise.race([hookPromise, liveOnlyAbortPromise]);
    } catch {
      // 子进程死亡或会话停止时，invalidatePendingApprovals 已发过 permission.resolved(deny)
      this.pendingApprovals.delete(idKey);
      return;
    }

    if (entry.settled || this.childExited || this.stopRequested) {
      this.pendingApprovals.delete(idKey);
      return;
    }
    entry.settled = true;
    this.pendingApprovals.delete(idKey);

    this.sendApprovalReply(requestId, availableDecisions, decision, method);
  }

  private sendApprovalReply(
    requestId: number | string,
    availableDecisions: unknown,
    decision: PermissionDecision,
    method: string
  ): void {
    if (this.childExited) return;

    let codexDecision: string;
    if (decision.behavior === 'allow') {
      codexDecision =
        method === 'execCommandApproval' || method === 'applyPatchApproval' ? 'approved' : 'accept';
    } else {
      codexDecision =
        method === 'execCommandApproval' || method === 'applyPatchApproval'
          ? 'denied'
          : selectCodexDenyDecision(availableDecisions);
    }

    const message = decision.behavior === 'deny' ? decision.message : undefined;
    this.ctx.decoder.recordApprovalDecision(requestId, codexDecision, message);

    try {
      this.writeJsonLine({
        id: requestId,
        result: { decision: codexDecision },
      });
    } catch {
      return;
    }

    if (decision.behavior === 'deny' && decision.interrupt) {
      void this.interrupt().catch(() => {});
    }
  }

  async initializeSession(params: {
    workdir: string;
    model?: string;
    prompt: string;
    resumeSessionRef?: string;
    setupReadyFile?: string | null;
  }): Promise<void> {
    await this.sendRequest('initialize', {
      clientInfo: { name: 'nexus-agent', title: 'NexusAgent', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    this.sendNotification('initialized');

    const threadMethod = params.resumeSessionRef ? 'thread/resume' : 'thread/start';
    const modelParam = params.model ? { model: params.model } : {};
    const threadParams = params.resumeSessionRef
      ? {
          threadId: params.resumeSessionRef,
          cwd: params.workdir,
          ...modelParam,
          approvalPolicy: 'untrusted',
          sandbox: 'workspace-write',
        }
      : {
          cwd: params.workdir,
          ...modelParam,
          approvalPolicy: 'untrusted',
          sandbox: 'workspace-write',
        };

    const threadResult = await this.sendRequest<Record<string, unknown>>(threadMethod, threadParams);
    const threadObj = isPlainObject(threadResult?.thread) ? threadResult.thread : null;
    const threadId = threadObj && isNonEmptyString(threadObj.id) ? threadObj.id : null;
    if (!threadId) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        `Codex ${threadMethod} 未返回合法 thread.id`
      );
    }
    if (params.resumeSessionRef && threadId !== params.resumeSessionRef) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        `Codex thread/resume 返回的 thread.id 与请求 session_ref 不一致：请求 ${params.resumeSessionRef}，返回 ${threadId}`
      );
    }
    this.currentThreadId = threadId;

    // S2/S7：thread/start 返回后立即校验 sandbox.type === "workspaceWrite" 且 excludeTmpdirEnvVar === true
    verifyThreadStartSandbox(threadResult?.sandbox ?? this.ctx.decoder.getState().sandbox);

    // 沙箱初始化完成后写 --setup-ready-file 标记（若配置）
    if (params.setupReadyFile) {
      fs.mkdirSync(path.dirname(params.setupReadyFile), { recursive: true });
      fs.writeFileSync(params.setupReadyFile, `${new Date().toISOString()}\n`, 'utf8');
    }

    const turnResult = await this.sendRequest<Record<string, unknown>>('turn/start', {
      threadId,
      input: [{ type: 'text', text: params.prompt }],
    });
    const turnObj = isPlainObject(turnResult?.turn) ? turnResult.turn : null;
    if (turnObj && isNonEmptyString(turnObj.id)) {
      this.currentTurnId = turnObj.id;
    }
  }

  async *events(): AsyncIterable<AgentEvent> {
    if (this.eventsConsumed) {
      throw new AgentAdapterError('AGENT_START_FAILED', 'AgentSession 事件流只能消费一次');
    }
    this.eventsConsumed = true;

    while (true) {
      const next = await this.eventQueue.next();
      if (next.done) return;
      yield next.value;
    }
  }

  /**
   * 调用协议层 turn/steer。
   * 注意：capabilities.json 中 codex-cli.steer 当前为 unverified，调用方应按未验证能力处理。
   */
  async steer(text: string): Promise<void> {
    if (this.childExited || this.stopRequested) {
      throw new AgentAdapterError('AGENT_EXIT_NONZERO', 'Codex 会话已结束，无法 steer');
    }
    const threadId = this.currentThreadId ?? this.ctx.decoder.getState().threadId;
    const expectedTurnId = this.currentTurnId ?? this.ctx.decoder.getState().turnId;
    if (!threadId || !expectedTurnId) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        'Codex 尚无活跃 turn（缺少 threadId 或 expectedTurnId），无法发送 turn/steer'
      );
    }
    await this.sendRequest('turn/steer', {
      threadId,
      expectedTurnId,
      input: [{ type: 'text', text }],
    });
  }

  async interrupt(): Promise<void> {
    if (this.childExited) return;
    const threadId = this.currentThreadId ?? this.ctx.decoder.getState().threadId;
    const turnId = this.currentTurnId ?? this.ctx.decoder.getState().turnId;
    if (!threadId || !turnId) return;

    await this.sendRequest('turn/interrupt', {
      threadId,
      turnId,
    });
  }

  async stop(_reason: StopReason, graceMs: number): Promise<{ leaked: number[] }> {
    this.stopRequested = true;
    this.invalidatePendingApprovals('会话已主动停止，挂起审批作废（approvalCallbacksAreLiveOnly）');

    if (!this.childExited) {
      try {
        await this.interrupt();
      } catch {
        // 协议层中断无效时继续关闭 stdin 并走 procguard 强杀兜底
      }
      try {
        if (this.ctx.child.stdin && !this.ctx.child.stdin.destroyed) {
          this.ctx.child.stdin.end();
        }
      } catch {
        // ignore
      }

      const exitedWithinGrace = await this.waitForExit(graceMs);
      if (exitedWithinGrace) {
        return { leaked: [] };
      }

      const watchedPids = this.collectWatchedPids();
      const watchedIdentities =
        this.ctx.platform === 'win32' ? this.collectWatchedIdentities(watchedPids) : [];
      if (
        this.ctx.platform === 'win32' &&
        !this.childExited &&
        this.guardIdentity === null &&
        this.rootIdentity === null
      ) {
        throw new AgentProcessTreeLeakError(
          [this.guardPid, this.pid].filter((pid): pid is number => pid !== null)
        );
      }
      this.forceKillViaProcguard();

      const watcher = createProcessIdentityWatcher(this.ctx.identityApi, {
        isPidAliveFn: this.ctx.isPidAliveFn,
      });
      const deadline = Date.now() + this.ctx.confirmKillMs;
      while (Date.now() < deadline) {
        const leftover =
          this.ctx.platform === 'win32'
            ? watcher.poll(watchedPids, watchedIdentities).map((identity) => identity.pid)
            : watchedPids.filter((pid) => this.ctx.isPidAliveFn(pid));
        if (leftover.length === 0 && (this.childExited || this.ctx.platform === 'win32')) {
          return { leaked: [] };
        }
        await sleep(50);
      }

      const leftover =
        this.ctx.platform === 'win32'
          ? watcher.poll(watchedPids, watchedIdentities).map((identity) => identity.pid)
          : watchedPids.filter((pid) => this.ctx.isPidAliveFn(pid));
      if (leftover.length > 0) {
        return { leaked: leftover };
      }
      if (
        !this.childExited &&
        this.pid !== null &&
        this.ctx.identityApi.isAlive(this.rootIdentity)
      ) {
        return { leaked: [this.pid] };
      }
    }

    return { leaked: [] };
  }

  async forceCleanupOnCreateError(): Promise<void> {
    this.stopRequested = true;
    this.invalidatePendingApprovals('createSession 校验失败，终止子进程');
    try {
      if (this.ctx.child.stdin && !this.ctx.child.stdin.destroyed) {
        this.ctx.child.stdin.end();
      }
    } catch {
      // ignore
    }
    if (!this.childExited) {
      this.forceKillViaProcguard();
      await this.waitForExit(2_000);
    }
    this.cleanupTempFiles();
  }

  private collectWatchedPids(): number[] {
    if (this.ctx.platform === 'win32') {
      const pids = new Set<number>();
      if (this.pid !== null) {
        pids.add(this.pid);
        try {
          for (const desc of this.ctx.collectProcessTreePidsFn(this.pid)) {
            pids.add(desc);
          }
        } catch {
          // ignore CIM errors
        }
      }
      if (this.guardPid !== null) {
        pids.add(this.guardPid);
      }
      return [...pids];
    }
    return this.pid !== null ? [this.pid] : [];
  }

  private collectWatchedIdentities(watchedPids: readonly number[]): ProcessIdentity[] {
    const descendants = watchedPids.filter(
      (pid) => pid !== this.pid && pid !== this.guardPid
    );
    return [
      ...(this.guardIdentity ? [this.guardIdentity] : []),
      ...(this.rootIdentity ? [this.rootIdentity] : []),
      ...this.ctx.identityApi.capture(descendants),
    ];
  }

  private forceKillViaProcguard(): void {
    if (this.ctx.platform === 'win32') {
      if (this.ctx.identityApi.isAlive(this.guardIdentity)) {
        this.ctx.terminateProcessFn(this.guardPid!);
      } else if (this.ctx.identityApi.isAlive(this.rootIdentity)) {
        this.ctx.terminateProcessFn(this.rootIdentity!.pid);
      }
      return;
    }
    if (this.pid !== null) {
      try {
        process.kill(-this.pid, 'SIGKILL');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') {
          this.ctx.terminateProcessFn(this.pid);
        }
      }
    }
  }

  private async waitForExit(timeoutMs: number): Promise<boolean> {
    if (this.childExited) return true;
    if (timeoutMs <= 0) return this.childExited;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
    });
    const ok = await Promise.race([this.exitPromise.then(() => true), timeout]);
    if (timer) clearTimeout(timer);
    return ok;
  }
}

export class CodexCliAdapter implements AgentAdapter {
  readonly id = 'codex-cli' as const;
  readonly displayName = 'Codex CLI';
  readonly capabilities: AgentCapabilities;

  private readonly statusMap: CapabilityStatusMap;
  private readonly registry: AdapterRegistry;
  private readonly authMode: AgentAuthMode;
  private readonly cliCodexHome: string | null;
  private readonly identityApi: ProcessIdentityApi;

  constructor(private readonly opts: CodexCliAdapterOptions = {}) {
    const platform = opts.platform ?? process.platform;
    const baseEnv = opts.baseEnv ?? process.env;
    this.authMode = opts.authMode ?? 'gateway';
    const explicitHome = opts.codexHome?.trim();
    if (explicitHome) {
      resolveManagedCodexHome({
        explicitCodexHome: explicitHome,
        baseEnv,
        platform,
      });
    }
    this.cliCodexHome =
      this.authMode === 'cli'
        ? resolveCliCodexHome({
            explicitCodexHome: explicitHome,
            baseEnv,
            platform,
          })
        : null;
    this.identityApi = createProcessIdentityApi(opts);
    this.registry = new AdapterRegistry({
      capabilitiesPath: opts.capabilitiesPath ?? DEFAULT_CAPABILITIES_PATH,
      rawCapabilities: opts.rawCapabilities,
    });
    const profile = this.registry.getProfile(this.id);
    if (!profile) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        `capabilities.json 缺少 ${this.id} 能力声明`
      );
    }
    this.capabilities = { ...profile.capabilities };
    this.statusMap = structuredClone(profile.capabilityStatus);
  }

  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const out = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.statusMap) as Array<keyof AgentCapabilities>) {
      out[key] = { ...this.statusMap[key] };
    }
    return out;
  }

  private detectEnv(): NodeJS.ProcessEnv | undefined {
    if (this.cliCodexHome) {
      return { ...(this.opts.baseEnv ?? process.env), CODEX_HOME: this.cliCodexHome };
    }
    const explicitHome = this.opts.codexHome?.trim();
    if (explicitHome) {
      return { ...(this.opts.baseEnv ?? process.env), CODEX_HOME: explicitHome };
    }
    return this.opts.baseEnv;
  }

  async detect(opts?: { timeoutMs?: number }): Promise<AgentDetectResult> {
    const env = this.detectEnv();
    const res = this.opts.detectFn
      ? await this.opts.detectFn({ timeoutMs: opts?.timeoutMs, env })
      : await detectAgent(this.id, {
          timeoutMs: opts?.timeoutMs,
          platform: this.opts.platform,
          env,
        });
    return {
      installed: res.installed,
      ...(res.executablePath ? { executablePath: res.executablePath } : {}),
      ...(res.version ? { version: res.version } : {}),
      loginState: res.loginState,
      ...(res.detail ? { detail: res.detail } : {}),
    };
  }

  private loadLiveCapabilities(): CapabilityStatusMap {
    const liveRegistry = new AdapterRegistry({
      capabilitiesPath: this.opts.capabilitiesPath ?? DEFAULT_CAPABILITIES_PATH,
      rawCapabilities: this.opts.rawCapabilities,
    });
    const live = liveRegistry.getCapabilityStatus(this.id);
    if (!live) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        `capabilities.json 缺少 ${this.id} 能力声明`
      );
    }
    return live;
  }

  async createSession(
    opts: CodexStartOptions & { hooks: SessionHooks }
  ): Promise<CodexAgentSession> {
    const platform = this.opts.platform ?? process.platform;
    const baseEnv = this.opts.baseEnv ?? process.env;
    const capStatus = this.loadLiveCapabilities();

    // 1. S1 运行时能力门禁二次确认（不止提示词层面，代码层面直接 fail closed）
    // 门禁只认 Dispatcher 持久化后传入的同一个值，不再由 permission 自行推导
    const requiresCommandExecution = opts.task.willExecuteCommand === true;

    if (requiresCommandExecution && capStatus.processTreeKill.status !== 'verified') {
      throw new CodexCapabilityGateError(
        `S1 能力门禁拦截（42230）：Codex processTreeKill=${capStatus.processTreeKill.status}，拒绝创建需要执行命令的任务会话`,
        ['processTreeKill']
      );
    }

    if (opts.task.permission === '可写' || opts.task.permission === '需审批') {
      if (opts.allowManagedFileWriteOnly && opts.task.willExecuteCommand === false) {
        if (capStatus.approvalControl.status !== 'verified') {
          throw new CodexCapabilityGateError(
            `能力门禁拦截（42230）：Codex approvalControl=${capStatus.approvalControl.status}，拒绝创建受限文件写入会话`,
            ['approvalControl']
          );
        }
      } else {
        const missing: Array<keyof AgentCapabilities> = [];
        for (const key of ['approvalControl', 'processTreeKill', 'worktreeCompatible'] as const) {
          if (capStatus[key].status !== 'verified') {
            missing.push(key);
          }
        }
        if (missing.length > 0) {
          throw new CodexCapabilityGateError(
            `能力门禁拦截（42230）：Codex 尚不满足可写/需审批任务门禁（未验证：${missing.join(', ')}）`,
            missing
          );
        }
      }
    }

    if (!opts.task.workdir || !opts.task.workdir.trim()) {
      throw new AgentAdapterError('AGENT_START_FAILED', 'Codex createSession 必须提供有效的 task.workdir');
    }

    // 2. S2：校验配置与托管 CODEX_HOME（严禁 %TEMP%、严禁 elevated、严禁 %USERPROFILE% 及其祖先 deny 路径）
    assertNoForbiddenCodexConfig({
      windowsSandboxMode: opts.windowsSandboxMode,
      denyPaths: opts.denyPaths,
      baseEnv,
      platform,
    });

    const cliMode = this.authMode === 'cli';
    let codexHome: string | null = cliMode
      ? this.cliCodexHome
      : this.opts.envInjector
        ? null
        : resolveManagedCodexHome({
            explicitCodexHome: opts.codexHome ?? opts.env.CODEX_HOME ?? this.opts.codexHome,
            taskId: opts.task.taskId,
            baseEnv,
            platform,
          });

    const model = (opts.task.model ?? this.opts.defaultModel ?? '').trim();
    if (!cliMode && !model) {
      throw new AgentAdapterError(
        'AGENT_START_FAILED',
        'Codex createSession 必须指定 task.model 或 adapter defaultModel（用于 /v1/models 启动前校验）'
      );
    }

    const gatewayBaseUrl =
      opts.gatewayBaseUrl ??
      opts.env.NEXUS_GATEWAY_URL ??
      this.opts.gatewayBaseUrl ??
      baseEnv.NEXUS_GATEWAY_URL ??
      DEFAULT_GATEWAY_URL;
    const modelProvider = this.opts.modelProvider ?? DEFAULT_MODEL_PROVIDER;
    const gatewayEnvKey = this.opts.gatewayEnvKey ?? DEFAULT_GATEWAY_ENV_KEY;
    const gatewayApiKey = this.opts.gatewayApiKey ?? DEFAULT_GATEWAY_API_KEY;
    // cli 模式使用本地登录态，不读取网关；网关模式的注入失败必须 fail closed
    const injection = cliMode
      ? undefined
      : this.opts.envInjector?.forRun({
          adapterId: 'codex-cli',
          baseEnv,
          callerEnv: opts.env,
          model: model || undefined,
          taskId: opts.task.taskId,
          platform,
        });
    if (injection) {
      if (injection.kind !== 'codex-cli') {
        throw new AgentAdapterError(
          'AGENT_START_FAILED',
          `Codex envInjector 返回了不匹配的注入类型：${injection.kind}`
        );
      }
      if (!cliMode) codexHome = injection.codexHome;
    }
    if (!codexHome) {
      throw new AgentAdapterError('AGENT_START_FAILED', 'Codex 缺少托管 CODEX_HOME');
    }

    if (cliMode) {
      const loginEnv = { ...baseEnv, CODEX_HOME: codexHome };
      const probe = this.opts.detectFn
        ? await this.opts.detectFn({ env: loginEnv })
        : await detectAgent(this.id, { platform, env: loginEnv });
      if (!probe.installed) {
        throw new AgentAdapterError(
          'AGENT_NOT_INSTALLED',
          `Codex CLI 未安装或不可用${probe.detail ? `：${probe.detail}` : ''}`
        );
      }
      if (probe.loginState !== 'detected') {
        throw new AgentAdapterError(
          'AGENT_START_FAILED',
          `Codex CLI 未登录（当前登录态：${probe.loginState}）。请先执行：$env:CODEX_HOME='${codexHome}'; codex login`
        );
      }
    }

    // 3. S3：启动子进程前零消耗校验 GET /v1/models
    if (!cliMode && !this.opts.skipModelCheck) {
      await verifyModelInGateway({
        gatewayBaseUrl,
        model,
        apiKey: gatewayApiKey,
        fetchFn: this.opts.fetchFn,
      });
    }

    // 4. 写入托管 CODEX_HOME/config.toml
    fs.mkdirSync(codexHome, { recursive: true });
    if (cliMode) {
      writeCliCodexConfigToml(codexHome, buildCliCodexConfigToml());
    } else {
      const configToml =
        injection?.kind === 'codex-cli'
          ? injection.codexConfigToml
          : buildManagedCodexConfigToml({
              model,
              gatewayBaseUrl,
              modelProvider,
              envKey: gatewayEnvKey,
            });
      fs.writeFileSync(path.join(codexHome, 'config.toml'), configToml, 'utf8');
    }

    // 5. 构建子进程隔离 env（清 OPENAI_API_KEY / OPENAI_BASE_URL，设 NO_PROXY/no_proxy 与假 key）
    let childEnv: NodeJS.ProcessEnv;
    if (cliMode) {
      childEnv = buildCodexCliChildEnv({
        codexHome,
        callerEnv: opts.env,
        baseEnv,
        platform,
      });
    } else if (injection?.kind === 'codex-cli') {
      childEnv = injection.env;
    } else {
      const stripOpenAiEnv = (obj: Record<string, string | undefined>) => {
        for (const k of Object.keys(obj)) {
          if (/^openai_(api_key|base_url)$/i.test(k)) {
            delete obj[k];
          }
        }
      };
      const explicitEnv: Record<string, string> = {
        ...opts.env,
        CODEX_HOME: codexHome,
        [gatewayEnvKey]: gatewayApiKey,
        NO_PROXY: '127.0.0.1,localhost',
        no_proxy: '127.0.0.1,localhost',
      };
      stripOpenAiEnv(explicitEnv);

      const cleanBaseEnv: NodeJS.ProcessEnv = { ...baseEnv };
      stripOpenAiEnv(cleanBaseEnv);
      childEnv = buildAgentEnv(explicitEnv, cleanBaseEnv, platform);
      stripOpenAiEnv(childEnv);
    }

    // 6. S4：解析原生 codex.exe 并经 nexus-procguard.exe 拉起（出生即入 Job，禁止 adopt）
    const resolveExec = this.opts.resolveExecutableFn ?? resolveNativeExecutable;
    let codexExe: string;
    try {
      codexExe = resolveExec(this.opts.codexCommand ?? 'codex', platform);
    } catch (err) {
      if (err instanceof ExecutableResolutionError) {
        throw new AgentAdapterError('AGENT_NOT_INSTALLED', err.message);
      }
      throw err;
    }
    const spawnFn = this.opts.spawnFn ?? (nodeSpawn as CodexSpawnFn);
    const codexArgs = ['app-server', ...(opts.args ?? [])];

    const runtimeDir =
      this.opts.runtimeDir ??
      path.join(
        platform === 'win32'
          ? baseEnv.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
          : os.tmpdir(),
        'NexusAgent',
        'process-jobs'
      );

    let child: ChildProcess;
    let rootPid: number | null;
    let guardPid: number | null = null;
    let rootIdentity: ProcessIdentity | null = null;
    let guardIdentity: ProcessIdentity | null = null;
    let jobInfo: CodexProcguardJobInfo | null = null;
    let jobInfoPath: string | null = null;
    let setupReadyFile: string | null = null;

    if (platform === 'win32') {
      const procguardPath = this.opts.procguardPath ?? DEFAULT_PROCGUARD_PATH;
      if (!fs.existsSync(procguardPath)) {
        throw new ProcessTreeUnverifiedError(
          `nexus-procguard.exe 不存在，拒绝拉起 Codex（fail closed）：${procguardPath}`
        );
      }

      fs.mkdirSync(runtimeDir, { recursive: true });
      const uniqueSuffix = `${safeRunId(opts.task.taskId)}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      jobInfoPath = path.join(runtimeDir, `${uniqueSuffix}.job-info.json`);
      setupReadyFile = this.opts.setupReadyFile ?? path.join(runtimeDir, `${uniqueSuffix}.setup-ready`);
      fs.rmSync(jobInfoPath, { force: true });
      if (!this.opts.setupReadyFile) {
        fs.rmSync(setupReadyFile, { force: true });
      }

      const guardArgs = buildProcguardLaunchArgs({
        parentPid: process.pid,
        setupGraceMs: this.opts.setupGraceMs ?? DEFAULT_SETUP_GRACE_MS,
        setupReadyFile,
        jobInfoPath,
        codexExecutable: codexExe,
        codexArgs,
      });

      try {
        child = spawnFn(procguardPath, guardArgs, {
          cwd: opts.task.workdir,
          env: childEnv,
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (err) {
        throw new AgentAdapterError('AGENT_START_FAILED', `拉起 Codex 子进程失败：${(err as Error).message}`);
      }
      if (child.pid !== undefined) {
        try {
          guardIdentity = this.identityApi.capture([child.pid])[0] ?? null;
        } catch (err) {
          // fail-closed：读不到 guard 身份时立即终止刚拉起的 procguard，拒绝继续。
          (this.opts.terminateProcessFn ?? terminateProcess)(child.pid);
          fs.rmSync(jobInfoPath, { force: true });
          throw new ProcessTreeUnverifiedError(
            `无法读取进程快照，拒绝拉起 Codex（fail-closed）：${(err as Error).message}`,
            { cause: err }
          );
        }
      }

      try {
        jobInfo = await awaitProcguardJobInfo({
          child,
          jobInfoPath,
          timeoutMs: this.opts.jobInfoTimeoutMs ?? DEFAULT_JOB_INFO_TIMEOUT_MS,
        });
      } catch (err) {
        if (this.identityApi.isAlive(guardIdentity)) {
          (this.opts.terminateProcessFn ?? terminateProcess)(guardIdentity!.pid);
        }
        fs.rmSync(jobInfoPath, { force: true });
        throw err;
      }

      rootPid = jobInfo.rootPid;
      guardPid = child.pid ?? null;
      rootIdentity = this.identityApi.capture([rootPid])[0] ?? null;
    } else {
      try {
        child = spawnFn(codexExe, codexArgs, {
          cwd: opts.task.workdir,
          env: childEnv,
          shell: false,
          windowsHide: true,
          detached: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (err) {
        throw new AgentAdapterError('AGENT_START_FAILED', `拉起 Codex 子进程失败：${(err as Error).message}`);
      }
      if (child.pid === undefined) {
        throw new ProcessTreeUnverifiedError(`无法启动 Codex 子进程：${codexExe}`);
      }
      rootPid = child.pid;
    }

    const decoder = createCodexProtocolDecoder('app-server', {
      ...(model ? { defaultModel: model } : {}),
      clock: this.opts.clock,
    });
    if (decoder.getState().protocol !== 'app-server') {
      throw new AgentAdapterError('AGENT_START_FAILED', 'Codex 协议解码器初始化异常');
    }

    const session = new CodexAgentSession({
      child,
      pid: rootPid,
      guardPid,
      rootIdentity,
      guardIdentity,
      jobInfo,
      codexHome,
      decoder: decoder as AppServerProtocolDecoder,
      hooks: opts.hooks,
      workdir: opts.task.workdir,
      approvalMode: opts.approvalMode ?? 'on_request',
      willExecuteCommand: opts.task.willExecuteCommand === true,
      commandWhitelist: opts.commandWhitelist,
      platform,
      rpcTimeoutMs: this.opts.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS,
      confirmKillMs: this.opts.confirmKillMs ?? DEFAULT_CONFIRM_KILL_MS,
      jobInfoPath,
      setupReadyFile,
      terminateProcessFn: this.opts.terminateProcessFn ?? terminateProcess,
      identityApi: this.identityApi,
      isPidAliveFn: this.opts.isPidAliveFn ?? isPidAlive,
      collectProcessTreePidsFn: this.opts.collectProcessTreePidsFn ?? collectProcessTreePids,
    });

    try {
      await session.initializeSession({
        workdir: opts.task.workdir,
        model: model || undefined,
        prompt: opts.task.prompt,
        resumeSessionRef: opts.resumeSessionRef,
        setupReadyFile,
      });
      return session;
    } catch (err) {
      await session.forceCleanupOnCreateError();
      throw err;
    }
  }
}

export function createCodexCliAdapter(opts?: CodexCliAdapterOptions): CodexCliAdapter {
  return new CodexCliAdapter(opts);
}
