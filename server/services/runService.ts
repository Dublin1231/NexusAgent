import crypto from 'crypto';
import { resolveClaudeAuthMode } from '../config';
import type { SqlDatabase } from '../db/driver';
import type { AdapterFactory } from '../agents/adapterFactory';
import {
  AgentAdapterError,
  type AgentEvent,
  type AgentSession,
  type PermissionDecision,
  type PermissionRequest,
} from '../agents/types';
import { RunEventValidator } from '../agents/runEventValidator';
import { getEventHub } from '../events/eventHub';
import { appendStateEvent, redactPayload, redactText } from '../events/stateEvents';
import { DomainError, invalidTransition, notFound } from '../errors';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { newId, nowIso } from '../ids';
import {
  createRunEventSink,
  publishRunTextDelta,
  publishRunTextFinished,
  type ProjectedRunUsage,
} from '../orchestrator/runEventSink';
import { buildPrompt } from '../orchestrator/promptBuilder';
import { evaluatePolicy, type PolicyAction, type PolicyDecision } from '../orchestrator/policyEngine';
import { POLICY_LEVEL_SEVERITY } from '../orchestrator/policyRules';
import { resolveExecutor } from '../orchestrator/executorResolver';
import { ProcessTreeUnverifiedError } from '../process/errors';
import { RunTimeoutTracker, type RunTimeoutOptions, type TimeoutClass } from '../process/timeouts';
import type { WorktreeDto, WorktreeService } from '../worktree';
import type { Actor } from './actor';
import type { BudgetService } from './budgetService';
import { createChangeService, type ChangeService, type SnapshotResult } from './changeService';
import type { EvidenceService } from './evidenceService';
import { projectGoal } from './goalProjector';
import { SlotCancelledError, SlotTimeoutError, type SlotService } from './slotService';
import {
  GATEWAY_USAGE_DEVIATION_RATIO,
  USAGE_SOURCES,
  computeUsageCost,
  type GatewayRunUsageInput,
  type GatewayRunUsageResult,
  type UsageService,
  type UsageSource,
} from './usageService';

const SYSTEM: Actor = { type: 'SYSTEM', id: 'run-orchestrator', name: '运行编排' };
const AUTO_MERGE_ACTOR: Actor = { type: 'SYSTEM', id: 'merge-auto-requester', name: '平台（自动合并审批）' };
/** 架构 §7.2 分级超时；goals/tasks 暂无 timeout_class 字段，本批统一按 coding 档 */
const TIMEOUT_CLASS: TimeoutClass = 'coding';
/** 预算软停：默认 graceMs，让当前 turn 自然结束后再停（架构 §8.3 的可选项才是 0） */
const BUDGET_STOP_GRACE_MS = 5000;
const BUDGET_STOP_REASON = '今日预算已达上限，运行在当前 turn 结束后软停';

const DELETE_TOOLS = new Set(['delete', 'deletefile', 'delete_file', 'remove', 'removefile', 'rm', 'unlink']);
const FILE_CHANGE_TOOLS = new Set([
  'write',
  'edit',
  'multiedit',
  'notebookedit',
  'apply_patch',
  'applypatch',
  'patch',
  'create',
  'filechange',
]);

type ApprovalType = '敏感发布' | '批量删除' | '外部通知' | '高危脚本';

type EffectivePolicy = Pick<
  PolicyDecision,
  'decision' | 'ruleId' | 'reason' | 'actionKind' | 'autoApproved'
>;

/** 运行所属目标：优先 runs.goal_id，其次任务 goal_id；会话 steer 与新 steer 路由共用。 */
export function runGoalId(db: SqlDatabase, runId: string): string | null {
  return (
    db
      .prepare(
        `SELECT COALESCE(r.goal_id, t.goal_id) AS goal_id
         FROM runs r LEFT JOIN tasks t ON t.id = r.task_id
         WHERE r.id = ?`
      )
      .get<{ goal_id: string | null }>(runId)?.goal_id ?? null
  );
}

interface PendingApproval {
  runId: string;
  callId: string;
  approvalId: string;
  stepSeq: number;
  resolve: (decision: PermissionDecision) => void;
  resume: () => void;
}

/** 审批回传键：callId 只在单个 session 内唯一，必须带上 runId 才能隔离并发运行 */
function pendingApprovalKey(runId: string, callId: string): string {
  return `${runId}:${callId}`;
}

/** PermissionRequest → PolicyAction；无法可靠归类时返回 null，由调用方 fail-closed 转人工审批。 */
function toPolicyAction(req: PermissionRequest, cwd: string): PolicyAction | null {
  if (req.command) {
    return { type: 'commandExecution', command: req.command, cwd, tool: req.tool };
  }
  const paths = req.paths ?? [];
  if (paths.length > 0) {
    const tool = req.tool.toLowerCase();
    if (DELETE_TOOLS.has(tool)) return { type: 'delete', paths, cwd, tool: req.tool };
    if (FILE_CHANGE_TOOLS.has(tool)) return { type: 'fileChange', paths, kind: 'write', cwd, tool: req.tool };
    return null;
  }
  if (req.urls?.length) {
    return { type: 'networkWrite', urls: req.urls, tool: req.tool };
  }
  return null;
}

function approvalTypeFor(actionKind: PolicyDecision['actionKind']): ApprovalType {
  if (actionKind === 'merge' || actionKind === 'publish') return '敏感发布';
  if (actionKind === 'delete') return '批量删除';
  if (actionKind === 'network_write') return '外部通知';
  return '高危脚本';
}

/** 适配器带来的策略结论优先；同时本地重算，二者取更严的一方。 */
function resolveEffectivePolicy(
  carried: PermissionRequest['policy'],
  evaluated: PolicyDecision | null
): EffectivePolicy | null {
  if (!carried) return evaluated;
  const fromRequest: EffectivePolicy = {
    decision: carried.decision,
    ruleId: carried.ruleId,
    reason: carried.reason,
    actionKind: carried.actionKind ?? 'command',
    autoApproved: carried.autoApproved ?? false,
  };
  if (!evaluated) return fromRequest;
  return POLICY_LEVEL_SEVERITY[fromRequest.decision] >= POLICY_LEVEL_SEVERITY[evaluated.decision]
    ? fromRequest
    : evaluated;
}

function actionSummaryFor(req: PermissionRequest): string {
  if (req.command) return `${req.tool} 执行命令：${req.command}`;
  if (req.paths?.length) return `${req.tool} 访问路径：${req.paths.join(', ')}`;
  if (req.urls?.length) return `${req.tool} 访问地址：${req.urls.join(', ')}`;
  return `${req.tool} 请求（参数无法归类，按 fail-closed 转人工审批）`;
}

function decisionFromApproval(status: string, comment: string | null): PermissionDecision {
  if (status === '已批准') return { behavior: 'allow' };
  return {
    behavior: 'deny',
    message: comment || `审批未通过（${status}）`,
    interrupt: status === '已拒绝',
  };
}

export interface RunDto {
  id: string;
  taskId: string;
  goalId: string | null;
  adapterId: string;
  status: '运行中' | '等待中' | '待人工干预' | '已完成' | '已终止';
  outcome: 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'interrupted' | 'start_failed' | null;
  failureReason: string | null;
  commit: string;
  priority: number;
  exitCode: number | null;
  model: string | null;
  totalTokens: number | null;
  durationMs: number | null;
  cwd: string | null;
  /** Dispatcher 派发时推断的命令执行意图；NULL = 未提供（非 Dispatcher 创建） */
  willExecuteCommand: boolean | null;
  queuedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  version: number;
  /** 排队中的 1-based 排位；运行中/已结束为 null */
  queuePosition: number | null;
  /** 绑定的 worktree 分支；未绑定或已移除/失败为 null */
  branch: string | null;
}

/** S-13 续接门禁结果；由 InboxService.assertRunResumeAllowed 注入，未通过时由门禁直接抛出 DomainError */
export interface RunResumeGateResult {
  allowed: true;
  cwd: string | null;
  adapterId: string;
  resumeReady: boolean;
  willExecuteCommand: boolean;
}

