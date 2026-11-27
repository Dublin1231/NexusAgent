import type { SqlDatabase } from '../db/driver';
import { attachEventHub, type EventHub, type StreamEvent } from './eventHub';

/**
 * 事件 Outbox（架构 §3.3）：
 * - 业务事务内：appendStateEvent 写 *_state_events 与 sse_log（published = 0），enqueueEffect 写 outbox_effects；
 *   事务内不做任何 I/O（spawn / git / 网络 / hub.publish）。
 * - 事务提交后：flush() 按 sse_log.id 顺序发布，逐条置 published = 1。
 * - 启动时（监听端口之前）：recover() 补发 published = 0 的行，并按类别恢复未完成的副作用。
 *
 * 副作用必须显式声明类别，未声明的不准进队列：
 * - replayable（可重放）：重启后重新排队执行，实现必须幂等；
 * - process_bound（绑定进程）：重启后取消并写明原因，取消记录与终结 run 的状态事件在同一事务提交。
 *
 * 命令回执只表示意图已提交；API 层不得等待副作用完成。
 */

export type EffectCategory = 'replayable' | 'process_bound';
export type EffectStatus = 'pending' | 'running' | 'done' | 'cancelled';

export const PROCESS_LOSS_REASON = '应用关闭时进程丢失，绑定进程的副作用已取消';

export class EffectDeclarationError extends Error {}
export class EffectRecoveryError extends Error {}

export interface OutboxEffect {
  id: number;
  effectType: string;
  category: EffectCategory;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  status: EffectStatus;
  cancelReason: string | null;
  attemptCount: number;
  createdAt: string;
  updatedAt: string;
}

export type EffectRunner = (effect: OutboxEffect) => void | Promise<void>;

export interface EffectDefinition {
  category: EffectCategory;
  run: EffectRunner;
}

export interface EnqueueEffectInput {
  effectType: string;
  /** 必须显式声明；未声明或与注册类别不一致时入队直接抛错 */
  category: EffectCategory;
  aggregateType: string;
  aggregateId: string;
  payload?: Record<string, unknown>;
}

export interface OutboxOptions {
  /** 默认 true；测试可关闭以模拟“事务已提交、flush 前进程崩溃” */
  autoFlush?: boolean;
  /** 默认 true；测试可关闭以模拟“副作用尚未执行就崩溃” */
  autoDispatchEffects?: boolean;
}

export interface RecoverOptions {
  /** 绑定进程类副作用取消时，在同一事务里写终结 run 的状态事件（BE-307 接入） */
  cancelProcessBound?: (db: SqlDatabase, effect: OutboxEffect, reason: string) => void;
  reason?: string;
  /** 默认 true：恢复完成后重新执行可重放类副作用 */
  runReplayable?: boolean;
}

export interface RecoverResult {
  republished: number;
  requeued: number;
  cancelled: number;
}

function isEffectCategory(value: unknown): value is EffectCategory {
  return value === 'replayable' || value === 'process_bound';
}

function toStreamEvent(row: any): StreamEvent {
  return {
    revision: Number(row.id),
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    goalId: row.goal_id,
    eventType: row.event_type,
    sequence: Number(row.sequence),
    actorType: row.actor_type,
    createdAt: row.created_at,
  };
}

