import type { SqlDatabase } from '../db/driver';
import { nowIso } from '../ids';

export interface AppStateEntry {
  key: string;
  value: unknown;
  updatedAt: string;
}

export function createAppStateService(db: SqlDatabase) {
  return {
    get(key: string): AppStateEntry | null {
      const row = db
        .prepare('SELECT key, value_json, updated_at FROM app_state WHERE key = ?')
        .get<{ key: string; value_json: string; updated_at: string }>(key);
      if (!row) return null;
      return {
        key: row.key,
        value: JSON.parse(row.value_json),
        updatedAt: row.updated_at,
      };
    },

    set(key: string, value: unknown): AppStateEntry {
      const updatedAt = nowIso();
      db.prepare(
        `INSERT INTO app_state (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      ).run(key, JSON.stringify(value), updatedAt);
      return { key, value, updatedAt };
    },
  };
}

export type AppStateService = ReturnType<typeof createAppStateService>;
