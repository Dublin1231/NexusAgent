import type { SqlDatabase } from '../db/driver';
import type { GoalThreadStatus } from '../../src/shared/domain';
import { appendStateEvent } from '../events/stateEvents';
import { nowIso } from '../ids';

const SYSTEM = { type: 'SYSTEM', id: 'goal-projector', name: '目标投影' } as const;

/**
 * 按架构 §4.3 从任务 / 运行 / 审批推导目标线程状态。
 * 调用方保证在写状态的事务内调用；数据库错误直接冒泡，由调用方事务回滚。
 */
export function projectGoal(db: SqlDatabase, goalId: string): GoalThreadStatus {
  const goal = db.prepare('SELECT thread_status FROM goals WHERE id = ?').get<{ thread_status: GoalThreadStatus }>(goalId);
  if (!goal) throw new Error(`目标不存在：${goalId}`);

  const running = db
    .prepare(
      `SELECT 1 AS hit FROM runs
       WHERE (goal_id = ? OR task_id IN (SELECT id FROM tasks WHERE goal_id = ?))
         AND status IN ('等待中', '运行中')
       LIMIT 1`
    )
    .get(goalId, goalId);
  if (running) return applyProjection(db, goalId, 'running');

  const awaitingRun = db
    .prepare(
      `SELECT 1 AS hit FROM runs
       WHERE (goal_id = ? OR task_id IN (SELECT id FROM tasks WHERE goal_id = ?))
         AND status = '待人工干预'
       LIMIT 1`
    )
    .get(goalId, goalId);
  const pendingApproval = db
    .prepare(
      `SELECT 1 AS hit FROM approvals
       WHERE (goal_id = ? OR task_id IN (SELECT id FROM tasks WHERE goal_id = ?))
         AND status = '待审批'
       LIMIT 1`
    )
    .get(goalId, goalId);
  if (awaitingRun || pendingApproval) return applyProjection(db, goalId, 'pending_approval');

  const taskCount = Number(
    db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE goal_id = ?').get<{ n: number }>(goalId)?.n ?? 0
  );
  if (taskCount > 0) {
    const unfinished = Number(
      db
        .prepare("SELECT COUNT(*) AS n FROM tasks WHERE goal_id = ? AND status <> '已完成'")
        .get<{ n: number }>(goalId)?.n ?? 0
    );
    if (unfinished === 0) return applyProjection(db, goalId, 'done');
  }

  return applyProjection(db, goalId, 'idle');
}

function applyProjection(db: SqlDatabase, goalId: string, next: GoalThreadStatus): GoalThreadStatus {
  const current = db.prepare('SELECT thread_status FROM goals WHERE id = ?').get<{ thread_status: GoalThreadStatus }>(goalId);
  if (!current) throw new Error(`目标不存在：${goalId}`);

  const changed = current.thread_status !== next;
  const now = nowIso();
  db.prepare(
    `UPDATE goals
     SET thread_status = ?, last_activity_at = ?, updated_at = ?, version = version + ?
     WHERE id = ?`
  ).run(next, now, now, changed ? 1 : 0, goalId);

  const version = Number(
    db.prepare('SELECT version FROM goals WHERE id = ?').get<{ version: number }>(goalId)?.version ?? 0
  );
  if (changed) {
    appendStateEvent(db, 'goal_state_events', {
      aggregateId: goalId,
      eventType: 'goal.updated',
      actorType: SYSTEM.type,
      actorId: SYSTEM.id,
      payload: { threadStatus: next, version },
    });
  }
  return next;
}