function toEffect(row: any): OutboxEffect {
  return {
    id: Number(row.id),
    effectType: row.effect_type,
    category: row.category,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    payload: JSON.parse(row.payload_json),
    status: row.status,
    cancelReason: row.cancel_reason,
    attemptCount: Number(row.attempt_count),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class Outbox {
  private readonly handlers = new Map<string, EffectDefinition>();
  private inFlight: Promise<void> | null = null;
  /** recover 期间禁止 afterCommit 触发 drain，否则会抢在执行取消之前跑掉绑定进程类副作用 */
  private recovering = false;
  private readonly autoFlush: boolean;
  private readonly autoDispatchEffects: boolean;

  constructor(
    private readonly db: SqlDatabase,
    private readonly hub: EventHub,
    opts: OutboxOptions = {}
  ) {
    this.autoFlush = opts.autoFlush ?? true;
    this.autoDispatchEffects = opts.autoDispatchEffects ?? true;
  }

  /** 声明副作用类型与类别；重复声明同一类型会覆盖（用于测试或后续任务接管） */
  registerEffect(effectType: string, definition: EffectDefinition): void {
    if (!isEffectCategory(definition.category)) {
      throw new EffectDeclarationError(`副作用 ${effectType} 未声明类别：必须是 replayable 或 process_bound`);
    }
    this.handlers.set(effectType, definition);
  }

  declaredCategory(effectType: string): EffectCategory | undefined {
    return this.handlers.get(effectType)?.category;
  }

  /** 在调用方事务内入队；只写库，不做 I/O */
  enqueueEffect(input: EnqueueEffectInput): number {
    return enqueueEffect(this.db, input);
  }

  /** 由 EventHub.record 在事务内调用：把 flush 排到提交之后 */
  scheduleAfterCommit(): void {
    this.db.afterCommit(() => {
      if (this.autoFlush) this.flush();
      if (this.autoDispatchEffects && !this.recovering) {
        void this.drainEffects().catch((err) => {
          console.error('[NexusAgent outbox] 副作用执行失败', (err as Error).message);
        });
      }
    });
  }

  /** 按 sse_log.id 顺序发布 published = 0 的行；返回本次发布条数 */
  flush(): number {
    const rows = this.db.prepare('SELECT * FROM sse_log WHERE published = 0 ORDER BY id').all<any>();
    const update = this.db.prepare('UPDATE sse_log SET published = 1 WHERE id = ?');
    for (const row of rows) {
      this.hub.publish(toStreamEvent(row));
      update.run(row.id);
    }
    return rows.length;
  }

  /**
   * 执行所有 pending 副作用（单飞，避免同一行被并发执行两次）。
   * 可重放类依赖实现自身幂等；绑定进程类只在进程存活时执行。
   */
  drainEffects(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.runPendingEffects().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async runPendingEffects(): Promise<void> {
    for (;;) {
      const rows = this.db.prepare("SELECT * FROM outbox_effects WHERE status = 'pending' ORDER BY id").all<any>();
      if (rows.length === 0) return;
      for (const row of rows) {
        const effect = toEffect(row);
        const handler = this.handlers.get(effect.effectType);
        if (!handler) {
          throw new EffectDeclarationError(`副作用类型 ${effect.effectType} 未声明类别，拒绝执行`);
        }
        const now = new Date().toISOString();
        const claimed = this.db
          .prepare(
            "UPDATE outbox_effects SET status = 'running', attempt_count = attempt_count + 1, updated_at = ? WHERE id = ? AND status = 'pending'"
          )
          .run(now, effect.id);
        if (claimed.changes !== 1) continue;
        try {
          await handler.run({ ...effect, status: 'running', attemptCount: effect.attemptCount + 1 });
        } catch (err) {
          this.db
            .prepare("UPDATE outbox_effects SET status = 'pending', updated_at = ? WHERE id = ?")
            .run(new Date().toISOString(), effect.id);
          throw err;
        }
        const settledAt = new Date().toISOString();
        this.db
          .prepare("UPDATE outbox_effects SET status = 'done', updated_at = ?, settled_at = ? WHERE id = ?")
          .run(settledAt, settledAt, effect.id);
      }
    }
  }

  /**
   * 启动补发（架构 §7.3 第 5 步），必须在开始监听端口之前调用：
   * 1. 按 id 顺序补发 published = 0 的事件；
   * 2. 可重放类 running → pending，随后重新执行；
   * 3. 绑定进程类一律取消；取消记录与调用方写的终结 run 状态事件在同一事务提交。
   */
  recover(opts: RecoverOptions = {}): RecoverResult {
    const republished = this.flush();
    const now = new Date().toISOString();
    const requeued = this.db
      .prepare(
        "UPDATE outbox_effects SET status = 'pending', updated_at = ? WHERE category = 'replayable' AND status = 'running'"
      )
      .run(now).changes;

    const pendingBound = this.db
      .prepare(
        "SELECT * FROM outbox_effects WHERE category = 'process_bound' AND status IN ('pending', 'running') ORDER BY id"
      )
      .all<any>();
    const reason = opts.reason ?? PROCESS_LOSS_REASON;
    if (pendingBound.length > 0 && !opts.cancelProcessBound) {
      throw new EffectRecoveryError('存在绑定进程类副作用，但恢复流程没有提供终结 run 的回调，不能只取消不写终结事件');
    }

    this.recovering = true;
    try {
      for (const row of pendingBound) {
        const effect = toEffect(row);
        this.db.transaction(() => {
          opts.cancelProcessBound!(this.db, effect, reason);
          const settledAt = new Date().toISOString();
          this.db
            .prepare(
              "UPDATE outbox_effects SET status = 'cancelled', cancel_reason = ?, updated_at = ?, settled_at = ? WHERE id = ? AND status IN ('pending', 'running')"
            )
            .run(reason, settledAt, settledAt, effect.id);
        });
      }
    } finally {
      this.recovering = false;
    }

    if (opts.runReplayable !== false) {
      void this.drainEffects().catch((err) => {
        console.error('[NexusAgent outbox] 可重放副作用恢复失败', (err as Error).message);
      });
    }
    return { republished, requeued, cancelled: pendingBound.length };
  }
}

const outboxes = new WeakMap<SqlDatabase, Outbox>();

export function attachOutbox(db: SqlDatabase, outbox: Outbox): void {
  outboxes.set(db, outbox);
}

export function getOutbox(db: SqlDatabase): Outbox | undefined {
  return outboxes.get(db);
}

/** 在调用方事务内入队副作用；未声明类别的直接抛错，不静默丢弃 */
export function enqueueEffect(db: SqlDatabase, input: EnqueueEffectInput): number {
  if (!isEffectCategory(input.category)) {
    throw new EffectDeclarationError(`副作用 ${input.effectType} 未声明类别：必须是 replayable 或 process_bound`);
  }
  const outbox = getOutbox(db);
  const declared = outbox?.declaredCategory(input.effectType);
  if (outbox && !declared) {
    throw new EffectDeclarationError(`副作用类型 ${input.effectType} 未声明类别，不得入队`);
  }
  if (declared && declared !== input.category) {
    throw new EffectDeclarationError(
      `副作用类型 ${input.effectType} 声明为 ${declared}，与入队时的 ${input.category} 不一致`
    );
  }
  const now = new Date().toISOString();
  const id = db
    .prepare(
      `INSERT INTO outbox_effects (effect_type, category, aggregate_type, aggregate_id, payload_json, status, attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)`
    )
    .run(
      input.effectType,
      input.category,
      input.aggregateType,
      input.aggregateId,
      JSON.stringify(input.payload ?? {}),
      now,
      now
    ).lastInsertRowid;
  // 只入队副作用、不写状态事件的事务也要在提交后执行
  outbox?.scheduleAfterCommit();
  return id;
}

/** 创建并接线 Outbox：事件写入走 sse_log，提交后由 Outbox 发布 */
export function createOutbox(db: SqlDatabase, hub: EventHub, opts: OutboxOptions = {}): Outbox {
  const outbox = new Outbox(db, hub, opts);
  attachEventHub(db, hub);
  attachOutbox(db, outbox);
  hub.attachOutbox(outbox);
  return outbox;
}
