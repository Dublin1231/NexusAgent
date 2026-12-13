import type { ServerConfig } from '../config';
import type { SqlDatabase } from '../db/driver';
import type { Outbox, OutboxEffect, RecoverResult } from '../events/outbox';
import { appendStateEvent } from '../events/stateEvents';
import { reconcilePidRecords, type ReconcileResult } from '../process/processManager';
import type {
  AutoCleanItem,
  AutoCleanOptions,
  RecoverWorktreesOptions,
  RecoverWorktreesReport,
  WorktreeService,
} from '../worktree';
import type { Actor } from './actor';
import type { RunService } from './runService';
import {
  canTransitionRun,
  nextApprovalStatus,
  type ApprovalStatus,
  type RunStatus,
} from './stateMachines';

export const RECONCILE_INTERRUPTED_REASON = '应用关闭时中断';
export const RECONCILE_APPROVAL_COMMENT = '运行已中断';

const RECONCILE_ACTOR: Actor = { type: 'SYSTEM', id: 'reconcile', name: '启动恢复' };

export type ReconcileStepStatus = 'ok' | 'skipped' | 'failed';

export interface ReconcileStepReport<TData = unknown> {
  status: ReconcileStepStatus;
  data?: TData;
  error?: string;
  skippedReason?: string;
}

export interface ProcessStepData {
  total: number;
  killed: number;
  cleaned: number;
  /** 身份未知或确认窗口内仍存活、保留 pid 记录的条数（不阻塞启动，但必须可见）。 */
  leftover: number;
  results: ReconcileResult[];
}

export interface RunsStepData {
  interruptedRunIds: string[];
  rejectedApprovalIds: string[];
  cancelledProcessBoundEffects: number;
}

export interface QueueStepData {
  requeuedRunIds: string[];
  alreadyQueuedRunIds: string[];
}

export interface WorktreeStepData {
  recover: RecoverWorktreesReport;
  autoClean: AutoCleanItem[];
}

export interface OutboxStepData {
  republished: number;
  requeued: number;
  cancelled: number;
}

export interface GatewayStepData {
  started: boolean;
  detail: string;
}

export interface ReconcileReport {
  /** 第 1 步（process）或第 2 步（runs）失败时为 true，必须 fail-closed 拒绝监听端口 */
  blocking: boolean;
  /** 任意一步（含第 4/5/6 步）失败时为 true */
  hasFailure: boolean;
  steps: {
    process: ReconcileStepReport<ProcessStepData>;
    runs: ReconcileStepReport<RunsStepData>;
    queue: ReconcileStepReport<QueueStepData>;
    worktree: ReconcileStepReport<WorktreeStepData>;
    outbox: ReconcileStepReport<OutboxStepData>;
    gateway: ReconcileStepReport<GatewayStepData>;
  };
}

