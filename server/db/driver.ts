import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import type { SqliteDriverPreference } from '../config';

const require = createRequire(import.meta.url);

export type SqliteDriverName = 'better-sqlite3' | 'node:sqlite';

export interface SqlRunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface SqlStatement {
  run(...params: unknown[]): SqlRunResult;
  get<T = Record<string, unknown>>(...params: unknown[]): T | undefined;
  all<T = Record<string, unknown>>(...params: unknown[]): T[];
}

/** 两种驱动的最小公共接口：只用位置参数，事务统一由 BEGIN IMMEDIATE / COMMIT 管理 */
export interface SqlDatabase {
  readonly driver: SqliteDriverName;
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
  transaction<T>(fn: () => T): T;
  /** 在当前事务提交后执行（不在事务中则立即执行）；回滚时丢弃 */
  afterCommit(fn: () => void): void;
  close(): void;
}

export class SqliteDriverUnavailableError extends Error {}

function normalizeParam(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function wrapStatement(raw: any): SqlStatement {
  return {
    run: (...params) => {
      const r = raw.run(...params.map(normalizeParam));
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
    },
    get: (...params) => raw.get(...params.map(normalizeParam)) ?? undefined,
    all: (...params) => raw.all(...params.map(normalizeParam)),
  };
}

function loadRawDatabase(file: string, driver: SqliteDriverName): any {
  if (driver === 'better-sqlite3') {
    const BetterSqlite3 = require('better-sqlite3');
    return new BetterSqlite3(file);
  }
  const { DatabaseSync } = require('node:sqlite');
  return new DatabaseSync(file);
}

export function isDriverAvailable(driver: SqliteDriverName): boolean {
  try {
    if (driver === 'better-sqlite3') {
      const BetterSqlite3 = require('better-sqlite3');
      new BetterSqlite3(':memory:').close();
    } else {
      const { DatabaseSync } = require('node:sqlite');
      new DatabaseSync(':memory:').close();
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 打开 SQLite。auto：优先 better-sqlite3（可选依赖），装不上时退回 Node 内置 node:sqlite。
 * file 为 ':memory:' 时不创建目录。
 */
export function openDatabase(file: string, preference: SqliteDriverPreference = 'auto'): SqlDatabase {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const candidates: SqliteDriverName[] =
    preference === 'auto' ? ['better-sqlite3', 'node:sqlite'] : [preference];

  let raw: any;
  let driver: SqliteDriverName | undefined;
  const failures: string[] = [];
  for (const c of candidates) {
    try {
      raw = loadRawDatabase(file, c);
      driver = c;
      break;
    } catch (err) {
      failures.push(`${c}: ${(err as Error).message}`);
    }
  }
  if (!raw || !driver) {
    throw new SqliteDriverUnavailableError(`没有可用的 SQLite 驱动（${failures.join('；')}）`);
  }

  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec('PRAGMA busy_timeout = 5000;');
  if (file !== ':memory:') {
    raw.exec('PRAGMA journal_mode = WAL;');
  }

  let depth = 0;
  let pending: (() => void)[] = [];
  const flush = () => {
    const list = pending;
    pending = [];
    for (const f of list) {
      try {
        f();
      } catch (err) {
        console.error('[NexusAgent afterCommit]', (err as Error).message);
      }
    }
  };
  const db: SqlDatabase = {
    driver,
    exec: (sql) => raw.exec(sql),
    prepare: (sql) => wrapStatement(raw.prepare(sql)),
    transaction<T>(fn: () => T): T {
      if (depth > 0) return fn();
      raw.exec('BEGIN IMMEDIATE');
      depth++;
      try {
        const result = fn();
        raw.exec('COMMIT');
        depth--;
        flush();
        depth++;
        return result;
      } catch (err) {
        pending = [];
        try {
          raw.exec('ROLLBACK');
        } catch {
          /* 事务可能已被 SQLite 自动回滚 */
        }
        throw err;
      } finally {
        depth--;
      }
    },
    afterCommit(fn) {
      if (depth > 0) pending.push(fn);
      else fn();
    },
    close: () => raw.close(),
  };
  return db;
}
