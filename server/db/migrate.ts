import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { SqlDatabase } from './driver';

export interface Migration {
  version: number;
  name: string;
  sql: string;
  checksum: string;
}

export class MigrationError extends Error {}

export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('./migrations/', import.meta.url));

const FILE_PATTERN = /^(\d{3,})_([a-z0-9_]+)\.sql$/;

/** 统一换行后再算校验和，避免 Windows 上 Git autocrlf 导致误报"迁移被修改" */
export function migrationChecksum(sql: string): string {
  return crypto.createHash('sha256').update(sql.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

export function loadMigrations(dir: string = DEFAULT_MIGRATIONS_DIR): Migration[] {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const seen = new Set<number>();
  return files.map((file) => {
    const m = FILE_PATTERN.exec(file);
    if (!m) throw new MigrationError(`迁移文件名不合法（应为 001_name.sql）：${file}`);
    const version = Number(m[1]);
    if (seen.has(version)) throw new MigrationError(`迁移序号重复：${version}`);
    seen.add(version);
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    return { version, name: m[2], sql, checksum: migrationChecksum(sql) };
  });
}

/**
 * 按序号执行迁移。每个迁移单独一个事务：失败整体回滚，不留半成品；已执行的跳过（可重复执行）。
 * 已执行迁移的内容被改动、或数据库里有当前代码不认识的迁移时直接报错。
 */
export function runMigrations(
  db: SqlDatabase,
  migrations: Migration[] = loadMigrations()
): { applied: number[]; skipped: number[] } {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);

  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  const known = new Set(sorted.map((m) => m.version));
  const appliedRows = db
    .prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version')
    .all<{ version: number; name: string; checksum: string }>();

  for (const row of appliedRows) {
    if (!known.has(Number(row.version))) {
      throw new MigrationError(`数据库包含当前程序不认识的迁移 ${row.version}_${row.name}，请升级应用`);
    }
  }
  const appliedMap = new Map(appliedRows.map((r) => [Number(r.version), r]));

  const applied: number[] = [];
  const skipped: number[] = [];
  for (const m of sorted) {
    const existing = appliedMap.get(m.version);
    if (existing) {
      if (existing.checksum !== m.checksum) {
        throw new MigrationError(`迁移 ${m.version}_${m.name} 已执行但内容被修改；请新增迁移而不是改旧文件`);
      }
      skipped.push(m.version);
      continue;
    }
    const needsFkOff = /^\s*--\s*nexus:foreign_keys=off\b/im.test(m.sql);
    const prevFk = needsFkOff
      ? Number(db.prepare('PRAGMA foreign_keys').get<{ foreign_keys: number }>()?.foreign_keys ?? 1)
      : 0;
    if (needsFkOff && prevFk === 1) {
      db.exec('PRAGMA foreign_keys = OFF');
    }
    try {
      db.transaction(() => {
        db.exec(m.sql);
        if (needsFkOff) {
          const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
          if (fkViolations.length > 0) {
            throw new Error(`外键完整性校验失败：${JSON.stringify(fkViolations)}`);
          }
        }
        db.prepare('INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)').run(
          m.version,
          m.name,
          m.checksum,
          new Date().toISOString()
        );
      });
    } catch (err) {
      throw new MigrationError(`迁移 ${m.version}_${m.name} 执行失败，已回滚：${(err as Error).message}`);
    } finally {
      if (needsFkOff && prevFk === 1) {
        db.exec('PRAGMA foreign_keys = ON');
      }
    }
    applied.push(m.version);
  }
  return { applied, skipped };
}
