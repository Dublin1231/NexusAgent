import type { SqlDatabase } from '../db/driver';
import type { ChatMessage, Conversation, GoalDivisionMode } from '../../src/types/platform';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { DomainError, invalidTransition, notFound, validationFailed, versionConflict } from '../errors';
import { newId, nowIso } from '../ids';
import type { GoalDto, Page } from './domainService';
import { LOCAL_USER, type Actor } from './actor';

type MessageSenderType = 'user' | 'agent' | 'system';

export interface ConversationDto extends GoalDto {
  archivedAt: string | null;
}

export interface ConversationMessage extends Omit<ChatMessage, 'senderType'> {
  senderType: MessageSenderType;
  seq: number;
  kind: string;
  refType: string | null;
  refId: string | null;
  payload: unknown;
}

export interface ConversationListFilter {
  q?: string;
  pinned?: boolean;
  /** false（默认）：只看未归档；true：只看已归档 */
  archived?: boolean;
  projectId?: string;
  threadStatus?: string;
}

export interface ConversationPageQuery {
  page: number;
  pageSize: number;
}

export interface MessagePageQuery {
  /** 返回 seq 严格大于该值的消息；首次传 0 */
  cursor: number;
  pageSize: number;
}

export interface MessagePage {
  messages: ConversationMessage[];
  nextCursor: number | null;
  hasMore: boolean;
}

export interface AppendUserMessageResult {
  message: ConversationMessage;
  seq: number;
  /** 当前只落库；实际执行由 RunSupervisor 在下一轮读取 */
  delivery: 'next_turn';
}

export interface SendUserMessageInput {
  runId?: string;
  /** chat 首 turn 原样 prompt；非 chat 路径不使用 */
  rawContent?: string;
}

export type SendUserMessageResult =
  | (Omit<AppendUserMessageResult, 'delivery'> & {
      /** steer：已实时写入当前运行；next_turn：落库，等本次运行结束后作为新一轮执行 */
      delivery: 'steer' | 'next_turn';
      runId: string | null;
      /** next_turn 时给前端的提示；steer 或没有活跃运行时为 null */
      notice: string | null;
    })
  | {
      /** chat_run：单角色对话首 turn 已拉起运行 */
      delivery: 'chat_run';
      runId: string;
      taskId: string;
    };

export interface GoalContextProject {
  id: string;
  name: string;
  directory: string;
  branch: string;
  isGit: boolean;
}

export interface GoalContextExecutor {
  id: string;
  name: string;
  providerId: string;
  model: string | null;
}

export interface GoalUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  costRmb: number | null;
}

export interface GoalContext {
  goalId: string;
  title: string;
  project: GoalContextProject | null;
  executor: GoalContextExecutor | null;
  branch: string | null;
  status: NonNullable<Conversation['threadStatus']>;
  usage: GoalUsage | null;
  startedAt: string;
  updatedAt: string;
}

export type GoalSubAgentStatus = 'running' | 'completed' | 'failed' | 'paused' | 'stopped';

export interface GoalSubAgent {
  id: string;
  name: string;
  providerId: string;
  executorName: string;
  model: string | null;
  status: GoalSubAgentStatus;
  usage: GoalUsage | null;
  durationMs: number | null;
  canStop: boolean;
  runId: string | null;
  taskId: string | null;
  taskNumber: string | null;
  taskTitle: string | null;
  startedAt: string | null;
}

export const GOAL_SEARCH_KINDS = ['output', 'file', 'task'] as const;
export type GoalSearchKind = (typeof GOAL_SEARCH_KINDS)[number];

export interface GoalSearchQuery {
  q: string;
  kinds: GoalSearchKind[];
  page: number;
  pageSize: number;
}

export interface GoalSearchItem {
  id: string;
  kind: GoalSearchKind;
  title: string;
  subtitle: string;
  snippet: string;
  refId: string;
  taskId: string | null;
  runId: string | null;
  createdAt: string;
}