const toDto = (r: any, queuePosition: number | null): RunDto => ({
  id: r.id,
  taskId: r.task_id,
  goalId: r.goal_id,
  adapterId: r.adapter_id,
  status: r.status,
  outcome: r.outcome,
  failureReason: r.failure_reason,
  commit: r.commit_ref,
  priority: Number(r.priority),
  exitCode: r.exit_code === null ? null : Number(r.exit_code),
  model: r.model,
  totalTokens: r.total_tokens === null ? null : Number(r.total_tokens),
  durationMs: r.duration_ms === null ? null : Number(r.duration_ms),
  cwd: r.cwd ?? null,
  willExecuteCommand: r.will_execute_command === null ? null : Number(r.will_execute_command) === 1,
  queuedAt: r.queued_at,
  startedAt: r.started_at,
  endedAt: r.ended_at,
  version: Number(r.version),
  queuePosition,
  branch: r.worktree_branch ?? null,
});

/**
 * 运行编排骨架：排队拿槽位 → 适配器 start → 消费事件（逐条校验、落 run_events）→ 产物/存证绑定运行与提交 → 结束。
 * 适配器由 adapterFactory 按 NEXUS_ADAPTER 注入（fake / codex-cli / claude-code；none/auto 返回 null），本层不判断具体实现。
 */
