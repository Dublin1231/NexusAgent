import type { SqlDatabase } from '../db/driver';
import type { Outbox } from './outbox';

/**
 * SSE 事件中心（OQ-07）：
 * - 每条领域状态事件在同一事务内写入 sse_log（published = 0），由 Outbox 在提交后发布并置 published = 1；
 * - 内存窗口：最近 5 分钟或 2048 条（先到为准）；磁盘 sse_log 保留 7 天；
 * - 续传：Last-Event-ID 在内存窗口内 → 内存重放；在磁盘保留期内 → 磁盘重放；更早 → 40903 REVISION_GAP。
 * 只推送“哪个聚合发生了什么”，不推送业务数据本身；前端收到后按需重新拉取。
 */
export interface StreamEvent {
  revision: number;
  aggregateType: string;
  aggregateId: string;
  goalId: string | null;
  eventType: string;
  sequence: number;
  actorType: string;
  createdAt: string;
}

export interface EventHubOptions {
  memoryWindowMs?: number;
  memoryMaxEvents?: number;
  diskRetentionMs?: number;
  now?: () => number;
}

const AGGREGATE_BY_TABLE: Record<string, { type: string; goalSql: string | null }> = {
  project_state_events: { type: 'project', goalSql: null },
  goal_state_events: { type: 'goal', goalSql: 'SELECT id AS goal_id FROM goals WHERE id = ?' },
  task_state_events: { type: 'task', goalSql: 'SELECT goal_id FROM tasks WHERE id = ?' },
  approval_state_events: { type: 'approval', goalSql: 'SELECT goal_id FROM approvals WHERE id = ?' },
  run_state_events: { type: 'run', goalSql: 'SELECT goal_id FROM runs WHERE id = ?' },
  evidence_state_events: { type: 'evidence', goalSql: 'SELECT goal_id FROM evidence WHERE id = ?' },
  worktree_state_events: { type: 'worktree', goalSql: 'SELECT goal_id FROM worktrees WHERE id = ?' },
};

export class RevisionGapError extends Error {
  constructor(public readonly requested: number, public readonly oldestAvailable: number | null, public readonly latestRevision: number) {
    super(`Last-Event-ID ${requested} 超出重放窗口`);
  }
}

type Listener = (e: StreamEvent) => void;

export class EventHub {
  private memory: StreamEvent[] = [];
  private listeners = new Set<Listener>();
  private outbox: Outbox | null = null;
  readonly memoryWindowMs: number;
  readonly memoryMaxEvents: number;
  readonly diskRetentionMs: number;
  private readonly now: () => number;

  constructor(private readonly db: SqlDatabase, opts: EventHubOptions = {}) {
    this.memoryWindowMs = opts.memoryWindowMs ?? 5 * 60_000;
    this.memoryMaxEvents = opts.memoryMaxEvents ?? 2048;
    this.diskRetentionMs = opts.diskRetentionMs ?? 7 * 24 * 60 * 60_000;
    this.now = opts.now ?? Date.now;
  }

  get latestRevision(): number {
    return Number(this.db.prepare('SELECT COALESCE(MAX(id), 0) AS r FROM sse_log').get<{ r: number }>()?.r ?? 0);
  }

  get memorySize() {
    return this.memory.length;
  }

  /** 由 createOutbox 接线；没有 Outbox 时 record 直接抛错，避免事件静默丢失 */
  attachOutbox(outbox: Outbox) {
    this.outbox = outbox;
  }

  /** 由 appendStateEvent 在事务内调用：只写库，不做 I/O、不发布 */
  record(table: string, input: { aggregateId: string; eventType: string; sequence: number; actorType: string }) {
    const meta = AGGREGATE_BY_TABLE[table];
    if (!meta) return;
    const goalId = meta.goalSql
      ? (this.db.prepare(meta.goalSql).get<{ goal_id: string | null }>(input.aggregateId)?.goal_id ?? null)
      : null;
    const createdAt = new Date(this.now()).toISOString();
    this.db
      .prepare(
        'INSERT INTO sse_log (aggregate_type, aggregate_id, goal_id, event_type, sequence, actor_type, created_at, published) VALUES (?, ?, ?, ?, ?, ?, ?, 0)'
      )
      .run(meta.type, input.aggregateId, goalId, input.eventType, input.sequence, input.actorType, createdAt);
    if (!this.outbox) throw new Error('EventHub 未接入 Outbox，状态事件无法发布');
    this.outbox.scheduleAfterCommit();
  }

