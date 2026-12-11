import fs from 'fs';
import type { SqlDatabase } from '../db/driver';
import type {
  ApprovalItem,
  ChatMessage,
  Conversation,
  GoalDivisionMode,
  SplitSuggestionData,
  TaskNode,
} from '../../src/types/platform';
import type { TaskStatus } from '../../src/shared/domain';
import { classifyGoal } from '../orchestrator/splitPlanner';
import { resolveGoalSubmitStrategy } from '../../src/utils/workbenchHelpers';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { appendStateEvent } from '../events/stateEvents';
import { DomainError, forbidden, invalidTransition, notFound, versionConflict } from '../errors';
import { newId, nowIso } from '../ids';
import { GitService, type GitLogEntry } from '../git';
import type { Actor } from './actor';
import { buildDispatchPlan, buildSplitSuggestion } from './dispatchPlan';
import { projectGoal } from './goalProjector';
import {
  canTransitionTask,
  nextApprovalStatus,
  resolveSplitDecision,
  type ApprovalDecision,
  type SplitDecision,
} from './stateMachines';
import type { PageQuery } from '../validation';

// ---------------------------------------------------------------------------
// DTO：real 模式下未采集的字段返回 null，不填假值
// ---------------------------------------------------------------------------

type Nullable<T, K extends keyof T> = Omit<T, K> & { [P in K]: T[P] | null };

export type TaskDto = Nullable<
  TaskNode,
  | 'startedAt'
  | 'duration'
  | 'fileCount'
  | 'primaryFile'
  | 'additions'
  | 'deletions'
  | 'latestCommitMsg'
  | 'latestCommitHash'
  | 'latestCommitTime'
> & {
  goalId: string | null;
  projectId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  worktree: TaskWorktreeDto | null;
};

export interface TaskWorktreeDto {
  id: string;
  path: string;
  branch: string;
  headCommit: string | null;
  status: 'creating' | 'ready' | 'in_use' | 'merged' | 'removing' | 'removed' | 'orphaned' | 'failed';
  dirty: boolean;
}

export interface TaskCommitDto {
  hash: string;
  shortHash: string;
  authorName: string;
  authorEmail: string;
  authoredAt: string;
  subject: string;
  body: string;
}

export interface TaskDeliverableDto {
  id: string;
  name: string;
  type: string;
  status: string;
  branch: string;
  commit: string;
  runId: string | null;
  sizeBytes: number | null;
  sha256: string;
  updatedAt: string;
  archivedAt: string | null;
}

export type GoalDto = Conversation & { version: number; createdAt: string; prompt: string; divisionMode: GoalDivisionMode };

export type ApprovalDto = ApprovalItem & {
  revision: number;
  version: number;
  decisionComment: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  actionKind: string | null;
  commandText: string | null;
};

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

// ---------------------------------------------------------------------------
// 行映射
// ---------------------------------------------------------------------------

interface TaskRow {
  id: string;
  goal_id: string | null;
  project_id: string | null;
  number: string;
  title: string;
  description: string;
  status: TaskStatus;
  owner_id: string;
  owner_name: string;
  upstream_name: string | null;
  branch: string;
  progress: number;
  dependencies_json: string;
  parallel_group: string | null;
  latest_commit_hash: string | null;
  latest_commit_msg: string | null;
  latest_commit_time: string | null;
  next_step: string;
  notes: string;
  display_json: string | null;
  version: number;
  started_at: string | null;
  created_at: string;
  updated_at: string;
  goal_title?: string | null;
}

interface TaskWorktreeRow {
  id: string;
  task_id: string;
  path: string;
  branch: string;
  base_commit: string;
  head_commit: string | null;
  status: TaskWorktreeDto['status'];
  dirty: number;
}

interface TaskLiveRunRow {
  id: string;
  status: '等待中' | '运行中' | '待人工干预';
}

interface TaskDeliverableRow {
  id: string;
  name: string;
  type: string;
  status: string;
  branch: string;
  commit_ref: string;
  run_id: string | null;
  size_bytes: number | null;
  sha256: string;
  updated_at: string;
  archived_at: string | null;
}

function taskRowToDto(r: TaskRow): TaskDto {
  const display = r.display_json ? (JSON.parse(r.display_json) as Partial<TaskNode>) : {};
  return {
    id: r.id,
    number: r.number,
    title: r.title,
    description: r.description,
    status: r.status,
    ownerId: r.owner_id,
    ownerName: r.owner_name,
    upstreamName: r.upstream_name ?? undefined,
    goalTitle: r.goal_title ?? undefined,
    goalId: r.goal_id,
    projectId: r.project_id,
    branch: r.branch,
    startedAt: display.startedAt ?? r.started_at,
    duration: display.duration ?? null,
    progress: Number(r.progress),
    fileCount: display.fileCount ?? null,
    primaryFile: display.primaryFile ?? null,
    additions: display.additions ?? null,
    deletions: display.deletions ?? null,
    latestCommitMsg: r.latest_commit_msg,
    latestCommitHash: r.latest_commit_hash,
    latestCommitTime: r.latest_commit_time,
    nextStep: r.next_step,
    notes: r.notes,
    dependencies: JSON.parse(r.dependencies_json),
    parallelGroup: r.parallel_group ?? undefined,
    version: Number(r.version),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    worktree: null,
  };
}

function taskWorktreeRowToDto(r: TaskWorktreeRow): TaskWorktreeDto {
  return {
    id: r.id,
    path: r.path,
    branch: r.branch,
    headCommit: r.head_commit,
    status: r.status,
    dirty: Number(r.dirty) === 1,
  };
}

interface GoalRow {
  id: string;
  project_id: string;
  title: string;
  prompt: string;
  division_mode: GoalDivisionMode;
  mode: Conversation['mode'];
  primary_agent_id: string;
  thread_status: NonNullable<Conversation['threadStatus']>;
  goal_kind: NonNullable<Conversation['goalKind']>;
  goal_auto_classified: number;
  split_suggestion_dismissed: number;
  pinned: number;
  version: number;
  created_at: string;
  updated_at: string;
}