export interface GoalSearchPage {
  items: GoalSearchItem[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  q: string;
  kinds: GoalSearchKind[];
}

export interface ConversationServiceDeps {
  /** 运行中 steer 入口；未注入时消息一律按下一轮处理 */
  steerRun?: (runId: string, text: string) => Promise<unknown>;
  /** 预算拦截；与其它写接口保持一致，paused 时抛 40904 */
  assertNotPaused?: (action: string) => void;
  /** real 单角色对话：是否符合首 turn chat 判据 */
  canStartChat?: (goalId: string) => boolean;
  /** real 单角色对话：是否已建立 chat_sessions 绑定 */
  hasChatSession?: (goalId: string) => boolean;
  /** real 单角色对话首 turn 受控流程 */
  sendFirstTurn?: (
    goalId: string,
    rawContent: string,
    actor: Actor
  ) => Promise<{ delivery: 'chat_run'; runId: string; taskId: string }>;
  /** 旧装配兼容字段；多 turn 已接入后不再调用 */
  appendMultiTurnUnavailable?: (goalId: string) => void;
}

export interface PatchGoalInput {
  title?: string;
  pinned?: boolean;
  approvalMode?: 'on_request' | 'full_access';
  /** null 表示取消归档 */
  archivedAt?: string | null;
  /** 与 archivedAt 同义的数据库列名，便于调用方直接按字段名传参 */
  archived_at?: string | null;
  expectedVersion: number;
}

const PATCH_GOAL_FIELDS = new Set([
  'title',
  'pinned',
  'approvalMode',
  'archivedAt',
  'archived_at',
  'expectedVersion',
]);

interface GoalRow {
  id: string;
  project_id: string;
  title: string;
  prompt: string;
  division_mode: GoalDivisionMode;
  provider_id: string;
  model: string;
  mode: Conversation['mode'];
  primary_agent_id: string;
  thread_status: NonNullable<Conversation['threadStatus']>;
  goal_kind: NonNullable<Conversation['goalKind']>;
  goal_auto_classified: number;
  split_suggestion_dismissed: number;
  pinned: number;
  approval_mode: 'on_request' | 'full_access';
  version: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

interface MessageRow {
  seq: number;
  message_json: string;
  kind: string;
  ref_type: string | null;
  ref_id: string | null;
  payload_json: string;
}

interface GoalRunRow {
  id: string;
  task_id: string;
  executor_id: string | null;
  adapter_id: string;
  status: string;
  outcome: string | null;
  model: string | null;
  total_tokens: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_rmb: number | null;
  duration_ms: number | null;
  queued_at: string;
  started_at: string | null;
  ended_at: string | null;
  worktree_branch: string | null;
}

interface GoalTaskContextRow {
  id: string;
  number: string;
  title: string;
  status: string;
  owner_id: string;
  owner_name: string;
  branch: string;
  started_at: string | null;
}

interface ProjectContextRow {
  id: string;
  name: string;
  directory_path: string;
  branch: string;
  is_git: number;
}

interface ExecutorRow {
  id: string;
  name: string;
  provider_id: string;
  model: string;
}

interface UsageSumRow {
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  cost_rmb: number | null;
}

interface SearchRow {
  kind: GoalSearchKind;
  id: string;
  ref_id: string;
  subtype: string;
  title: string;
  body: string;
  task_id: string | null;
  run_id: string | null;
  created_at: string;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function messageRowToDto(r: MessageRow): ConversationMessage {
  const base = JSON.parse(r.message_json) as ChatMessage & { senderType: MessageSenderType };
  return {
    ...base,
    senderType: base.senderType,
    seq: Number(r.seq),
    kind: r.kind,
    refType: r.ref_type,
    refId: r.ref_id,
    payload: JSON.parse(r.payload_json),
  };
}

/**
 * 追加用户消息到目标线程并递增 seq；不做运行中 steer。
 * 已归档目标拒绝写入，消息只保证下一轮读取时可见。会话路径与独立 steer 路由共用。
 */
export function appendGoalUserMessage(db: SqlDatabase, goalId: string, content: string): AppendUserMessageResult {
  return db.transaction(() => {
    const goal = db
      .prepare('SELECT id, archived_at FROM goals WHERE id = ?')
      .get<{ id: string; archived_at: string | null }>(goalId);
    if (!goal) throw notFound('目标', goalId);
    if (goal.archived_at) throw invalidTransition('目标', '已归档', '追加消息');

    const now = nowIso();
    const seq =
      Number(
        db
          .prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM goal_messages WHERE goal_id = ?')
          .get<{ s: number }>(goalId)?.s ?? 0
      ) + 1;
    const message: ChatMessage = {
      id: newId('msg'),
      senderType: 'user',
      timestamp: now,
      content,
    };
    db.prepare(
      `INSERT INTO goal_messages
         (id, goal_id, seq, sender_type, message_json, created_at, kind, ref_type, ref_id, payload_json)
       VALUES (?, ?, ?, 'user', ?, ?, 'text', NULL, NULL, '{}')`
    ).run(message.id, goalId, seq, JSON.stringify(message), now);
    db.prepare('UPDATE goals SET updated_at = ?, version = version + 1 WHERE id = ?').run(now, goalId);

    return {
      message: {
        ...message,
        seq,
        kind: 'text',
        refType: null,
        refId: null,
        payload: {},
      },
      seq,
      delivery: 'next_turn' as const,
    };
  });
}

/**
 * 会话（goals 1:1）读写。domainService 的行映射与追加消息是私有实现，
 * 且其列表不覆盖搜索/归档、消息为全量返回，因此这里直接使用同一张表做投影与 seq 游标分页。
 */
export function createConversationService(db: SqlDatabase, deps: ConversationServiceDeps = {}) {
  function goalTaskIds(goalId: string): string[] {
    return db
      .prepare('SELECT id FROM tasks WHERE goal_id = ? ORDER BY created_at, id')
      .all<{ id: string }>(goalId)
      .map((r) => r.id);
  }

  /** 一次 IN 查询取回整页目标的任务 ID，避免 listGoals 逐行查询（504a 遗留 N+1）。 */
  function goalTaskIdsFor(goalIds: string[]): Map<string, string[]> {
    const result = new Map<string, string[]>(goalIds.map((id) => [id, []]));
    if (goalIds.length === 0) return result;
    const placeholders = goalIds.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT goal_id, id FROM tasks
          WHERE goal_id IN (${placeholders})
          ORDER BY created_at, id`
      )
      .all<{ goal_id: string; id: string }>(...goalIds);
    for (const row of rows) result.get(row.goal_id)?.push(row.id);
    return result;
  }

  function goalRowToDto(r: GoalRow, preloadedTaskIds?: string[]): ConversationDto {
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
      goalTaskIds: preloadedTaskIds ?? goalTaskIds(r.id),
      splitSuggestionDismissed: r.split_suggestion_dismissed === 1,
      approvalMode: r.approval_mode ?? 'on_request',
      messages: [],
      version: Number(r.version),
      archivedAt: r.archived_at,
    };
  }

  function getGoalRow(goalId: string): GoalRow {
    const row = db.prepare('SELECT * FROM goals WHERE id = ?').get<GoalRow>(goalId);
    if (!row) throw notFound('目标', goalId);
    return row;
  }

  function requireActiveGoal(goalId: string): GoalRow {
    const row = getGoalRow(goalId);
    if (row.archived_at) throw new DomainError(ApiStatusCode.INVALID_STATE_TRANSITION, '目标已归档，不能读取上下文');
    return row;
  }

  function latestRunForGoal(goalId: string): GoalRunRow | undefined {
    return db
      .prepare(
        `SELECT r.id, r.task_id, r.executor_id, r.adapter_id, r.status, r.outcome, r.model,
                r.total_tokens, r.input_tokens, r.output_tokens, r.cost_rmb, r.duration_ms,
                r.queued_at, r.started_at, r.ended_at, w.branch AS worktree_branch
           FROM runs r
           LEFT JOIN tasks t ON t.id = r.task_id
           LEFT JOIN worktrees w ON w.id = r.worktree_id AND w.status NOT IN ('removed', 'failed')
          WHERE COALESCE(r.goal_id, t.goal_id) = ?
          ORDER BY r.queued_at DESC, r.id DESC
          LIMIT 1`
      )
      .get<GoalRunRow>(goalId);
  }

  function latestTaskForGoal(goalId: string): GoalTaskContextRow | undefined {
    return db
      .prepare(
        `SELECT id, number, title, status, owner_id, owner_name, branch, started_at
           FROM tasks
          WHERE goal_id = ?
          ORDER BY created_at DESC, id DESC
          LIMIT 1`
      )
      .get<GoalTaskContextRow>(goalId);
  }

  function taskContextById(taskId: string): GoalTaskContextRow | undefined {
    return db
      .prepare(
        `SELECT id, number, title, status, owner_id, owner_name, branch, started_at
           FROM tasks
          WHERE id = ?`
      )
      .get<GoalTaskContextRow>(taskId);
  }

  function lookupExecutor(key: string): ExecutorRow | undefined {
    return db
      .prepare(
        `SELECT id, name, provider_id, model
           FROM executors
          WHERE archived_at IS NULL AND (id = ? OR provider_id = ?)
          ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, created_at DESC
          LIMIT 1`
      )
      .get<ExecutorRow>(key, key, key);
  }

  function executorForRun(run: GoalRunRow): GoalContextExecutor | null {
    if (!run.executor_id) {
      return run.adapter_id
        ? { id: run.adapter_id, name: run.adapter_id, providerId: run.adapter_id, model: run.model }
        : null;
    }
    const row = db.prepare('SELECT id, name, provider_id, model FROM executors WHERE id = ?').get<ExecutorRow>(run.executor_id);
    return {
      id: run.executor_id,
      name: row?.name || run.executor_id,
      providerId: row?.provider_id || run.adapter_id,
      model: run.model ?? row?.model ?? null,
    };
  }

  function executorForTask(task: GoalTaskContextRow, goal: GoalRow): GoalContextExecutor | null {
    const key = task.owner_id || goal.primary_agent_id;
    if (!key) return null;
    const row = lookupExecutor(key);
    if (row) {
      return { id: row.id, name: row.name, providerId: row.provider_id, model: goal.model || row.model };
    }
    return { id: key, name: task.owner_name || key, providerId: key, model: goal.model || null };
  }

  function executorForGoal(goal: GoalRow): GoalContextExecutor | null {
    const key = goal.primary_agent_id;
    if (!key) return null;
    const row = lookupExecutor(key);
    if (row) {
      return { id: row.id, name: row.name, providerId: row.provider_id, model: goal.model || row.model };
    }
    return { id: key, name: key, providerId: key, model: goal.model || null };
  }

  function nullableNumber(value: number | null): number | null {
    return value === null ? null : Number(value);
  }

  function usageFromRow(row: UsageSumRow | undefined): GoalUsage | null {
    if (!row) return null;
    const values = [row.input_tokens, row.output_tokens, row.total_tokens, row.cost_rmb];
    if (values.every((value) => value === null)) return null;
    return {
      inputTokens: nullableNumber(row.input_tokens),
      outputTokens: nullableNumber(row.output_tokens),
      totalTokens: nullableNumber(row.total_tokens),
      costRmb: nullableNumber(row.cost_rmb),
    };
  }

  function goalUsage(goalId: string): GoalUsage | null {
    const recorded = db
      .prepare(
        `SELECT SUM(u.input_tokens) AS input_tokens, SUM(u.output_tokens) AS output_tokens,
                SUM(u.total_tokens) AS total_tokens, SUM(u.cost_rmb) AS cost_rmb
           FROM usage_records u
           LEFT JOIN runs r ON r.id = u.run_id
           LEFT JOIN tasks t ON t.id = r.task_id
          WHERE u.goal_id = ? OR COALESCE(r.goal_id, t.goal_id) = ?`
      )
      .get<UsageSumRow>(goalId, goalId);
    const fromRecords = usageFromRow(recorded);
    if (fromRecords) return fromRecords;

    const fromRuns = db
      .prepare(
        `SELECT SUM(r.input_tokens) AS input_tokens, SUM(r.output_tokens) AS output_tokens,
                SUM(r.total_tokens) AS total_tokens, SUM(r.cost_rmb) AS cost_rmb
           FROM runs r
           LEFT JOIN tasks t ON t.id = r.task_id
          WHERE COALESCE(r.goal_id, t.goal_id) = ?`
      )
      .get<UsageSumRow>(goalId);
    return usageFromRow(fromRuns);
  }

  function usageFromRun(run: GoalRunRow): GoalUsage | null {
    const values = [run.input_tokens, run.output_tokens, run.total_tokens, run.cost_rmb];
    if (!values.every((value) => value === null)) {
      return {
        inputTokens: nullableNumber(run.input_tokens),
        outputTokens: nullableNumber(run.output_tokens),
        totalTokens: nullableNumber(run.total_tokens),
        costRmb: nullableNumber(run.cost_rmb),
      };
    }
    const recorded = db
      .prepare(
        `SELECT SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
                SUM(total_tokens) AS total_tokens, SUM(cost_rmb) AS cost_rmb
           FROM usage_records
          WHERE run_id = ?`
      )
      .get<UsageSumRow>(run.id);
    return usageFromRow(recorded);
  }

  function runSubAgentStatus(status: string, outcome: string | null): GoalSubAgentStatus {
    if (status === '运行中') return 'running';
    if (status === '待人工干预' || status === '等待中') return 'paused';
    if (status === '已终止') return outcome === 'failed' ? 'failed' : 'stopped';
    if (outcome === 'failed' || outcome === 'timeout' || outcome === 'start_failed') return 'failed';
    if (outcome === 'cancelled' || outcome === 'interrupted') return 'stopped';
    return 'completed';
  }

  function taskSubAgentStatus(status: string): GoalSubAgentStatus {
    if (status === '进行中') return 'running';
    if (status === '已完成') return 'completed';
    if (status === '已阻塞' || status === '待审批') return 'paused';
    return 'stopped';
  }

  function startedAtForGoal(goal: GoalRow): string {
    const row = db
      .prepare(
        `SELECT MIN(started_at) AS started_at
           FROM (
             SELECT r.started_at AS started_at
               FROM runs r
               LEFT JOIN tasks t ON t.id = r.task_id
              WHERE COALESCE(r.goal_id, t.goal_id) = ? AND r.started_at IS NOT NULL
             UNION ALL
             SELECT t.started_at AS started_at
               FROM tasks t
              WHERE t.goal_id = ? AND t.started_at IS NOT NULL
           )`
      )
      .get<{ started_at: string | null }>(goal.id, goal.id);
    return row?.started_at ?? goal.created_at;
  }

  function messageBodyText(raw: string): string {
    try {
      const parsed = JSON.parse(raw) as {
        content?: unknown;
        customerReplyDraft?: { draftText?: unknown };
      };
      const parts = [parsed.content, parsed.customerReplyDraft?.draftText].filter(
        (value): value is string => typeof value === 'string' && value.length > 0
      );
      return parts.join('\n') || raw;
    } catch {
      return raw;
    }
  }

  function messageMeta(raw: string, subtype: string): { title: string; subtitle: string } {
    try {
      const parsed = JSON.parse(raw) as { senderType?: string; agentName?: string };
      const who =
        parsed.senderType === 'user' ? '用户消息' : parsed.senderType === 'system' ? '系统消息' : '执行者消息';
      if (subtype && subtype !== 'text') return { title: `卡片·${subtype}`, subtitle: who };
      return { title: who, subtitle: parsed.agentName || '对话消息' };
    } catch {
      return { title: subtype && subtype !== 'text' ? `卡片·${subtype}` : '对话消息', subtitle: '对话消息' };
    }
  }

  function snippetOf(text: string, q: string): string {
    const normalized = text.replace(/\s+/g, ' ').trim();
    const index = normalized.toLocaleLowerCase().indexOf(q.toLocaleLowerCase());
    if (index < 0) return normalized.slice(0, 160);
    const start = Math.max(0, index - 50);
    const end = Math.min(normalized.length, index + q.length + 100);
    return `${start > 0 ? '…' : ''}${normalized.slice(start, end)}${end < normalized.length ? '…' : ''}`;
  }

  function buildSearchUnion(kinds: GoalSearchKind[], goalId: string, pattern: string) {
    const pieces: string[] = [];
    const params: unknown[] = [];
    if (kinds.includes('output')) {
      pieces.push(
        `SELECT 'output' AS kind, m.id AS id, m.id AS ref_id, m.kind AS subtype, '' AS title,
                m.message_json AS body, NULL AS task_id, NULL AS run_id, m.created_at AS created_at
           FROM goal_messages m
          WHERE m.goal_id = ? AND (m.message_json LIKE ? ESCAPE '\\' OR m.payload_json LIKE ? ESCAPE '\\')`
      );
      params.push(goalId, pattern, pattern);
    }
    if (kinds.includes('file')) {
      pieces.push(
        `SELECT 'file' AS kind, e.id AS id, e.id AS ref_id, e.type AS subtype, e.name AS title,
                COALESCE(e.content, e.name) AS body, e.task_id AS task_id, e.run_id AS run_id, e.created_at AS created_at
           FROM evidence e
          WHERE e.goal_id = ? AND (e.name LIKE ? ESCAPE '\\' OR e.content LIKE ? ESCAPE '\\' OR e.display_json LIKE ? ESCAPE '\\')`
      );
      params.push(goalId, pattern, pattern, pattern);
    }
    if (kinds.includes('task')) {
      pieces.push(
        `SELECT 'task' AS kind, t.id AS id, t.id AS ref_id, t.status AS subtype, t.title AS title,
                COALESCE(NULLIF(t.description, ''), NULLIF(t.notes, ''), t.title) AS body,
                t.id AS task_id,
                (SELECT r.id FROM runs r WHERE r.task_id = t.id ORDER BY r.queued_at DESC, r.id DESC LIMIT 1) AS run_id,
                t.created_at AS created_at
           FROM tasks t
          WHERE t.goal_id = ? AND (t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\'
                OR t.notes LIKE ? ESCAPE '\\' OR t.branch LIKE ? ESCAPE '\\' OR t.owner_name LIKE ? ESCAPE '\\')`
      );
      params.push(goalId, pattern, pattern, pattern, pattern, pattern);
    }
    return { sql: pieces.join(' UNION ALL '), params };
  }

  /**
   * 追加用户消息到目标线程并递增 seq；不做运行中 steer。
   * 已归档目标拒绝写入，消息只保证下一轮读取时可见。
   */
  function appendUserMessageToGoal(goalId: string, content: string): AppendUserMessageResult {
    return appendGoalUserMessage(db, goalId, content);
  }

  return {
    /** 搜索标题/原始 prompt；置顶优先，其后按 updated_at、id 倒序 */
    listGoals(filter: ConversationListFilter, q: ConversationPageQuery): Page<ConversationDto> {
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.archived) {
        where.push('archived_at IS NOT NULL');
      } else {
        where.push('archived_at IS NULL');
      }
      if (filter.projectId) {
        where.push('project_id = ?');
        params.push(filter.projectId);
      }
      if (filter.threadStatus) {
        where.push('thread_status = ?');
        params.push(filter.threadStatus);
      }
      if (filter.pinned !== undefined) {
        where.push('pinned = ?');
        params.push(filter.pinned ? 1 : 0);
      }
      if (filter.q) {
        const pattern = `%${escapeLike(filter.q)}%`;
        where.push("(title LIKE ? ESCAPE '\\' OR prompt LIKE ? ESCAPE '\\')");
        params.push(pattern, pattern);
      }

      const baseSql = `SELECT * FROM goals WHERE ${where.join(' AND ')}`;
      const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM (${baseSql})`).get<{ n: number }>(...params)?.n ?? 0);
      const rows = db
        .prepare(`${baseSql} ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT ? OFFSET ?`)
        .all<GoalRow>(...params, q.pageSize, (q.page - 1) * q.pageSize);
      const taskIdsByGoal = goalTaskIdsFor(rows.map((row) => row.id));
      return {
        items: rows.map((row) => goalRowToDto(row, taskIdsByGoal.get(row.id) ?? [])),
        total,
        page: q.page,
        pageSize: q.pageSize,
        hasMore: q.page * q.pageSize < total,
      };
    },

