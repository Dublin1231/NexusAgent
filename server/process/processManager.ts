import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SqlDatabase } from '../db/driver';
import { buildAgentEnv } from './envWhitelist';
import {
  AgentProcessTreeLeakError,
  ProcessTreeUnverifiedError,
} from './errors';
import {
  deletePidRecord,
  hashCommandLine,
  pidFilePath,
  readPidRecords,
  safeRunId,
  writePidRecord,
  type PidRecord,
} from './pidFile';
import { resolveNativeExecutable } from './resolveExecutable';
import {
  createProcessIdentityApi,
  type ProcessIdentityApi,
} from './processIdentity';
import {
  collectProcessTreePids,
  isPidAlive,
  readProcessSnapshot,
  terminateProcess,
  type ProcessIdentity,
  type ProcessSnapshot,
} from './windowsProcess';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROCGUARD_PATH = path.resolve(MODULE_DIR, '../../tools/procguard/bin/nexus-procguard.exe');
const JOB_INFO_TIMEOUT_MS = 10_000;
const DEFAULT_GRACE_MS = 5_000;
const DEFAULT_CONFIRM_MS = 15_000;

export type SpawnLike = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface ProcessManagerOptions {
  /** 应用数据目录：pids\<runId>.json 与 process-jobs\<runId>.json 都在其下。 */
  dataDir: string;
  procguardPath?: string;
  db?: SqlDatabase;
  platform?: NodeJS.Platform;
  spawnFn?: SpawnLike;
  now?: () => Date;
  terminateProcessFn?: (pid: number) => void;
  isPidAliveFn?: (pid: number) => boolean;
  listProcessSnapshotsFn?: () => ProcessSnapshot[];
}

export interface SpawnAgentOptions {
  runId: string;
  /** 命令名（codex / claude）或明确的 shim/exe 路径。 */
  command: string;
  args?: string[];
  cwd?: string;
  /** 调用方显式注入的变量（白名单之外，如 CODEX_HOME、网关假 key）。 */
  env?: Record<string, string>;
}

export interface AgentExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

/** procguard job-info 的只读视图（BE-310c）。 */
export interface JobMembers {
  memberPids: number[];
  memberCount: number;
  seq: number;
  updatedAt: number;
  refreshFailures: number;
}

export interface GracefulStopOptions {
  /** 协议层中断回调（适配器 stop / interrupt）。 */
  interrupt: () => void | Promise<void>;
  /** 默认 5000ms（架构 §7.1）。 */
  graceMs?: number;
  /** 默认 15000ms（架构 §7.1）。 */
  confirmMs?: number;
}

export interface GracefulStopResult {
  forced: boolean;
  exitCode: number | null;
  leftoverPids: number[];
}

export interface ReconcileOptions {
  dataDir: string;
  platform?: NodeJS.Platform;
  confirmMs?: number;
  terminateProcessFn?: (pid: number) => void;
  isPidAliveFn?: (pid: number) => boolean;
  listProcessSnapshotsFn?: () => ProcessSnapshot[];
}

export interface ReconcileResult {
  runId: string;
  pid: number;
  action: 'killed' | 'cleaned';
  reason: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Linux 用 /proc/<pid>/cmdline 复核；其他 POSIX 无此接口时返回 null（只清文件）。 */
function readPosixCommandLine(pid: number): string | null {
  try {
    return fs
      .readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      .split('\0')
      .filter(Boolean)
      .join(' ');
  } catch {
    return null;
  }
}

export class ManagedAgentProcess {
  readonly pidFilePath: string;
  readonly exited: Promise<AgentExit>;

  private settleExit!: (value: AgentExit) => void;
  private exitInfo: AgentExit | null = null;
  private disposed = false;