interface ApprovalRow {
  id: string;
  goal_id: string | null;
  task_id: string | null;
  run_id: string | null;
  title: string;
  type: ApprovalItem['type'];
  requester_actor_type: string;
  requester_id: string;
  requester_name: string;
  project_name: string;
  status: ApprovalItem['status'];
  action_summary: string;
  impacts_json: string;
  evidence_summary_json: string;
  reason: string;
  validity_note: string;
  commit_hash: string;
  revision: number;
  action_kind: string | null;
  command_text: string | null;
  decision_comment: string | null;
  decided_by: string | null;
  decided_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

function approvalRowToDto(r: ApprovalRow): ApprovalDto {
  return {
    id: r.id,
    goalId: r.goal_id ?? undefined,
    taskId: r.task_id ?? undefined,
    title: r.title,
    type: r.type,
    requester: r.requester_name,
    project: r.project_name,
    timestamp: r.updated_at,
    status: r.status,
    actionSummary: r.action_summary,
    impacts: JSON.parse(r.impacts_json),
    evidenceSummary: JSON.parse(r.evidence_summary_json),
    reason: r.reason,
    validityNote: r.validity_note,
    commitHash: r.commit_hash,
    runId: r.run_id ?? null,
    revision: Number(r.revision),
    version: Number(r.version),
    decisionComment: r.decision_comment,
    decidedBy: r.decided_by,
    decidedAt: r.decided_at,
    actionKind: r.action_kind ?? null,
    commandText: r.command_text ?? null,
  };
}

// ---------------------------------------------------------------------------
// 输入类型（路由层已校验）
// ---------------------------------------------------------------------------

export interface CreateGoalInput {
  projectId: string;
  prompt: string;
  divisionMode: GoalDivisionMode;
  providerId: string;
  model: string;
  autoDispatch: boolean;
}

export interface MessageCardMeta {
  kind?: string;
  refType?: string | null;
  refId?: string | null;
  payload?: Record<string, unknown>;
}

export interface DispatchCardResult {
  taskId: string | null;
  runId: string | null;
  branch: string | null;
  queuePosition: number;
  queueLength: number;
}

export interface CreateTaskInput {
  title: string;
  ownerId?: string;
  branch?: string;
  dependencies?: string[];
  goalId?: string;
  projectId?: string;
  description?: string;
}

export const TASK_USER_ACTIONS = ['cancel', 'retry', 'accept'] as const;
export type TaskUserAction = (typeof TASK_USER_ACTIONS)[number];

const TASK_ACTION_TARGET: Record<TaskUserAction, TaskStatus> = {
  cancel: '已阻塞',
  retry: '进行中',
  accept: '已完成',
};

const TASK_ACTION_ALLOWED_FROM: Record<TaskUserAction, readonly TaskStatus[]> = {
  cancel: ['待开始', '进行中'],
  retry: ['已阻塞', '已完成'],
  accept: ['待审批'],
};

export interface CreateApprovalInput {
  title: string;
  type: ApprovalItem['type'];
  goalId?: string;
  taskId?: string;
  actionSummary: string;
  commitHash: string;
  reason?: string;
  validityNote?: string;
  impacts?: ApprovalItem['impacts'];
  evidenceSummary?: ApprovalItem['evidenceSummary'];
  /** merge / publish / delete / network_write / command / credential */
  actionKind?: string;
  commandText?: string;
}

export type ResubmitApprovalInput = Partial<
  Pick<CreateApprovalInput, 'actionSummary' | 'commitHash' | 'reason' | 'validityNote' | 'impacts' | 'evidenceSummary'>
>;

const DEFAULT_BRANCH = 'work/integration';

function paginate<T>(db: SqlDatabase, baseSql: string, params: unknown[], q: PageQuery, map: (r: any) => T): Page<T> {
  const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM (${baseSql})`).get<{ n: number }>(...params)?.n ?? 0);
  const rows = db
    .prepare(`${baseSql} ORDER BY ${q.sortColumn} ${q.order}, id ${q.order} LIMIT ? OFFSET ?`)
    .all(...params, q.pageSize, (q.page - 1) * q.pageSize);
  return { items: rows.map(map), total, page: q.page, pageSize: q.pageSize, hasMore: q.page * q.pageSize < total };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * 目标 / 任务 / 审批的领域服务（demo 与 real 共用，差别只在数据库是内存种子还是磁盘文件）。
 * 所有状态变化：校验状态机 → 比对 expectedVersion → UPDATE ... version + 1 → 追加 *_state_events，同一事务。
 */
export interface DomainHooks {
  /** 预算拦截点（DOMAIN_MODEL 7.2）；paused 时抛 40904 */
  assertBudget?: (action: string) => void;
  /** 合并审批批准后的执行入口；由 server/app.ts 注入 MergeService */
  triggerMerge?: (approvalId: string, actor: Actor) => Promise<unknown>;
  /** Git 提交读取；未注入时使用只读 GitService，避免 BE-506 改动 app.ts */
  git?: Pick<GitService, 'log'>;
  /** 用户 retry 的重新派发入口；由 W 注入 Dispatcher，未注入时 42230 fail-closed */
  redispatchTask?: (taskId: string, actor: Actor) => Promise<unknown>;
  /** 终止正在执行/待人工干预的运行；由 W 注入 RunService，未注入时 42230 fail-closed */
  terminateActiveRun?: (runId: string, actor: Actor) => unknown;
  /** 取消排队中的运行；由 W 注入 Dispatcher，未注入时 42230 fail-closed */
  cancelQueuedRun?: (runId: string, actor: Actor) => Promise<unknown>;
}

export function createDomainService(db: SqlDatabase, hooks: DomainHooks = {}) {
  const assertBudget = hooks.assertBudget ?? (() => {});
  const git = hooks.git ?? new GitService();

  function dependencyNotWired(hook: keyof DomainHooks): DomainError {
    return new DomainError(
      ApiStatusCode.CAPABILITY_GATE_FAILED,
      `任务操作依赖未接入：${hook}（42230）`,
      undefined,
      { reason: 'domain-hook-not-wired', hook }
    );
  }

  // ---------------- 目标 ----------------
  function getGoalRow(id: string): GoalRow {
    const row = db.prepare('SELECT * FROM goals WHERE id = ? AND archived_at IS NULL').get<GoalRow>(id);
    if (!row) throw notFound('目标', id);
    return row;
  }

  function goalTaskIds(goalId: string): string[] {
    return db
      .prepare('SELECT id FROM tasks WHERE goal_id = ? ORDER BY created_at, id')
      .all<{ id: string }>(goalId)
      .map((r) => r.id);
  }

  function goalMessages(goalId: string): ChatMessage[] {
    return db
      .prepare('SELECT message_json FROM goal_messages WHERE goal_id = ? ORDER BY seq')
      .all<{ message_json: string }>(goalId)
      .map((r) => JSON.parse(r.message_json));
  }

  function goalRowToDto(r: GoalRow, withMessages: boolean): GoalDto {
    return {
      id: r.id,
      projectId: r.project_id,
      title: r.title,
      prompt: r.prompt,
      divisionMode: r.division_mode,
      pinned: r.pinned === 1,
      updatedAt: r.updated_at,
      createdAt: r.created_at,
      mode: r.mode,
      primaryAgentId: r.primary_agent_id,
      threadStatus: r.thread_status,
      goalKind: r.goal_kind,
      goalAutoClassified: r.goal_auto_classified === 1,
      goalTaskIds: goalTaskIds(r.id),
      splitSuggestionDismissed: r.split_suggestion_dismissed === 1,
      messages: withMessages ? goalMessages(r.id) : [],
      version: Number(r.version),
    };
  }

  function appendMessage(goalId: string, msg: ChatMessage, meta: MessageCardMeta = {}) {
    const seq =
      Number(db.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM goal_messages WHERE goal_id = ?').get<{ s: number }>(goalId)?.s ?? 0) + 1;
    db.prepare(
      `INSERT INTO goal_messages
         (id, goal_id, seq, sender_type, message_json, created_at, kind, ref_type, ref_id, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      msg.id,
      goalId,
      seq,
      msg.senderType,
      JSON.stringify(msg),
      nowIso(),
      meta.kind ?? 'text',
      meta.refType ?? null,
      meta.refId ?? null,
      JSON.stringify(meta.payload ?? {})
    );
  }