    /** seq 游标分页：只取 cursor 之后的一页，不先全量再切片 */
    listMessages(goalId: string, q: MessagePageQuery): MessagePage {
      if (!db.prepare('SELECT 1 FROM goals WHERE id = ?').get(goalId)) throw notFound('目标', goalId);
      const rows = db
        .prepare(
          `SELECT seq, message_json, kind, ref_type, ref_id, payload_json
           FROM goal_messages
           WHERE goal_id = ? AND seq > ?
           ORDER BY seq
           LIMIT ?`
        )
        .all<MessageRow>(goalId, q.cursor, q.pageSize + 1);
      const hasMore = rows.length > q.pageSize;
      const pageRows = hasMore ? rows.slice(0, q.pageSize) : rows;
      return {
        messages: pageRows.map(messageRowToDto),
        nextCursor: hasMore ? Number(pageRows[pageRows.length - 1].seq) : null,
        hasMore,
      };
    },

    /** 目标上下文：只返回数据库中的真实项目、执行者、分支、状态、累计用量与开始时间 */
    getGoalContext(goalId: string): GoalContext {
      const goal = requireActiveGoal(goalId);
      const projectRow = db
        .prepare('SELECT id, name, directory_path, branch, is_git FROM projects WHERE id = ?')
        .get<ProjectContextRow>(goal.project_id);
      const project: GoalContextProject | null = projectRow
        ? {
            id: projectRow.id,
            name: projectRow.name,
            directory: projectRow.directory_path,
            branch: projectRow.branch,
            isGit: projectRow.is_git === 1,
          }
        : null;
      const latestRun = latestRunForGoal(goalId);
      const latestTask = latestTaskForGoal(goalId);
      const executor = latestRun
        ? executorForRun(latestRun)
        : latestTask
        ? executorForTask(latestTask, goal)
        : executorForGoal(goal);
      return {
        goalId: goal.id,
        title: goal.title,
        project,
        executor,
        branch: latestRun?.worktree_branch ?? latestTask?.branch ?? project?.branch ?? null,
        status: goal.thread_status,
        usage: goalUsage(goalId),
        startedAt: startedAtForGoal(goal),
        updatedAt: goal.updated_at,
      };
    },

