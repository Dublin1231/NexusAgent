import { createHash } from 'crypto';
import type { ChatMessage } from '../../src/types/platform';
import type { SqlDatabase } from '../db/driver';
import type { EventHub, StreamEvent } from '../events/eventHub';
import { nowIso } from '../ids';

/**
 * 会话卡片投影（BE-504b）。
 *
 * OQ-07：EventHub 只告诉我们「哪个聚合发生了什么」，不在事件里携带业务数据。
 * 本模块因此只读取 aggregateType / aggregateId / eventType / sequence，其余字段一律回读数据库，
 * 再按 (goalId, kind, refType, refId) 生成或更新 goal_messages 中的卡片消息。
 */
export type ConversationCardKind =
  | 'split'
  | 'dispatch'
  | 'step_summary'
  | 'approval'
  | 'completion'
  | 'error';

export interface ConversationCardsDeps {
  db: SqlDatabase;
  hub: Pick<EventHub, 'subscribe'>;
}

export interface ConversationCards {
  /** 幂等：重复调用只保留一个 EventHub 订阅。 */
  start(): void;
  /** 取消订阅；之后到货的事件不会再触发任何数据库访问。 */
  stop(): void;
}

interface SplitCardRow {
  id: string;
  plan_json: string;
  reason: string;
  task_count: number;
  executor_count: number;
  usage_multiplier: number | null;
  status: 'pending' | 'accepted' | 'dismissed';
}

interface RunCardRow {
  id: string;
  task_id: string;
  goal_id: string | null;
  status: string;
  outcome: string | null;
  adapter_id: string;
  executor_id: string | null;
  commit_ref: string;
  started_at: string | null;
  ended_at: string | null;
  duration_ms: number | null;
  exit_code: number | null;
  failure_reason: string | null;
  task_title: string | null;
  task_branch: string | null;
  project_name: string | null;
  worktree_branch: string | null;
}

interface ApprovalCardRow {
  id: string;
  goal_id: string | null;
  task_id: string | null;
  run_id: string | null;
  title: string;
  type: string;
  status: string;
  action_kind: string | null;
  action_summary: string;
  reason: string;
  command_text: string | null;
  requester_name: string;
  project_name: string;
  decision_comment: string | null;
  revision: number;
  version: number;
  created_at: string;
  updated_at: string;
}

interface StepRow {
  seq: number;
  kind: string;
  title: string;
  status: string;
  started_at: string;
  ended_at: string | null;
}

interface CardInput {
  goalId: string;
  kind: ConversationCardKind;
  refType: string;
  refId: string;
  content: string;
  payload: Record<string, unknown>;
  message?: Record<string, unknown>;
}

const SPLIT_EVENTS = new Set(['goal.split_accepted', 'goal.split_dismissed']);
const APPROVAL_EVENTS = new Set(['approval.created', 'approval.decided', 'approval.resubmitted']);
const RUN_CARD_EVENTS = new Set([
  'run.queued',
  'run.updated',
  'run.started',
  'run.awaiting_approval',
  'run.succeeded',
  'run.failed',
  'run.cancelled',
  'run.timeout',
  'run.interrupted',
  'run.start_failed',
]);
const SUCCESS_EVENTS = new Set(['run.succeeded']);
const FAILURE_EVENTS = new Set(['run.failed', 'run.timeout', 'run.interrupted', 'run.start_failed']);
const CANCELLED_EVENTS = new Set(['run.cancelled']);

const RUN_CARD_SELECT = `SELECT r.id, r.task_id, COALESCE(r.goal_id, t.goal_id) AS goal_id,
       r.status, r.outcome, r.adapter_id, r.executor_id, r.commit_ref,
       r.started_at, r.ended_at, r.duration_ms, r.exit_code, r.failure_reason,
       t.title AS task_title, t.branch AS task_branch,
       p.name AS project_name, w.branch AS worktree_branch
  FROM runs r
  LEFT JOIN tasks t ON t.id = r.task_id
  LEFT JOIN goals g ON g.id = COALESCE(r.goal_id, t.goal_id)
  LEFT JOIN projects p ON p.id = g.project_id
  LEFT JOIN worktrees w ON w.id = r.worktree_id AND w.status NOT IN ('removed', 'failed')
 WHERE r.id = ?`;

