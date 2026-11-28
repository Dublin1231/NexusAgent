import { spawn } from 'node:child_process';
import path from 'node:path';
import {
  isWindowsBatchFile,
  resolveWindowsCommand,
} from '../../scripts/lib/resolveWindowsCommand.mjs';
import type { AdapterRegistry } from './registry';
import type { AgentDetectResult } from './types';

export const DEFAULT_DETECT_TIMEOUT_MS = 10_000;
export const DEFAULT_LOCATE_MIN_TIMEOUT_MS = 1_500;

export type LoginState = AgentDetectResult['loginState'];

export interface ProbeExecResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  errorMessage?: string;
}

export interface CommandRunnerParams {
  command: string;
  args: string[];
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
  shell?: boolean;
}

export type CommandRunner = (params: CommandRunnerParams) => Promise<ProbeExecResult>;

export interface DetectedAgentEntry extends AgentDetectResult {
  adapterId: string;
  displayName: string;
  checkedAt: string;
  durationMs: number;
  timedOut: boolean;
}

export interface DetectAgentOptions {
  timeoutMs?: number;
  locateTimeoutMs?: number;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  registry?: AdapterRegistry;
  runner?: CommandRunner;
}

export interface DetectAllOptions extends DetectAgentOptions {
  adapterIds?: string[];
}

interface LoginClassification {
  loginState: LoginState;
  detail?: string;
  timedOut?: boolean;
}

interface AgentProbeDescriptor {
  adapterId: string;
  displayName: string;
  binaries: readonly string[];
  versionArgs: readonly string[];
  loginArgs: readonly string[] | null;
  classifyLogin?: (res: ProbeExecResult) => LoginClassification;
}

const DETECT_ALIASES: Record<string, string> = {
  codex: 'codex-cli',
  'codex-cli': 'codex-cli',
  claude: 'claude-code',
  'claude-code': 'claude-code',
  'gemini-cli': 'gemini-cli',
  gemini: 'gemini-cli',
  cursor: 'cursor',
  antigravity: 'antigravity',
  qoder: 'qoder',
  trae: 'trae',
  kiro: 'kiro',
  opencode: 'opencode',
  fake: 'fake',
};

const SAFE_PROBE_ARG_RE = /^[A-Za-z0-9_-]+$/;

function classifyCodexLogin(res: ProbeExecResult): LoginClassification {
  if (res.timedOut) {
    return { loginState: 'unknown', timedOut: true, detail: '登录态探测超时' };
  }
  if (res.exitCode === 0) {
    return { loginState: 'detected', detail: '已登录' };
  }
  const combined = `${res.stdout}\n${res.stderr}`.trim();
  if (res.exitCode === 1) {
    if (/unknown (?:command|subcommand)|unrecognized|usage:/i.test(combined)) {
      return { loginState: 'unknown', detail: '不支持 login status 探测' };
    }
    return { loginState: 'not_detected', detail: '未登录' };
  }
  return {
    loginState: 'unknown',
    detail: res.errorMessage ? `登录态探测失败（${res.errorMessage}）` : `登录态退出码异常（${res.exitCode ?? 'null'}）`,
  };
}

function classifyClaudeLogin(res: ProbeExecResult): LoginClassification {
  if (res.timedOut) {
    return { loginState: 'unknown', timedOut: true, detail: '登录态探测超时' };
  }
  const raw = res.stdout.trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const loggedIn = (parsed as { loggedIn?: unknown }).loggedIn;
        if (loggedIn === true) {
          return { loginState: 'detected', detail: '已登录' };
        }
        if (loggedIn === false) {
          return { loginState: 'not_detected', detail: '未登录' };
        }
      }
    } catch {
      // 非 JSON 输出按 unknown 处理
    }
  }
  return {
    loginState: 'unknown',
    detail: res.errorMessage ? `登录态探测失败（${res.errorMessage}）` : '无法解析登录态输出',
  };
}