export interface ReconcileServiceOptions {
  db: SqlDatabase;
  config: Pick<ServerConfig, 'dataDir'>;
  outbox: Outbox;
  runs: Pick<RunService, 'requeue'>;
  worktrees: WorktreeService;
  now?: () => Date;
  platform?: NodeJS.Platform;
  confirmMs?: number;
  runReplayable?: boolean;
  worktreeRecoverOptions?: RecoverWorktreesOptions;
  autoCleanOptions?: AutoCleanOptions;
  /** 第 6 步网关钩子（P4 未实现时默认返回 skipped） */
  startGatewayIfConfigured?: () =>
    | Promise<boolean | { started: boolean; detail?: string }>
    | boolean
    | { started: boolean; detail?: string };
  /** 测试注入：覆盖进程级 PID 对账实现 */
  reconcilePidsFn?: typeof reconcilePidRecords;
  /** 测试注入：覆盖第 2 步事务内终结 run 后钩子（用于回滚原子性验证） */
  onAfterTerminateRunEventInTx?: (db: SqlDatabase, runId: string) => void;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function resolveTargetRunId(db: SqlDatabase, effect: OutboxEffect): string | null {
  if (effect.aggregateType === 'run') return effect.aggregateId;
  if (typeof effect.payload.runId === 'string' && effect.payload.runId) return effect.payload.runId;
  if (effect.aggregateType === 'approval') {
    const row = db
      .prepare('SELECT run_id FROM approvals WHERE id = ?')
      .get<{ run_id: string | null }>(effect.aggregateId);
    return row?.run_id ?? null;
  }
  return null;
}

/**
 * 架构 §7.3 六步启动恢复：
 * 1. 进程：reconcilePidRecords（pid + commandHash 匹配杀整棵树，不匹配只删 pid 文件）；
 * 2. 运行：先经 outbox.recover({ cancelProcessBound }) 在同事务取消绑定进程副作用并终结关联 run 与待审批单，
 *    再扫尾剩余「运行中 / 待人工干预」的 run 与关联待审批单；
 * 3. 排队：「等待中」的 run 按原优先级与入队时间重新入队（第 2 步失败时跳过）；
 * 4. worktree：WorktreeService.recover() + autoCleanMerged()；
 * 5. outbox：补发遗留 published = 0 并汇总恢复计数（不重复发布）；
 * 6. 网关：调用可注入钩子 startGatewayIfConfigured，默认空实现标 skipped。
 */
export async function reconcile(options: ReconcileServiceOptions): Promise<ReconcileReport> {
  const { db, config, outbox, runs, worktrees } = options;
  const now = options.now ?? (() => new Date());
  const reconcilePids = options.reconcilePidsFn ?? reconcilePidRecords;

  // ---------------- 第 1 步：进程 ----------------
  let processStep: ReconcileStepReport<ProcessStepData>;
  try {
    const results = await reconcilePids({
      dataDir: config.dataDir,
      platform: options.platform,
      confirmMs: options.confirmMs,
    });
    const killed = results.filter((r) => r.action === 'killed').length;
    const cleaned = results.filter((r) => r.action === 'cleaned').length;
    const leftover = results.filter((r) => r.action === 'leftover').length;
    processStep = {
      status: 'ok',
      data: { total: results.length, killed, cleaned, leftover, results },
    };
  } catch (err) {
    processStep = { status: 'failed', error: errorMessage(err) };
  }

  // ---------------- 第 2 步：运行 + 审批 + process_bound 同事务取消 ----------------
  let runsStep: ReconcileStepReport<RunsStepData>;
  let recoverRes: RecoverResult | null = null;
  const interruptedRunIds: string[] = [];
  const rejectedApprovalIds: string[] = [];

  const terminateRunInTx = (
    txDb: SqlDatabase,
    runRow: { id: string; status: string; started_at: string | null },
    ts: string
  ): { interruptedId?: string; rejectedIds: string[] } => {
    const fromStatus = runRow.status as RunStatus;
    if (!canTransitionRun(fromStatus, '已终止')) {
      return { rejectedIds: [] };
    }
    const durationMs = runRow.started_at ? Math.max(0, Date.parse(ts) - Date.parse(runRow.started_at)) : null;
    txDb
      .prepare(
        `UPDATE runs
         SET status = '已终止', outcome = 'interrupted', failure_reason = ?, ended_at = ?, duration_ms = ?,
             version = version + 1, updated_at = ?
         WHERE id = ?`
      )
      .run(RECONCILE_INTERRUPTED_REASON, ts, durationMs, ts, runRow.id);
    appendStateEvent(txDb, 'run_state_events', {
      aggregateId: runRow.id,
      eventType: 'run.interrupted',
      actorType: RECONCILE_ACTOR.type,
      actorId: RECONCILE_ACTOR.id,
      payload: {
        from: fromStatus,
        to: '已终止',
        outcome: 'interrupted',
        reason: RECONCILE_INTERRUPTED_REASON,
      },
    });

    const pendingApprovals = txDb
      .prepare(
        "SELECT id, status, revision FROM approvals WHERE run_id = ? AND status = '待审批' ORDER BY created_at ASC, id ASC"
      )
      .all<{ id: string; status: string; revision: number }>(runRow.id);
    const rejectedIds: string[] = [];
    for (const apv of pendingApprovals) {
      const nextStatus = nextApprovalStatus(apv.status as ApprovalStatus, '已拒绝');
      if (!nextStatus) continue;
      txDb
        .prepare(
          `UPDATE approvals
           SET status = ?, decision_comment = ?, decided_by = ?, decided_at = ?, version = version + 1, updated_at = ?
           WHERE id = ?`
        )
        .run(nextStatus, RECONCILE_APPROVAL_COMMENT, RECONCILE_ACTOR.id, ts, ts, apv.id);
      appendStateEvent(txDb, 'approval_state_events', {
        aggregateId: apv.id,
        eventType: 'approval.decided',
        actorType: RECONCILE_ACTOR.type,
        actorId: RECONCILE_ACTOR.id,
        payload: {
          from: apv.status,
          to: nextStatus,
          decision: '已拒绝',
          comment: RECONCILE_APPROVAL_COMMENT,
          runId: runRow.id,
          revision: Number(apv.revision),
        },
      });
      rejectedIds.push(apv.id);
    }

    options.onAfterTerminateRunEventInTx?.(txDb, runRow.id);
    return { interruptedId: runRow.id, rejectedIds };
  };

  try {
    const txInterrupted: string[] = [];
    const txRejected: string[] = [];

    // 先处理绑定进程副作用：outbox.recover 在同一事务内调用 cancelProcessBound 与置 cancelled
    recoverRes = outbox.recover({
      runReplayable: false,
      cancelProcessBound: (txDb, effect) => {
        const runId = resolveTargetRunId(txDb, effect);
        if (!runId) return;
        const runRow = txDb
          .prepare('SELECT id, status, started_at FROM runs WHERE id = ?')
          .get<{ id: string; status: string; started_at: string | null }>(runId);
        if (!runRow) return;
        if (runRow.status === '运行中' || runRow.status === '待人工干预') {
          const res = terminateRunInTx(txDb, runRow, now().toISOString());
          if (res.interruptedId) txInterrupted.push(res.interruptedId);
          txRejected.push(...res.rejectedIds);
        }
      },
    });
    interruptedRunIds.push(...txInterrupted);
    rejectedApprovalIds.push(...txRejected);

    // 再扫尾其余处于「运行中 / 待人工干预」但没有 process_bound 副作用的 run
    const remainingRuns = db
      .prepare("SELECT id, status, started_at FROM runs WHERE status IN ('运行中', '待人工干预') ORDER BY queued_at ASC, id ASC")
      .all<{ id: string; status: string; started_at: string | null }>();
    if (remainingRuns.length > 0) {
      const ts = now().toISOString();
      const sweepInterrupted: string[] = [];
      const sweepRejected: string[] = [];
      db.transaction(() => {
        for (const runRow of remainingRuns) {
          const fresh = db
            .prepare('SELECT id, status, started_at FROM runs WHERE id = ?')
            .get<{ id: string; status: string; started_at: string | null }>(runRow.id);
          if (!fresh || (fresh.status !== '运行中' && fresh.status !== '待人工干预')) continue;
          const res = terminateRunInTx(db, fresh, ts);
          if (res.interruptedId) sweepInterrupted.push(res.interruptedId);
          sweepRejected.push(...res.rejectedIds);
        }
      });
      interruptedRunIds.push(...sweepInterrupted);
      rejectedApprovalIds.push(...sweepRejected);
    }

    runsStep = {
      status: 'ok',
      data: {
        interruptedRunIds,
        rejectedApprovalIds,
        cancelledProcessBoundEffects: recoverRes.cancelled,
      },
    };
  } catch (err) {
    runsStep = { status: 'failed', error: errorMessage(err) };
  }

  // ---------------- 第 3 步：排队 ----------------
  let queueStep: ReconcileStepReport<QueueStepData>;
  if (runsStep.status !== 'ok') {
    queueStep = {
      status: 'skipped',
      skippedReason: '第 2 步运行恢复失败，跳过重新入队以避免把中断运行当作排队派发',
    };
  } else {
    try {
      const queuedRows = db
        .prepare("SELECT id FROM runs WHERE status = '等待中' ORDER BY priority DESC, queued_at ASC, id ASC")
        .all<{ id: string }>();
      const requeuedRunIds: string[] = [];
      const alreadyQueuedRunIds: string[] = [];
      for (const row of queuedRows) {
        if (runs.requeue(row.id)) {
          requeuedRunIds.push(row.id);
        } else {
          alreadyQueuedRunIds.push(row.id);
        }
      }
      queueStep = {
        status: 'ok',
        data: { requeuedRunIds, alreadyQueuedRunIds },
      };
    } catch (err) {
      queueStep = { status: 'failed', error: errorMessage(err) };
    }
  }

  // ---------------- 第 4 步：worktree ----------------
  let worktreeStep: ReconcileStepReport<WorktreeStepData>;
  try {
    const recover = await worktrees.recover(options.worktreeRecoverOptions);
    const autoClean = await worktrees.autoCleanMerged(options.autoCleanOptions);
    worktreeStep = {
      status: 'ok',
      data: { recover, autoClean },
    };
  } catch (err) {
    worktreeStep = { status: 'failed', error: errorMessage(err) };
  }

  // ---------------- 第 5 步：outbox ----------------
  let outboxStep: ReconcileStepReport<OutboxStepData>;
  try {
    const extraFlushed = outbox.flush();
    if (recoverRes !== null && options.runReplayable !== false) {
      void outbox.drainEffects().catch((err) => {
        console.error('[NexusAgent reconcile] 可重放副作用恢复失败', errorMessage(err));
      });
    }
    outboxStep = {
      status: 'ok',
      data: {
        republished: (recoverRes?.republished ?? 0) + extraFlushed,
        requeued: recoverRes?.requeued ?? 0,
        cancelled: recoverRes?.cancelled ?? 0,
      },
    };
  } catch (err) {
    outboxStep = { status: 'failed', error: errorMessage(err) };
  }

  // ---------------- 第 6 步：网关 ----------------
  let gatewayStep: ReconcileStepReport<GatewayStepData>;
  if (!options.startGatewayIfConfigured) {
    gatewayStep = {
      status: 'skipped',
      skippedReason: 'P4 Magpie 网关尚未接入，跳过拉起',
      data: { started: false, detail: 'P4 Magpie 网关尚未接入，跳过拉起' },
    };
  } else {
    try {
      const gwRes = await options.startGatewayIfConfigured();
      const started = typeof gwRes === 'boolean' ? gwRes : gwRes.started;
      const detail =
        typeof gwRes === 'boolean'
          ? started
            ? '网关已拉起'
            : '未配置网关，跳过拉起'
          : gwRes.detail ?? (started ? '网关已拉起' : '未配置网关，跳过拉起');
      gatewayStep = started
        ? { status: 'ok', data: { started: true, detail } }
        : { status: 'skipped', skippedReason: detail, data: { started: false, detail } };
    } catch (err) {
      gatewayStep = { status: 'failed', error: errorMessage(err) };
    }
  }

  const steps = {
    process: processStep,
    runs: runsStep,
    queue: queueStep,
    worktree: worktreeStep,
    outbox: outboxStep,
    gateway: gatewayStep,
  };
  const blocking = processStep.status === 'failed' || runsStep.status === 'failed';
  const hasFailure = Object.values(steps).some((s) => s.status === 'failed');

  return { blocking, hasFailure, steps };
}

export function formatReconcileSummary(report: ReconcileReport): string {
  const { process: p, runs: r, queue: q, worktree: w, outbox: o, gateway: g } = report.steps;
  const pSummary =
    p.status === 'ok' && p.data
      ? `ok(killed=${p.data.killed},cleaned=${p.data.cleaned},leftover=${p.data.leftover})`
      : `${p.status}(${p.error ?? p.skippedReason ?? ''})`;
  const rSummary =
    r.status === 'ok' && r.data
      ? `ok(interrupted=${r.data.interruptedRunIds.length},approvalsRejected=${r.data.rejectedApprovalIds.length})`
      : `${r.status}(${r.error ?? r.skippedReason ?? ''})`;
  const qSummary =
    q.status === 'ok' && q.data
      ? `ok(requeued=${q.data.requeuedRunIds.length},existing=${q.data.alreadyQueuedRunIds.length})`
      : `${q.status}(${q.error ?? q.skippedReason ?? ''})`;
  const wSummary =
    w.status === 'ok' && w.data
      ? `ok(pendingRemoving=${w.data.recover.pendingRemoving.length},creatingReady=${w.data.recover.recoveredReadyFromCreating.length},creatingFailed=${w.data.recover.markedFailedFromCreating.length},orphanedDisk=${w.data.recover.orphanedDiskWorktrees.length},autoCleaned=${w.data.autoClean.filter((x) => x.action !== 'skipped').length},repoErrors=${w.data.recover.errors.length})`
      : `${w.status}(${w.error ?? w.skippedReason ?? ''})`;
  const oSummary =
    o.status === 'ok' && o.data
      ? `ok(republished=${o.data.republished},requeued=${o.data.requeued},cancelled=${o.data.cancelled})`
      : `${o.status}(${o.error ?? o.skippedReason ?? ''})`;
  const gSummary =
    g.status === 'ok'
      ? `ok(${g.data?.detail ?? 'started'})`
      : `${g.status}(${g.error ?? g.skippedReason ?? ''})`;

  const overallStatus = report.blocking ? 'failed' : report.hasFailure ? 'degraded' : 'ok';
  return `[NexusAgent reconcile] status=${overallStatus} process=${pSummary} runs=${rSummary} queue=${qSummary} worktree=${wSummary} outbox=${oSummary} gateway=${gSummary}`;
}