const APPROVAL_CARD_SELECT = `SELECT a.id, COALESCE(a.goal_id, t.goal_id) AS goal_id,
       a.task_id, a.run_id, a.title, a.type, a.status, a.action_kind, a.action_summary,
       a.reason, a.command_text, a.requester_name, a.project_name, a.decision_comment,
       a.revision, a.version, a.created_at, a.updated_at
  FROM approvals a
  LEFT JOIN tasks t ON t.id = a.task_id
 WHERE a.id = ?`;

function parseObject(json: string): Record<string, unknown> {
  return JSON.parse(json) as Record<string, unknown>;
}

function outcomeLabel(outcome: string | null): string {
  switch (outcome) {
    case 'succeeded':
      return '已完成';
    case 'failed':
      return '失败';
    case 'cancelled':
      return '已取消';
    case 'timeout':
      return '超时';
    case 'interrupted':
      return '已中断';
    case 'start_failed':
      return '启动失败';
    default:
      return outcome ?? '未知结果';
  }
}

function durationSec(durationMs: number | null): number | null {
  return durationMs === null ? null : Math.max(0, Math.round(durationMs / 1000));
}

/** 卡片主键由业务键派生：同一来源重复投影时落回同一行，天然幂等。 */
function cardId(goalId: string, kind: ConversationCardKind, refType: string, refId: string): string {
  const digest = createHash('sha256').update(`${goalId}\0${kind}\0${refType}\0${refId}`).digest('hex');
  return `card-${digest.slice(0, 24)}`;
}