    /** 子智能体标签页：MVP 只返回当前执行者 1 条，不回退到演示种子。 */
    listGoalSubAgents(goalId: string): GoalSubAgent[] {
      const goal = requireActiveGoal(goalId);
      const latestRun = latestRunForGoal(goalId);
      const latestTask = latestTaskForGoal(goalId);
      if (latestRun) {
        const executor = executorForRun(latestRun);
        if (!executor) return [];
        const runTask = taskContextById(latestRun.task_id);
        return [
          {
            id: executor.id,
            name: executor.name,
            providerId: executor.providerId,
            executorName: executor.name,
            model: executor.model,
            status: runSubAgentStatus(latestRun.status, latestRun.outcome),
            usage: usageFromRun(latestRun),
            durationMs: nullableNumber(latestRun.duration_ms),
            canStop: latestRun.status === '运行中',
            runId: latestRun.id,
            taskId: latestRun.task_id,
            taskNumber: runTask?.number ?? null,
            taskTitle: runTask?.title ?? null,
            startedAt: latestRun.started_at,
          },
        ];
      }
      if (!latestTask) return [];
      const executor = executorForTask(latestTask, goal);
      if (!executor) return [];
      return [
        {
          id: executor.id,
          name: executor.name,
          providerId: executor.providerId,
          executorName: executor.name,
          model: executor.model,
          status: taskSubAgentStatus(latestTask.status),
          usage: null,
          durationMs: null,
          canStop: false,
          runId: null,
          taskId: latestTask.id,
          taskNumber: latestTask.number,
          taskTitle: latestTask.title,
          startedAt: latestTask.started_at,
        },
      ];
    },

