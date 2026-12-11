import type { SqlDatabase } from '../db/driver';
import type { ChatMessage, Conversation, GoalDivisionMode } from '../../src/types/platform';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { DomainError, invalidTransition, notFound, validationFailed, versionConflict } from '../errors';
import { newId, nowIso } from '../ids';
import type { GoalDto, Page } from './domainService';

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
}

export interface SendUserMessageResult extends Omit<AppendUserMessageResult, 'delivery'> {
  /** steer：已实时写入当前运行；next_turn：落库，等本次运行结束后作为新一轮执行 */
  delivery: 'steer' | 'next_turn';
  runId: string | null;
  /** next_turn 时给前端的提示；steer 或没有活跃运行时为 null */
  notice: string | null;
}

export interface ConversationServiceDeps {
  /** 运行中 steer 入口；未注入时消息一律按下一轮处理 */
  steerRun?: (runId: string, text: string) => Promise<unknown>;
  /** 预算拦截；与其它写接口保持一致，paused 时抛 40904 */
  assertNotPaused?: (action: string) => void;
}

export interface PatchGoalInput {
  title?: string;
  pinned?: boolean;
  /** null 表示取消归档 */
  archivedAt?: string | null;
  /** 与 archivedAt 同义的数据库列名，便于调用方直接按字段名传参 */
  archived_at?: string | null;
  expectedVersion: number;
}

const PATCH_GOAL_FIELDS = new Set(['title', 'pinned', 'archivedAt', 'archived_at', 'expectedVersion']);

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

  /**
   * 追加用户消息到目标线程并递增 seq；不做运行中 steer。
   * 已归档目标拒绝写入，消息只保证下一轮读取时可见。
   */
  function appendUserMessageToGoal(goalId: string, content: string): AppendUserMessageResult {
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

    appendUserMessage(goalId: string, content: string): AppendUserMessageResult {
      return appendUserMessageToGoal(goalId, content);
    },

    /**
     * POST /conversations/:id/messages 的 real 语义：
     * - 目标有运行中的 run 且执行者支持 steer → 实时写入当前运行；
     * - 否则消息落库，等本次运行结束后作为下一轮执行（FR-CHAT-06）。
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

      const appended = appendUserMessageToGoal(goalId, content);
      if (!target) {
        return { ...appended, delivery: 'next_turn', runId: null, notice: null };
      }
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
            message: `${field} 不在目标可修改字段白名单（title / pinned / archivedAt / archived_at）内`,
          }))
        );
      }
      if (input.archivedAt !== undefined && input.archived_at !== undefined && input.archivedAt !== input.archived_at) {
        throw validationFailed([{ field: 'archivedAt', rule: 'match', message: 'archivedAt 与 archived_at 不能同时传入不同值' }]);
      }
      const archivedAt = input.archivedAt !== undefined ? input.archivedAt : input.archived_at;
      if (input.title === undefined && input.pinned === undefined && archivedAt === undefined) {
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
