import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { openDatabase, isDriverAvailable, type SqliteDriverName } from '../db/driver';
import { runMigrations, loadMigrations, migrationChecksum, MigrationError, type Migration } from '../db/migrate';
import { appendStateEvent, redactPayload } from '../events/stateEvents';
import { makeTempDir } from './helpers';

function mig(version: number, name: string, sql: string): Migration {
  return { version, name, sql, checksum: migrationChecksum(sql) };
}

const drivers: SqliteDriverName[] = (['better-sqlite3', 'node:sqlite'] as SqliteDriverName[]).filter(
  isDriverAvailable
);

test('至少有一个 SQLite 驱动可用', () => {
  assert.ok(drivers.length > 0, '没有可用的 SQLite 驱动');
});

for (const driver of drivers) {
  test(`[${driver}] 迁移可重复执行：第二次全部跳过`, () => {
    const dir = makeTempDir('nexus-mig-');
    try {
      const file = path.join(dir, 'sub', 'nexus.db');
      const db = openDatabase(file, driver);
      const first = runMigrations(db);
      assert.ok(first.applied.length >= 1);
      const second = runMigrations(db);
      assert.deepEqual(second.applied, []);
      assert.deepEqual(second.skipped, first.applied);
      db.close();
      // 重新打开文件后仍然跳过
      const db2 = openDatabase(file, driver);
      assert.deepEqual(runMigrations(db2).applied, []);
      db2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`[${driver}] 迁移失败整体回滚，不留半成品`, () => {
    const db = openDatabase(':memory:', driver);
    const broken = mig(2, 'broken', 'CREATE TABLE half_done (id INTEGER); INSERT INTO no_such_table VALUES (1);');
    assert.throws(() => runMigrations(db, [mig(1, 'ok', 'CREATE TABLE a (id INTEGER);'), broken]), MigrationError);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all<{ name: string }>()
      .map((r) => r.name);
    assert.ok(tables.includes('a'), '前一个成功的迁移应保留');
    assert.ok(!tables.includes('half_done'), '失败迁移创建的表必须回滚');
    const versions = db.prepare('SELECT version FROM schema_migrations').all<{ version: number }>();
    assert.deepEqual(versions.map((v) => Number(v.version)), [1]);
    // 修复后重跑可以继续
    const fixed = mig(2, 'broken', 'CREATE TABLE half_done (id INTEGER);');
    assert.deepEqual(runMigrations(db, [mig(1, 'ok', 'CREATE TABLE a (id INTEGER);'), fixed]).applied, [2]);
    db.close();
  });

  test(`[${driver}] 已执行迁移被改动或出现未知迁移时报错`, () => {
    const db = openDatabase(':memory:', driver);
    runMigrations(db, [mig(1, 'a', 'CREATE TABLE a (id INTEGER);')]);
    assert.throws(() => runMigrations(db, [mig(1, 'a', 'CREATE TABLE a (id TEXT);')]), /内容被修改/);
    assert.throws(() => runMigrations(db, []), /不认识的迁移/);
    db.close();
  });

  test(`[${driver}] 状态事件只追加、序号唯一递增；项目不能物理删除`, () => {
    const db = openDatabase(':memory:', driver);
    runMigrations(db);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
       VALUES ('p1', 'n', '/x', 0, 'b', 'c', 'b', 'c', ?, ?)`
    ).run(now, now);
    const s1 = db.transaction(() =>
      appendStateEvent(db, 'project_state_events', { aggregateId: 'p1', eventType: 'a', actorType: 'USER' })
    );
    const s2 = db.transaction(() =>
      appendStateEvent(db, 'project_state_events', { aggregateId: 'p1', eventType: 'b', actorType: 'SYSTEM' })
    );
    assert.deepEqual([s1, s2], [1, 2]);
    assert.throws(() =>
      db
        .prepare(
          `INSERT INTO project_state_events (aggregate_id, sequence, event_type, actor_type, created_at) VALUES ('p1', 2, 'dup', 'USER', ?)`
        )
        .run(now)
    );
    assert.throws(() => db.prepare("UPDATE project_state_events SET event_type = 'x'").run(), /只能追加/);
    assert.throws(() => db.prepare('DELETE FROM project_state_events').run(), /只能追加/);
    assert.throws(() => db.prepare("DELETE FROM projects WHERE id = 'p1'").run(), /只能归档/);
    assert.throws(() => appendStateEvent(db, 'projects; DROP TABLE x', { aggregateId: 'p1', eventType: 'a', actorType: 'USER' }));
    db.close();
  });
}

test('迁移文件按序号命名且校验和忽略换行差异', () => {
  const list = loadMigrations();
  assert.ok(list.length >= 1);
  assert.deepEqual(list.map((m) => m.version), [...list.map((m) => m.version)].sort((a, b) => a - b));
  assert.equal(migrationChecksum('a\r\nb'), migrationChecksum('a\nb'));
});

test('事件 payload 落库前脱敏', () => {
  assert.deepEqual(redactPayload({ apiKey: 'sk-x', nested: { token: 't', ok: 1 }, list: [{ password: 'p' }] }), {
    apiKey: '[REDACTED]',
    nested: { token: '[REDACTED]', ok: 1 },
    list: [{ password: '[REDACTED]' }],
  });
});