    /** 目标内搜索：只查该目标的消息、存证与任务；不访问文件系统、凭据表或项目外文件。 */
    searchGoal(goalId: string, query: GoalSearchQuery): GoalSearchPage {
      requireActiveGoal(goalId);
      const pattern = `%${escapeLike(query.q)}%`;
      const { sql, params } = buildSearchUnion(query.kinds, goalId, pattern);
      const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM (${sql})`).get<{ n: number }>(...params)?.n ?? 0);
      const rows = db
        .prepare(`SELECT * FROM (${sql}) ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
        .all<SearchRow>(...params, query.pageSize, (query.page - 1) * query.pageSize);
      return {
        items: rows.map((row) => {
          if (row.kind === 'output') {
            const text = messageBodyText(row.body);
            const meta = messageMeta(row.body, row.subtype);
            return {
              id: row.id,
              kind: row.kind,
              title: meta.title,
              subtitle: meta.subtitle,
              snippet: snippetOf(text, query.q),
              refId: row.ref_id,
              taskId: row.task_id,
              runId: row.run_id,
              createdAt: row.created_at,
            };
          }
          if (row.kind === 'file') {
            return {
              id: row.id,
              kind: row.kind,
              title: row.title,
              subtitle: `存证 · ${row.subtype}`,
              snippet: snippetOf(row.body, query.q),
              refId: row.ref_id,
              taskId: row.task_id,
              runId: row.run_id,
              createdAt: row.created_at,
            };
          }
          return {
            id: row.id,
            kind: row.kind,
            title: row.title,
            subtitle: `任务 · ${row.subtype}`,
            snippet: snippetOf(row.body, query.q),
            refId: row.ref_id,
            taskId: row.task_id,
            runId: row.run_id,
            createdAt: row.created_at,
          };
        }),
        total,
        page: query.page,
        pageSize: query.pageSize,
        hasMore: query.page * query.pageSize < total,
        q: query.q,
        kinds: query.kinds,
      };
    },