  function bumpGoal(goalId: string, fields: Partial<Record<'mode' | 'goal_kind' | 'thread_status' | 'split_suggestion_dismissed', unknown>>) {
    const sets = Object.keys(fields).map((k) => `${k} = ?`);
    db.prepare(`UPDATE goals SET ${[...sets, 'version = version + 1', 'updated_at = ?'].join(', ')} WHERE id = ?`).run(
      ...Object.values(fields),
      nowIso(),
      goalId
    );
  }

  // ---------------- 任务 ----------------
  const TASK_SELECT = `SELECT t.*, g.title AS goal_title FROM tasks t LEFT JOIN goals g ON g.id = t.goal_id`;

  function getTaskRow(id: string): TaskRow {
    const row = db.prepare(`${TASK_SELECT} WHERE t.id = ?`).get<TaskRow>(id);
    if (!row) throw notFound('任务', id);
    return row;
  }

  function attachTaskWorktrees(items: TaskDto[]): TaskDto[] {
    if (items.length === 0) return items;
    const placeholders = items.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT id, task_id, path, branch, base_commit, head_commit, status, dirty
           FROM worktrees
          WHERE task_id IN (${placeholders})`
      )
      .all<TaskWorktreeRow>(...items.map((item) => item.id));
    const byTaskId = new Map(rows.map((row) => [row.task_id, taskWorktreeRowToDto(row)]));
    for (const item of items) item.worktree = byTaskId.get(item.id) ?? null;
    return items;
  }

  function getTaskWithWorktree(id: string): TaskDto {
    return attachTaskWorktrees([taskRowToDto(getTaskRow(id))])[0]!;
  }

  function getTaskWorktreeRow(taskId: string): TaskWorktreeRow | undefined {
    return db
      .prepare(
        `SELECT id, task_id, path, branch, base_commit, head_commit, status, dirty
           FROM worktrees
          WHERE task_id = ?`
      )
      .get<TaskWorktreeRow>(taskId);
  }

  function getTaskLiveRuns(taskId: string): TaskLiveRunRow[] {
    return db
      .prepare(
        `SELECT id, status
           FROM runs
          WHERE task_id = ? AND status IN ('等待中', '运行中', '待人工干预')
          ORDER BY queued_at, id`
      )
      .all<TaskLiveRunRow>(taskId);
  }

  function insertTask(
    input: CreateTaskInput & { status?: TaskStatus; ownerName?: string; parallelGroup?: string; numberLabel?: string },
    actor: Actor
  ): string {
    const id = newId('task');
    const now = nowIso();
    const count = Number(db.prepare('SELECT COUNT(*) AS n FROM tasks').get<{ n: number }>()?.n ?? 0);
    const projectId =
      input.projectId ?? (input.goalId ? db.prepare('SELECT project_id FROM goals WHERE id = ?').get<{ project_id: string }>(input.goalId)?.project_id : undefined);
    db.prepare(
      `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, owner_id, owner_name, branch, progress,
         dependencies_json, parallel_group, next_step, notes, version, started_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, '', '', 1, NULL, ?, ?)`
    ).run(
      id,
      input.goalId ?? null,
      projectId ?? null,
      input.numberLabel ?? `${count + 1}.`,
      input.title,
      input.description ?? '',
      input.status ?? '待开始',
      input.ownerId ?? '',
      input.ownerName ?? input.ownerId ?? '',
      input.branch ?? DEFAULT_BRANCH,
      JSON.stringify(input.dependencies ?? []),
      input.parallelGroup ?? null,
      now,
      now
    );
    appendStateEvent(db, 'task_state_events', {
      aggregateId: id,
      eventType: 'task.created',
      actorType: actor.type,
      actorId: actor.id,
      payload: { status: input.status ?? '待开始', goalId: input.goalId ?? null },
    });
    if (input.goalId) projectGoal(db, input.goalId);
    return id;
  }

  function createTasksFromPlan(goalId: string, suggestion: SplitSuggestionData, actor: Actor): string[] {
    const group = `split-${suggestion.id}`;
    return suggestion.proposedPlan.steps.map((step, i) =>
      insertTask(
        {
          goalId,
          title: step.taskSummary,
          description: step.agentRole,
          ownerId: step.agentId,
          ownerName: step.agentName,
          parallelGroup: group,
          numberLabel: `${i + 1}.`,
        },
        actor
      )
    );
  }

  // ---------------- 审批 ----------------
  function getApprovalRow(id: string): ApprovalRow {
    const row = db.prepare('SELECT * FROM approvals WHERE id = ?').get<ApprovalRow>(id);
    if (!row) throw notFound('审批单', id);
    return row;
  }

  function snapshotApproval(id: string) {
    const r = getApprovalRow(id);
    db.prepare('INSERT INTO approval_revisions (approval_id, revision, snapshot_json, created_at) VALUES (?, ?, ?, ?)').run(
      id,
      r.revision,
      JSON.stringify(approvalRowToDto(r)),
      nowIso()
    );
  }

  function approvalGoalId(a: ApprovalRow): string | null {
    if (a.goal_id) return a.goal_id;
    if (!a.task_id) return null;
    return db.prepare('SELECT goal_id FROM tasks WHERE id = ?').get<{ goal_id: string | null }>(a.task_id)?.goal_id ?? null;
  }

  function decideApprovalImpl(
    id: string,
    input: { decision: ApprovalDecision; comment?: string; commitHash?: string; expectedVersion: number },
    actor: Actor
  ): ApprovalDto {
    if (actor.type !== 'USER') throw forbidden('只有用户可以审批');
    return db.transaction(() => {
      const a = getApprovalRow(id);
      if (a.task_id) {
        const owner = getTaskRow(a.task_id).owner_id;
        if (owner && owner === actor.id) throw forbidden('任务执行者不能审批自己的任务');
      }
      const next = nextApprovalStatus(a.status, input.decision, { runBound: Boolean(a.run_id) });
      if (!next) throw invalidTransition('审批单', a.status, input.decision);
      if (Number(a.version) !== input.expectedVersion) throw versionConflict('审批单', input.expectedVersion, Number(a.version));
      if (input.commitHash && input.commitHash !== a.commit_hash) {
        throw new DomainError(ApiStatusCode.COMMIT_SHA_MISMATCH, `审批绑定的提交是 ${a.commit_hash}，与 ${input.commitHash} 不一致`);
      }
      const now = nowIso();
      const res = db
        .prepare(
          `UPDATE approvals SET status = ?, decision_comment = ?, decided_by = ?, decided_at = ?, version = version + 1, updated_at = ?
           WHERE id = ? AND version = ?`
        )
        .run(next, input.comment ?? null, actor.id, now, now, id, input.expectedVersion);
      if (res.changes !== 1) throw versionConflict('审批单', input.expectedVersion, Number(getApprovalRow(id).version));
      appendStateEvent(db, 'approval_state_events', {
        aggregateId: id,
        eventType: 'approval.decided',
        actorType: actor.type,
        actorId: actor.id,
        payload: { from: a.status, to: next, decision: input.decision, comment: input.comment ?? null, revision: Number(a.revision) },
      });
      const goalId = approvalGoalId(a);
      if (goalId) projectGoal(db, goalId);
      return approvalRowToDto(getApprovalRow(id));
    });
  }

  return {
    /** bootstrap 用的全量快照（real 模式只含落库数据） */
    snapshot() {
      const goals = db.prepare('SELECT * FROM goals WHERE archived_at IS NULL ORDER BY updated_at DESC, id DESC').all<GoalRow>();
      return {
        conversations: goals.map((g) => goalRowToDto(g, true)),
        tasks: db.prepare(`${TASK_SELECT} ORDER BY t.created_at, t.id`).all<TaskRow>().map(taskRowToDto),
        approvals: db.prepare('SELECT * FROM approvals ORDER BY updated_at DESC, id DESC').all<ApprovalRow>().map(approvalRowToDto),
      };
    },

    // ======================= Goals =======================
    listGoals(filter: { projectId?: string; threadStatus?: string }, q: PageQuery): Page<GoalDto> {
      const where = ['archived_at IS NULL'];
      const params: unknown[] = [];
      if (filter.projectId) (where.push('project_id = ?'), params.push(filter.projectId));
      if (filter.threadStatus) (where.push('thread_status = ?'), params.push(filter.threadStatus));
      return paginate(db, `SELECT * FROM goals WHERE ${where.join(' AND ')}`, params, q, (r) => goalRowToDto(r, false));
    },

    getGoal(id: string): GoalDto {
      return goalRowToDto(getGoalRow(id), true);
    },

    createGoal(input: CreateGoalInput, actor: Actor): { goal: GoalDto; splitSuggestion: SplitSuggestionData | null } {
      assertBudget('创建目标');
      return db.transaction(() => {
        const project = db.prepare('SELECT id, is_git FROM projects WHERE id = ? AND archived_at IS NULL').get<{ id: string; is_git: number }>(input.projectId);
        if (!project) throw notFound('项目', input.projectId);

        const classification = classifyGoal(input.prompt, { isGit: project.is_git === 1 });
        const strategy = resolveGoalSubmitStrategy(input.divisionMode, classification);
        const id = newId('conv');
        const now = nowIso();
        const collab = strategy === 'direct_collab';
        const title = input.prompt.length > 60 ? `${input.prompt.slice(0, 60)}…` : input.prompt;

        db.prepare(
          `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status,
             goal_kind, goal_auto_classified, split_suggestion_dismissed, pinned, version, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?, 0, 0, 1, ?, ?)`
        ).run(
          id,
          input.projectId,
          title,
          input.prompt,
          input.divisionMode,
          input.providerId,
          input.model,
          collab ? 'router' : 'single',
          input.providerId,
          collab ? 'collab' : 'single',
          input.divisionMode === 'auto' ? 1 : 0,
          now,
          now
        );
        appendStateEvent(db, 'goal_state_events', {
          aggregateId: id,
          eventType: 'goal.created',
          actorType: actor.type,
          actorId: actor.id,
          payload: { strategy, classification: classification.kind, ruleSource: classification.ruleSource, autoDispatch: input.autoDispatch },
        });
        appendMessage(id, { id: newId('msg'), senderType: 'user', timestamp: now, content: input.prompt });

        let splitSuggestion: SplitSuggestionData | null = null;
        const plan = buildDispatchPlan(input.prompt, input.providerId);
        if (collab) {
          const fake = buildSplitSuggestion(plan, classification.reason);
          createTasksFromPlan(id, fake, actor);
          appendMessage(id, {
            id: newId('msg'),
            senderType: 'agent',
            agentId: input.providerId,
            agentName: input.providerId,
            timestamp: now,
            content: '已按规则生成派发计划并创建任务；尚未接入真实执行者，任务处于待开始。',
            routerDispatch: plan,
          }, {
            kind: 'dispatch_card',
            refType: 'goal_plan',
            refId: plan.id,
            payload: { planId: plan.id, plan, dispatched: false },
          });
        } else {
          insertTask({ goalId: id, title: input.prompt.slice(0, 120), ownerId: input.providerId }, actor);
          if (strategy === 'single_with_split_suggestion') {
            splitSuggestion = buildSplitSuggestion(plan, classification.reason);
            db.prepare(
              `INSERT INTO split_suggestions (id, goal_id, plan_id, plan_json, reason, task_count, executor_count, usage_multiplier, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
            ).run(
              splitSuggestion.id,
              id,
              plan.id,
              JSON.stringify(plan),
              splitSuggestion.reason,
              splitSuggestion.taskCount,
              splitSuggestion.executorCount,
              splitSuggestion.usageMultiplier,
              now
            );
            appendMessage(id, {
              id: newId('msg'),
              senderType: 'agent',
              agentId: input.providerId,
              agentName: input.providerId,
              timestamp: now,
              content: '这个目标看起来包含多个步骤，可以拆分给多个执行者协作完成。',
              splitSuggestion,
            }, {
              kind: 'split_card',
              refType: 'split_suggestion',
              refId: splitSuggestion.id,
              payload: {
                suggestionId: splitSuggestion.id,
                planId: plan.id,
                status: splitSuggestion.status,
                plan,
              },
            });
          }
        }
        return { goal: goalRowToDto(getGoalRow(id), true), splitSuggestion };
      });
    },

    decideSplit(
      goalId: string,
      input: { decision: SplitDecision; suggestionId: string; planId?: string },
      actor: Actor
    ) {
      return db.transaction(() => {
        getGoalRow(goalId);
        const s = db
          .prepare('SELECT * FROM split_suggestions WHERE id = ? AND goal_id = ?')
          .get<{ id: string; plan_id: string; plan_json: string; reason: string; task_count: number; executor_count: number; usage_multiplier: number | null; status: 'pending' | 'accepted' | 'dismissed'; result_json: string | null }>(input.suggestionId, goalId);
        if (!s) throw notFound('拆分建议', input.suggestionId);
        if (input.planId && input.planId !== s.plan_id) throw notFound('派发计划', input.planId);

        const r = resolveSplitDecision(s.status, input.decision);
        if (r.kind === 'replay') return { ...JSON.parse(s.result_json!), replayed: true };
        if (r.kind === 'invalid') throw invalidTransition('拆分建议', s.status, input.decision === 'accept' ? 'accepted' : 'dismissed');

        const suggestion: SplitSuggestionData = {
          id: s.id,
          taskCount: s.task_count,
          executorCount: s.executor_count,
          usageMultiplier: s.usage_multiplier,
          reason: s.reason,
          proposedPlan: JSON.parse(s.plan_json),
          status: r.next,
        };
        let result: Record<string, unknown>;
        if (r.next === 'accepted') {
          assertBudget('接受拆分并创建任务');
          const createdTaskIds = createTasksFromPlan(goalId, suggestion, actor);
          bumpGoal(goalId, { mode: 'router', goal_kind: 'collab' });
          const dispatchPlan = {
            ...suggestion.proposedPlan,
            dispatched: false,
            steps: suggestion.proposedPlan.steps.map((step) => ({ ...step, status: 'pending' as const })),
          };
          appendMessage(
            goalId,
            {
              id: newId('msg'),
              senderType: 'agent',
              agentName: '团队协作调度',
              timestamp: nowIso(),
              content: `已确认拆分为 ${createdTaskIds.length} 项任务；等待确认派发。`,
              routerDispatch: dispatchPlan,
            },
            {
              kind: 'dispatch_card',
              refType: 'split_suggestion',
              refId: s.id,
              payload: {
                suggestionId: s.id,
                planId: s.plan_id,
                plan: dispatchPlan,
                dispatched: false,
              },
            }
          );
          result = { goalId, mode: 'router', goalKind: 'collab', splitSuggestionDismissed: false, createdTaskIds, dispatched: false };
        } else {
          bumpGoal(goalId, { split_suggestion_dismissed: 1 });
          result = { goalId, mode: 'single', goalKind: 'single', splitSuggestionDismissed: true, createdTaskIds: [], dispatched: false };
        }
        db.prepare('UPDATE split_suggestions SET status = ?, result_json = ?, decided_at = ? WHERE id = ?').run(r.next, JSON.stringify(result), nowIso(), s.id);
        appendStateEvent(db, 'goal_state_events', {
          aggregateId: goalId,
          eventType: r.next === 'accepted' ? 'goal.split_accepted' : 'goal.split_dismissed',
          actorType: actor.type,
          actorId: actor.id,
          payload: { suggestionId: s.id, createdTaskIds: result.createdTaskIds },
        });
        return { ...result, replayed: false };
      });
    },

    updateDispatchCard(goalId: string, result: DispatchCardResult): void {
      db.transaction(() => {
        const row = db
          .prepare(
            `SELECT id, message_json, payload_json
               FROM goal_messages
              WHERE goal_id = ? AND kind = 'dispatch_card'
              ORDER BY seq DESC
              LIMIT 1`
          )
          .get<{ id: string; message_json: string; payload_json: string }>(goalId);
        if (!row) return;

        const message = JSON.parse(row.message_json) as ChatMessage;
        const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
        if (!message.routerDispatch) return;

        const baseIntentSummary = message.routerDispatch.intentSummary.replace(
          / · 排队中 · 第 \d+ 位$/,
          ''
        );
        const plan = {
          ...message.routerDispatch,
          dispatched: true,
          intentSummary:
            result.queuePosition > 0
              ? `${baseIntentSummary} · 排队中 · 第 ${result.queuePosition} 位`
              : baseIntentSummary,
          steps: message.routerDispatch.steps.map((step, index) => ({
            ...step,
            status: index === 0 ? 'completed' as const : index === 1 ? 'running' as const : 'pending' as const,
          })),
        };
        const nextMessage: ChatMessage = {
          ...message,
          routerDispatch: plan,
          statusText: result.queuePosition > 0 ? `排队中 · 第 ${result.queuePosition} 位` : '已派发',
        };
        const nextPayload = {
          ...payload,
          dispatched: true,
          taskId: result.taskId,
          runId: result.runId,
          branch: result.branch,
          queuePosition: result.queuePosition,
          queueLength: result.queueLength,
          plan,
        };
        db.prepare('UPDATE goal_messages SET message_json = ?, payload_json = ? WHERE id = ?').run(
          JSON.stringify(nextMessage),
          JSON.stringify(nextPayload),
          row.id
        );
      });
    },

    // ======================= Tasks =======================
    listTasks(filter: { status?: string; ownerId?: string; goalId?: string; q?: string }, q: PageQuery): Page<TaskDto> {
      const where: string[] = ['1 = 1'];
      const params: unknown[] = [];
      if (filter.status) (where.push('t.status = ?'), params.push(filter.status));
      if (filter.ownerId) (where.push('t.owner_id = ?'), params.push(filter.ownerId));
      if (filter.goalId) (where.push('t.goal_id = ?'), params.push(filter.goalId));
      if (filter.q) {
        const pattern = `%${escapeLike(filter.q)}%`;
        where.push("(t.number LIKE ? ESCAPE '\\' OR t.title LIKE ? ESCAPE '\\' OR t.branch LIKE ? ESCAPE '\\')");
        params.push(pattern, pattern, pattern);
      }
      const page = paginate(db, `${TASK_SELECT} WHERE ${where.join(' AND ')}`, params, q, taskRowToDto);
      return { ...page, items: attachTaskWorktrees(page.items) };
    },

    getTask(id: string): TaskDto {
      return getTaskWithWorktree(id);
    },

    createTask(input: CreateTaskInput, actor: Actor): TaskDto {
      assertBudget('创建任务');
      return db.transaction(() => {
        if (input.goalId) getGoalRow(input.goalId);
        if (input.projectId && !db.prepare('SELECT 1 FROM projects WHERE id = ? AND archived_at IS NULL').get(input.projectId)) {
          throw notFound('项目', input.projectId);
        }
        for (const dep of input.dependencies ?? []) {
          if (!db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(dep)) throw notFound('依赖任务', dep);
        }
        return getTaskWithWorktree(insertTask(input, actor));
      });
    },

    changeTaskStatus(
      id: string,
      input: { status: TaskStatus; note?: string; commitHash?: string; expectedVersion: number },
      actor: Actor
    ): TaskDto & { replayed?: boolean } {
      return db.transaction(() => {
        const t = getTaskRow(id);
        if (input.commitHash && t.latest_commit_hash && input.commitHash !== t.latest_commit_hash) {
          throw new DomainError(ApiStatusCode.COMMIT_SHA_MISMATCH, `提交 ${input.commitHash} 与任务当前提交 ${t.latest_commit_hash} 不一致`);
        }
        if (t.status === input.status) return { ...taskRowToDto(t), replayed: true };
        if (!canTransitionTask(t.status, input.status)) throw invalidTransition('任务', t.status, input.status);
        if (Number(t.version) !== input.expectedVersion) throw versionConflict('任务', input.expectedVersion, Number(t.version));

        const progress = input.status === '已完成' ? 100 : input.status === '待开始' ? 0 : t.progress;
        const res = db
          .prepare(
            `UPDATE tasks SET status = ?, progress = ?, notes = COALESCE(?, notes), latest_commit_hash = COALESCE(?, latest_commit_hash),
               started_at = COALESCE(started_at, CASE WHEN ? = '进行中' THEN ? END), version = version + 1, updated_at = ?
             WHERE id = ? AND version = ?`
          )
          .run(input.status, progress, input.note ?? null, input.commitHash ?? null, input.status, nowIso(), nowIso(), id, input.expectedVersion);
        if (res.changes !== 1) throw versionConflict('任务', input.expectedVersion, Number(getTaskRow(id).version));
        appendStateEvent(db, 'task_state_events', {
          aggregateId: id,
          eventType: 'task.status_changed',
          actorType: actor.type,
          actorId: actor.id,
          payload: { from: t.status, to: input.status, note: input.note ?? null, commitHash: input.commitHash ?? null },
        });
        if (t.goal_id) projectGoal(db, t.goal_id);
        return getTaskWithWorktree(id);
      });
    },

    async applyTaskAction(
      id: string,
      input: { action: TaskUserAction; note?: string; expectedVersion: number },
      actor: Actor
    ): Promise<TaskDto> {
      const task = getTaskRow(id);
      if (!TASK_ACTION_ALLOWED_FROM[input.action].includes(task.status)) {
        throw invalidTransition('任务', task.status, input.action);
      }
      if (Number(task.version) !== input.expectedVersion) {
        throw versionConflict('任务', input.expectedVersion, Number(task.version));
      }

      const target = TASK_ACTION_TARGET[input.action];
      if (!canTransitionTask(task.status, target)) {
        throw invalidTransition('任务', task.status, target);
      }

      if (input.action === 'retry') {
        if (!hooks.redispatchTask) throw dependencyNotWired('redispatchTask');
        await hooks.redispatchTask(id, actor);
      } else if (input.action === 'cancel') {
        const liveRuns = getTaskLiveRuns(id);
        const queued = liveRuns.filter((run) => run.status === '等待中');
        const active = liveRuns.filter((run) => run.status !== '等待中');
        if (queued.length > 0 && !hooks.cancelQueuedRun) throw dependencyNotWired('cancelQueuedRun');
        if (active.length > 0 && !hooks.terminateActiveRun) throw dependencyNotWired('terminateActiveRun');
        for (const run of queued) await hooks.cancelQueuedRun!(run.id, actor);
        for (const run of active) await hooks.terminateActiveRun!(run.id, actor);
      }

      return db.transaction(() => {
        const now = nowIso();
        if (input.action === 'cancel') {
          const res = db.prepare(
            `UPDATE tasks
                SET status = ?, block_kind = 'other', block_detail = ?, notes = COALESCE(?, notes),
                    version = version + 1, updated_at = ?
              WHERE id = ? AND version = ?`
          ).run(target, input.note ?? '用户取消', input.note ?? null, now, id, input.expectedVersion);
          if (res.changes !== 1) throw versionConflict('任务', input.expectedVersion, Number(getTaskRow(id).version));
        } else if (input.action === 'retry') {
          const res = db.prepare(
            `UPDATE tasks
                SET status = ?, progress = 0, block_kind = NULL, block_detail = NULL,
                    started_at = ?, notes = COALESCE(?, notes), version = version + 1, updated_at = ?
              WHERE id = ? AND version = ?`
          ).run(target, now, input.note ?? null, now, id, input.expectedVersion);
          if (res.changes !== 1) throw versionConflict('任务', input.expectedVersion, Number(getTaskRow(id).version));
        } else {
          const res = db.prepare(
            `UPDATE tasks
                SET status = ?, progress = 100, notes = COALESCE(?, notes),
                    version = version + 1, updated_at = ?
              WHERE id = ? AND version = ?`
          ).run(target, input.note ?? null, now, id, input.expectedVersion);
          if (res.changes !== 1) throw versionConflict('任务', input.expectedVersion, Number(getTaskRow(id).version));
        }

        appendStateEvent(db, 'task_state_events', {
          aggregateId: id,
          eventType: 'task.status_changed',
          actorType: actor.type,
          actorId: actor.id,
          payload: { from: task.status, to: target, action: input.action, note: input.note ?? null },
        });
        if (task.goal_id) projectGoal(db, task.goal_id);
        return getTaskWithWorktree(id);
      });
    },

    taskDeliverables(id: string, q: PageQuery): Page<TaskDeliverableDto> {
      getTaskRow(id);
      return paginate(
        db,
        `SELECT id, name, type, status, branch, commit_ref, run_id, size_bytes, sha256, updated_at, archived_at
           FROM evidence
          WHERE task_id = ?`,
        [id],
        q,
        (row: TaskDeliverableRow) => ({
          id: row.id,
          name: row.name,
          type: row.type,
          status: row.status,
          branch: row.branch,
          commit: row.commit_ref,
          runId: row.run_id,
          sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
          sha256: row.sha256,
          updatedAt: row.updated_at,
          archivedAt: row.archived_at,
        })
      );
    },

    async taskCommits(
      id: string,
      limit: number
    ): Promise<{
      items: TaskCommitDto[];
      worktree: TaskWorktreeDto | null;
      baseCommit?: string | null;
      headCommit?: string | null;
      historyBounded?: boolean;
      boundaryReason?: 'base_commit_missing' | 'head_commit_missing' | 'worktree_unavailable';
    }> {
      getTaskRow(id);
      const row = getTaskWorktreeRow(id);
      if (!row) return { items: [], worktree: null };
      const worktree = taskWorktreeRowToDto(row);
      const baseCommit = row.base_commit.trim() || null;
      const headCommit = row.head_commit?.trim() || null;
      if (row.status === 'removed' || !fs.existsSync(row.path)) {
        return {
          items: [],
          worktree,
          baseCommit,
          headCommit,
          historyBounded: false,
          boundaryReason: 'worktree_unavailable',
        };
      }
      if (!baseCommit || !headCommit) {
        return {
          items: [],
          worktree,
          baseCommit,
          headCommit,
          historyBounded: false,
          boundaryReason: baseCommit ? 'head_commit_missing' : 'base_commit_missing',
        };
      }
      const entries: GitLogEntry[] = await git.log(row.path, { ref: headCommit, base: baseCommit, limit });
      return {
        items: entries.map((entry) => ({
          hash: entry.hash,
          shortHash: entry.shortHash,
          authorName: entry.authorName,
          authorEmail: entry.authorEmail,
          authoredAt: entry.authoredAt,
          subject: entry.subject,
          body: entry.body,
        })),
        worktree,
        baseCommit,
        headCommit,
        historyBounded: true,
      };
    },

    // ======================= Approvals =======================
    listApprovals(filter: { goalId?: string; taskId?: string; status?: string }, q: PageQuery): Page<ApprovalDto> {
      const where: string[] = ['1 = 1'];
      const params: unknown[] = [];
      if (filter.goalId) {
        // 契约 11.1：该目标或其子任务关联的审批，不混入全局审批
        where.push('(goal_id = ? OR task_id IN (SELECT id FROM tasks WHERE goal_id = ?))');
        params.push(filter.goalId, filter.goalId);
      }
      if (filter.taskId) (where.push('task_id = ?'), params.push(filter.taskId));
      if (filter.status) (where.push('status = ?'), params.push(filter.status));
      return paginate(db, `SELECT * FROM approvals WHERE ${where.join(' AND ')}`, params, q, approvalRowToDto);
    },

    getApproval(id: string): ApprovalDto & { history: unknown[] } {
      const dto = approvalRowToDto(getApprovalRow(id));
      const history = db
        .prepare('SELECT revision, snapshot_json, created_at FROM approval_revisions WHERE approval_id = ? ORDER BY revision')
        .all<{ revision: number; snapshot_json: string; created_at: string }>(id)
        .map((r) => ({ revision: Number(r.revision), createdAt: r.created_at, snapshot: JSON.parse(r.snapshot_json) }));
      return { ...dto, history };
    },

    createApproval(input: CreateApprovalInput, actor: Actor): ApprovalDto {
      if (actor.type !== 'USER') throw forbidden('审批单只能由用户创建');
      return db.transaction(() => {
        let goalId = input.goalId ?? null;
        let projectName = '';
        if (input.taskId) {
          const t = getTaskRow(input.taskId);
          if (goalId && t.goal_id && goalId !== t.goal_id) {
            throw new DomainError(ApiStatusCode.VALIDATION_FAILED, 'goalId 与任务所属目标不一致', [
              { field: 'goalId', rule: 'match', message: 'goalId 必须与 taskId 所属目标一致' },
            ]);
          }
          goalId = goalId ?? t.goal_id;
        }
        if (goalId) {
          const g = getGoalRow(goalId);
          projectName = db.prepare('SELECT name FROM projects WHERE id = ?').get<{ name: string }>(g.project_id)?.name ?? '';
        }
        const id = newId('app');
        const now = nowIso();
        db.prepare(
          `INSERT INTO approvals (id, goal_id, task_id, title, type, requester_actor_type, requester_id, requester_name, project_name, status,
             action_summary, impacts_json, evidence_summary_json, reason, validity_note, commit_hash, action_kind, command_text,
             revision, version, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '待审批', ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`
        ).run(
          id,
          goalId,
          input.taskId ?? null,
          input.title,
          input.type,
          actor.type,
          actor.id,
          actor.name,
          projectName,
          input.actionSummary,
          JSON.stringify(input.impacts ?? []),
          JSON.stringify(input.evidenceSummary ?? []),
          input.reason ?? '',
          input.validityNote ?? '',
          input.commitHash,
          input.actionKind ?? null,
          input.commandText ?? null,
          now,
          now
        );
        snapshotApproval(id);
        appendStateEvent(db, 'approval_state_events', {
          aggregateId: id,
          eventType: 'approval.created',
          actorType: actor.type,
          actorId: actor.id,
          payload: { revision: 1, type: input.type, commitHash: input.commitHash },
        });
        if (goalId) projectGoal(db, goalId);
        return approvalRowToDto(getApprovalRow(id));
      });
    },

    decideApproval(
      id: string,
      input: { decision: ApprovalDecision; comment?: string; commitHash?: string; expectedVersion: number },
      actor: Actor
    ): ApprovalDto {
      return decideApprovalImpl(id, input, actor);
    },

    /**
     * 审批落库后触发合并。审批本身先提交；如果合并预检失败，接口返回 409，但审批仍是已批准（审计事实不回滚）。
     */
    async decideApprovalWithSideEffects(
      id: string,
      input: { decision: ApprovalDecision; comment?: string; commitHash?: string; expectedVersion: number },
      actor: Actor
    ): Promise<ApprovalDto & { merge?: unknown }> {
      const target = getApprovalRow(id);
      if (target.action_kind === 'merge' && input.decision === '已批准' && !hooks.triggerMerge) {
        throw new DomainError(ApiStatusCode.INVALID_STATE_TRANSITION, 'MergeService 尚未接线，不能批准合并审批');
      }
      const approval = decideApprovalImpl(id, input, actor);
      if (target.action_kind !== 'merge' || input.decision !== '已批准') return approval;
      const merge = await hooks.triggerMerge!(id, actor);
      return { ...approval, merge };
    },

    resubmitApproval(id: string, input: ResubmitApprovalInput & { expectedVersion: number }, actor: Actor): ApprovalDto {
      if (actor.type !== 'USER') throw forbidden('审批单只能由用户重新提交');
      return db.transaction(() => {
        const a = getApprovalRow(id);
        if (a.run_id) {
          throw new DomainError(
            ApiStatusCode.INVALID_STATE_TRANSITION,
            '运行类审批单不支持重新提交（历史已驳回数据同样不适用）'
          );
        }
        if (a.requester_id !== actor.id) throw forbidden('只有发起人可以重新提交');
        const next = nextApprovalStatus(a.status, '重新提交');
        if (!next) throw invalidTransition('审批单', a.status, '待审批');
        if (Number(a.version) !== input.expectedVersion) throw versionConflict('审批单', input.expectedVersion, Number(a.version));
        const now = nowIso();
        db.prepare(
          `UPDATE approvals SET status = ?, action_summary = COALESCE(?, action_summary), commit_hash = COALESCE(?, commit_hash),
             reason = COALESCE(?, reason), validity_note = COALESCE(?, validity_note), impacts_json = COALESCE(?, impacts_json),
             evidence_summary_json = COALESCE(?, evidence_summary_json), revision = revision + 1, decision_comment = NULL,
             decided_by = NULL, decided_at = NULL, version = version + 1, updated_at = ?
           WHERE id = ? AND version = ?`
        ).run(
          next,
          input.actionSummary ?? null,
          input.commitHash ?? null,
          input.reason ?? null,
          input.validityNote ?? null,
          input.impacts ? JSON.stringify(input.impacts) : null,
          input.evidenceSummary ? JSON.stringify(input.evidenceSummary) : null,
          now,
          id,
          input.expectedVersion
        );
        snapshotApproval(id);
        appendStateEvent(db, 'approval_state_events', {
          aggregateId: id,
          eventType: 'approval.resubmitted',
          actorType: actor.type,
          actorId: actor.id,
          payload: { from: a.status, to: next, revision: Number(a.revision) + 1, rejectedComment: a.decision_comment },
        });
        const goalId = approvalGoalId(a);
        if (goalId) projectGoal(db, goalId);
        return approvalRowToDto(getApprovalRow(id));
      });
    },

    // ======================= Executors =======================
    deleteExecutor(id: string) {
      return db.transaction(() => {
        const row = db
          .prepare('SELECT id, archived_at FROM executors WHERE id = ?')
          .get<{ id: string; archived_at: string | null }>(id);
        if (!row) throw notFound('执行者', id);
        if (row.archived_at) return { id, deleted: true as const, archivedAt: row.archived_at };

        const activeRun = db
          .prepare(
            `SELECT 1 AS found FROM runs
             WHERE executor_id = ?
               AND status IN ('运行中', '等待中', '待人工干预')
             LIMIT 1`
          )
          .get<{ found: number }>(id);
        if (activeRun) {
          throw new DomainError(
            ApiStatusCode.CONFLICT,
            '执行者仍有运行中的任务，不能删除',
            undefined,
            { reason: 'executor-in-use' }
          );
        }

        const archivedAt = nowIso();
        db.prepare(
          'UPDATE executors SET archived_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND archived_at IS NULL'
        ).run(archivedAt, archivedAt, id);
        return { id, deleted: true as const, archivedAt };
      });
    },
  };
}

export type DomainService = ReturnType<typeof createDomainService>;
