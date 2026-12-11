import type { ModuleId, NotificationItem } from '../../src/types/platform';
import type { SqlDatabase } from '../db/driver';
import { newId, nowIso } from '../ids';

export const NOTIFICATION_CATEGORIES = ['审批通知', '告警异常', '连接状态'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const NOTIFICATION_TARGET_MODULES: readonly ModuleId[] = [
  'inbox',
  'chat',
  'tasks',
  'files',
  'runs',
  'workflows',
  'agents',
  'settings',
];

interface NotificationRow {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  ref_type: string | null;
  ref_id: string | null;
  goal_id: string | null;
  read_at: string | null;
  created_at: string;
}

export interface CreateNotificationInput {
  category: NotificationCategory;
  title: string;
  description?: string | null;
  targetModule: ModuleId;
  targetSubId?: string | null;
  goalId?: string | null;
}

export interface NotificationQuery {
  category?: NotificationCategory;
  unread?: boolean;
  limit?: number;
}

export interface NotificationListResult {
  items: NotificationItem[];
  total: number;
  unreadCount: number;
}

export interface MarkAllReadResult {
  updated: number;
  unreadCount: number;
}

export interface NotificationService {
  create(input: CreateNotificationInput): NotificationItem;
  list(query?: NotificationQuery): NotificationListResult;
  markAllRead(category?: NotificationCategory): MarkAllReadResult;
  unreadCount(category?: NotificationCategory): number;
}

function rowToDto(row: NotificationRow): NotificationItem {
  const category = (NOTIFICATION_CATEGORIES as readonly string[]).includes(row.kind)
    ? (row.kind as NotificationCategory)
    : '告警异常';
  const targetModule = (NOTIFICATION_TARGET_MODULES as readonly string[]).includes(row.ref_type ?? '')
    ? (row.ref_type as ModuleId)
    : 'inbox';
  return {
    id: row.id,
    category,
    title: row.title,
    description: row.body ?? '',
    timestamp: row.created_at,
    unread: row.read_at === null,
    targetModule,
    ...(row.ref_id ? { targetSubId: row.ref_id } : {}),
  };
}

export function createNotificationService(db: SqlDatabase): NotificationService {
  const getRow = (id: string): NotificationRow => {
    const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get<NotificationRow>(id);
    if (!row) throw new Error(`通知不存在：${id}`);
    return row;
  };

  const unreadCount = (category?: NotificationCategory): number => {
    const row = category
      ? db
          .prepare('SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL AND kind = ?')
          .get<{ n: number }>(category)
      : db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL').get<{ n: number }>();
    return Number(row?.n ?? 0);
  };

  return {
    create(input) {
      const id = newId('notif');
      db.prepare(
        `INSERT INTO notifications (id, kind, title, body, ref_type, ref_id, goal_id, read_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
      ).run(
        id,
        input.category,
        input.title,
        input.description ?? null,
        input.targetModule,
        input.targetSubId ?? null,
        input.goalId ?? null,
        nowIso()
      );
      return rowToDto(getRow(id));
    },

    list(query = {}) {
      const where: string[] = ['1 = 1'];
      const params: unknown[] = [];
      if (query.category) {
        where.push('kind = ?');
        params.push(query.category);
      }
      if (query.unread !== undefined) {
        where.push(query.unread ? 'read_at IS NULL' : 'read_at IS NOT NULL');
      }
      const total = Number(
        db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE ${where.join(' AND ')}`).get<{ n: number }>(...params)?.n ??
          0
      );
      const rows = db
        .prepare(
          `SELECT * FROM notifications WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`
        )
        .all<NotificationRow>(...params, query.limit ?? 100);
      return { items: rows.map(rowToDto), total, unreadCount: unreadCount() };
    },

    markAllRead(category) {
      const now = nowIso();
      const changed = category
        ? db
            .prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND kind = ?')
            .run(now, category).changes
        : db.prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL').run(now).changes;
      return { updated: changed, unreadCount: unreadCount() };
    },

    unreadCount,
  };
}
