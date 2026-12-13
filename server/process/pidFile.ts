import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface PidRecord {
  version: 1;
  runId: string;
  pid: number;
  guardPid: number | null;
  /**
   * procguard 进程的 createdAt。旧记录可能缺失；缺失时不得按裸 PID 终止 guard，
   * 只能依赖 pid + startedAt 校验过的 root 终止后由 Job 关闭收尾。
   */
  guardCreatedAt?: string | null;
  executable: string;
  commandHash: string;
  /** root 的 createdAt；拿不到 CIM 快照时为 null（身份未知，不得据此终止进程）。 */
  startedAt: string | null;
  /** 启动时无法确认 root 身份（快照缺失或不可读）；身份未知的记录在 reconcile 中保留为遗留。 */
  identityUnknown?: boolean;
  recordedAt: string;
}

export const PIDS_DIR_NAME = 'pids';

export function safeRunId(runId: string): string {
  return runId.replace(/[^A-Za-z0-9._-]/g, '_');
}

export function pidFilePath(dataDir: string, runId: string): string {
  return path.join(dataDir, PIDS_DIR_NAME, `${safeRunId(runId)}.json`);
}

/** 命令行哈希只做 trim 归一：同一进程在 CIM 中的 CommandLine 前后一致。 */
export function hashCommandLine(commandLine: string): string {
  return crypto.createHash('sha256').update(commandLine.trim()).digest('hex');
}

export function writePidRecord(dataDir: string, record: PidRecord): string {
  const file = pidFilePath(dataDir, record.runId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  return file;
}

export function deletePidRecord(dataDir: string, runId: string): void {
  fs.rmSync(pidFilePath(dataDir, runId), { force: true });
}

export function readPidRecord(file: string): PidRecord {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as PidRecord;
}

/** 读取所有 pids\*.json；损坏或字段不全的记录原样返回给调用方清理。 */
export function readPidRecords(dataDir: string): { file: string; record: PidRecord | null }[] {
  const dir = path.join(dataDir, PIDS_DIR_NAME);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith('.json'))
    .map((name) => {
      const file = path.join(dir, name);
      try {
        return { file, record: readPidRecord(file) };
      } catch {
        return { file, record: null };
      }
    });
}
