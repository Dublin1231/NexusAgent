import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_TASKS } from '../../src/data/initialData';
import { seedDemoDatabase } from '../db/demoSeed';
import { isDriverAvailable, openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { createDemoStore } from '../services/demoStore';
import { startTestServer } from './helpers';

const DRIVER = isDriverAvailable('better-sqlite3') ? 'better-sqlite3' : 'node:sqlite';

function seedMemoryDb(): SqlDatabase {
  const db = openDatabase(':memory:', DRIVER);
  runMigrations(db);
  seedDemoDatabase(db, createDemoStore());
  return db;
}

test('rg1f2s demo 种子：每个已阻塞任务都有 block_kind，非阻塞任务保持 NULL', () => {
  const db = seedMemoryDb();
  try {
    const blockedSeeds = INITIAL_TASKS.filter((task) => task.status === '已阻塞');
    assert.ok(blockedSeeds.length > 0);

    const rows = db
      .prepare('SELECT id, status, block_kind, block_detail FROM tasks ORDER BY id')
      .all<{ id: string; status: string; block_kind: string | null; block_detail: string | null }>();

    for (const seed of blockedSeeds) {
      const row = rows.find((item) => item.id === seed.id);
      assert.ok(row, `${seed.id} 应写入 tasks`);
      assert.equal(row.block_kind, 'dependency');
      assert.equal(row.block_detail, seed.notes || seed.description);
    }
    for (const row of rows.filter((item) => item.status !== '已阻塞')) {
      assert.equal(row.block_kind, null, `${row.id} 不应有 block_kind`);
      assert.equal(row.block_detail, null, `${row.id} 不应有 block_detail`);
    }
  } finally {
    db.close();
  }
});

test('rg1f2s demo inbox：阻塞任务 canUnblock 与 block_kind 一致且可一键解除', async () => {
  const srv = await startTestServer({});
  try {
    const boot = await srv.api('/api/v1/bootstrap');
    assert.equal(boot.status, 200, JSON.stringify(boot.body));
    const blockedTasks = boot.body.data.tasks.filter((task: { status: string }) => task.status === '已阻塞');
    assert.ok(blockedTasks.length > 0);

    const inbox = await srv.api('/api/v1/inbox');
    assert.equal(inbox.status, 200, JSON.stringify(inbox.body));

    for (const task of blockedTasks) {
      const item = inbox.body.data.items.find(
        (entry: { kind: string; id: string }) => entry.kind === 'blocked_task' && entry.id === task.id
      );
      assert.ok(item, `${task.id} 应出现在 inbox`);
      assert.equal(item.blockKind, 'dependency');
      assert.equal(item.canUnblock, item.blockKind === 'dependency');
      assert.ok(item.actions.includes('unblock'));
    }

    const first = blockedTasks[0];
    const unblocked = await srv.api(`/api/v1/tasks/${first.id}/unblock`, { method: 'POST' });
    assert.equal(unblocked.status, 200, JSON.stringify(unblocked.body));
    assert.equal(unblocked.body.data.unblocked, true);
    assert.equal(unblocked.body.data.task.status, '进行中');
  } finally {
    await srv.close();
  }
});
