import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { SqlDatabase } from '../db/driver';
import { DomainError } from '../errors';
import { getOutbox } from '../events/outbox';
import { nowIso } from '../ids';
import type { SettingsService } from './settingsService';

export type BudgetLevel = 'unset' | 'ok' | 'warning' | 'paused';

export interface BudgetStatus {
  level: BudgetLevel;
  dailyBudgetRmb: number | null;
  usedRmb: number;
  ratio: number | null;
  localDate: string;
  /** 价格表未配置等原因导致没有金额的用量条数（不计入 usedRmb） */
  unpricedRecords: number;
}

/** 本机时区的日期 YYYY-MM-DD（OQ-04：每日重置按本机时区） */
export function localDateOf(d: Date = new Date(), timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function budgetLevel(used: number, budget: number | null): { level: BudgetLevel; ratio: number | null } {
  if (budget === null || !Number.isFinite(budget) || budget <= 0) return { level: 'unset', ratio: null };
  const ratio = used / budget;
  if (ratio >= 1) return { level: 'paused', ratio };
  if (ratio >= 0.8) return { level: 'warning', ratio };
  return { level: 'ok', ratio };
}

/** 提醒去重键：`<localDate>:<level>`；跨天或级别变化才会再次推送 */
const NOTIFIED_LEVEL_KEY = 'budget.notifiedLevelKey';

function readNotifiedLevel(db: SqlDatabase): string | null {
  const row = db
    .prepare('SELECT value_json FROM app_state WHERE key = ?')
    .get<{ value_json: string }>(NOTIFIED_LEVEL_KEY);
  return row ? (JSON.parse(row.value_json) as string) : null;
}

function writeNotifiedLevel(db: SqlDatabase, value: string): void {
  db.prepare(
    `INSERT INTO app_state (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  ).run(NOTIFIED_LEVEL_KEY, JSON.stringify(value), nowIso());
}

/** 预算不是实体，没有 *_state_events 表；直接写 sse_log 并交给 Outbox 发布（与聚合事件同一条链路） */
function appendBudgetUpdated(db: SqlDatabase): void {
  const next =
    Number(
      db
        .prepare("SELECT COALESCE(MAX(sequence), 0) AS s FROM sse_log WHERE aggregate_type = 'budget'")
        .get<{ s: number }>()?.s ?? 0
    ) + 1;
  db.prepare(
    `INSERT INTO sse_log (aggregate_type, aggregate_id, goal_id, event_type, sequence, actor_type, created_at, published)
     VALUES ('budget', 'budget:global', NULL, 'budget.updated', ?, 'SYSTEM', ?, 0)`
  ).run(next, nowIso());
}

/**
 * 预算服务（全局，预留 project_id）：80% 预警 / 100% 硬停；累计用量由 usage_records 派生。
 * 拦截点（DOMAIN_MODEL 7.2）：发送消息、创建目标、创建任务、运行指令（含启动运行）。
 * 100% 后只能通过修改预算解除。
 */
export function createBudgetService(db: SqlDatabase, settings: SettingsService, opts: { timeZone?: string; now?: () => Date } = {}) {
  const now = opts.now ?? (() => new Date());
  return {
    status(): BudgetStatus {
      const localDate = localDateOf(now(), opts.timeZone);
      const row = db
        .prepare(
          'SELECT COALESCE(SUM(cost_rmb), 0) AS used, SUM(CASE WHEN cost_rmb IS NULL THEN 1 ELSE 0 END) AS unpriced FROM usage_records WHERE local_date = ?'
        )
        .get<{ used: number; unpriced: number | null }>(localDate);
      const usedRmb = Number(row?.used ?? 0);
      const dailyBudgetRmb = settings.get().dailyBudgetRmb;
      const { level, ratio } = budgetLevel(usedRmb, dailyBudgetRmb);
      return { level, dailyBudgetRmb, usedRmb, ratio, localDate, unpricedRecords: Number(row?.unpriced ?? 0) };
    },
    /** 在拦截点调用；paused 时抛 40904 */
    assertNotPaused(action: string) {
      const s = this.status();
      if (s.level === 'paused') {
        throw new DomainError(ApiStatusCode.BUDGET_PAUSED, `今日预算已达上限，已暂停：${action}。请修改预算后重试`, undefined, {
          budget: s,
        });
      }
    },
    /**
     * 每次用量入账后调用：当天首次进入 warning（80%）或 paused（100%）时推一次 `budget.updated`。
     * 去重键为 `<localDate>:<level>`，跨天后自然重新允许提醒；`ok`/`unset` 只更新键、不推送。
     */
    checkAfterUsage(): BudgetStatus {
      const s = this.status();
      const key = `${s.localDate}:${s.level}`;
      if (readNotifiedLevel(db) === key) return s;
      db.transaction(() => {
        writeNotifiedLevel(db, key);
        if (s.level === 'warning' || s.level === 'paused') {
          appendBudgetUpdated(db);
          getOutbox(db)?.scheduleAfterCommit();
        }
      });
      return s;
    },
    setDailyBudget(value: number | null) {
      settings.set('dailyBudgetRmb', value);
      return this.status();
    },
  };
}

export type BudgetService = ReturnType<typeof createBudgetService>;
