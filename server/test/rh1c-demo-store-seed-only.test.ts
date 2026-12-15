import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_TASKS } from '../../src/data/initialData';
import { seedDemoDatabase } from '../db/demoSeed';
import { isDriverAvailable, openDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import * as demoStoreModule from '../services/demoStore';
import type { DemoStore } from '../services/demoStore';

const SEED_KEYS = [
  'projects',
  'conversations',
  'tasks',
  'evidenceFiles',
  'runs',
  'approvals',
  'notifications',
] as const;

type SameKeys<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type AssertTrue<T extends true> = T;
type _DemoStoreHasNoExtraMembers = AssertTrue<SameKeys<keyof DemoStore, (typeof SEED_KEYS)[number]>>;

const DRIVER = isDriverAvailable('better-sqlite3') ? 'better-sqlite3' : 'node:sqlite';

test('demoStore 只导出纯构造函数，不导出模块级状态或写方法', () => {
  assert.deepEqual(Object.keys(demoStoreModule), ['createDemoStore']);
  assert.equal(typeof demoStoreModule.createDemoStore, 'function');

  const first = demoStoreModule.createDemoStore();
  const second = demoStoreModule.createDemoStore();
  assert.notEqual(first, second, 'createDemoStore 每次必须返回新对象');
  assert.deepEqual(Object.keys(first).sort(), [...SEED_KEYS].sort());
  assert.deepEqual(first, second, '每次构造的种子内容必须一致');

  for (const key of SEED_KEYS) {
    assert.notEqual(first[key], second[key], `${key} 必须是每次新建的数组，不能是模块级共享状态`);
    assert.equal(
      Object.values(first[key]).some((value) => typeof value === 'function'),
      false,
      `${key} 中不应出现写方法`
    );
  }
});

test('demo 种子仍只写终态运行，task-3b 的 block_kind 仍为 dependency', () => {
  const db = openDatabase(':memory:', DRIVER);
  runMigrations(db);
  try {
    seedDemoDatabase(db, demoStoreModule.createDemoStore());

    const runs = db.prepare('SELECT id FROM runs ORDER BY id').all<{ id: string }>();
    assert.deepEqual(runs, [{ id: 'run-3' }]);

    const task3b = INITIAL_TASKS.find((task) => task.id === 'task-3b');
    assert.ok(task3b);
    const row = db
      .prepare('SELECT status, block_kind, block_detail FROM tasks WHERE id = ?')
      .get<{ status: string; block_kind: string | null; block_detail: string | null }>('task-3b');
    assert.ok(row);
    assert.equal(row.status, task3b.status);
    assert.equal(row.block_kind, 'dependency');
    assert.equal(row.block_detail, task3b.notes || task3b.description);
  } finally {
    db.close();
  }
});