export function createConversationCards(deps: ConversationCardsDeps): ConversationCards {
  const { db, hub } = deps;
  let started = false;
  let unsubscribe: (() => void) | null = null;

  function upsertCard(input: CardInput): void {
    const id = cardId(input.goalId, input.kind, input.refType, input.refId);
    const now = nowIso();
    const message = {
      id,
      senderType: 'agent' as const,
      agentId: 'system',
      agentName: '系统',
      timestamp: now,
      content: input.content,
      ...(input.message ?? {}),
    };
    const payload = { card: input.kind, ...input.payload };
    db.prepare(
      `INSERT INTO goal_messages
         (id, goal_id, seq, sender_type, message_json, created_at, kind, ref_type, ref_id, payload_json)
       VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM goal_messages WHERE goal_id = ?),
               'agent', ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         message_json = excluded.message_json,
         payload_json = excluded.payload_json`
    ).run(
      id,
      input.goalId,
      input.goalId,
      JSON.stringify(message satisfies ChatMessage),
      now,
      input.kind,
      input.refType,
      input.refId,
      JSON.stringify(payload)
    );
  }

  function splitSuggestionIdFor(goalId: string, event: StreamEvent): string | null {
    const stateEvent = db
      .prepare('SELECT payload_json FROM goal_state_events WHERE aggregate_id = ? AND sequence = ?')
      .get<{ payload_json: string }>(goalId, event.sequence);
    if (stateEvent) {
      const payload = parseObject(stateEvent.payload_json);
      if (typeof payload.suggestionId === 'string') return payload.suggestionId;
    }
    return (
      db
        .prepare(
          `SELECT id FROM split_suggestions
            WHERE goal_id = ? AND status IN ('accepted', 'dismissed')
            ORDER BY decided_at DESC, id DESC
            LIMIT 1`
        )
        .get<{ id: string }>(goalId)?.id ?? null
    );
  }

  function renderSplit(event: StreamEvent): void {
    const suggestionId = splitSuggestionIdFor(event.aggregateId, event);
    if (!suggestionId) return;
    const row = db
      .prepare(
        `SELECT id, plan_json, reason, task_count, executor_count, usage_multiplier, status
           FROM split_suggestions
          WHERE id = ? AND goal_id = ?`
      )
      .get<SplitCardRow>(suggestionId, event.aggregateId);
    if (!row) return;

    const plan = parseObject(row.plan_json);
    const accepted = row.status === 'accepted';
    const content = accepted
      ? `拆分已确认：创建 ${row.task_count} 个任务，分配给 ${row.executor_count} 个执行者。`
      : '拆分建议已忽略：继续按单一目标执行。';
    upsertCard({
      goalId: event.aggregateId,
      kind: 'split',
      refType: 'split_suggestion',
      refId: row.id,
      content,
      payload: {
        suggestionId: row.id,
        status: row.status,
        taskCount: Number(row.task_count),
        executorCount: Number(row.executor_count),
        usageMultiplier: row.usage_multiplier,
        reason: row.reason,
        plan,
      },
      message: {
        splitSuggestion: {
          id: row.id,
          taskCount: Number(row.task_count),
          executorCount: Number(row.executor_count),
          usageMultiplier: row.usage_multiplier,
          reason: row.reason,
          proposedPlan: plan,
          status: row.status,
        },
      },
    });
  }

  function renderDispatch(runId: string): void {
    const run = db.prepare(RUN_CARD_SELECT).get<RunCardRow>(runId);
    if (!run?.goal_id) return;

    const queueEvent = db
      .prepare(
        `SELECT payload_json FROM run_state_events
          WHERE aggregate_id = ? AND event_type = 'run.queued'
          ORDER BY id DESC LIMIT 1`
      )
      .get<{ payload_json: string }>(runId);
    const queuePayload = queueEvent ? parseObject(queueEvent.payload_json) : {};
    const queuePosition =
      typeof queuePayload.queuePosition === 'number' ? queuePayload.queuePosition : null;
    const branch = run.worktree_branch ?? run.task_branch ?? null;
    const taskTitle = run.task_title ?? run.task_id;
    const branchText = branch ? `，分支 ${branch}` : '';

    upsertCard({
      goalId: run.goal_id,
      kind: 'dispatch',
      refType: 'run',
      refId: run.id,
      content: `派发：任务「${taskTitle}」→ ${run.adapter_id}（${run.status}）${branchText}`,
      payload: {
        runId: run.id,
        taskId: run.task_id,
        taskTitle,
        status: run.status,
        outcome: run.outcome,
        adapterId: run.adapter_id,
        executorId: run.executor_id,
        branch,
        commit: run.commit_ref,
        queuePosition,
        projectName: run.project_name,
        startedAt: run.started_at,
        endedAt: run.ended_at,
      },
      message: { statusText: run.status },
    });
  }

  function renderStepSummary(runId: string): void {
    const run = db.prepare(RUN_CARD_SELECT).get<RunCardRow>(runId);
    if (!run?.goal_id) return;
    const steps = db
      .prepare(
        `SELECT seq, kind, title, status, started_at, ended_at
           FROM run_steps WHERE run_id = ? ORDER BY seq`
      )
      .all<StepRow>(runId);
    const completed = steps.filter((step) => step.status === 'completed').length;
    const failed = steps.filter((step) => step.status === 'failed').length;
    const running = steps.length - completed - failed;
    const content =
      steps.length === 0
        ? '步骤摘要：本次运行没有记录到步骤。'
        : `步骤摘要：共 ${steps.length} 步，完成 ${completed} 步，失败 ${failed} 步${running > 0 ? `，进行中 ${running} 步` : ''}。`;

    upsertCard({
      goalId: run.goal_id,
      kind: 'step_summary',
      refType: 'run',
      refId: run.id,
      content,
      payload: {
        runId: run.id,
        taskId: run.task_id,
        total: steps.length,
        completed,
        failed,
        running,
        steps: steps.map((step) => ({
          seq: Number(step.seq),
          kind: step.kind,
          title: step.title,
          status: step.status,
          startedAt: step.started_at,
          endedAt: step.ended_at,
        })),
      },
      message: { statusText: '步骤摘要' },
    });
  }

  function renderApproval(approvalId: string): void {
    const row = db.prepare(APPROVAL_CARD_SELECT).get<ApprovalCardRow>(approvalId);
    if (!row?.goal_id) return;
    const content =
      row.status === '待审批' ? `审批请求：${row.title}` : `审批${row.status}：${row.title}`;
    upsertCard({
      goalId: row.goal_id,
      kind: 'approval',
      refType: 'approval',
      refId: row.id,
      content,
      payload: {
        approvalId: row.id,
        taskId: row.task_id,
        runId: row.run_id,
        title: row.title,
        type: row.type,
        status: row.status,
        actionKind: row.action_kind,
        actionSummary: row.action_summary,
        reason: row.reason,
        commandText: row.command_text,
        requesterName: row.requester_name,
        projectName: row.project_name,
        decisionComment: row.decision_comment,
        revision: Number(row.revision),
        version: Number(row.version),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
      message: { statusText: row.status },
    });
  }

  function renderCompletion(runId: string): void {
    const run = db.prepare(RUN_CARD_SELECT).get<RunCardRow>(runId);
    if (!run?.goal_id) return;
    const label = outcomeLabel(run.outcome);
    const seconds = durationSec(run.duration_ms);
    const taskTitle = run.task_title ?? run.task_id;
    const branch = run.worktree_branch ?? run.task_branch ?? null;
    const durationText = seconds === null ? '' : `，用时 ${seconds} 秒`;
    upsertCard({
      goalId: run.goal_id,
      kind: 'completion',
      refType: 'run',
      refId: run.id,
      content: `运行${label}：任务「${taskTitle}」${durationText}${run.failure_reason ? `（${run.failure_reason}）` : ''}`,
      payload: {
        runId: run.id,
        taskId: run.task_id,
        outcome: run.outcome,
        status: run.status,
        durationMs: run.duration_ms,
        exitCode: run.exit_code,
        commit: run.commit_ref,
        branch,
        endedAt: run.ended_at,
        failureReason: run.failure_reason,
      },
      message: {
        statusText: label,
        ...(seconds !== null ? { durationSec: seconds } : {}),
      },
    });
  }

  function renderError(runId: string): void {
    const run = db.prepare(RUN_CARD_SELECT).get<RunCardRow>(runId);
    if (!run?.goal_id) return;
    const label = outcomeLabel(run.outcome);
    const taskTitle = run.task_title ?? run.task_id;
    const reason = run.failure_reason ?? '未提供失败原因';
    upsertCard({
      goalId: run.goal_id,
      kind: 'error',
      refType: 'run',
      refId: run.id,
      content: `运行${label}：任务「${taskTitle}」：${reason}`,
      payload: {
        runId: run.id,
        taskId: run.task_id,
        outcome: run.outcome,
        status: run.status,
        failureReason: run.failure_reason,
        exitCode: run.exit_code,
        endedAt: run.ended_at,
      },
      message: { errorInfo: { title: `运行${label}`, message: reason } },
    });
  }

  function onEvent(event: StreamEvent): void {
    if (!started) return;

    if (event.aggregateType === 'goal' && SPLIT_EVENTS.has(event.eventType)) {
      renderSplit(event);
      return;
    }
    if (event.aggregateType === 'approval' && APPROVAL_EVENTS.has(event.eventType)) {
      renderApproval(event.aggregateId);
      return;
    }
    if (event.aggregateType !== 'run') return;

    if (RUN_CARD_EVENTS.has(event.eventType)) renderDispatch(event.aggregateId);
    if (SUCCESS_EVENTS.has(event.eventType) || FAILURE_EVENTS.has(event.eventType) || CANCELLED_EVENTS.has(event.eventType)) {
      renderStepSummary(event.aggregateId);
    }
    if (SUCCESS_EVENTS.has(event.eventType) || CANCELLED_EVENTS.has(event.eventType)) {
      renderCompletion(event.aggregateId);
    }
    if (FAILURE_EVENTS.has(event.eventType)) renderError(event.aggregateId);
  }

  return {
    start() {
      if (started) return;
      started = true;
      unsubscribe = hub.subscribe(onEvent);
    },
    stop() {
      if (!started) return;
      started = false;
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}
