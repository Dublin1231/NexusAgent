import type { SqlDatabase } from '../db/driver';
import { notFound } from '../errors';
import type { RunDto } from './runService';

export const RUN_QUERY_STATUSES = ['运行中', '等待中', '待人工干预', '已完成', '已终止', '历史'] as const;
export const RUN_STEP_KINDS = ['command', 'file_change', 'tool', 'message'] as const;
export const RUN_STEP_STATUSES = ['running', 'completed', 'failed'] as const;

export type RunQueryStatus = (typeof RUN_QUERY_STATUSES)[number];
export type RunStepKind = (typeof RUN_STEP_KINDS)[number];
export type RunStepStatus = (typeof RUN_STEP_STATUSES)[number];

export interface RunListFilter {
  taskId?: string;
  goalId?: string;
  adapterId?: string;
  executorId?: string;
  statuses?: RunQueryStatus[];
}

export interface RunListPage {
  page: number;
  pageSize: number;
  order: 'ASC' | 'DESC';
  sortColumn: 'r.queued_at' | 'r.started_at' | 'r.ended_at';
}

export interface RunListItem extends RunDto {
  taskTitle: string;
  executorName: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costRmb: number | null;
  usageSource: string | null;
}

export interface RunListResult {
  items: RunListItem[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export interface RunStepsQuery {
  afterSeq: number;
  limit: number;
  q?: string;
  kind?: RunStepKind;
  status?: RunStepStatus;
}

export interface RunStepItem {
  seq: number;
  kind: string;
  title: string;
  status: string;
  detail: Record<string, unknown>;
  itemId: string | null;
  sourceSequence: number | null;
  command: string | null;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
}

export interface RunStepsResult {
  items: RunStepItem[];
  total: number;
  nextAfterSeq: number;
  hasMore: boolean;
}

export interface RunEventItem {
  runId: string;
  sequence: number;
  type: string;
  payload: Record<string, unknown>;
  receivedAt: string;
}

interface RunListRow {
  id: string;
  task_id: string;
  goal_id: string | null;
  executor_id: string | null;
  adapter_id: string;
  status: RunDto['status'];
  outcome: RunDto['outcome'];
  failure_reason: string | null;
  commit_ref: string;
  priority: number;
  exit_code: number | null;
  model: string | null;
  total_tokens: number | null;
  duration_ms: number | null;
  cwd: string | null;
  will_execute_command: number | null;
  queued_at: string;
  started_at: string | null;
  ended_at: string | null;
  version: number;
  worktree_branch: string | null;
  task_title: string;
  executor_name: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_rmb: number | null;
  usage_source: string | null;
}

interface RunStepRow {
  id: number;
  seq: number;
  kind: string;
  title: string;
  status: string;
  detail_json: string;
  started_at: string;
  ended_at: string | null;
}

function nullableNumber(value: number | null): number | null {
  return value === null ? null : Number(value);
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractCommand(detail: Record<string, unknown>): string | null {
  const nested = asObject(detail.detail);
  for (const candidate of [detail.command, detail.cmd, nested?.command, nested?.cmd]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
  }
  return null;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

export function createRunQueryService(deps: {
  db: SqlDatabase;
  dispatcher: { queuePositionOf(runId: string): number };
}) {
  const { db, dispatcher } = deps;

  const RUN_LIST_SELECT = `SELECT r.*, w.branch AS worktree_branch,
      t.title AS task_title, e.name AS executor_name
    FROM runs r
    LEFT JOIN worktrees w ON w.id = r.worktree_id AND w.status NOT IN ('removed', 'failed')
    LEFT JOIN tasks t ON t.id = r.task_id
    LEFT JOIN executors e ON e.id = r.executor_id`;

  function runWhere(filter: RunListFilter): { sql: string; params: unknown[] } {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.taskId) {
      clauses.push('r.task_id = ?');
      params.push(filter.taskId);
    }
    if (filter.goalId) {
      clauses.push('r.goal_id = ?');
      params.push(filter.goalId);
    }
    if (filter.adapterId) {
      clauses.push('r.adapter_id = ?');
      params.push(filter.adapterId);
    }
    if (filter.executorId) {
      clauses.push('r.executor_id = ?');
      params.push(filter.executorId);
    }
    if (filter.statuses?.length) {
      const statuses = new Set<string>();
      for (const status of filter.statuses) {
        if (status === '历史') {
          statuses.add('已完成');
          statuses.add('已终止');
        } else {
          statuses.add(status);
        }
      }
      clauses.push(`r.status IN (${[...statuses].map(() => '?').join(', ')})`);
      params.push(...statuses);
    }
    return { sql: clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '', params };
  }

  function toListItem(row: RunListRow): RunListItem {
    const queuePosition = dispatcher.queuePositionOf(row.id);
    return {
      id: row.id,
      taskId: row.task_id,
      goalId: row.goal_id,
      adapterId: row.adapter_id,
      status: row.status,
      outcome: row.outcome,
      failureReason: row.failure_reason,
      commit: row.commit_ref,
      priority: Number(row.priority),
      exitCode: nullableNumber(row.exit_code),
      model: row.model,
      totalTokens: nullableNumber(row.total_tokens),
      durationMs: nullableNumber(row.duration_ms),
      cwd: row.cwd,
      willExecuteCommand:
        row.will_execute_command === null ? null : Number(row.will_execute_command) === 1,
      queuedAt: row.queued_at,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      version: Number(row.version),
      queuePosition: queuePosition > 0 ? queuePosition : null,
      branch: row.worktree_branch,
      taskTitle: row.task_title,
      executorName: row.executor_name,
      inputTokens: nullableNumber(row.input_tokens),
      outputTokens: nullableNumber(row.output_tokens),
      costRmb: nullableNumber(row.cost_rmb),
      usageSource: row.usage_source,
    };
  }

  function assertRun(runId: string): void {
    const exists = db.prepare('SELECT 1 AS n FROM runs WHERE id = ?').get<{ n: number }>(runId);
    if (!exists) throw notFound('运行', runId);
  }

  return {
    list(filter: RunListFilter, page: RunListPage): RunListResult {
      const where = runWhere(filter);
      const total = Number(
        db.prepare(`SELECT COUNT(*) AS n FROM runs r${where.sql}`).get<{ n: number }>(...where.params)!.n
      );
      const offset = (page.page - 1) * page.pageSize;
      const rows = db
        .prepare(
          `${RUN_LIST_SELECT}${where.sql}
           ORDER BY ${page.sortColumn} ${page.order}, r.id ${page.order}
           LIMIT ? OFFSET ?`
        )
        .all<RunListRow>(...where.params, page.pageSize, offset);
      return {
        items: rows.map(toListItem),
        total,
        page: page.page,
        pageSize: page.pageSize,
        hasMore: offset + rows.length < total,
      };
    },

    steps(runId: string, query: RunStepsQuery): RunStepsResult {
      assertRun(runId);
      const clauses = ['run_id = ?'];
      const params: unknown[] = [runId];
      if (query.kind) {
        clauses.push('kind = ?');
        params.push(query.kind);
      }
      if (query.status) {
        clauses.push('status = ?');
        params.push(query.status);
      }
      if (query.q) {
        const pattern = `%${escapeLike(query.q)}%`;
        clauses.push("(title LIKE ? ESCAPE '\\' OR detail_json LIKE ? ESCAPE '\\')");
        params.push(pattern, pattern);
      }
      const where = clauses.join(' AND ');
      const total = Number(
        db
          .prepare(`SELECT COUNT(*) AS n FROM run_steps WHERE ${where}`)
          .get<{ n: number }>(...params)!.n
      );
      const rows = db
        .prepare(
          `SELECT id, seq, kind, title, status, detail_json, started_at, ended_at
           FROM run_steps
           WHERE ${where} AND seq > ?
           ORDER BY seq ASC
           LIMIT ?`
        )
        .all<RunStepRow>(...params, query.afterSeq, query.limit + 1);
      const hasMore = rows.length > query.limit;
      const items = rows.slice(0, query.limit).map((row): RunStepItem => {
        const detail = JSON.parse(row.detail_json) as Record<string, unknown>;
        const endedAt = row.ended_at;
        return {
          seq: Number(row.seq),
          kind: row.kind,
          title: row.title,
          status: row.status,
          detail,
          itemId: typeof detail.itemId === 'string' ? detail.itemId : null,
          sourceSequence:
            typeof detail.sourceSequence === 'number' && Number.isInteger(detail.sourceSequence)
              ? detail.sourceSequence
              : null,
          command: extractCommand(detail),
          startedAt: row.started_at,
          endedAt,
          durationMs:
            endedAt === null ? null : Date.parse(endedAt) - Date.parse(row.started_at),
        };
      });
      return {
        items,
        total,
        nextAfterSeq: items.length ? items[items.length - 1].seq : query.afterSeq,
        hasMore,
      };
    },

    event(runId: string, sequence: number): RunEventItem {
      assertRun(runId);
      const row = db
        .prepare(
          `SELECT run_id, sequence, event_type, payload_json, received_at
           FROM run_events WHERE run_id = ? AND sequence = ?`
        )
        .get<{
          run_id: string;
          sequence: number;
          event_type: string;
          payload_json: string;
          received_at: string;
        }>(runId, sequence);
      if (!row) throw notFound('运行事件', `${runId}#${sequence}`);
      return {
        runId: row.run_id,
        sequence: Number(row.sequence),
        type: row.event_type,
        payload: JSON.parse(row.payload_json) as Record<string, unknown>,
        receivedAt: row.received_at,
      };
    },
  };
}

export type RunQueryService = ReturnType<typeof createRunQueryService>;