    appendUserMessage(goalId: string, content: string): AppendUserMessageResult {
      return appendUserMessageToGoal(goalId, content);
    },

    /**
     * POST /conversations/:id/messages 的 real 语义：
     * - 目标有运行中的 run 且执行者支持 steer → 实时写入当前运行；
     * - 单角色 chat 则由 chatService 新起一个 turn/run（首 turn 与后续 turn 同一路径）；
     * - 其它情况消息落库（demo / 非 chat 目标）。
     * 显式传入 runId 但该运行不存在时返回 40400，而不是静默降级。
     */
    async sendUserMessage(
      goalId: string,
      content: string,
      input: SendUserMessageInput = {}
    ): Promise<SendUserMessageResult> {
      deps.assertNotPaused?.('发送消息');

      let target: { id: string; status: string } | undefined;
      if (input.runId) {
        target = db
          .prepare(
            `SELECT r.id, r.status
               FROM runs r
               LEFT JOIN tasks t ON t.id = r.task_id
              WHERE r.id = ? AND COALESCE(r.goal_id, t.goal_id) = ?`
          )
          .get<{ id: string; status: string }>(input.runId, goalId);
        if (!target) throw notFound('运行', input.runId);
      } else {
        target = db
          .prepare(
            `SELECT r.id, r.status
               FROM runs r
               LEFT JOIN tasks t ON t.id = r.task_id
              WHERE COALESCE(r.goal_id, t.goal_id) = ?
                AND r.status IN ('运行中', '待人工干预', '等待中')
              ORDER BY CASE r.status
                         WHEN '运行中' THEN 0
                         WHEN '待人工干预' THEN 1
                         ELSE 2
                       END,
                       r.queued_at DESC, r.id DESC
              LIMIT 1`
          )
          .get<{ id: string; status: string }>(goalId);
      }

      if (target && deps.hasChatSession?.(goalId)) {
        throw new DomainError(
          ApiStatusCode.CONFLICT,
          `该对话当前有未结束的运行（${target.status}），请等待本次运行结束后再发送`
        );
      }

      if (!target) {
        if (!input.runId && deps.sendFirstTurn && deps.canStartChat?.(goalId)) {
          return deps.sendFirstTurn(goalId, input.rawContent ?? content, LOCAL_USER);
        }
        if (!input.runId && deps.sendFirstTurn && deps.hasChatSession?.(goalId)) {
          return deps.sendFirstTurn(goalId, input.rawContent ?? content, LOCAL_USER);
        }
        const appended = appendUserMessageToGoal(goalId, content);
        return { ...appended, delivery: 'next_turn', runId: null, notice: null };
      }
      const appended = appendUserMessageToGoal(goalId, content);
      if (target.status !== '运行中') {
        return {
          ...appended,
          delivery: 'next_turn',
          runId: target.id,
          notice: '该运行当前不在执行中，消息将在本次运行结束后作为新一轮执行。',
        };
      }
      if (!deps.steerRun) {
        return {
          ...appended,
          delivery: 'next_turn',
          runId: target.id,
          notice: '该执行者暂不支持运行中追加指令，将在本次运行结束后作为新一轮执行。',
        };
      }

      try {
        await deps.steerRun(target.id, content);
        return { ...appended, delivery: 'steer', runId: target.id, notice: null };
      } catch (err) {
        if (
          err instanceof DomainError &&
          (err.code === ApiStatusCode.CAPABILITY_GATE_FAILED ||
            err.code === ApiStatusCode.INVALID_STATE_TRANSITION ||
            err.code === ApiStatusCode.NOT_FOUND)
        ) {
          return {
            ...appended,
            delivery: 'next_turn',
            runId: target.id,
            notice: '该执行者暂不支持运行中追加指令，将在本次运行结束后作为新一轮执行。',
          };
        }
        throw err;
      }
    },