  constructor(
    readonly runId: string,
    readonly pid: number,
    readonly guardPid: number | null,
    readonly commandHash: string,
    readonly startedAt: string,
    readonly child: ChildProcess,
    private readonly dataDir: string,
    private readonly platform: NodeJS.Platform,
    private readonly jobInfoPath: string | null,
    private readonly rootIdentity: ProcessIdentity | null,
    private readonly guardIdentity: ProcessIdentity | null,
    private readonly identityApi: ProcessIdentityApi,
    private readonly terminateProcessFn: (pid: number) => void
  ) {
    this.pidFilePath = pidFilePath(dataDir, runId);
    this.exited = new Promise<AgentExit>((resolve) => {
      this.settleExit = resolve;
    });
    if (child.exitCode !== null || child.signalCode !== null) {
      // 极短命的进程可能在 pid 文件写出前就已退出。
      this.handleClose(child.exitCode, child.signalCode);
    } else {
      child.once('close', (code, signal) => this.handleClose(code, signal));
    }
  }

  private handleClose(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitInfo) return;
    this.exitInfo = { code, signal };
    deletePidRecord(this.dataDir, this.runId);
    this.settleExit(this.exitInfo);
  }

  /** 删除 job-info 文件；进程退出后文件保留，供运行期/事后取证读取。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.jobInfoPath) fs.rmSync(this.jobInfoPath, { force: true });
  }

  async forceKill(): Promise<void> {
    if (this.platform === 'win32') {
      if (this.identityApi.isAlive(this.guardIdentity)) {
        this.terminateProcessFn(this.guardPid!);
      } else if (this.identityApi.isAlive(this.rootIdentity)) {
        this.terminateProcessFn(this.pid);
      }
      return;
    }
    try {
      process.kill(-this.pid, 'SIGKILL');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
    }
  }

  async stop(options: GracefulStopOptions): Promise<GracefulStopResult> {
    const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
    const confirmMs = options.confirmMs ?? DEFAULT_CONFIRM_MS;

    try {
      await options.interrupt();
    } catch {
      // 中断回调无效时继续走强杀，避免停在半途。
    }

    if (await this.waitForExit(graceMs)) {
      this.dispose();
      return { forced: false, exitCode: this.exitInfo?.code ?? this.child.exitCode, leftoverPids: [] };
    }

    const watched =
      this.platform === 'win32'
        ? [...new Set([this.pid, this.guardPid, ...collectProcessTreePids(this.pid)].filter(
            (pid): pid is number => pid !== null
          ))]
        : [this.pid];
    const watchedIdentities =
      this.platform === 'win32'
        ? [
            ...(this.guardIdentity ? [this.guardIdentity] : []),
            ...(this.rootIdentity ? [this.rootIdentity] : []),
            ...this.identityApi.capture(
              watched.filter((pid) => pid !== this.pid && pid !== this.guardPid)
            ),
          ]
        : [];
    if (
      this.platform === 'win32' &&
      this.exitInfo === null &&
      this.rootIdentity === null &&
      this.guardIdentity === null
    ) {
      throw new AgentProcessTreeLeakError([this.pid]);
    }

    await this.forceKill();

    const deadline = Date.now() + confirmMs;
    while (Date.now() < deadline) {
      if (this.platform === 'win32') {
        if (this.identityApi.live(watchedIdentities).length === 0) {
          this.dispose();
          return {
            forced: true,
            exitCode: this.exitInfo?.code ?? this.child.exitCode,
            leftoverPids: [],
          };
        }
      } else {
        const leftover = watched.filter(isPidAlive);
        if (leftover.length === 0 && this.exitInfo !== null) {
          this.dispose();
          return { forced: true, exitCode: this.exitInfo.code, leftoverPids: [] };
        }
      }
      await sleep(50);
    }

    if (this.platform === 'win32' && this.identityApi.isAlive(this.guardIdentity)) {
      throw new AgentProcessTreeLeakError([this.guardPid!]);
    }

    if (this.platform === 'win32') {
      const leftover = this.identityApi.live(watchedIdentities);
      if (leftover.length === 0) {
        this.dispose();
        return {
          forced: true,
          exitCode: this.exitInfo?.code ?? this.child.exitCode,
          leftoverPids: [],
        };
      }
      throw new AgentProcessTreeLeakError(
        leftover.map((identity) => identity.pid)
      );
    }

    const leftover = watched.filter(isPidAlive);
    if (leftover.length > 0 || this.exitInfo === null) {
      throw new AgentProcessTreeLeakError(leftover.length > 0 ? leftover : [this.pid]);
    }
    return { forced: true, exitCode: this.exitInfo.code, leftoverPids: [] };
  }

  private async waitForExit(timeoutMs: number): Promise<boolean> {
    if (this.exitInfo) return true;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    const result = await Promise.race([this.exited.then(() => true), timeout]);
    if (timer) clearTimeout(timer);
    return result;
  }
}

export class ProcessManager {
  private readonly dataDir: string;
  private readonly procguardPath: string;
  private readonly db?: SqlDatabase;
  private readonly platform: NodeJS.Platform;
  private readonly spawnFn: SpawnLike;
  private readonly now: () => Date;
  private readonly identityApi: ProcessIdentityApi;
  private readonly terminateProcessFn: (pid: number) => void;

  constructor(options: ProcessManagerOptions) {
    this.dataDir = options.dataDir;
    this.procguardPath = options.procguardPath ?? DEFAULT_PROCGUARD_PATH;
    this.db = options.db;
    this.platform = options.platform ?? process.platform;
    this.spawnFn = options.spawnFn ?? (nodeSpawn as SpawnLike);
    this.now = options.now ?? (() => new Date());
    this.identityApi = createProcessIdentityApi(options);
    this.terminateProcessFn = options.terminateProcessFn ?? terminateProcess;
  }

  async spawnAgent(options: SpawnAgentOptions): Promise<ManagedAgentProcess> {
    const executable = resolveNativeExecutable(options.command, this.platform);
    const args = options.args ?? [];
    const env = buildAgentEnv(options.env ?? {}, process.env, this.platform);
    const cwd = options.cwd ?? process.cwd();

    if (this.platform === 'win32') {
      return this.spawnWithProcguard(options.runId, executable, args, cwd, env);
    }
    return this.spawnPosix(options.runId, executable, args, cwd, env);
  }

  private async spawnWithProcguard(
    runId: string,
    executable: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv
  ): Promise<ManagedAgentProcess> {
    if (!fs.existsSync(this.procguardPath)) {
      throw new ProcessTreeUnverifiedError(
        `nexus-procguard.exe 不存在，拒绝拉起 Agent（fail-closed）：${this.procguardPath}`
      );
    }

    const jobInfoPath = this.jobInfoFilePath(runId);
    fs.mkdirSync(path.dirname(jobInfoPath), { recursive: true });
    fs.rmSync(jobInfoPath, { force: true });

    const guardArgs = [
      '--parent-pid',
      String(process.pid),
      '--job-info-file',
      jobInfoPath,
      '--job-info-interval-ms',
      '1000',
      '--',
      executable,
      ...args,
    ];
    const child = this.spawnFn(this.procguardPath, guardArgs, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const guardIdentity = child.pid === undefined
      ? null
      : this.identityApi.capture([child.pid])[0] ?? null;

    let rootPid: number;
    try {
      rootPid = await this.awaitJobInfo(child, jobInfoPath);
    } catch (err) {
      if (this.identityApi.isAlive(guardIdentity)) {
        this.terminateProcessFn(guardIdentity!.pid);
      }
      fs.rmSync(jobInfoPath, { force: true });
      throw err;
    }

    const snapshot = readProcessSnapshot(rootPid);
    const commandLine = snapshot?.commandLine ?? [executable, ...args].join(' ');
    const commandHash = hashCommandLine(commandLine);
    const startedAt = snapshot?.createdAt ?? this.now().toISOString();
    const rootIdentity: ProcessIdentity | null = snapshot
      ? { pid: snapshot.pid, createdAt: snapshot.createdAt }
      : null;
    const record: PidRecord & { guardCreatedAt: string | null } = {
      version: 1,
      runId,
      pid: rootPid,
      guardPid: child.pid ?? null,
      guardCreatedAt: guardIdentity?.createdAt ?? null,
      executable,
      commandHash,
      startedAt,
      recordedAt: this.now().toISOString(),
    };
    writePidRecord(this.dataDir, record);
    this.writeRunPid(runId, rootPid);

    return new ManagedAgentProcess(
      runId,
      rootPid,
      child.pid ?? null,
      commandHash,
      startedAt,
      child,
      this.dataDir,
      this.platform,
      jobInfoPath,
      rootIdentity,
      guardIdentity,
      this.identityApi,
      this.terminateProcessFn
    );
  }

  private async spawnPosix(
    runId: string,
    executable: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv
  ): Promise<ManagedAgentProcess> {
    const child = this.spawnFn(executable, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (child.pid === undefined) {
      throw new ProcessTreeUnverifiedError(`无法启动进程：${executable}`);
    }
    const commandHash = hashCommandLine([executable, ...args].join(' '));
    const startedAt = this.now().toISOString();
    writePidRecord(this.dataDir, {
      version: 1,
      runId,
      pid: child.pid,
      guardPid: null,
      executable,
      commandHash,
      startedAt,
      recordedAt: startedAt,
    });
    this.writeRunPid(runId, child.pid);
    return new ManagedAgentProcess(
      runId,
      child.pid,
      null,
      commandHash,
      startedAt,
      child,
      this.dataDir,
      this.platform,
      null,
      null,
      null,
      this.identityApi,
      this.terminateProcessFn
    );
  }

  private writeRunPid(runId: string, pid: number): void {
    if (!this.db) return;
    this.db.prepare('UPDATE runs SET pid = ? WHERE id = ?').run(pid, runId);
  }

  private jobInfoFilePath(runId: string): string {
    return path.join(this.dataDir, 'process-jobs', `${safeRunId(runId)}.json`);
  }

  /**
   * 只读取 procguard 周期性写入的 job-info 快照。
   * 文件缺失或损坏时返回 null（不抛错）；运行结束后文件仍保留，直到 dispose。
   */
  readJobMembers(runId: string): JobMembers | null {
    let parsed: Partial<JobMembers>;
    try {
      parsed = JSON.parse(fs.readFileSync(this.jobInfoFilePath(runId), 'utf8')) as Partial<JobMembers>;
    } catch {
      return null;
    }
    if (
      !Array.isArray(parsed.memberPids) ||
      typeof parsed.memberCount !== 'number' ||
      typeof parsed.seq !== 'number' ||
      typeof parsed.updatedAt !== 'number'
    ) {
      return null;
    }
    return {
      memberPids: parsed.memberPids.filter(
        (pid): pid is number => Number.isInteger(pid) && pid > 0
      ),
      memberCount: parsed.memberCount,
      seq: parsed.seq,
      updatedAt: parsed.updatedAt,
      refreshFailures:
        typeof parsed.refreshFailures === 'number' &&
        Number.isFinite(parsed.refreshFailures) &&
        parsed.refreshFailures >= 0
          ? parsed.refreshFailures
          : 0,
    };
  }

