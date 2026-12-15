import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelGatewayStatusPayload } from '../../src/shared/apiContracts';
import {
  ProcessManager,
  type ManagedAgentProcess,
  type SpawnAgentOptions,
} from '../process/processManager';
import {
  tightenMagpieDataDirAcl,
  type TightenMagpieAclOptions,
} from './magpieAcl';
import {
  MagpieVerifyError,
  verifyMagpieResources,
  type MagpieVerifyIssueCode,
  type MagpieVerifyResult,
} from './magpieVerify';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_MAGPIE_RESOURCE_DIR = path.resolve(
  MODULE_DIR,
  '../../resources/magpie/0.1.4651'
);
export const DEFAULT_MAGPIE_EXECUTABLE = 'magpie-cli-windows-amd64.exe';
export const EXCLUDED_MAGPIE_PORTS: readonly number[] = Object.freeze([4317, 4318, 4319]);
export const DEFAULT_HEALTH_TIMEOUT_MS = 5_000;
export const DEFAULT_HEALTH_POLL_INTERVAL_MS = 200;
export const DEFAULT_RESTART_WINDOW_MS = 60_000;
export const DEFAULT_MAX_RESTARTS = 3;
export const DEFAULT_RESTART_BASE_DELAY_MS = 250;
export const DEFAULT_RESTART_MAX_DELAY_MS = 2_000;
export const DEFAULT_STOP_CONFIRM_MS = 15_000;
export const DEFAULT_GATEWAY_INFO_TIMEOUT_MS = 5_000;
export const DEFAULT_GATEWAY_INFO_POLL_INTERVAL_MS = 50;
export const GATEWAY_INFO_RELATIVE_PATH = path.join('config', 'magpie', 'gateway.json');

const MAGPIE_RUN_ID = 'gateway-magpie';
const STDERR_LIMIT = 8_192;

export type GatewayLifecycle =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'restarting'
  | 'failed'
  | 'disposed';

export type GatewayHealthFailure = 'port_conflict' | 'timeout' | 'exited';

export interface GatewayState {
  status: GatewayLifecycle;
  port: 'dynamic';
  actualPort: number | null;
  pid: number | null;
  processStartedAt: string | null;
  restartCount: number;
  lastError: string | null;
}

export type GatewayInstallationState = 'verified' | 'missing' | 'invalid' | 'unknown';

export interface GatewayInstallationInspection {
  state: GatewayInstallationState;
  code: MagpieVerifyIssueCode | 'RESOURCE_VERIFY_FAILED' | null;
  message: string | null;
  issueCount: number;
}

export type GatewayManagedProcess = Pick<
  ManagedAgentProcess,
  'pid' | 'startedAt' | 'child' | 'exited' | 'stop' | 'forceKill' | 'dispose'
>;

export interface GatewayProcessSpawner {
  spawnAgent(options: SpawnAgentOptions): Promise<GatewayManagedProcess>;
}

export interface GatewayHealthOptions {
  timeoutMs: number;
  pollIntervalMs: number;
  signal?: AbortSignal;
  output?: () => string;
}

export type GatewayHealthCheck = (port: number, options: GatewayHealthOptions) => Promise<void>;

export interface GatewayManagerOptions {
  dataDir: string;
  resourceDir?: string;
  executableName?: string;
  /** 实际启动命令；默认 resourceDir/executableName。测试可用 process.execPath + args 指向夹具脚本。 */
  command?: string;
  args?: string[];
  processManager?: GatewayProcessSpawner;
  procguardPath?: string;
  verifyFn?: (resourceDir: string) => Promise<MagpieVerifyResult>;
  /** @deprecated :0 动态端口后不再由管理器预选端口；仅保留以兼容既有注入。 */
  allocatePort?: () => Promise<number>;
  healthCheck?: GatewayHealthCheck;
  acl?: (targetPath: string) => void | Promise<void>;
  aclOptions?: TightenMagpieAclOptions;
  /** Magpie 写出的 gateway.json；默认 dataDir/magpie/config/magpie/gateway.json。 */
  gatewayInfoPath?: string;
  gatewayInfoTimeoutMs?: number;
  gatewayInfoPollIntervalMs?: number;
  /** 每次拉起网关时生成 Admin Key；默认 32 字节随机十六进制。 */
  adminKeyFactory?: () => string;
  /** 就绪回调（注册动态端点、重试待同步）；异常不影响网关状态。 */
  onReady?: (endpoint: { baseUrl: string; actualPort: number }) => void | Promise<void>;
  /** 额外透传的环境变量（测试夹具用）。 */
  extraEnv?: Record<string, string>;
  healthTimeoutMs?: number;
  healthPollIntervalMs?: number;
  restartWindowMs?: number;
  maxRestarts?: number;
  restartBaseDelayMs?: number;
  restartMaxDelayMs?: number;
  stopConfirmMs?: number;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => NodeJS.Timeout;
  clearTimer?: (timer: NodeJS.Timeout) => void;
}

