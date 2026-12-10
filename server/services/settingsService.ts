import type { SqlDatabase } from '../db/driver';
import { nowIso } from '../ids';

export interface BackendSettings {
  /** OQ-08：全局并发上限，与 worktreeMaxParallel 共用 */
  worktreeMaxParallel: number;
  /** OQ-04：金额待定，null = 未设置、不拦截 */
  dailyBudgetRmb: number | null;
  /** OQ-03：按任务类型分级的超时（毫秒），可在设置覆盖 */
  runTimeoutsMs: { chat: number; coding: number; long: number };
  /** OQ-08：排队超时（毫秒）；null = 未设置，不超时 */
  runQueueTimeoutMs: number | null;
  worktreeRetentionDays: number;
}

export const DEFAULT_SETTINGS: BackendSettings = {
  worktreeMaxParallel: 4,
  dailyBudgetRmb: null,
  runTimeoutsMs: { chat: 5 * 60_000, coding: 30 * 60_000, long: 2 * 60 * 60_000 },
  runQueueTimeoutMs: null,
  worktreeRetentionDays: 7,
};

export function createSettingsService(db: SqlDatabase) {
  return {
    get(): BackendSettings {
      const rows = db.prepare('SELECT key, value_json FROM settings').all<{ key: string; value_json: string }>();
      const out: any = structuredClone(DEFAULT_SETTINGS);
      for (const r of rows) if (r.key in out) out[r.key] = JSON.parse(r.value_json);
      return out;
    },
    set<K extends keyof BackendSettings>(key: K, value: BackendSettings[K]) {
      db.prepare(
        'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at'
      ).run(key, JSON.stringify(value), nowIso());
    },
  };
}

export type SettingsService = ReturnType<typeof createSettingsService>;
