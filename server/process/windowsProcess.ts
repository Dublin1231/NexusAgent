import { execFileSync } from 'node:child_process';

export interface ProcessSnapshot {
  pid: number;
  ppid: number;
  name: string;
  commandLine: string;
  createdAt: string;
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

/** 以 PPID 递归；PPID 链已断的孤儿子进程不在结果内（由 Job 保证终止）。 */
export function collectProcessTreePids(rootPid: number): number[] {
  const all = listWindowsProcesses();
  const children = new Map<number, number[]>();
  for (const proc of all) {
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