export class GatewayStartError extends Error {
  readonly code = 'GATEWAY_START_FAILED';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'GatewayStartError';
  }
}

export class GatewayHealthError extends Error {
  readonly code = 'GATEWAY_HEALTH_FAILED';
  readonly kind: GatewayHealthFailure;

  constructor(kind: GatewayHealthFailure, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'GatewayHealthError';
    this.kind = kind;
  }
}

export class GatewayInfoError extends Error {
  readonly code = 'GATEWAY_INFO_UNAVAILABLE';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'GatewayInfoError';
  }
}

export class GatewayDisposedError extends Error {
  readonly code = 'GATEWAY_DISPOSED';

  constructor() {
    super('GatewayManager 已 dispose，不能再次启动');
    this.name = 'GatewayDisposedError';
  }
}

class GatewayAbortedError extends Error {
  readonly code = 'GATEWAY_START_ABORTED';

  constructor() {
    super('Magpie 启动已中止');
    this.name = 'GatewayAbortedError';
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const MISSING_VERIFY_CODES = new Set<MagpieVerifyIssueCode>([
  'RESOURCE_DIR_MISSING',
  'MANIFEST_MISSING',
  'MANIFEST_EMPTY',
  'FILE_MISSING',
]);

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new GatewayAbortedError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new GatewayAbortedError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function requestHello(
  port: number,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let hardTimeout: NodeJS.Timeout | null = null;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (hardTimeout) clearTimeout(hardTimeout);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => {
      request.destroy(new GatewayAbortedError());
    };
    const request = http.get(
      {
        host: '127.0.0.1',
        port,
        path: '/api/hello',
        timeout: Math.max(1, timeoutMs),
        headers: { accept: 'application/json' },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          if (body.length < 16_384) body += chunk;
        });
        response.once('end', () => {
          finish(() => resolve({ statusCode: response.statusCode ?? 0, body }));
        });
        response.once('error', (error) => {
          finish(() => reject(error));
        });
      }
    );
    hardTimeout = setTimeout(() => {
      request.destroy(new Error(`请求 /api/hello 超时（${timeoutMs}ms）`));
    }, Math.max(1, timeoutMs));
    hardTimeout.unref?.();
    request.once('timeout', () => {
      request.destroy(new Error(`请求 /api/hello 超时（${timeoutMs}ms）`));
    });
    request.once('error', (error) => {
      finish(() => reject(error));
    });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function looksLikePortConflict(output: string, sawHttpResponse: boolean): boolean {
  if (sawHttpResponse) return true;
  return /another program has|another magpie serves|is held by|address already in use/i.test(
    output
  );
}

const GATEWAY_ADDR_PATTERN = /^127\.0\.0\.1:(\d{1,5})$/;

function parseGatewayInfo(raw: string, expectedPid: number): number {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`gateway.json 不是合法 JSON：${errorMessage(error)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('gateway.json 顶层不是对象');
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.addr !== 'string') {
    throw new Error('gateway.json 缺少字符串字段 addr');
  }
  const match = GATEWAY_ADDR_PATTERN.exec(record.addr.trim());
  if (!match) {
    throw new Error(`gateway.json addr 不是 127.0.0.1:<port>：${record.addr}`);
  }
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(`gateway.json addr 端口越界：${record.addr}`);
  }
  if (typeof record.pid !== 'number' || !Number.isInteger(record.pid) || record.pid <= 0) {
    throw new Error('gateway.json 缺少合法的整数 pid');
  }
  if (record.pid !== expectedPid) {
    throw new Error(
      `gateway.json pid 与子进程不一致（gateway.json=${String(record.pid)}，期望=${expectedPid}）`
    );
  }
  return port;
}

async function waitForGatewayInfo(
  filePath: string,
  expectedPid: number,
  timeoutMs: number,
  pollIntervalMs: number,
  signal?: AbortSignal
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'gateway.json 尚未生成';

  for (;;) {
    if (signal?.aborted) throw new GatewayAbortedError();
    let raw: string | null = null;
    try {
      raw = await fs.promises.readFile(filePath, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') lastError = `无法读取 gateway.json：${errorMessage(error)}`;
    }
    if (raw !== null) {
      try {
        return parseGatewayInfo(raw, expectedPid);
      } catch (error) {
        lastError = errorMessage(error);
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(pollIntervalMs, remaining), signal);
  }

  throw new GatewayInfoError(
    `读取 gateway.json 超时（${timeoutMs}ms）：${filePath}；最后错误：${lastError}`
  );
}

export async function checkMagpieHealth(
  port: number,
  options: GatewayHealthOptions
): Promise<void> {
  const deadline = Date.now() + options.timeoutMs;
  let lastError = '';
  let sawHttpResponse = false;

  for (;;) {
    if (options.signal?.aborted) throw new GatewayAbortedError();
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;

    try {
      const response = await requestHello(port, Math.min(1_000, remaining), options.signal);
      sawHttpResponse = true;
      if (response.statusCode === 200) {
        try {
          const body = JSON.parse(response.body) as { name?: unknown };
          if (body.name === 'magpie') return;
          lastError = `健康检查 JSON name 不是 magpie：${String(body.name)}`;
        } catch {
          lastError = `健康检查返回非 JSON：${response.body.slice(0, 200)}`;
        }
      } else {
        lastError = `健康检查返回 HTTP ${response.statusCode}`;
      }
    } catch (error) {
      if (error instanceof GatewayAbortedError) throw error;
      lastError = errorMessage(error);
    }

    const sleepMs = Math.min(options.pollIntervalMs, Math.max(0, deadline - Date.now()));
    if (sleepMs > 0) {
      try {
        await sleep(sleepMs, options.signal);
      } catch (error) {
        if (error instanceof GatewayAbortedError) throw error;
        throw error;
      }
    }
  }

  const output = options.output?.() ?? '';
  const kind = looksLikePortConflict(output, sawHttpResponse) ? 'port_conflict' : 'timeout';
  const detail = output.trim()
    ? `；输出：${output.trim().slice(-500)}`
    : lastError
      ? `；最后错误：${lastError}`
      : '';
  throw new GatewayHealthError(
    kind,
    `健康检查失败：/api/hello 在 ${options.timeoutMs}ms 内未返回 Magpie 响应${detail}`
  );
}

async function bindEphemeralPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : null;
      if (port === null) {
        server.close();
        reject(new Error('无法读取 net.listen(127.0.0.1:0) 的端口'));
        return;
      }
      server.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

export async function selectFreePort(
  allocate: () => Promise<number> = bindEphemeralPort
): Promise<number> {
  const excluded = new Set(EXCLUDED_MAGPIE_PORTS);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = await allocate();
    if (!excluded.has(port)) return port;
  }
  throw new GatewayStartError('端口分配连续命中保留端口 4317/4318/4319，拒绝启动');
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

export class GatewayManager {
  private readonly dataDir: string;
  private readonly magpieDataDir: string;
  private readonly resourceDir: string;
  private readonly executableName: string;
  private readonly command: string;
  private readonly args: string[];
  private readonly processManager: GatewayProcessSpawner;
  private readonly verifyFn: (resourceDir: string) => Promise<MagpieVerifyResult>;
  private readonly healthCheck: GatewayHealthCheck;
  private readonly acl: (targetPath: string) => void | Promise<void>;
  private readonly gatewayInfoPath: string;
  private readonly gatewayInfoTimeoutMs: number;
  private readonly gatewayInfoPollIntervalMs: number;
  private readonly adminKeyFactory: () => string;
  private readonly onReady: GatewayManagerOptions['onReady'];
  private readonly extraEnv: Record<string, string>;
  private readonly healthTimeoutMs: number;
  private readonly healthPollIntervalMs: number;
  private readonly restartWindowMs: number;
  private readonly maxRestarts: number;
  private readonly restartBaseDelayMs: number;
  private readonly restartMaxDelayMs: number;
  private readonly stopConfirmMs: number;
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, ms: number) => NodeJS.Timeout;
  private readonly clearTimer: (timer: NodeJS.Timeout) => void;

  private state: GatewayState = {
    status: 'stopped',
    port: 'dynamic',
    actualPort: null,
    pid: null,
    processStartedAt: null,
    restartCount: 0,
    lastError: null,
  };

  private current: GatewayManagedProcess | null = null;
  private startPromise: Promise<GatewayState> | null = null;
  private disposePromise: Promise<void> | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private abortController: AbortController | null = null;
  private restartAttempts: number[] = [];
  private stderrText = '';
  private stdoutText = '';
  private adminKey: string | null = null;
  private generation = 0;
  private disposed = false;

  private readonly handleProcessExit = (): void => {
    this.generation += 1;
    this.abortController?.abort();
    this.clearRestartTimer();
    const processHandle = this.current;
    this.current = null;
    if (processHandle) {
      try {
        void processHandle.forceKill().catch(() => {});
      } catch {}
    }
  };

  constructor(options: GatewayManagerOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.magpieDataDir = path.join(this.dataDir, 'magpie');
    this.resourceDir = path.resolve(options.resourceDir ?? DEFAULT_MAGPIE_RESOURCE_DIR);
    this.executableName = options.executableName ?? DEFAULT_MAGPIE_EXECUTABLE;
    this.command = options.command
      ? path.resolve(options.command)
      : path.join(this.resourceDir, this.executableName);
    this.args = options.args ?? ['serve'];
    this.processManager =
      options.processManager ??
      new ProcessManager({
        dataDir: this.dataDir,
        procguardPath: options.procguardPath,
      });
    this.verifyFn = options.verifyFn ?? verifyMagpieResources;
    this.healthCheck = options.healthCheck ?? checkMagpieHealth;
    this.acl =
      options.acl ??
      ((targetPath) => {
        tightenMagpieDataDirAcl(targetPath, options.aclOptions);
      });
    this.gatewayInfoPath = path.resolve(
      options.gatewayInfoPath ?? path.join(this.magpieDataDir, GATEWAY_INFO_RELATIVE_PATH)
    );
    this.gatewayInfoTimeoutMs = options.gatewayInfoTimeoutMs ?? DEFAULT_GATEWAY_INFO_TIMEOUT_MS;
    this.gatewayInfoPollIntervalMs =
      options.gatewayInfoPollIntervalMs ?? DEFAULT_GATEWAY_INFO_POLL_INTERVAL_MS;
    this.adminKeyFactory = options.adminKeyFactory ?? (() => crypto.randomBytes(32).toString('hex'));
    this.onReady = options.onReady;
    this.extraEnv = options.extraEnv ?? {};
    this.healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
    this.healthPollIntervalMs =
      options.healthPollIntervalMs ?? DEFAULT_HEALTH_POLL_INTERVAL_MS;
    this.restartWindowMs = options.restartWindowMs ?? DEFAULT_RESTART_WINDOW_MS;
    this.maxRestarts = options.maxRestarts ?? DEFAULT_MAX_RESTARTS;
    this.restartBaseDelayMs = options.restartBaseDelayMs ?? DEFAULT_RESTART_BASE_DELAY_MS;
    this.restartMaxDelayMs = options.restartMaxDelayMs ?? DEFAULT_RESTART_MAX_DELAY_MS;
    this.stopConfirmMs = options.stopConfirmMs ?? DEFAULT_STOP_CONFIRM_MS;
    this.now = options.now ?? (() => Date.now());
    this.setTimer =
      options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));

    process.once('exit', this.handleProcessExit);
  }

  getState(): GatewayState {
    return { ...this.state };
  }

  getStatus(): ModelGatewayStatusPayload {
    const status =
      this.state.status === 'running'
        ? 'running'
        : this.state.status === 'failed'
          ? 'failed'
          : 'stopped';
    return {
      status,
      port: 'dynamic',
      actualPort: this.state.actualPort,
      ...(this.state.lastError ? { error: this.state.lastError } : {}),
    };
  }

  /** 运行期 Admin 端点；未运行或无可信端口时返回 null。Admin Key 只在内存。 */
  getAdminEndpoint(): { baseUrl: string; adminKey: string } | null {
    if (
      this.state.status !== 'running' ||
      this.state.actualPort === null ||
      !this.adminKey
    ) {
      return null;
    }
    return {
      baseUrl: `http://127.0.0.1:${this.state.actualPort}`,
      adminKey: this.adminKey,
    };
  }

  /**
   * 只读检查 Magpie 资源是否可安装：不启动进程、不分配端口。
   * GET /gateway 用它区分「未安装」与「已停止」，避免把未校验资源报成可运行。
   */
  async inspectInstallation(): Promise<GatewayInstallationInspection> {
    try {
      await this.verifyFn(this.resourceDir);
      return { state: 'verified', code: null, message: null, issueCount: 0 };
    } catch (error) {
      if (error instanceof MagpieVerifyError) {
        const primary = error.issues[0];
        return {
          state: MISSING_VERIFY_CODES.has(primary.code) ? 'missing' : 'invalid',
          code: primary.code,
          message: primary.detail,
          issueCount: error.issues.length,
        };
      }
      return {
        state: 'unknown',
        code: 'RESOURCE_VERIFY_FAILED',
        message: errorMessage(error),
        issueCount: 1,
      };
    }
  }

  async start(): Promise<GatewayState> {
    if (this.disposed) throw new GatewayDisposedError();
    if (this.state.status === 'running') return this.getState();
    if (this.startPromise) return this.startPromise;

    this.clearRestartTimer();
    this.restartAttempts = [];
    const run = this.launch('manual');
    const tracked = run.finally(() => {
      this.startPromise = null;
    });
    this.startPromise = tracked;
    return tracked;
  }

  async stop(): Promise<GatewayState> {
    if (this.disposed) return this.getState();
    await this.stopInternal();
    return this.getState();
  }

  async dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposed = true;
    this.disposePromise = (async () => {
      try {
        await this.stopInternal();
        this.state.status = 'disposed';
        process.removeListener('exit', this.handleProcessExit);
      } catch (error) {
        this.state.status = 'failed';
        this.state.lastError = `dispose 失败：${errorMessage(error)}`;
        throw error;
      }
    })();
    return this.disposePromise;
  }

  private async stopInternal(): Promise<void> {
    this.generation += 1;
    this.abortController?.abort();
    this.abortController = null;
    this.clearRestartTimer();

    const pending = this.startPromise;
    if (pending) {
      try {
        await pending;
      } catch {}
    }

    const processHandle = this.current;
    this.current = null;
    if (processHandle) {
      await this.stopProcess(processHandle);
    }

    this.state.status = 'stopped';
    this.state.actualPort = null;
    this.state.pid = null;
    this.state.processStartedAt = null;
    this.state.lastError = null;
    this.stderrText = '';
    this.stdoutText = '';
    this.adminKey = null;
  }

  private async launch(mode: 'manual' | 'restart'): Promise<GatewayState> {
    const generation = ++this.generation;
    const controller = new AbortController();
    this.abortController = controller;
    this.stderrText = '';
    this.stdoutText = '';
    this.state.status = mode === 'manual' ? 'starting' : 'restarting';
    this.state.actualPort = null;
    this.state.pid = null;
    this.state.processStartedAt = null;
    if (mode === 'manual') this.state.lastError = null;

    let processHandle: GatewayManagedProcess | null = null;
    try {
      const verification = await this.verifyFn(this.resourceDir);
      this.throwIfAborted(generation, controller.signal);
      if (!verification.verifiedFiles.includes(this.executableName)) {
        throw new GatewayStartError(
          `Magpie 资源清单未登记可执行文件：${this.executableName}`
        );
      }

      fs.mkdirSync(this.magpieDataDir, { recursive: true, mode: 0o700 });
      await this.acl(this.magpieDataDir);
      this.throwIfAborted(generation, controller.signal);

      const adminKey = this.adminKeyFactory();
      this.adminKey = adminKey;
      fs.rmSync(this.gatewayInfoPath, { force: true });

      const spawnOptions: SpawnAgentOptions = {
        runId: MAGPIE_RUN_ID,
        command: this.command,
        args: this.args,
        cwd: this.magpieDataDir,
        env: this.buildMagpieEnv(adminKey),
      };

      try {
        processHandle = await this.processManager.spawnAgent(spawnOptions);
      } catch (error) {
        throw new GatewayStartError(`Magpie 子进程启动失败：${errorMessage(error)}`, {
          cause: error,
        });
      }
      this.current = processHandle;
      this.captureOutput(processHandle);
      this.state.pid = processHandle.pid;
      this.state.processStartedAt = processHandle.startedAt;
      this.throwIfAborted(generation, controller.signal);

      const port = await waitForGatewayInfo(
        this.gatewayInfoPath,
        processHandle.pid,
        this.gatewayInfoTimeoutMs,
        this.gatewayInfoPollIntervalMs,
        controller.signal
      );
      this.throwIfAborted(generation, controller.signal);

      const health = await Promise.race([
        this.healthCheck(port, {
          timeoutMs: this.healthTimeoutMs,
          pollIntervalMs: this.healthPollIntervalMs,
          signal: controller.signal,
          output: () => this.childOutput(),
        }).then(
          () => ({ ok: true as const }),
          (error: unknown) => ({ ok: false as const, error })
        ),
        processHandle.exited.then((exit) => ({ ok: false as const, exit })),
      ]);

      if (!health.ok && 'exit' in health) {
        const exit = health.exit;
        throw new GatewayHealthError(
          'exited',
          `Magpie 在健康检查期间退出（code=${exit.code ?? 'null'}, signal=${
            exit.signal ?? 'null'
          }）${this.outputSuffix()}`
        );
      }
      if (!health.ok) throw health.error;

      this.throwIfAborted(generation, controller.signal);
      this.state.status = 'running';
      this.state.actualPort = port;
      this.state.lastError = null;
      this.state.restartCount = this.restartAttempts.length;
      this.attachExitWatch(processHandle, generation);
      try {
        await this.onReady?.({ baseUrl: `http://127.0.0.1:${port}`, actualPort: port });
      } catch {
        // 就绪回调失败不回滚网关；回调自身负责记录错误。
      }
      return this.getState();
    } catch (error) {
      let cleanupError: unknown;
      if (processHandle) {
        this.current = null;
        try {
          await this.stopProcess(processHandle);
        } catch (stopError) {
          cleanupError = stopError;
        }
      }

      if (error instanceof GatewayAbortedError || generation !== this.generation) {
        throw error;
      }
      this.state.status = 'failed';
      this.state.actualPort = null;
      this.state.pid = null;
      this.state.processStartedAt = null;
      this.state.lastError = cleanupError
        ? `${errorMessage(error)}；清理进程失败：${errorMessage(cleanupError)}`
        : errorMessage(error);
      this.state.restartCount = this.restartAttempts.length;
      this.adminKey = null;
      throw error;
    }
  }

  private throwIfAborted(generation: number, signal: AbortSignal): void {
    if (signal.aborted || generation !== this.generation || this.disposed) {
      throw new GatewayAbortedError();
    }
  }

  private buildMagpieEnv(adminKey: string): Record<string, string> {
    const home = path.join(this.magpieDataDir, 'home');
    return {
      MAGPIE_ADDR: '127.0.0.1:0',
      MAGPIE_ADMIN_KEY: adminKey,
      MAGPIE_NO_ACCOUNTS: '1',
      MAGPIE_NO_STATS: '1',
      DO_NOT_TRACK: '1',
      MAGPIE_PARTNERS: 'off',
      HOME: home,
      USERPROFILE: home,
      APPDATA: path.join(home, 'AppData', 'Roaming'),
      LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
      XDG_CONFIG_HOME: path.join(this.magpieDataDir, 'config'),
      XDG_CACHE_HOME: path.join(this.magpieDataDir, 'cache'),
      XDG_DATA_HOME: path.join(this.magpieDataDir, 'data'),
      XDG_STATE_HOME: path.join(this.magpieDataDir, 'state'),
      CODEX_HOME: path.join(home, '.codex'),
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
      ...this.extraEnv,
    };
  }

  private captureOutput(processHandle: GatewayManagedProcess): void {
    const attach = (
      stream: NodeJS.ReadableStream | null,
      append: (text: string) => void
    ): void => {
      if (!stream) return;
      stream.on('data', (chunk: Buffer | string) => {
        append(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      });
    };
    attach(processHandle.child.stderr, (text) => {
      this.stderrText = (this.stderrText + text).slice(-STDERR_LIMIT);
    });
    attach(processHandle.child.stdout, (text) => {
      this.stdoutText = (this.stdoutText + text).slice(-STDERR_LIMIT);
    });
  }

  private childOutput(): string {
    const parts: string[] = [];
    if (this.stderrText.trim()) parts.push(`[stderr]\n${this.stderrText.trim()}`);
    if (this.stdoutText.trim()) parts.push(`[stdout]\n${this.stdoutText.trim()}`);
    return parts.join('\n');
  }

  private outputSuffix(): string {
    const detail = this.childOutput();
    return detail ? `；输出：${truncate(detail, 500)}` : '';
  }

  private attachExitWatch(processHandle: GatewayManagedProcess, generation: number): void {
    void processHandle.exited.then((exit) => {
      if (
        this.disposed ||
        this.generation !== generation ||
        this.state.status !== 'running' ||
        this.current !== processHandle
      ) {
        return;
      }
      this.current = null;
      this.state.actualPort = null;
      this.state.pid = null;
      this.state.processStartedAt = null;
      const reason = `Magpie 异常退出（code=${exit.code ?? 'null'}, signal=${
        exit.signal ?? 'null'
      }）${this.outputSuffix()}`;
      this.state.lastError = reason;
      this.scheduleRestart(reason);
    });
  }

  private scheduleRestart(reason: string): void {
    if (this.disposed) return;
    const now = this.now();
    this.restartAttempts = this.restartAttempts.filter(
      (attemptAt) => now - attemptAt < this.restartWindowMs
    );
    if (this.restartAttempts.length >= this.maxRestarts) {
      this.state.status = 'failed';
      this.state.restartCount = this.restartAttempts.length;
      this.state.lastError =
        `${reason}；${this.restartWindowMs}ms 内已达重启上限 ` +
        `${this.maxRestarts} 次，停止自动重启`;
      return;
    }

    const attempt = this.restartAttempts.length + 1;
    const delay = Math.min(
      this.restartMaxDelayMs,
      this.restartBaseDelayMs * 2 ** Math.max(0, attempt - 1)
    );
    this.restartAttempts.push(now);
    this.state.status = 'restarting';
    this.state.restartCount = this.restartAttempts.length;
    this.state.lastError = reason;
    this.restartTimer = this.setTimer(() => {
      this.restartTimer = null;
      void this.runRestart();
    }, delay);
    this.restartTimer.unref?.();
  }

  private async runRestart(): Promise<void> {
    if (this.disposed || this.startPromise) return;
    const run = this.launch('restart');
    const tracked = run.finally(() => {
      if (this.startPromise === tracked) this.startPromise = null;
    });
    this.startPromise = tracked;
    try {
      await tracked;
    } catch (error) {
      if (this.disposed || error instanceof GatewayAbortedError) return;
      this.scheduleRestart(`Magpie 重启失败：${errorMessage(error)}`);
    }
  }

  private async stopProcess(processHandle: GatewayManagedProcess): Promise<void> {
    try {
      await processHandle.stop({
        interrupt: () => {},
        graceMs: 0,
        confirmMs: this.stopConfirmMs,
      });
    } finally {
      processHandle.dispose();
    }
  }

  private clearRestartTimer(): void {
    if (!this.restartTimer) return;
    this.clearTimer(this.restartTimer);
    this.restartTimer = null;
  }
}