const AGENT_PROBE_DESCRIPTORS: Record<string, AgentProbeDescriptor> = {
  'codex-cli': {
    adapterId: 'codex-cli',
    displayName: 'Codex CLI',
    binaries: ['codex'],
    versionArgs: ['--version'],
    loginArgs: ['login', 'status'],
    classifyLogin: classifyCodexLogin,
  },
  'claude-code': {
    adapterId: 'claude-code',
    displayName: 'Claude Code',
    binaries: ['claude'],
    versionArgs: ['--version'],
    loginArgs: ['auth', 'status'],
    classifyLogin: classifyClaudeLogin,
  },
  'gemini-cli': {
    adapterId: 'gemini-cli',
    displayName: 'Gemini CLI',
    binaries: ['gemini'],
    versionArgs: ['--version'],
    loginArgs: null,
  },
  cursor: {
    adapterId: 'cursor',
    displayName: 'Cursor',
    binaries: ['cursor-agent', 'cursor'],
    versionArgs: ['--version'],
    loginArgs: null,
  },
  antigravity: {
    adapterId: 'antigravity',
    displayName: 'Antigravity',
    binaries: ['antigravity', 'agy'],
    versionArgs: ['--version'],
    loginArgs: null,
  },
  qoder: {
    adapterId: 'qoder',
    displayName: 'Qoder',
    binaries: ['qoder', 'qoder-cli'],
    versionArgs: ['--version'],
    loginArgs: null,
  },
  trae: {
    adapterId: 'trae',
    displayName: 'TRAE',
    binaries: ['trae', 'trae-cli'],
    versionArgs: ['--version'],
    loginArgs: null,
  },
  kiro: {
    adapterId: 'kiro',
    displayName: 'Kiro',
    binaries: ['kiro-cli', 'kiro'],
    versionArgs: ['--version'],
    loginArgs: null,
  },
  opencode: {
    adapterId: 'opencode',
    displayName: 'OpenCode',
    binaries: ['opencode'],
    versionArgs: ['--version'],
    loginArgs: null,
  },
};

export function resolveDetectAdapterId(adapterId: string): string {
  const trimmed = adapterId.trim();
  return DETECT_ALIASES[trimmed] ?? trimmed;
}

export function listSupportedDetectAdapterIds(): string[] {
  return Object.keys(AGENT_PROBE_DESCRIPTORS);
}

function normalizeTimeoutMs(timeoutMs?: number): number {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return DEFAULT_DETECT_TIMEOUT_MS;
  }
  return Math.floor(timeoutMs);
}

