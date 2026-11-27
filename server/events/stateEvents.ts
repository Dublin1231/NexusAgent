import type { SqlDatabase } from '../db/driver';
import { getEventHub } from './eventHub';

export type ActorType = 'USER' | 'AGENT' | 'SYSTEM';

/** 白名单：表名不能来自外部输入 */
const STATE_EVENT_TABLES = new Set([
  'project_state_events',
  'goal_state_events',
  'task_state_events',
  'approval_state_events',
  'run_state_events',
  'evidence_state_events',
  'worktree_state_events',
]);

const SECRET_KEY_PATTERN = /(api[_-]?key|token|secret|password|authorization|cookie)/i;

/** payload 落库前脱敏：命中敏感字段名的值一律替换为占位符 */
export function redactPayload(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactPayload);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_PATTERN.test(k) ? '[REDACTED]' : redactPayload(v);
    }
    return out;
  }
  return value;
}

export interface AppendStateEventInput {
  aggregateId: string;
  eventType: string;
  actorType: ActorType;
  actorId?: string | null;
  payload?: Record<string, unknown>;
}

/** 追加一条状态事件并返回 sequence；必须在调用方的事务内执行 */
export function appendStateEvent(db: SqlDatabase, table: string, input: AppendStateEventInput): number {
  if (!STATE_EVENT_TABLES.has(table)) {
    throw new Error(`未登记的状态事件表：${table}`);
  }
  const row = db
    .prepare(`SELECT COALESCE(MAX(sequence), 0) AS seq FROM ${table} WHERE aggregate_id = ?`)
    .get<{ seq: number }>(input.aggregateId);
  const sequence = Number(row?.seq ?? 0) + 1;
  db.prepare(
    `INSERT INTO ${table} (aggregate_id, sequence, event_type, actor_type, actor_id, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.aggregateId,
    sequence,
    input.eventType,
    input.actorType,
    input.actorId ?? null,
    JSON.stringify(redactPayload(input.payload ?? {})),
    new Date().toISOString()
  );
  getEventHub(db)?.record(table, { aggregateId: input.aggregateId, eventType: input.eventType, sequence, actorType: input.actorType });
  return sequence;
}

const SECRET_TEXT_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi,
  /\b(api[_-]?key|token|secret|password|authorization)(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi,
];

/** 存证正文 / 运行日志落库前的文本脱敏；哈希按脱敏后的内容计算，保证可重新核验 */
export function redactText(text: string): string {
  let out = text;
  out = out.replace(SECRET_TEXT_PATTERNS[0], '[REDACTED]');
  out = out.replace(SECRET_TEXT_PATTERNS[1], 'Bearer [REDACTED]');
  out = out.replace(SECRET_TEXT_PATTERNS[2], (_m, k, sep) => `${k}${sep}[REDACTED]`);
  return out;
}