export function createRunService(deps: {
  db: SqlDatabase;
  slots: SlotService;
  budget: BudgetService;
  evidence: EvidenceService;
  /** 用量入账服务；未注入时保持纯投影行为（BE-323 的既有测试不受影响） */
  usage?: UsageService;
  /** 返回 null 表示当前模式不允许任何适配器（real 默认） */
  adapterFactory: AdapterFactory | null;
  /** 生产运行链路：实时读取运行中网关的动态地址；null 表示网关未就绪 */
  gatewayEnv?: () => { baseUrl: string } | null;
  /** null 表示当前模式不启用 worktree 隔离（demo 内存种子数据没有真实仓库） */
  worktrees: Pick<WorktreeService, 'ensureForTask'> | null;
  /** 未注入时按同一数据库懒创建，避免 app.ts 额外接线 */
  changes?: ChangeService;
  /** 固定值或实时读取设置；null / undefined 表示不超时 */
  queueTimeoutMs?: number | null | (() => number | null | undefined);
  /** 可注入超时跟踪器工厂（测试替换时钟）；默认 new RunTimeoutTracker */
  timeoutTrackerFactory?: (options: RunTimeoutOptions) => RunTimeoutTracker;
  /** S-13 续接门禁（W 接线为 inboxRouter.service.assertRunResumeAllowed）；未注入时续接 fail-closed 42230 */
  assertRunResumeAllowed?: (runId: string) => RunResumeGateResult;
  /** 运行成功且有变更时自动申请合并；未注入时保持原有运行收尾行为 */
  requestMerge?: (taskId: string, actor: Actor) => Promise<unknown>;
  /** 单角色对话 run 结束时回写会话消息；未注入时不影响普通运行 */
  onRunFinished?: (input: { runId: string; finalText: string | null }) => void;
}) {
  const { db, slots, budget, evidence, worktrees, usage } = deps;
  let changeService = deps.changes ?? null;
  const getChanges = (): ChangeService => (changeService ??= createChangeService({ db }));
  const running = new Map<string, Promise<void>>();
  /** 运行中的会话引用；预算 100% 时由 stopAllForBudget 逐个 stop('budget') */
  const activeSessions = new Map<string, AgentSession>();
  /** 已被预算软停的 run，事件循环结束后按 cancelled 收尾 */
  const budgetStoppedRuns = new Set<string>();

  /** run_steps 的 seq 以库内最大值为准，保证续接/重启后不会覆盖历史步骤 */
  function nextStepSeq(runId: string): number {
    return Number(
      db
        .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM run_steps WHERE run_id = ?')
        .get<{ seq: number }>(runId)?.seq ?? 1
    );
  }

  function projectStep(
    runId: string,
    step: {
      kind: 'tool' | 'message';
      title: string;
      status: 'running' | 'completed' | 'failed';
      detail: Record<string, unknown>;
      endedAt?: string | null;
    }
  ): number {
    const at = nowIso();
    const seq = nextStepSeq(runId);
    db.prepare(
      `INSERT INTO run_steps (run_id, seq, kind, title, status, detail_json, started_at, ended_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      runId,
      seq,
      step.kind,
      step.title,
      step.status,
      JSON.stringify(redactPayload(step.detail)),
      at,
      step.endedAt ?? (step.status === 'running' ? null : at)
    );
    return seq;
  }

  function updateProjectedStep(
    runId: string,
    seq: number,
    patch: {
      title: string;
      status: 'completed' | 'failed';
      detail: Record<string, unknown>;
    }
  ): void {
    const row = db
      .prepare('SELECT detail_json FROM run_steps WHERE run_id = ? AND seq = ?')
      .get<{ detail_json: string }>(runId, seq);
    const detail = {
      ...(row ? (JSON.parse(row.detail_json) as Record<string, unknown>) : {}),
      ...patch.detail,
    };
    db.prepare(
      'UPDATE run_steps SET title = ?, status = ?, detail_json = ?, ended_at = ? WHERE run_id = ? AND seq = ?'
    ).run(patch.title, patch.status, JSON.stringify(redactPayload(detail)), nowIso(), runId, seq);
  }

  function projectRunError(runId: string, detail: Record<string, unknown>): void {
    projectStep(runId, {
      kind: 'message',
      title: '运行错误',
      status: 'failed',
      detail: { phase: 'run_error', ...detail },
    });
  }

  function stopAllForBudget(): string[] {
    const stopped: string[] = [];
    for (const [id, session] of [...activeSessions]) {
      activeSessions.delete(id);
      budgetStoppedRuns.add(id);
      stopped.push(id);
      diagnostic(id, 'budget.soft_stop', { level: 'paused', graceMs: BUDGET_STOP_GRACE_MS });
      session.stop('budget', BUDGET_STOP_GRACE_MS).catch((err) => {
        diagnostic(id, 'session.stop_failed', { reason: 'budget', message: (err as Error).message });
      });
    }
    return stopped;
  }

  let usagePricingRunId: string | null = null;
  const sink = createRunEventSink({
    allocateStepSeq: (runId) => nextStepSeq(runId),
    projectStep: (runId, step) => {
      db.prepare(
        `INSERT INTO run_steps (run_id, seq, kind, title, status, detail_json, started_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (run_id, seq) DO UPDATE SET
           kind = excluded.kind,
           title = excluded.title,
           status = excluded.status,
           detail_json = excluded.detail_json,
           ended_at = excluded.ended_at`
      ).run(runId, step.seq, step.kind, step.title, step.status, step.detailJson, step.startedAt, step.endedAt);
    },
    resolveCostRmb: usage
      ? (input) => {
          if (!usagePricingRunId) return null;
          const row = db
            .prepare(
              `SELECT e.provider_id, e.vendor_id
               FROM runs r
               LEFT JOIN executors e ON e.id = r.executor_id
               WHERE r.id = ?`
            )
            .get<{ provider_id: string | null; vendor_id: string | null }>(usagePricingRunId);
          return computeUsageCost(usage.listPricing(), {
            model: input.model,
            providerId: row?.provider_id ?? null,
            vendorId: row?.vendor_id ?? null,
            inputTokens: input.inputTokens,
            cachedInputTokens: input.cachedInputTokens,
            outputTokens: input.outputTokens,
          }).costRmb;
        }
      : undefined,
    emitUsage: usage
      ? (runId: string, u: ProjectedRunUsage) => {
          const row = db
            .prepare(
              `SELECT t.project_id, r.executor_id, e.provider_id, e.vendor_id
               FROM runs r
               LEFT JOIN tasks t ON t.id = r.task_id
               LEFT JOIN executors e ON e.id = r.executor_id
               WHERE r.id = ?`
            )
            .get<{ project_id: string | null; executor_id: string | null; provider_id: string | null; vendor_id: string | null }>(runId);
          const source: UsageSource = (USAGE_SOURCES as readonly string[]).includes(u.source)
            ? (u.source as UsageSource)
            : 'agent_event';
          const recorded = db.transaction(() => {
            const result = usage.recordUsage({
              id: newId('usage'),
              runId,
              projectId: row?.project_id ?? null,
              executorId: row?.executor_id ?? null,
              providerId: row?.provider_id ?? null,
              vendorId: row?.vendor_id ?? null,
              model: u.model,
              inputTokens: u.inputTokens,
              cachedInputTokens: u.cachedInputTokens,
              outputTokens: u.outputTokens,
              totalTokens: u.totalTokens,
              source,
              at: new Date(u.at),
            });
            db.prepare(
              `UPDATE runs SET
                 input_tokens = COALESCE(input_tokens, 0) + ?,
                 output_tokens = COALESCE(output_tokens, 0) + ?,
                 cost_rmb = CASE WHEN ? IS NULL THEN cost_rmb ELSE COALESCE(cost_rmb, 0) + ? END,
                 usage_source = ?,
                 updated_at = ?
               WHERE id = ?`
            ).run(u.inputTokens, u.outputTokens, result.costRmb, result.costRmb, source, nowIso(), runId);
            return result;
          });
          u.costRmb = recorded.costRmb;
          u.sseEvent.data.costRmb = recorded.costRmb;
          if (budget.checkAfterUsage().level === 'paused') stopAllForBudget();
        }
      : undefined,
  });

  const pendingApprovals = new Map<string, PendingApproval>();

  function insertPendingApproval(args: {
    approvalId: string;
    run: any;
    callId: string;
    req: PermissionRequest;
    policy: EffectivePolicy | null;
    actionKind: PolicyDecision['actionKind'];
    adapterId: string;
    projectName: string;
  }): void {
    const { approvalId, run, callId, req, policy, actionKind, adapterId, projectName } = args;
    const now = nowIso();
    const title = `运行审批：${req.command ? req.command.slice(0, 120) : req.tool}`;
    const actionSummary = actionSummaryFor(req);
    const type = approvalTypeFor(actionKind);
    const reason = policy?.reason ?? '权限请求无法映射到策略动作，按 fail-closed 转人工审批';
    const requesterName = `${adapterId}（适配器）`;
    const commandText = req.command ?? req.paths?.join('\n') ?? req.urls?.join('\n') ?? null;

    db.prepare(
      `INSERT INTO approvals (id, goal_id, task_id, run_id, pending_call_id, action_kind, command_text,
         title, type, requester_actor_type, requester_id, requester_name, project_name, status,
         action_summary, impacts_json, evidence_summary_json, reason, validity_note, commit_hash, rule_id,
         revision, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'AGENT', ?, ?, ?, '待审批', ?, '[]', '[]', ?, '', ?, ?, 1, 1, ?, ?)`
    ).run(
      approvalId,
      run.goal_id,
      run.task_id,
      run.id,
      callId,
      actionKind,
      commandText,
      title,
      type,
      adapterId,
      requesterName,
      projectName,
      actionSummary,
      reason,
      run.commit_ref,
      policy?.ruleId ?? null,
      now,
      now
    );
    db.prepare('INSERT INTO approval_revisions (approval_id, revision, snapshot_json, created_at) VALUES (?, 1, ?, ?)').run(
      approvalId,
      JSON.stringify({
        id: approvalId,
        goalId: run.goal_id ?? undefined,
        taskId: run.task_id,
        title,
        type,
        requester: requesterName,
        project: projectName,
        timestamp: now,
        status: '待审批',
        actionSummary,
        impacts: [],
        evidenceSummary: [],
        reason,
        validityNote: '',
        commitHash: run.commit_ref,
        revision: 1,
        version: 1,
        ruleId: policy?.ruleId ?? null,
      }),
      now
    );
    appendStateEvent(db, 'approval_state_events', {
      aggregateId: approvalId,
      eventType: 'approval.created',
      actorType: SYSTEM.type,
      actorId: SYSTEM.id,
      payload: { revision: 1, type, commitHash: run.commit_ref, runId: run.id, actionKind, pendingCallId: callId },
    });
  }

  function invalidateApprovalRow(approvalId: string, reason: string): void {
    db.transaction(() => {
      const a = db
        .prepare('SELECT status, goal_id, task_id FROM approvals WHERE id = ?')
        .get<{ status: string; goal_id: string | null; task_id: string | null }>(approvalId);
      if (!a || a.status !== '待审批') return;
      const now = nowIso();
      db.prepare(
        `UPDATE approvals SET status = '已拒绝', decision_comment = ?, decided_by = ?, decided_at = ?,
           version = version + 1, updated_at = ? WHERE id = ?`
      ).run(reason, SYSTEM.id, now, now, approvalId);
      appendStateEvent(db, 'approval_state_events', {
        aggregateId: approvalId,
        eventType: 'approval.decided',
        actorType: SYSTEM.type,
        actorId: SYSTEM.id,
        payload: { from: '待审批', to: '已拒绝', decision: '已拒绝', comment: reason, reason: 'run_ended' },
      });
      const goalId =
        a.goal_id ??
        (a.task_id
          ? db.prepare('SELECT goal_id FROM tasks WHERE id = ?').get<{ goal_id: string | null }>(a.task_id)?.goal_id ?? null
          : null);
      if (goalId) projectGoal(db, goalId);
    });
  }

  function resolvePendingApproval(runId: string, callId: string, decision: PermissionDecision): boolean {
    const key = pendingApprovalKey(runId, callId);
    const pending = pendingApprovals.get(key);
    if (!pending) return false;
    pendingApprovals.delete(key);
    if (getRow(pending.runId).status === '待人工干预') {
      transition(
        pending.runId,
        { status: '运行中' },
        'run.resumed',
        { callId, approvalId: pending.approvalId, decision: decision.behavior }
      );
      pending.resume();
    }
    updateProjectedStep(pending.runId, pending.stepSeq, {
      title: decision.behavior === 'allow' ? '审批结果：已批准' : '审批结果：已拒绝',
      status: decision.behavior === 'allow' ? 'completed' : 'failed',
      detail: {
        phase: 'approval_result',
        approvalId: pending.approvalId,
        callId,
        decision: decision.behavior,
        ...(decision.behavior === 'deny' ? { message: decision.message } : {}),
      },
    });
    diagnostic(pending.runId, 'permission.resolved', {
      callId,
      approvalId: pending.approvalId,
      decision: decision.behavior,
      ...(decision.behavior === 'deny' ? { message: decision.message } : {}),
      source: 'approval',
    });
    pending.resolve(decision);
    return true;
  }

  function invalidatePendingApprovals(runId: string, reason: string): void {
    for (const [key, pending] of [...pendingApprovals]) {
      if (pending.runId !== runId) continue;
      pendingApprovals.delete(key);
      invalidateApprovalRow(pending.approvalId, reason);
      updateProjectedStep(runId, pending.stepSeq, {
        title: '审批结果：已失效',
        status: 'failed',
        detail: {
          phase: 'approval_result',
          approvalId: pending.approvalId,
          callId: pending.callId,
          decision: 'invalidated',
          reason,
        },
      });
      diagnostic(runId, 'permission.cancelled', { callId: pending.callId, approvalId: pending.approvalId, reason });
      pending.resolve({ behavior: 'deny', message: reason, interrupt: false });
    }
  }

  // 审批决策没有独立回调：订阅 Outbox 提交后发布的 approval.decided，按 run_id + pending_call_id 唤醒挂起运行。
  // 延后到微任务，避免在 EventHub.flush() 的同步回调里再开事务造成递归发布。
  getEventHub(db)?.subscribe((ev) => {
    if (ev.aggregateType !== 'approval' || ev.eventType !== 'approval.decided') return;
    const row = db
      .prepare('SELECT status, run_id, pending_call_id, decision_comment FROM approvals WHERE id = ?')
      .get<{ status: string; run_id: string | null; pending_call_id: string | null; decision_comment: string | null }>(
        ev.aggregateId
      );
    if (!row?.run_id || !row.pending_call_id) return;
    const runId = row.run_id;
    const callId = row.pending_call_id;
    const decision = decisionFromApproval(row.status, row.decision_comment);
    queueMicrotask(() => resolvePendingApproval(runId, callId, decision));
  });

  const getRow = (id: string) => {
    const r = db.prepare('SELECT * FROM runs WHERE id = ?').get<any>(id);
    if (!r) throw notFound('运行', id);
    return r;
  };

  /** 列表/详情共用：一次 LEFT JOIN 取 worktree 分支，避免逐行查询 */
  const RUN_VIEW_SELECT = `SELECT r.*, w.branch AS worktree_branch
    FROM runs r
    LEFT JOIN worktrees w ON w.id = r.worktree_id AND w.status NOT IN ('removed', 'failed')`;
  const getRowForView = (id: string) => {
    const row = db.prepare(`${RUN_VIEW_SELECT} WHERE r.id = ?`).get<any>(id);
    if (!row) throw notFound('运行', id);
    return row;
  };

  const goalIdForRun = (runId: string) => runGoalId(db, runId);

  function transition(
    id: string,
    fields: Record<string, unknown>,
    eventType: string,
    payload: Record<string, unknown> = {},
    actor: Actor = SYSTEM,
    inTransaction?: () => void
  ) {
    db.transaction(() => {
      const sets = Object.keys(fields).map((k) => `${k} = ?`);
      db.prepare(`UPDATE runs SET ${[...sets, 'version = version + 1', 'updated_at = ?'].join(', ')} WHERE id = ?`).run(
        ...Object.values(fields),
        nowIso(),
        id
      );
      appendStateEvent(db, 'run_state_events', {
        aggregateId: id,
        eventType,
        actorType: actor.type,
        actorId: actor.id,
        payload,
      });
      inTransaction?.();
      const goalId = goalIdForRun(id);
      if (goalId) projectGoal(db, goalId);
    });
  }

  // 排队位置只在内存队列里变化，不改 runs 行；按架构 §3.4 的 run.updated 事件追加新排位。
  deps.slots.onQueueChange((changes) => {
    db.transaction(() => {
      for (const change of changes) {
        appendStateEvent(db, 'run_state_events', {
          aggregateId: change.id,
          eventType: 'run.updated',
          actorType: SYSTEM.type,
          actorId: SYSTEM.id,
          payload: { status: '等待中', queuePosition: change.queuePosition },
        });
      }
    });
  });

  function diagnostic(runId: string, kind: string, detail: Record<string, unknown>) {
    db.prepare('INSERT INTO run_diagnostics (run_id, kind, detail_json, created_at) VALUES (?, ?, ?, ?)').run(
      runId,
      kind,
      JSON.stringify(redactPayload(detail)),
      nowIso()
    );
  }

  function finish(runId: string, outcome: RunDto['outcome'], reason: string | null, exitCode: number | null) {
    const r = getRow(runId);
    if (r.status === '已完成' || r.status === '已终止') return;
    const ended = nowIso();
    const durationMs = r.started_at ? Date.parse(ended) - Date.parse(r.started_at) : null;
    transition(
      runId,
      {
        status: outcome === 'succeeded' ? '已完成' : '已终止',
        outcome,
        failure_reason: reason,
        exit_code: exitCode,
        ended_at: ended,
        duration_ms: durationMs,
      },
      `run.${outcome}`,
      { reason, exitCode }
    );
    if (outcome !== 'succeeded' && outcome !== 'cancelled') {
      projectRunError(runId, { outcome, reason, exitCode });
    }
  }

  /** 续接在会话建立前失败时恢复为可再次续接的中断状态，不把运行改成 failed */
  function restoreInterrupted(runId: string, reason: string): void {
    transition(
      runId,
      {
        status: '已终止',
        outcome: 'interrupted',
        failure_reason: reason,
        ended_at: nowIso(),
        pid: null,
      },
      'run.resume_failed',
      { reason }
    );
    projectRunError(runId, { outcome: 'interrupted', reason, stage: 'resume_failed' });
  }

  function handleEvent(runId: string, taskId: string, ev: AgentEvent, validator: RunEventValidator): 'continue' | 'stop' {
    const outcome = validator.accept(ev);
    if (outcome.kind === 'reject') {
      diagnostic(runId, 'event.rejected', { reason: outcome.reason, sequence: ev.sequence, type: ev.type });
      return 'stop';
    }
    if (outcome.kind === 'diagnostic') {
      diagnostic(runId, 'event.unknown', { reason: outcome.reason, sequence: ev.sequence, type: ev.type });
      return 'continue';
    }
    usagePricingRunId = runId;
    try {
      sink.consume(runId, ev);
    } finally {
      usagePricingRunId = null;
    }
    db.transaction(() => {
      db.prepare('INSERT INTO run_events (run_id, sequence, event_type, payload_json, received_at) VALUES (?, ?, ?, ?, ?)').run(
        runId,
        ev.sequence,
        ev.type,
        JSON.stringify(redactPayload(ev.payload)),
        nowIso()
      );
      if (ev.type === 'artifact.created') {
        const content = redactText(String(ev.payload.content ?? ''));
        const r = getRow(runId);
        db.prepare(
          'INSERT INTO artifacts (id, run_id, task_id, goal_id, commit_ref, name, kind, sha256, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(
          newId('art'), runId, taskId, r.goal_id, r.commit_ref, String(ev.payload.name ?? 'artifact'), String(ev.payload.kind ?? 'file'),
          crypto.createHash('sha256').update(content, 'utf8').digest('hex'), Buffer.byteLength(content, 'utf8'), nowIso()
        );
      }
      if (ev.type === 'evidence.created') {
        evidence.insertFromRun(
          {
            taskId,
            runId,
            name: String(ev.payload.name ?? 'evidence'),
            type: (ev.payload.type as any) ?? '运行报告',
            content: String(ev.payload.content ?? ''),
          },
          { type: 'AGENT', id: getRow(runId).adapter_id, name: `${getRow(runId).adapter_id}（适配器）` }
        );
      }
    });
    if (outcome.terminal) {
      const t = outcome.terminal;
      if (t.succeeded) finish(runId, 'succeeded', null, t.exitCode);
      else finish(runId, 'failed', t.exitCode === null ? '结束事件缺少退出码' : `退出码 ${t.exitCode}${t.message ? `：${t.message}` : ''}`, t.exitCode);
    }
    return 'continue';
  }

  function isStartFailure(err: unknown): boolean {
    if (err instanceof ProcessTreeUnverifiedError) return true;
    return (
      err instanceof AgentAdapterError && (err.code === 'AGENT_NOT_INSTALLED' || err.code === 'AGENT_START_FAILED')
    );
  }

  async function finalizeRun(
    runId: string,
    lease: { release(): void } | undefined,
    finalText: string | null
  ): Promise<void> {
    const finalRow = getRow(runId);
    const chatSession = db
      .prepare(
        `SELECT s.goal_id
           FROM chat_turns ct
           JOIN chat_sessions s ON s.id = ct.chat_session_id
          WHERE ct.run_id = ?`
      )
      .get<{ goal_id: string }>(runId);
    if (
      chatSession &&
      deps.onRunFinished &&
      (finalRow.status === '已完成' || finalRow.status === '已终止')
    ) {
      try {
        deps.onRunFinished({ runId, finalText });
      } catch (err) {
        diagnostic(runId, 'chat.finish_failed', {
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (chatSession && (finalRow.status === '已完成' || finalRow.status === '已终止')) {
      publishRunTextFinished({
        runId,
        goalId: chatSession.goal_id,
        outcome: finalRow.outcome,
        hasFinalMessage: finalText !== null && finalText.trim().length > 0,
      });
    }

    let snapshot: SnapshotResult | null = null;
    if (finalRow.outcome === 'succeeded' && finalRow.worktree_id) {
      try {
        snapshot = await getChanges().snapshot(runId);
      } catch (err) {
        const detail =
          err instanceof DomainError
            ? { ...(err.extra ?? {}), message: err.message }
            : { message: err instanceof Error ? err.message : String(err) };
        diagnostic(runId, 'change.snapshot_failed', detail);
      }
    }
    if (!chatSession && snapshot && snapshot.totalFiles > 0 && deps.requestMerge) {
      const project = db
        .prepare(
          `SELECT p.is_git
           FROM tasks t
           JOIN goals g ON g.id = t.goal_id
           JOIN projects p ON p.id = g.project_id
           WHERE t.id = ?`
        )
        .get<{ is_git: number }>(finalRow.task_id);
      if (Number(project?.is_git) === 1) {
        try {
          await deps.requestMerge(finalRow.task_id, AUTO_MERGE_ACTOR);
        } catch (err) {
          const detail =
            err instanceof DomainError
              ? { code: err.code, ...(err.extra ?? {}), message: err.message }
              : { message: err instanceof Error ? err.message : String(err) };
          diagnostic(runId, 'merge.auto_request_failed', { taskId: finalRow.task_id, ...detail });
        }
      }
    }
    activeSessions.delete(runId);
    budgetStoppedRuns.delete(runId);
    invalidatePendingApprovals(runId, '运行已结束，挂起审批自动作废');
    sink.dispose(runId);
    lease?.release();
  }

  async function execute(
    runId: string,
    resume?: { cwd: string; sessionRef: string },
    rawPrompt?: string,
    chatResumeSessionRef?: string
  ) {
    const mode = resume ? 'resume' : 'start';
    const r = getRow(runId);
    let assistantDeltas = '';
    let completedAssistant: string | null = null;
    let lease;
    try {
      const timeoutMs =
        typeof deps.queueTimeoutMs === 'function' ? deps.queueTimeoutMs() ?? undefined : deps.queueTimeoutMs ?? undefined;
      lease = await slots.acquire(runId, { priority: Number(r.priority), timeoutMs });
    } catch (err) {
      if (err instanceof SlotCancelledError) {
        finish(runId, 'cancelled', mode === 'resume' ? '续接排队时被取消' : '排队时被取消', null);
        await finalizeRun(runId, undefined, null);
        return;
      }
      if (err instanceof SlotTimeoutError) {
        if (mode === 'resume') {
          restoreInterrupted(runId, `续接排队超时：${err.message}`);
          await finalizeRun(runId, undefined, null);
          return;
        }
        finish(runId, 'timeout', err.message, null);
        await finalizeRun(runId, undefined, null);
        return;
      }
      throw err;
    }
    const isChat = Boolean(db.prepare('SELECT 1 FROM chat_turns WHERE run_id = ?').get(runId));
    let sessionEstablished = false;
    try {
      const current = getRow(runId);
      if (mode === 'start' && current.status !== '等待中') return; // 排队期间已被终止
      if (mode === 'resume' && current.status !== '运行中') return;
      if (!deps.adapterFactory) {
        throw new DomainError(ApiStatusCode.AGENT_UNAVAILABLE, '当前没有可用的 Agent 适配器');
      }
      const adapter = deps.adapterFactory();
      const task = db
        .prepare(
          `SELECT t.id, t.goal_id, t.number, t.title, t.description, t.owner_id,
                  g.model AS goal_model, g.approval_mode AS goal_approval_mode, g.provider_id AS goal_provider_id,
                  p.id AS project_id, p.name AS project_name, p.directory_path, p.is_git
           FROM tasks t
           LEFT JOIN goals g ON g.id = t.goal_id
           LEFT JOIN projects p ON p.id = g.project_id
           WHERE t.id = ?`
        )
        .get<any>(r.task_id);
      if (!task) throw notFound('任务', r.task_id);
      let workdir = task.directory_path ?? '';
      let worktree: WorktreeDto | null = null;
      let worktreeBranch: string | null = null;
      let worktreeBaseRef: string | null = null;
      let worktreeId: string | null = null;
      if (mode === 'resume') {
        workdir = resume!.cwd;
        worktreeId = r.worktree_id ?? null;
        const worktreeRow = worktreeId
          ? db
              .prepare('SELECT branch, base_ref FROM worktrees WHERE id = ?')
              .get<{ branch: string; base_ref: string }>(worktreeId)
          : undefined;
        worktreeBranch = worktreeRow?.branch ?? null;
        worktreeBaseRef = worktreeRow?.base_ref ?? null;
      } else if (task.goal_id) {
        if (!workdir.trim()) {
          finish(runId, 'start_failed', '任务未绑定工作目录，无法创建 worktree 绑定', null);
          return;
        }
        // 非 Git 项目没有 worktree 隔离语义，仍在项目目录内运行
        if (worktrees && Number(task.is_git) === 1) {
          try {
            const ensured = await worktrees.ensureForTask({
              projectId: task.project_id,
              projectSlug: task.project_name ?? task.project_id,
              repoPath: workdir,
              taskId: task.id,
              taskShort: task.number || task.id,
              goalId: task.goal_id,
            });
            worktree = ensured.worktree;
            workdir = worktree.path;
          } catch (err) {
            diagnostic(runId, 'worktree.ensure_failed', { message: (err as Error).message });
            finish(runId, 'start_failed', `worktree 绑定失败：${(err as Error).message}`, null);
            return;
          }
        }
        worktreeBranch = worktree?.branch ?? null;
        worktreeBaseRef = worktree?.baseRef ?? null;
        worktreeId = worktree?.id ?? null;
      }
      const projectName = task.project_name ?? '';
      const approvalMode: 'on_request' | 'full_access' =
        mode === 'resume'
          ? ((r.approval_mode as 'on_request' | 'full_access' | null) ?? task.goal_approval_mode ?? 'on_request')
          : task.goal_approval_mode ?? 'on_request';
      const willExecuteCommand =
        r.will_execute_command === null || r.will_execute_command === undefined
          ? undefined
          : Number(r.will_execute_command) === 1;
      let promptText: string;
      if (rawPrompt !== undefined) {
        promptText = rawPrompt;
      } else {
        const promptResult = buildPrompt(
          {
            worktree: {
              path: workdir || null,
              branch: worktreeBranch,
              baseRef: worktreeBaseRef,
            },
            task: { title: task.title, spec: task.description, number: task.number, id: task.id },
            revisionFeedbacks: null,
            predecessorSummaries: null,
          },
          { provider: adapter.id }
        );
        if (promptResult.truncated) {
          diagnostic(runId, 'prompt.truncated', {
            sections: promptResult.truncatedSections,
            charCount: promptResult.charCount,
          });
        }
        promptText = promptResult.prompt;
      }
      const resolvedExecutor = resolveExecutor(
        db,
        { provider_id: task.goal_provider_id },
        { owner_id: task.owner_id }
      );
      // runs.executor_id 是用量归因（provider/vendor）的唯一来源；建行时尚未解析执行者，这里补齐（含 requeue 恢复的运行）
      if (resolvedExecutor.executor && !resolvedExecutor.issue) {
        db.prepare('UPDATE runs SET executor_id = ? WHERE id = ? AND executor_id IS NULL').run(resolvedExecutor.executor.id, runId);
      }
      const permission = resolvedExecutor.issue ? '只读' : resolvedExecutor.executor?.permission ?? '只读';
      // gateway 模式下 Dispatcher 的零消耗校验读 process.env.ANTHROPIC_BASE_URL；会话创建必须收到同一个值，否则两边网关口径分叉
      const adapterEnv: Record<string, string> = {};
      const liveGateway = deps.gatewayEnv?.() ?? null;
      if (liveGateway) {
        adapterEnv.NEXUS_GATEWAY_URL = liveGateway.baseUrl;
        if (adapter.id === 'claude-code' && resolveClaudeAuthMode(process.env) === 'gateway') {
          adapterEnv.ANTHROPIC_BASE_URL = liveGateway.baseUrl;
        }
      } else if (
        resolveClaudeAuthMode(process.env) === 'gateway' &&
        process.env.ANTHROPIC_BASE_URL !== undefined
      ) {
        adapterEnv.ANTHROPIC_BASE_URL = process.env.ANTHROPIC_BASE_URL;
      }
      const session = await adapter.createSession({
        task: {
          taskId: task.id,
          goalId: task.goal_id ?? '',
          prompt: promptText,
          workdir,
          model: task.goal_model ?? undefined,
          permission,
          willExecuteCommand,
        },
        env: adapterEnv,
        approvalMode,
        resumeSessionRef: resume?.sessionRef ?? chatResumeSessionRef,
        hooks: {
          onPermissionRequest: async (req): Promise<PermissionDecision> => {
            const action = toPolicyAction(req, workdir);
            const evaluatedPolicy = action
              ? evaluatePolicy(action, {
                  approvalMode,
                  worktreeRoot: workdir,
                  projectRoot: workdir,
                  platform: process.platform,
                })
              : null;
            const policy = resolveEffectivePolicy(req.policy, evaluatedPolicy);

            if (policy?.decision === 'ALLOW') {
              projectStep(runId, {
                kind: 'tool',
                title: `权限请求：${req.command ? req.command.slice(0, 120) : req.tool}`,
                status: 'completed',
                detail: {
                  phase: 'permission_request',
                  decision: 'allow',
                  source: 'policy',
                  callId: req.callId,
                  tool: req.tool,
                  command: req.command ?? null,
                  paths: req.paths ?? [],
                  urls: req.urls ?? [],
                  ruleId: policy.ruleId,
                  reason: policy.reason,
                  autoApproved: policy.autoApproved,
                },
              });
              diagnostic(runId, 'permission.resolved', {
                callId: req.callId,
                tool: req.tool,
                command: req.command,
                paths: req.paths,
                urls: req.urls,
                decision: 'allow',
                ruleId: policy.ruleId,
                reason: policy.reason,
                autoApproved: policy.autoApproved,
                source: 'policy',
              });
              return { behavior: 'allow' };
            }
            if (policy?.decision === 'DENY') {
              projectStep(runId, {
                kind: 'tool',
                title: `权限请求：${req.command ? req.command.slice(0, 120) : req.tool}`,
                status: 'failed',
                detail: {
                  phase: 'permission_request',
                  decision: 'deny',
                  source: 'policy',
                  callId: req.callId,
                  tool: req.tool,
                  command: req.command ?? null,
                  paths: req.paths ?? [],
                  urls: req.urls ?? [],
                  ruleId: policy.ruleId,
                  reason: policy.reason,
                  message: `策略拒绝：${policy.reason}`,
                },
              });
              diagnostic(runId, 'permission.resolved', {
                callId: req.callId,
                tool: req.tool,
                command: req.command,
                paths: req.paths,
                urls: req.urls,
                decision: 'deny',
                ruleId: policy.ruleId,
                reason: policy.reason,
                source: 'policy',
              });
              return { behavior: 'deny', message: `策略拒绝：${policy.reason}`, interrupt: false };
            }

            const approvalId = newId('app');
            let stepSeq = 0;
            db.transaction(() => {
              insertPendingApproval({
                approvalId,
                run: r,
                callId: req.callId,
                req,
                policy,
                actionKind: policy?.actionKind ?? 'command',
                adapterId: adapter.id,
                projectName,
              });
              stepSeq = projectStep(runId, {
                kind: 'tool',
                title: `审批请求：${req.command ? req.command.slice(0, 120) : req.tool}`,
                status: 'running',
                detail: {
                  phase: 'approval_request',
                  approvalId,
                  callId: req.callId,
                  tool: req.tool,
                  command: req.command ?? null,
                  paths: req.paths ?? [],
                  urls: req.urls ?? [],
                  actionKind: policy?.actionKind ?? 'command',
                  decision: policy?.decision ?? 'FAIL_CLOSED',
                  ruleId: policy?.ruleId ?? null,
                  reason: policy?.reason ?? null,
                },
              });
              transition(
                runId,
                { status: '待人工干预' },
                'run.awaiting_approval',
                {
                  approvalId,
                  callId: req.callId,
                  decision: policy?.decision ?? 'FAIL_CLOSED',
                  ruleId: policy?.ruleId ?? null,
                }
              );
            });
            tracker.pause();
            diagnostic(runId, 'permission.pending', {
              callId: req.callId,
              tool: req.tool,
              command: req.command,
              paths: req.paths,
              urls: req.urls,
              approvalId,
              actionKind: policy?.actionKind ?? 'command',
              decision: policy?.decision ?? 'FAIL_CLOSED',
              ruleId: policy?.ruleId ?? null,
              reason: policy?.reason ?? null,
            });
            return new Promise<PermissionDecision>((resolve) => {
              pendingApprovals.set(pendingApprovalKey(runId, req.callId), {
                runId,
                callId: req.callId,
                approvalId,
                stepSeq,
                resolve,
                resume: () => tracker.resume(),
              });
            });
          },
        },
      });
      if (getRow(runId).status === '已终止') {
        sessionEstablished = true;
        await session.stop('user', 5000).catch((err) => {
          diagnostic(runId, 'session.stop_failed', { reason: 'user', message: (err as Error).message });
        });
        return;
      }
      if (mode === 'resume') {
        // run.resumed 已在 resume() 写入；这里只补新会话的 pid/sessionRef，不重复写 run.started
        db.prepare(
          `UPDATE runs
           SET pid = ?, session_ref = ?, approval_mode = ?, timeout_class = ?, cwd = ?, worktree_id = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          session.pid,
          session.sessionRef ?? resume!.sessionRef,
          approvalMode,
          TIMEOUT_CLASS,
          workdir,
          worktreeId,
          nowIso(),
          runId
        );
      } else {
        transition(
          runId,
          {
            status: '运行中',
            started_at: nowIso(),
            pid: session.pid,
            session_ref: session.sessionRef,
            approval_mode: approvalMode,
            timeout_class: TIMEOUT_CLASS,
            worktree_id: worktreeId,
          },
          'run.started',
          { adapterId: adapter.id, branch: worktreeBranch },
          SYSTEM,
          () => {
            const startedAt = nowIso();
            const startedRun = getRow(runId);
            const promoted = db
              .prepare(
                `UPDATE tasks
                 SET status = '进行中', started_at = COALESCE(started_at, ?), version = version + 1, updated_at = ?
                 WHERE id = ? AND status = '待开始'`
              )
              .run(startedAt, startedAt, startedRun.task_id);
            if (Number(promoted.changes) !== 1) return;
            appendStateEvent(db, 'task_state_events', {
              aggregateId: startedRun.task_id,
              eventType: 'task.status_changed',
              actorType: SYSTEM.type,
              actorId: SYSTEM.id,
              payload: { from: '待开始', to: '进行中', action: 'run_started', runId },
            });
          }
        );
      }
      sessionEstablished = true;
      activeSessions.set(runId, session);
      const validator = new RunEventValidator();
      let timedOut = false;
      const tracker = (deps.timeoutTrackerFactory ?? ((options: RunTimeoutOptions) => new RunTimeoutTracker(options)))({
        runId,
        timeoutClass: TIMEOUT_CLASS,
        onTimeout: (id) => {
          if (timedOut) return;
          timedOut = true;
          diagnostic(id, 'run.timeout', { timeoutClass: TIMEOUT_CLASS });
          session.stop('timeout', 5000).catch((err) => {
            diagnostic(id, 'session.stop_failed', { reason: 'timeout', message: (err as Error).message });
          });
          finish(id, 'timeout', '运行超时', null);
        },
        onHeartbeatNotice: (notice) => {
          diagnostic(runId, 'run.heartbeat', {
            silentMinutes: notice.silentMinutes,
            silentMs: notice.silentMs,
            lastOutputAt: notice.lastOutputAtIso,
            message: notice.message,
          });
        },
      });
      try {
        for await (const ev of session.events()) {
          if (timedOut) break;
          if (budgetStoppedRuns.has(runId)) break;
          if (getRow(runId).status === '已终止') {
            break;
          }
          tracker.onOutput();
          if (handleEvent(runId, r.task_id, ev, validator) === 'stop') {
            await session.stop('protocol_error', 5000);
            finish(runId, 'failed', '事件序列不合法（详见运行诊断）', null);
            break;
          }
          if (isChat && ev.type === 'item.text.delta') {
            const payload = ev.payload as { channel?: string; text?: unknown; itemId?: unknown };
            const channel = typeof payload.channel === 'string' ? payload.channel : '';
            if (
              channel.length > 0 &&
              !channel.toLowerCase().includes('reasoning') &&
              typeof payload.text === 'string'
            ) {
              assistantDeltas += payload.text;
              publishRunTextDelta({
                runId,
                goalId: task.goal_id ?? '',
                sequence: ev.sequence,
                channel,
                text: payload.text,
                ...(typeof payload.itemId === 'string' ? { itemId: payload.itemId } : {}),
              });
            }
          } else if (isChat && ev.type === 'item.completed') {
            const payload = ev.payload as {
              kind?: string;
              summary?: unknown;
              status?: string;
              detail?: { rawType?: string };
            };
            if (
              payload.kind === 'message' &&
              payload.status !== 'failed' &&
              typeof payload.summary === 'string' &&
              payload.summary.length > 0 &&
              payload.detail?.rawType !== 'reasoning' &&
              payload.detail?.rawType !== 'userMessage'
            ) {
              completedAssistant = payload.summary;
            }
          }
          if (ev.type === 'turn.status') {
            const status = ev.payload.status;
            if (status === 'started' || status === 'running') tracker.turnStarted();
            else tracker.turnEnded();
          }
        }
      } finally {
        tracker.dispose();
      }
      if (budgetStoppedRuns.has(runId)) {
        finish(runId, 'cancelled', BUDGET_STOP_REASON, null);
      } else if (!validator.hasEnded) {
        finish(runId, 'failed', '事件流在结束事件之前中断', null);
      }
    } catch (err) {
      diagnostic(runId, 'adapter.error', { message: (err as Error).message });
      if (getRow(runId).status === '已终止') {
        return;
      }
      if (mode === 'resume' && !sessionEstablished) {
        restoreInterrupted(runId, `续接失败：${(err as Error).message}`);
      } else if (!sessionEstablished && chatResumeSessionRef) {
        finish(runId, 'failed', `resume_failed：${(err as Error).message}`, null);
      } else if (!sessionEstablished && isStartFailure(err)) {
        finish(runId, 'start_failed', (err as Error).message, null);
      } else {
        finish(runId, 'failed', `适配器异常：${(err as Error).message}`, null);
      }
    } finally {
      const finalText = completedAssistant ?? (assistantDeltas.length > 0 ? assistantDeltas : null);
      await finalizeRun(runId, lease, finalText);
    }
  }

  return {
    get: (id: string) => toDto(getRowForView(id), deps.slots.queuePosition(id)),
    list(filter: { taskId?: string }) {
      const rows = filter.taskId
        ? db.prepare(`${RUN_VIEW_SELECT} WHERE r.task_id = ? ORDER BY r.queued_at, r.id`).all<any>(filter.taskId)
        : db.prepare(`${RUN_VIEW_SELECT} ORDER BY r.queued_at DESC, r.id DESC`).all<any>();
      return rows.map((r) => toDto(r, deps.slots.queuePosition(r.id)));
    },
    /** bootstrap 用：只返回活跃运行（等待中/运行中/待人工干预），不返回历史 */
    listActive() {
      const rows = db
        .prepare(`${RUN_VIEW_SELECT} WHERE r.status IN ('等待中', '运行中', '待人工干预') ORDER BY r.queued_at, r.id`)
        .all<any>();
      return rows.map((r) => toDto(r, deps.slots.queuePosition(r.id)));
    },
    events(id: string) {
      getRow(id);
      return {
        events: db.prepare('SELECT sequence, event_type AS type, payload_json, received_at FROM run_events WHERE run_id = ? ORDER BY sequence').all<any>(id)
          .map((e) => ({ sequence: Number(e.sequence), type: e.type, payload: JSON.parse(e.payload_json), receivedAt: e.received_at })),
        diagnostics: db.prepare('SELECT kind, detail_json, created_at FROM run_diagnostics WHERE run_id = ? ORDER BY id').all<any>(id)
          .map((d) => ({ kind: d.kind, detail: JSON.parse(d.detail_json), createdAt: d.created_at })),
        artifacts: db.prepare('SELECT id, name, kind, sha256, size_bytes, commit_ref FROM artifacts WHERE run_id = ? ORDER BY created_at, id').all<any>(id)
          .map((a) => ({ id: a.id, name: a.name, kind: a.kind, sha256: a.sha256, sizeBytes: Number(a.size_bytes), commit: a.commit_ref })),
      };
    },
    /** GET /runs/:id/logs：内存环形缓冲中的 run.log 切片（运行结束 dispose 后为空） */
    logs(id: string, afterSeq = 0) {
      getRow(id);
      return sink.getLogs(id, afterSeq).map((c) => ({
        seq: c.seq,
        stream: c.stream,
        chunk: c.chunk,
        byteLength: c.byteLength,
        itemId: c.itemId ?? null,
        firstEventAt: c.firstEventAt,
        flushedAt: c.flushedAt,
      }));
    },

    /**
     * BE-406 网关用量入账接缝：由网关用量拉取器（真实 Magpie 端点待 402b-2 实测）或替身调用。
     * 按 runId 关联 run/task，写 source='gateway'；与同一运行 agent_event 来源偏差超过
     * ARCHITECTURE §8.1 的 10% 阈值时写诊断，并按预算口径触发软停检查。
     */
    recordGatewayUsage(input: GatewayRunUsageInput): {
      recorded: boolean;
      deviation: GatewayRunUsageResult['deviation'];
    } {
      if (!usage) return { recorded: false, deviation: null };
      const result = usage.recordGatewayRunUsage(input);
      if (result.deviation && result.deviation.ratio > GATEWAY_USAGE_DEVIATION_RATIO) {
        diagnostic(input.runId, 'usage.gateway_deviation', {
          gatewayTotalTokens: result.deviation.gatewayTotalTokens,
          agentEventTotalTokens: result.deviation.agentEventTotalTokens,
          ratio: result.deviation.ratio,
          threshold: GATEWAY_USAGE_DEVIATION_RATIO,
        });
      }
      if (budget.checkAfterUsage().level === 'paused') stopAllForBudget();
      return { recorded: true, deviation: result.deviation };
    },

    /** 创建运行并排队（不等待执行结束）；预算拦截点 = 运行指令 */
    start(
      input: {
        taskId: string;
        commit: string;
        priority?: number;
        willExecuteCommand?: boolean;
        promptMode?: 'raw';
        rawPrompt?: string;
        /** 单角色对话后续 turn：只用于适配器续接上下文，run 仍按 start 模式新建 */
        chatResumeSessionRef?: string;
      },
      actor: Actor
    ): RunDto {
      const adapterFactory = deps.adapterFactory;
      if (!adapterFactory) {
        throw new DomainError(
          ApiStatusCode.AGENT_UNAVAILABLE,
          '当前没有可用的 Agent 适配器（NEXUS_ADAPTER=none 或 auto 未选择；fake / codex-cli / claude-code 由 adapterFactory 注入）'
        );
      }
      const adapter = adapterFactory();
      const adapterId = adapter.id;
      if (input.chatResumeSessionRef && !adapter.capabilities.resume) {
        throw new DomainError(
          ApiStatusCode.CAPABILITY_GATE_FAILED,
          `执行者 ${adapterId} 不支持会话续接（resume），不能发起后续 turn`
        );
      }
      budget.assertNotPaused('启动运行');
      const task = db.prepare('SELECT id, goal_id FROM tasks WHERE id = ?').get<{ id: string; goal_id: string | null }>(input.taskId);
      if (!task) throw notFound('任务', input.taskId);
      const id = newId('run');
      const now = nowIso();
      const willExecuteCommand =
        input.willExecuteCommand === undefined ? null : input.willExecuteCommand ? 1 : 0;
      const queuePosition = deps.slots.queuePositionForNew(input.priority ?? 0);
      db.transaction(() => {
        db.prepare(
          `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, priority, will_execute_command, queued_at, version, created_at, updated_at)
           VALUES (?, ?, ?, ?, '等待中', ?, ?, ?, ?, 1, ?, ?)`
        ).run(
          id,
          task.id,
          task.goal_id,
          adapterId,
          input.commit,
          input.priority ?? 0,
          willExecuteCommand,
          now,
          now,
          now
        );
        appendStateEvent(db, 'run_state_events', {
          aggregateId: id,
          eventType: 'run.queued',
          actorType: actor.type,
          actorId: actor.id,
          payload: { priority: input.priority ?? 0, queuePosition },
        });
        if (task.goal_id) projectGoal(db, task.goal_id);
      });
      const rawPrompt = input.promptMode === 'raw' ? input.rawPrompt : undefined;
      const p = execute(id, undefined, rawPrompt, input.chatResumeSessionRef)
        .catch((err) => diagnostic(id, 'orchestrator.error', { message: (err as Error).message }))
        .finally(() => running.delete(id));
      running.set(id, p);
      return toDto(getRowForView(id), deps.slots.queuePosition(id));
    },

    /** 启动恢复用（§7.3 第 3 步）：将已落库的「等待中」运行按原优先级重新放入内存队列，幂等跳过已在队列/执行中的运行 */
    requeue(id: string): boolean {
      if (running.has(id) || slots.has(id)) return false;
      const r = getRow(id);
      if (r.status !== '等待中') return false;
      const queuePosition = deps.slots.queuePositionForNew(Number(r.priority));
      db.transaction(() => {
        appendStateEvent(db, 'run_state_events', {
          aggregateId: id,
          eventType: 'run.queued',
          actorType: SYSTEM.type,
          actorId: SYSTEM.id,
          payload: { priority: Number(r.priority), queuePosition },
        });
        const goalId = goalIdForRun(id);
        if (goalId) projectGoal(db, goalId);
      });
      const p = execute(id)
        .catch((err) => diagnostic(id, 'orchestrator.error', { message: (err as Error).message }))
        .finally(() => running.delete(id));
      running.set(id, p);
      return true;
    },

    /**
     * S-13 续接：复用原 run 行、原 cwd 与原 session_ref，不新建 run。
     * 门禁由 W 注入 inboxService.assertRunResumeAllowed；拒绝时保留后端 message（42230）。
     */
    resume(id: string, actor: Actor): RunDto {
      const run = getRow(id);
      if (!deps.assertRunResumeAllowed) {
        throw new DomainError(
          ApiStatusCode.CAPABILITY_GATE_FAILED,
          '运行续接门禁未接入，不能续接中断运行（42230）'
        );
      }
      if (running.has(id) || slots.has(id)) {
        throw new DomainError(ApiStatusCode.CONFLICT, `运行正在续接或执行中，不能重复续接：${id}`);
      }
      if (!deps.adapterFactory) {
        throw new DomainError(ApiStatusCode.AGENT_UNAVAILABLE, '当前没有可用的 Agent 适配器');
      }
      const adapterId = deps.adapterFactory().id;
      const gate = deps.assertRunResumeAllowed(id);
      if (gate.adapterId !== adapterId) {
        throw new DomainError(
          ApiStatusCode.CAPABILITY_GATE_FAILED,
          `运行绑定的适配器 ${gate.adapterId} 与当前执行者 ${adapterId} 不一致，不能续接（42230）`
        );
      }
      const cwd = gate.cwd!;
      const sessionRef = run.session_ref!;
      transition(
        id,
        {
          status: '运行中',
          pid: null,
          cwd,
          outcome: null,
          ended_at: null,
          failure_reason: null,
          exit_code: null,
          duration_ms: null,
        },
        'run.resumed',
        { adapterId, sessionRef, cwd },
        actor
      );
      const p = execute(id, { cwd, sessionRef })
        .catch((err) => diagnostic(id, 'orchestrator.error', { message: (err as Error).message }))
        .finally(() => running.delete(id));
      running.set(id, p);
      return toDto(getRowForView(id), deps.slots.queuePosition(id));
    },

    /** 终止：排队中直接取消；运行中落终止终态后立即 stop 活动会话（先协议中断，再按 graceMs 强杀进程树） */
    terminate(id: string, actor: Actor): RunDto {
      const r = getRow(id);
      if (r.status === '已完成' || r.status === '已终止') {
        throw new DomainError(ApiStatusCode.INVALID_STATE_TRANSITION, `运行状态不允许从「${r.status}」变为「已终止」`);
      }
      if (!slots.cancel(id)) {
        const session = activeSessions.get(id);
        db.transaction(() => {
          db.prepare("UPDATE runs SET status = '已终止', outcome = 'cancelled', failure_reason = ?, ended_at = ?, version = version + 1, updated_at = ? WHERE id = ?").run(
            '用户终止', nowIso(), nowIso(), id
          );
          appendStateEvent(db, 'run_state_events', { aggregateId: id, eventType: 'run.cancelled', actorType: actor.type, actorId: actor.id, payload: {} });
          const goalId = goalIdForRun(id);
          if (goalId) projectGoal(db, goalId);
        });
        if (session) {
          activeSessions.delete(id);
          session.stop('user', 5000).catch((err) => {
            diagnostic(id, 'session.stop_failed', { reason: 'user', message: (err as Error).message });
          });
        }
      }
      invalidatePendingApprovals(id, '运行已终止，挂起审批自动作废');
      return toDto(getRowForView(id), deps.slots.queuePosition(id));
    },

    /** 供审批决策路径回传（runId + callId 定位挂起会话）：批准 → allow；已拒绝 → deny+interrupt；驳回 → deny（保留会话） */
    resolvePendingApproval,

    /**
     * 运行中 steer 入口（BE-504b）。
     * - run 不存在：40400；
     * - run 不在运行中：40003；
     * - 适配器不支持 steer：42230（由调用方按 FR-CHAT-06 降级为下一轮）。
     */
    async steer(id: string, text: string): Promise<{ runId: string; delivery: 'steer' }> {
      budget.assertNotPaused('运行中追加指令');
      const run = getRow(id);
      if (run.status !== '运行中') {
        throw invalidTransition('运行', run.status, '追加指令');
      }
      const session = activeSessions.get(id);
      if (!session) {
        throw new DomainError(ApiStatusCode.AGENT_UNAVAILABLE, `运行会话不可用，无法追加指令：${id}`);
      }
      try {
        await session.steer(text);
      } catch (err) {
        if (err instanceof AgentAdapterError && err.code === 'AGENT_UNSUPPORTED') {
          throw new DomainError(
            ApiStatusCode.CAPABILITY_GATE_FAILED,
            '该执行者暂不支持运行中追加指令，将在本次运行结束后作为新一轮执行'
          );
        }
        throw err;
      }
      diagnostic(id, 'run.steer', { chars: text.length });
      return { runId: id, delivery: 'steer' as const };
    },

    /** 测试用：等待某个运行的编排协程结束 */
    async waitFor(id: string) {
      await running.get(id);
    },
    async drain() {
      await Promise.all([...running.values()]);
    },
  };
}

export type RunService = ReturnType<typeof createRunService>;
