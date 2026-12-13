import { execFileSync } from 'node:child_process';

export interface ProcessSnapshot {
  pid: number;
  ppid: number;
  name: string;
  commandLine: string;
  createdAt: string;
}

export interface ProcessIdentity {
  pid: number;
  createdAt: string;
}

export interface ProcessIdentityMatch {
  alive: ProcessSnapshot[];
  reused: { expected: ProcessIdentity; actual: ProcessSnapshot }[];
}

const PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$list = Get-CimInstance Win32_Process | ForEach-Object {
  [pscustomobject]@{
    pid = [int]$_.ProcessId
    ppid = [int]$_.ParentProcessId
    name = [string]$_.Name
    cmd = [string]$_.CommandLine
    created = $_.CreationDate.ToUniversalTime().ToString('o')
  }
}
@($list) | ConvertTo-Json -Compress
`;

/** 一次性读取全部进程（CIM）。调用方只读，不触碰无关进程。 */
export function listWindowsProcesses(): ProcessSnapshot[] {
  const output = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT],
    { encoding: 'utf8', windowsHide: true, timeout: 30_000 }
  );
  const parsed = JSON.parse(output) as
    | { pid: number; ppid: number; name: string; cmd: string; created: string }[]
    | { pid: number; ppid: number; name: string; cmd: string; created: string };
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return rows.map((row) => ({
    pid: row.pid,
    ppid: row.ppid,
    name: row.name,
    commandLine: row.cmd ?? '',
    createdAt: row.created,
  }));
}

export function readProcessSnapshot(pid: number): ProcessSnapshot | null {
  return listWindowsProcesses().find((p) => p.pid === pid) ?? null;
}

/**
 * 父子进程的 createdAt 都来自同一套 PowerShell ToString('o') UTC 固定格式，
 * 字段宽度一致且按时间递增，可直接按字符串字典序比较，无需反复解析 Date。
 * 父进程必须存在于同一份快照，且创建时间不晚于子进程，否则视为 PID 复用。
 */
export function isGenuineParent(
  parent: ProcessSnapshot | null,
  child: ProcessSnapshot
): boolean {
  return parent !== null && parent.createdAt <= child.createdAt;
}

/** 以 PPID 递归；只沿父子 createdAt 校验通过的边遍历，断链孤儿子进程不在结果内。 */
export function collectProcessTreePidsFromSnapshot(
  rootPid: number,
  snapshot: readonly ProcessSnapshot[]
): number[] {
  const byPid = new Map<number, ProcessSnapshot>();
  for (const proc of snapshot) byPid.set(proc.pid, proc);
  const children = new Map<number, number[]>();
  for (const proc of snapshot) {
    const parent = byPid.get(proc.ppid) ?? null;
    if (!isGenuineParent(parent, proc)) continue;
    const list = children.get(proc.ppid) ?? [];
    list.push(proc.pid);
    children.set(proc.ppid, list);
  }
  const result: number[] = [];
  const queue = [rootPid];
  const seen = new Set<number>();
  while (queue.length > 0) {
    const pid = queue.shift()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    result.push(pid);
    queue.push(...(children.get(pid) ?? []));
  }
  return result;
}

/** 以 PPID 递归；PPID 链已断的孤儿子进程不在结果内（由 Job 保证终止）。 */
export function collectProcessTreePids(rootPid: number): number[] {
  return collectProcessTreePidsFromSnapshot(rootPid, listWindowsProcesses());
}

export function isParentChainBroken(
  child: ProcessSnapshot,
  snapshot: readonly ProcessSnapshot[]
): boolean {
  if (child.ppid === 0) return false;
  const parent = snapshot.find((row) => row.pid === child.ppid) ?? null;
  return !isGenuineParent(parent, child);
}

/**
 * 按 pid + createdAt 比对期望身份与 CIM 快照：
 * 同 pid 同 createdAt 为真实残留；同 pid 不同 createdAt 为 PID 复用；pid 不在快照视为已退出。
 */
export function matchProcessIdentities(
  expected: readonly ProcessIdentity[],
  snapshot: readonly ProcessSnapshot[]
): ProcessIdentityMatch {
  const actualByPid = new Map(snapshot.map((row) => [row.pid, row]));
  const alive: ProcessSnapshot[] = [];
  const reused: ProcessIdentityMatch['reused'] = [];
  for (const identity of expected) {
    const actual = actualByPid.get(identity.pid);
    if (!actual) continue;
    if (actual.createdAt === identity.createdAt) {
      alive.push(actual);
    } else {
      reused.push({ expected: identity, actual });
    }
  }
  return { alive, reused };
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** TerminateProcess（Windows 无信号语义）。只允许传入本进程记录过的 pid。 */
export function terminateProcess(pid: number): void {
  try {
    process.kill(pid);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
}