function killChildProcessTree(pid: number | undefined, platform: NodeJS.Platform): void {
  if (!pid || pid <= 0) return;
  if (platform === 'win32') {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const taskkillExe = path.win32.join(systemRoot, 'System32', 'taskkill.exe');
    try {
      const killer = spawn(taskkillExe, ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try {
          process.kill(pid);
        } catch {
          // ignore
        }
      });
    } catch {
      try {
        process.kill(pid);
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // ignore
  }
}

function buildCmdLineForBatch(executablePath: string, args: readonly string[]): string {
  for (const arg of args) {
    if (!SAFE_PROBE_ARG_RE.test(arg)) {
      throw new Error(`非法探测参数：${arg}`);
    }
  }
  const safeExe = /[\s()&^%!]/.test(executablePath) ? `"${executablePath}"` : executablePath;
  const inner = args.length > 0 ? `${safeExe} ${args.join(' ')}` : safeExe;
  return `"${inner}"`;
}

/**
 * 默认异步命令执行器：严格不走凭据文件，超时强制清理进程树。
 */
export const defaultCommandRunner: CommandRunner = ({
  command,
  args,
  timeoutMs,
  env,
  shell = false,
}) => {
  return new Promise<ProbeExecResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const finish = (res: ProbeExecResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    let child;
    try {
      if (shell && process.platform === 'win32') {
        const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe';
        const cmdLine = buildCmdLineForBatch(command, args);
        child = spawn(comspec, ['/d', '/s', '/c', cmdLine], {
          env,
          windowsHide: true,
          windowsVerbatimArguments: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } else {
        child = spawn(command, args, {
          env,
          shell,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      }
    } catch (err) {
      finish({
        ok: false,
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killChildProcessTree(child.pid, process.platform);
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish({
        ok: false,
        exitCode: null,
        stdout: Buffer.concat(stdoutChunks).toString('utf8').trim(),
        stderr: Buffer.concat(stderrChunks).toString('utf8').trim(),
        timedOut: true,
        errorMessage: `探测超时（${timeoutMs}ms）`,
      });
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', (chunk: Buffer) => {
      if (!timedOut) stdoutChunks.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (!timedOut) stderrChunks.push(chunk);
    });

    child.on('error', (err) => {
      finish({
        ok: false,
        exitCode: null,
        stdout: Buffer.concat(stdoutChunks).toString('utf8').trim(),
        stderr: Buffer.concat(stderrChunks).toString('utf8').trim(),
        timedOut,
        errorMessage: err.message,
      });
    });

    child.on('close', (code) => {
      finish({
        ok: !timedOut && code === 0,
        exitCode: code,
        stdout: Buffer.concat(stdoutChunks).toString('utf8').trim(),
        stderr: Buffer.concat(stderrChunks).toString('utf8').trim(),
        timedOut,
      });
    });
  });
};

async function findBinary(
  binaries: readonly string[],
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  runner: CommandRunner
): Promise<{ path: string | null; timedOut: boolean; detail?: string }> {
  const isWin = platform === 'win32';
  const lookupCmd = isWin
    ? env.SystemRoot
      ? path.win32.join(env.SystemRoot, 'System32', 'where.exe')
      : 'where.exe'
    : 'which';

  for (const bin of binaries) {
    const res = await runner({
      command: lookupCmd,
      args: [bin],
      timeoutMs,
      env,
      shell: false,
    });
    if (res.timedOut) {
      return { path: null, timedOut: true, detail: `可执行文件探测超时（${timeoutMs}ms）` };
    }
    if (res.ok && res.stdout) {
      if (isWin) {
        const pathext = env.PATHEXT ?? env.pathext ?? process.env.PATHEXT;
        const resolved = resolveWindowsCommand(res.stdout, pathext);
        if (resolved) return { path: resolved, timedOut: false };
        continue;
      }
      const firstLine = res.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (firstLine) return { path: firstLine, timedOut: false };
    }
  }
  return { path: null, timedOut: false };
}

function parseVersionText(res: ProbeExecResult): string | undefined {
  if (res.timedOut || !res.ok) return undefined;
  const combined = res.stdout || res.stderr;
  const firstLine = combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine ? firstLine.slice(0, 120) : undefined;
}

async function detectViaRegisteredAdapter(
  adapterId: string,
  registry: AdapterRegistry,
  timeoutMs: number,
  startedAt: number
): Promise<DetectedAgentEntry | null> {
  const adapter = registry.getAdapter(adapterId);
  if (!adapter) return null;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race<
      { kind: 'ok'; value: AgentDetectResult } | { kind: 'timeout' }
    >([
      adapter.detect({ timeoutMs }).then((value) => ({ kind: 'ok' as const, value })),
      new Promise<{ kind: 'timeout' }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs);
        timer.unref?.();
      }),
    ]);
    if (res.kind === 'timeout') {
      return {
        adapterId: adapter.id,
        displayName: adapter.displayName,
        installed: false,
        loginState: 'unknown',
        timedOut: true,
        detail: `适配器探测超时（${timeoutMs}ms）`,
        checkedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
      };
    }
    return {
      adapterId: adapter.id,
      displayName: adapter.displayName,
      installed: res.value.installed,
      ...(res.value.executablePath ? { executablePath: res.value.executablePath } : {}),
      ...(res.value.version ? { version: res.value.version } : {}),
      loginState: res.value.loginState,
      ...(res.value.detail ? { detail: res.value.detail } : {}),
      timedOut: false,
      checkedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      adapterId: adapter.id,
      displayName: adapter.displayName,
      installed: false,
      loginState: 'unknown',
      timedOut: false,
      detail: err instanceof Error ? err.message : String(err),
      checkedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 探测单个执行者：which/where 定位 + `--version` + 登录态探测（不读任何登录或凭据文件）。
 * 每个探测默认 10 秒超时；未安装时 loginState 为 unknown。
 */
export async function detectAgent(
  adapterId: string,
  options: DetectAgentOptions = {}
): Promise<DetectedAgentEntry> {
  const startedAt = Date.now();
  const timeoutMs = normalizeTimeoutMs(options.timeoutMs);
  const locateTimeoutMs =
    options.locateTimeoutMs !== undefined
      ? normalizeTimeoutMs(options.locateTimeoutMs)
      : Math.max(timeoutMs, DEFAULT_LOCATE_MIN_TIMEOUT_MS);
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const runner = options.runner ?? defaultCommandRunner;
  const resolvedId = resolveDetectAdapterId(adapterId);

  if (options.registry) {
    const fromAdapter = await detectViaRegisteredAdapter(resolvedId, options.registry, timeoutMs, startedAt);
    if (fromAdapter) return fromAdapter;
  }

  const descriptor = AGENT_PROBE_DESCRIPTORS[resolvedId];
  if (!descriptor) {
    return {
      adapterId: resolvedId,
      displayName: resolvedId,
      installed: false,
      loginState: 'unknown',
      timedOut: false,
      detail: `未配置 ${resolvedId} 的探测规则`,
      checkedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
    };
  }

  const located = await findBinary(descriptor.binaries, platform, env, locateTimeoutMs, runner);
  if (!located.path) {
    return {
      adapterId: descriptor.adapterId,
      displayName: descriptor.displayName,
      installed: false,
      loginState: 'unknown',
      timedOut: located.timedOut,
      detail: located.detail ?? `PATH 中未找到 ${descriptor.binaries.join(' / ')}`,
      checkedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
    };
  }

  const executablePath = located.path;
  const needsShell = platform === 'win32' && isWindowsBatchFile(executablePath);

  const versionPromise = runner({
    command: executablePath,
    args: [...descriptor.versionArgs],
    timeoutMs,
    env,
    shell: needsShell,
  });

  const loginPromise =
    descriptor.loginArgs && descriptor.classifyLogin
      ? runner({
          command: executablePath,
          args: [...descriptor.loginArgs],
          timeoutMs,
          env,
          shell: needsShell,
        }).then((res) => descriptor.classifyLogin!(res))
      : Promise.resolve<LoginClassification>({
          loginState: 'unknown',
          detail: '该执行者未配置免读取登录态探测',
        });

  const [versionRes, loginRes] = await Promise.all([versionPromise, loginPromise]);

  const version = parseVersionText(versionRes);
  const timedOut = versionRes.timedOut || Boolean(loginRes.timedOut);

  const detailParts: string[] = [];
  if (versionRes.timedOut) {
    detailParts.push(`版本探测超时（${timeoutMs}ms）`);
  }
  if (loginRes.detail) {
    detailParts.push(loginRes.detail);
  }

  return {
    adapterId: descriptor.adapterId,
    displayName: descriptor.displayName,
    installed: true,
    executablePath,
    ...(version ? { version } : {}),
    loginState: loginRes.loginState,
    ...(detailParts.length > 0 ? { detail: detailParts.join('；') } : {}),
    timedOut,
    checkedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
  };
}

/**
 * 并发探测多个执行者，互不阻塞、互不污染环境。
 */
export async function detectAgents(options: DetectAllOptions = {}): Promise<DetectedAgentEntry[]> {
  const rawTargets =
    options.adapterIds && options.adapterIds.length > 0
      ? options.adapterIds
      : options.registry
        ? options.registry.listAdapterIds()
        : ['codex-cli', 'claude-code'];

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const id of rawTargets) {
    const resolved = resolveDetectAdapterId(id);
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    deduped.push(resolved);
  }

  return Promise.all(deduped.map((id) => detectAgent(id, options)));
}