    /** 只更新白名单字段；provider_id/model/mode 等创建后不可变字段不在输入类型内 */
    patchGoal(goalId: string, input: PatchGoalInput): ConversationDto {
      const unknown = Object.keys(input).filter((key) => !PATCH_GOAL_FIELDS.has(key));
      if (unknown.length) {
        throw validationFailed(
          unknown.map((field) => ({
            field,
            rule: 'readonly',
            message: `${field} 不在目标可修改字段白名单（title / pinned / approvalMode / archivedAt / archived_at）内`,
          }))
        );
      }
      if (input.archivedAt !== undefined && input.archived_at !== undefined && input.archivedAt !== input.archived_at) {
        throw validationFailed([{ field: 'archivedAt', rule: 'match', message: 'archivedAt 与 archived_at 不能同时传入不同值' }]);
      }
      const archivedAt = input.archivedAt !== undefined ? input.archivedAt : input.archived_at;
      if (
        input.title === undefined &&
        input.pinned === undefined &&
        input.approvalMode === undefined &&
        archivedAt === undefined
      ) {
        throw validationFailed([{ field: 'body', rule: 'min:1', message: '至少提供一个可修改字段' }]);
      }

      return db.transaction(() => {
        const row = getGoalRow(goalId);
        if (Number(row.version) !== input.expectedVersion) {
          throw versionConflict('目标', input.expectedVersion, Number(row.version));
        }

        const sets: string[] = [];
        const params: unknown[] = [];
        if (input.title !== undefined) {
          sets.push('title = ?');
          params.push(input.title);
        }
        if (input.pinned !== undefined) {
          sets.push('pinned = ?');
          params.push(input.pinned ? 1 : 0);
        }
        if (input.approvalMode !== undefined) {
          sets.push('approval_mode = ?');
          params.push(input.approvalMode);
        }
        if (archivedAt !== undefined) {
          sets.push('archived_at = ?');
          params.push(archivedAt);
        }
        const now = nowIso();
        db.prepare(
          `UPDATE goals SET ${[...sets, 'updated_at = ?', 'version = version + 1'].join(', ')} WHERE id = ? AND version = ?`
        ).run(...params, now, goalId, input.expectedVersion);
        return goalRowToDto(getGoalRow(goalId));
      });
    },
  };
}

export type ConversationService = ReturnType<typeof createConversationService>;