  /**
   * procguard 在校验 Job、写 job-info 之后才 ResumeThread。
   * 文件出现即证明“Agent 出生即在 Job 内”；在此之前退出/报错一律 fail-closed。
   */
  private async awaitJobInfo(child: ChildProcess, jobInfoPath: string): Promise<number> {
    const deadline = Date.now() + JOB_INFO_TIMEOUT_MS;
    let spawnError: Error | undefined;
    child.once('error', (err) => {
      spawnError = err;
    });

    while (Date.now() < deadline) {
      if (spawnError) {
        throw new ProcessTreeUnverifiedError(
          `nexus-procguard.exe 启动失败（fail-closed）：${spawnError.message}`,
          { cause: spawnError }
        );
      }
      if (fs.existsSync(jobInfoPath)) {
        let info: {
          rootPid?: number;
          rootInJob?: boolean;
          hasKillOnJobClose?: boolean;
          hasBreakawayOk?: boolean;
          hasSilentBreakawayOk?: boolean;
        };
        try {
          info = JSON.parse(fs.readFileSync(jobInfoPath, 'utf8'));
        } catch (err) {
          throw new ProcessTreeUnverifiedError(
            `nexus-procguard.exe job-info 无法解析（fail-closed）：${jobInfoPath}`,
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
        return info.rootPid;
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new ProcessTreeUnverifiedError(
          `nexus-procguard.exe 在验证 Job 前退出（code=${child.exitCode}），拒绝降级 spawn`
        );
      }
      await sleep(20);
    }
    throw new ProcessTreeUnverifiedError('等待 nexus-procguard.exe Job 校验超时（fail-closed）');
  }
}

/**
 * ReconcileService 的 §7.3 第 1 步：pid 与命令行哈希都匹配才结束整棵树；
 * 不匹配只删 pid 文件，不杀进程。本函数不接入启动流程。
 */
export async function reconcilePidRecords(options: ReconcileOptions): Promise<ReconcileResult[]> {
  const platform = options.platform ?? process.platform;
  const confirmMs = options.confirmMs ?? DEFAULT_CONFIRM_MS;
  const identityApi = createProcessIdentityApi(options);
  const terminateProcessFn = options.terminateProcessFn ?? terminateProcess;
  const results: ReconcileResult[] = [];

  for (const { file, record } of readPidRecords(options.dataDir)) {
    if (!record || typeof record.pid !== 'number' || typeof record.commandHash !== 'string') {
      fs.rmSync(file, { force: true });
      continue;
    }

    if (platform !== 'win32') {
      if (!isPidAlive(record.pid)) {
        fs.rmSync(file, { force: true });
        results.push({
          runId: record.runId,
          pid: record.pid,
          action: 'cleaned',
          reason: '进程已不存在',
        });
        continue;
      }
      const commandLine = readPosixCommandLine(record.pid);
      if (commandLine === null || hashCommandLine(commandLine) !== record.commandHash) {
        fs.rmSync(file, { force: true });
        results.push({
          runId: record.runId,
          pid: record.pid,
          action: 'cleaned',
          reason: 'pid 或命令行哈希不匹配（无法读取 /proc 时不做判定）',
        });
        continue;
      }
      try {
        process.kill(-record.pid, 'SIGKILL');
      } catch {
        // 进程组可能已退出。
      }
      fs.rmSync(file, { force: true });
      results.push({ runId: record.runId, pid: record.pid, action: 'killed', reason: 'POSIX 进程组' });
      continue;
    }

    if (typeof record.startedAt !== 'string') {
      fs.rmSync(file, { force: true });
      results.push({
        runId: record.runId,
        pid: record.pid,
        action: 'cleaned',
        reason: '缺少 root createdAt',
      });
      continue;
    }

    const rootIdentity: ProcessIdentity = { pid: record.pid, createdAt: record.startedAt };
    if (!identityApi.isAlive(rootIdentity)) {
      fs.rmSync(file, { force: true });
      results.push({
        runId: record.runId,
        pid: record.pid,
        action: 'cleaned',
        reason: '进程身份已不存在或 PID 已复用',
      });
      continue;
    }

    const snapshot = readProcessSnapshot(record.pid);
    if (!snapshot || hashCommandLine(snapshot.commandLine) !== record.commandHash) {
      fs.rmSync(file, { force: true });
      results.push({
        runId: record.runId,
        pid: record.pid,
        action: 'cleaned',
        reason: 'pid 或命令行哈希不匹配（可能已复用）',
      });
      continue;
    }

    const guardCreatedAt = (record as PidRecord & { guardCreatedAt?: unknown }).guardCreatedAt;
    const guardIdentity =
      record.guardPid !== null && typeof guardCreatedAt === 'string'
        ? { pid: record.guardPid, createdAt: guardCreatedAt }
        : null;
    if (guardIdentity !== null && identityApi.isAlive(guardIdentity)) {
      terminateProcessFn(guardIdentity.pid);
    } else {
      terminateProcessFn(record.pid);
    }
    const deadline = Date.now() + confirmMs;
    while (Date.now() < deadline && identityApi.isAlive(rootIdentity)) {
      await sleep(50);
    }
    fs.rmSync(file, { force: true });
    results.push({
      runId: record.runId,
      pid: record.pid,
      action: 'killed',
      reason: 'pid + 命令行哈希匹配，Job 关闭',
    });
  }
  return results;
}