  /** 只允许 Outbox 在事务提交后调用；SSE 事件 ID 即 sse_log.id */
  publish(ev: StreamEvent) {
    this.memory.push(ev);
    this.trimMemory();
    for (const l of this.listeners) l(ev);
  }

  private trimMemory() {
    const cutoff = this.now() - this.memoryWindowMs;
    while (this.memory.length > 0 && (this.memory.length > this.memoryMaxEvents || Date.parse(this.memory[0].createdAt) < cutoff)) {
      this.memory.shift();
    }
  }

  /** 返回 lastEventId 之后的事件；超出窗口抛 RevisionGapError */
  replaySince(lastEventId: number, filter: (e: StreamEvent) => boolean = () => true): { events: StreamEvent[]; source: 'memory' | 'disk' | 'none' } {
    const latest = this.latestRevision;
    if (lastEventId >= latest) return { events: [], source: 'none' };
    this.trimMemory();
    const firstInMemory = this.memory[0]?.revision;
    if (firstInMemory !== undefined && lastEventId + 1 >= firstInMemory) {
      return { events: this.memory.filter((e) => e.revision > lastEventId && filter(e)), source: 'memory' };
    }
    const diskCutoff = new Date(this.now() - this.diskRetentionMs).toISOString();
    const oldest = this.db
      .prepare('SELECT MIN(id) AS id FROM sse_log WHERE created_at >= ?')
      .get<{ id: number | null }>(diskCutoff)?.id;
    if (oldest === null || oldest === undefined || lastEventId + 1 < Number(oldest)) {
      throw new RevisionGapError(lastEventId, oldest === null || oldest === undefined ? null : Number(oldest), latest);
    }
    const rows = this.db.prepare('SELECT * FROM sse_log WHERE id > ? ORDER BY id').all<any>(lastEventId);
    const events = rows
      .map((r) => ({
        revision: Number(r.id),
        aggregateType: r.aggregate_type,
        aggregateId: r.aggregate_id,
        goalId: r.goal_id,
        eventType: r.event_type,
        sequence: Number(r.sequence),
        actorType: r.actor_type,
        createdAt: r.created_at,
      }))
      .filter(filter);
    return { events, source: 'disk' };
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** 清理超过 7 天的磁盘重放日志（领域状态事件不受影响） */
  pruneDisk(): number {
    const cutoff = new Date(this.now() - this.diskRetentionMs).toISOString();
    return this.db.prepare('DELETE FROM sse_log WHERE created_at < ?').run(cutoff).changes;
  }
}

export interface PruneScheduleOptions {
  intervalMs?: number;
  setIntervalFn?: typeof setInterval;
  clearIntervalFn?: typeof clearInterval;
}

/** 启动时立即清理一次，之后默认每小时清理；unref 避免阻止进程退出 */
export function startPruneSchedule(hub: EventHub, opts: PruneScheduleOptions = {}): () => void {
  hub.pruneDisk();
  const timer = (opts.setIntervalFn ?? setInterval)(() => hub.pruneDisk(), opts.intervalMs ?? 60 * 60_000);
  (timer as unknown as { unref?: () => void }).unref?.();
  return () => (opts.clearIntervalFn ?? clearInterval)(timer);
}

const hubs = new WeakMap<SqlDatabase, EventHub>();
export function attachEventHub(db: SqlDatabase, hub: EventHub) {
  hubs.set(db, hub);
}
export function getEventHub(db: SqlDatabase): EventHub | undefined {
  return hubs.get(db);
}
