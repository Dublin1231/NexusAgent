import {
  isPidAlive,
  listWindowsProcesses,
  matchProcessIdentities,
  type ProcessIdentity,
  type ProcessSnapshot,
} from './windowsProcess';

export type PidAliveFn = (pid: number) => boolean;
export type ProcessSnapshotListFn = () => ProcessSnapshot[];

export interface ProcessIdentityOptions {
  isPidAliveFn?: PidAliveFn;
  listProcessSnapshotsFn?: ProcessSnapshotListFn;
}

export interface ProcessIdentityApi {
  capture(pids: readonly (number | null)[]): ProcessIdentity[];
  live(expected: readonly ProcessIdentity[]): ProcessIdentity[];
  isAlive(identity: ProcessIdentity | null): boolean;
}

export function createProcessIdentityApi(
  options: ProcessIdentityOptions = {}
): ProcessIdentityApi {
  const isAlivePid = options.isPidAliveFn ?? isPidAlive;
  const listSnapshots = options.listProcessSnapshotsFn ?? listWindowsProcesses;

  function capture(pids: readonly (number | null)[]): ProcessIdentity[] {
    const wanted = new Set(pids.filter((pid): pid is number => pid !== null));
    if (wanted.size === 0) return [];
    return listSnapshots()
      .filter((row) => wanted.has(row.pid))
      .map((row) => ({ pid: row.pid, createdAt: row.createdAt }));
  }

  function live(expected: readonly ProcessIdentity[]): ProcessIdentity[] {
    const unique = new Map<string, ProcessIdentity>();
    for (const identity of expected) {
      if (!isAlivePid(identity.pid)) continue;
      unique.set(`${identity.pid}:${identity.createdAt}`, identity);
    }
    if (unique.size === 0) return [];

    return matchProcessIdentities([...unique.values()], listSnapshots()).alive.map((row) => ({
      pid: row.pid,
      createdAt: row.createdAt,
    }));
  }

  return {
    capture,
    live,
    isAlive(identity) {
      return identity !== null && live([identity]).length === 1;
    },
  };
}
