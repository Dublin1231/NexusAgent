import {
  isPidAlive,
  listWindowsProcesses,
  matchProcessIdentities,
  type ProcessIdentity,
  type ProcessSnapshot,
} from './windowsProcess';

export type PidAliveFn = (pid: number) => boolean;
export type ProcessSnapshotListFn = () => ProcessSnapshot[];

/** CIM 快照不可读：调用方必须 fail-closed 或标记身份未知，不得伪造身份。 */
export class ProcessIdentityUnavailableError extends Error {
  readonly code = 'PROCESS_IDENTITY_UNAVAILABLE';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ProcessIdentityUnavailableError';
  }
}

export interface ProcessIdentityOptions {
  isPidAliveFn?: PidAliveFn;
  listProcessSnapshotsFn?: ProcessSnapshotListFn;
}

export interface ProcessIdentityApi {
  capture(
    pids: readonly (number | null)[],
    snapshot?: readonly ProcessSnapshot[]
  ): ProcessIdentity[];
  live(
    expected: readonly ProcessIdentity[],
    snapshot?: readonly ProcessSnapshot[]
  ): ProcessIdentity[];
  isAlive(identity: ProcessIdentity | null, snapshot?: readonly ProcessSnapshot[]): boolean;
  /** 读取一次 CIM 快照；失败抛 ProcessIdentityUnavailableError。 */
  snapshot(): ProcessSnapshot[];
}

export function createProcessIdentityApi(
  options: ProcessIdentityOptions = {}
): ProcessIdentityApi {
  const isAlivePid = options.isPidAliveFn ?? isPidAlive;
  const listSnapshots = options.listProcessSnapshotsFn ?? listWindowsProcesses;

  function snapshot(): ProcessSnapshot[] {
    try {
      return listSnapshots();
    } catch (err) {
      throw new ProcessIdentityUnavailableError(
        `无法读取进程快照（CIM）：${err instanceof Error ? err.message : String(err)}`,
        { cause: err }
      );
    }
  }

  function capture(
    pids: readonly (number | null)[],
    rows?: readonly ProcessSnapshot[]
  ): ProcessIdentity[] {
    const wanted = new Set(pids.filter((pid): pid is number => pid !== null));
    if (wanted.size === 0) return [];
    return (rows ?? snapshot())
      .filter((row) => wanted.has(row.pid))
      .map((row) => ({ pid: row.pid, createdAt: row.createdAt }));
  }

  function live(
    expected: readonly ProcessIdentity[],
    rows?: readonly ProcessSnapshot[]
  ): ProcessIdentity[] {
    const unique = new Map<string, ProcessIdentity>();
    for (const identity of expected) {
      if (!isAlivePid(identity.pid)) continue;
      unique.set(`${identity.pid}:${identity.createdAt}`, identity);
    }
    if (unique.size === 0) return [];

    return matchProcessIdentities([...unique.values()], rows ?? snapshot()).alive.map((row) => ({
      pid: row.pid,
      createdAt: row.createdAt,
    }));
  }

  return {
    capture,
    live,
    snapshot,
    isAlive(identity, rows) {
      return identity !== null && live([identity], rows).length === 1;
    },
  };
}

/** 确认窗口内读取 CIM 的最小间隔：避免 50ms 轮询把 CIM 放大到每 15 秒约 300 次。 */
export const IDENTITY_SNAPSHOT_INTERVAL_MS = 250;

export interface ProcessIdentityWatcherOptions {
  isPidAliveFn?: PidAliveFn;
  snapshotIntervalMs?: number;
  now?: () => number;
}

export interface ProcessIdentityWatcher {
  /** 已读取的 CIM 快照次数，用于测试与诊断。 */
  readonly snapshotCalls: number;
  /**
   * 先用廉价的 isPidAlive 预检；只有仍有 PID 存活时才按 >=250ms 的间隔读取一次快照，
   * 本轮全部身份共用这一份快照。未到采样间隔时沿用上一轮结论（仍视为存活）。
   */
  poll(pids: readonly number[], expected: readonly ProcessIdentity[]): ProcessIdentity[];
}

export function createProcessIdentityWatcher(
  api: ProcessIdentityApi,
  options: ProcessIdentityWatcherOptions = {}
): ProcessIdentityWatcher {
  const isAlivePid = options.isPidAliveFn ?? isPidAlive;
  const interval = Math.max(
    IDENTITY_SNAPSHOT_INTERVAL_MS,
    options.snapshotIntervalMs ?? IDENTITY_SNAPSHOT_INTERVAL_MS
  );
  const clock = options.now ?? Date.now;
  let lastSnapshotAt: number | null = null;
  let calls = 0;

  return {
    get snapshotCalls() {
      return calls;
    },
    poll(pids, expected) {
      if (!pids.some((pid) => isAlivePid(pid))) return [];
      const now = clock();
      if (lastSnapshotAt !== null && now - lastSnapshotAt < interval) {
        return [...expected];
      }
      lastSnapshotAt = now;
      calls += 1;
      return api.live(expected, api.snapshot());
    },
  };
}
