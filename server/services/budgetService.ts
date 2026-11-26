import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { SqlDatabase } from '../db/driver';
import { DomainError } from '../errors';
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
    setDailyBudget(value: number | null) {
      settings.set('dailyBudgetRmb', value);
      return this.status();
    },
    recordUsage(input: {
      id: string;
      runId?: string | null;
      projectId?: string | null;
      providerId?: string | null;
      model?: string | null;
      inputTokens?: number | null;
      outputTokens?: number | null;
      totalTokens?: number | null;
      costRmb?: number | null;
      source: 'gateway' | 'estimate';
    }) {
      const at = now();
      db.prepare(
        `INSERT INTO usage_records (id, run_id, project_id, provider_id, model, input_tokens, output_tokens, total_tokens, cost_rmb, source, local_date, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        input.id,
        input.runId ?? null,
        input.projectId ?? null,
        input.providerId ?? null,
        input.model ?? null,
        input.inputTokens ?? null,
        input.outputTokens ?? null,
        input.totalTokens ?? null,
        input.costRmb ?? null,
        input.source,
        localDateOf(at, opts.timeZone),
        at.toISOString()
      );
    },
  };
}

export type BudgetService = ReturnType<typeof createBudgetService>;
