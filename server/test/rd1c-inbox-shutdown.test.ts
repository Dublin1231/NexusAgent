import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { loadServerConfig } from '../config';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { createApp, type CreatedApp } from '../app';

interface Rig {
  dataDir: string;
  db: SqlDatabase;
  created: CreatedApp;
  server: Server;
}

async function startRealRig(): Promise<Rig> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-rd1c-'));
  const config = loadServerConfig({
    NEXUS_LOCAL_TOKEN: 'rd1c-test-token',
    NEXUS_DATA_DIR: dataDir,
    NEXUS_DATA_MODE: 'real',
    NEXUS_FS_MODE: 'real',
    NEXUS_ADAPTER: 'fake',
    ...(process.env.NEXUS_SQLITE_DRIVER ? { NEXUS_SQLITE_DRIVER: process.env.NEXUS_SQLITE_DRIVER } : {}),
  });
  const db = openDatabase(config.dbFile, config.sqliteDriver);
  runMigrations(db);
  const created = createApp({ config, db, worktreesRoot: path.join(dataDir, 'worktrees') });
  const server = await new Promise<Server>((resolve) => {
    const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { dataDir, db, created, server };
}

/** 触发 inbox 通知链的合法状态事件（task.created / task.status_changed 等）。 */
function publishTaskChanged(created: CreatedApp): void {
  created.hub.publish({
    revision: 0,
    aggregateType: 'task',
    aggregateId: 'task-rd1c',
    goalId: null,
    eventType: 'task.status_changed',
    sequence: 1,
    actorType: 'SYSTEM',
    createdAt: new Date().toISOString(),
  });
}

function countInboxUpdated(db: SqlDatabase): number {
  return db.prepare("SELECT COUNT(*) AS n FROM sse_log WHERE event_type = 'inbox.updated'").get<{ n: number }>()!.n;
}

async function closeServer(rig: Rig): Promise<void> {
  rig.created.stopPruneSchedule();
  rig.server.closeAllConnections?.();
  await new Promise<void>((resolve) => rig.server.close(() => resolve()));
}

test('关闭前的 inbox 更新照常发布', async () => {
  const rig = await startRealRig();
  const errors: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(' '));
  };
  try {
    publishTaskChanged(rig.created);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(countInboxUpdated(rig.db), 1);
    assert.deepEqual(errors, []);
  } finally {
    console.error = originalError;
    await closeServer(rig);
    rig.db.close();
    fs.rmSync(rig.dataDir, { recursive: true, force: true });
  }
});

test('有待发更新时只关库：关闭后不再尝试发布，也没有错误输出', async () => {
  const rig = await startRealRig();
  const errors: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(' '));
  };

  let closed = false;
  let prepareAfterClose = 0;
  const prepare = rig.db.prepare.bind(rig.db);
  rig.db.prepare = (sql: string) => {
    if (closed) prepareAfterClose += 1;
    return prepare(sql);
  };
  const closeDb = rig.db.close.bind(rig.db);
  rig.db.close = () => {
    closed = true;
    closeDb();
  };

  try {
    publishTaskChanged(rig.created);
    // 模拟只调用 db.close() 的关闭方（e2e/approvals.spec.ts 的关闭方式）
    rig.db.close();
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(prepareAfterClose, 0);
    assert.deepEqual(errors, []);
  } finally {
    console.error = originalError;
    await closeServer(rig);
    fs.rmSync(rig.dataDir, { recursive: true, force: true });
  }
});
