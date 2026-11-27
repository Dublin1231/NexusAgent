import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { openDatabase, isDriverAvailable, type SqliteDriverName } from '../db/driver';
import { runMigrations, loadMigrations, migrationChecksum, MigrationError, type Migration } from '../db/migrate';
import { appendStateEvent, redactPayload } from '../events/stateEvents';
import { makeTempDir, removeTempDirWithRetry } from './helpers';

function mig(version: number, name: string, sql: string): Migration {
  return { version, name, sql, checksum: migrationChecksum(sql) };
}

const drivers: SqliteDriverName[] = (['better-sqlite3', 'node:sqlite'] as SqliteDriverName[]).filter(
  isDriverAvailable
);
/** 当前仓库里的全部迁移序号；009 之后新增迁移时无需再改断言里的硬编码列表 */
const ALL_VERSIONS = loadMigrations().map((m) => m.version);

test('至少有一个 SQLite 驱动可用', () => {
  assert.ok(drivers.length > 0, '没有可用的 SQLite 驱动');
});

for (const driver of drivers) {
  test(`[${driver}] 迁移可重复执行：第二次全部跳过`, async () => {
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
      await removeTempDirWithRetry(dir, 'migrate.test');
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

  test(`[${driver}] 空库从 001 迁到最新：新表、新列、索引、触发器与幂等性`, () => {
    const db = openDatabase(':memory:', driver);
    const first = runMigrations(db);
    assert.deepEqual(first.applied, ALL_VERSIONS);
    assert.deepEqual(first.skipped, []);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all<{ name: string }>()
      .map((r) => r.name);
    for (const t of ['worktrees', 'worktree_state_events', 'changes', 'merges', 'notifications', 'pricing', 'run_steps', 'app_state']) {
      assert.ok(tables.includes(t), `缺少新表 ${t}`);
    }

    const colNames = (table: string) =>
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all<{ name: string }>()
        .map((c) => c.name);

    for (const col of ['kind', 'ref_type', 'ref_id', 'payload_json']) {
      assert.ok(colNames('goal_messages').includes(col), `goal_messages 缺少 ${col}`);
    }
    for (const col of ['pinned', 'archived_at', 'last_activity_at', 'approval_mode']) {
      assert.ok(colNames('goals').includes(col), `goals 缺少 ${col}`);
    }
    for (const col of [
      'approval_mode',
      'session_ref',
      'timeout_class',
      'last_output_at',
      'paused_ms',
      'worktree_id',
      'input_tokens',
      'output_tokens',
      'cost_rmb',
      'usage_source',
    ]) {
      assert.ok(colNames('runs').includes(col), `runs 缺少 ${col}`);
    }
    for (const col of ['run_id', 'pending_call_id', 'action_kind', 'command_text', 'impacts_json']) {
      assert.ok(colNames('approvals').includes(col), `approvals 缺少 ${col}`);
    }
    for (const col of ['block_kind', 'block_detail']) {
      assert.ok(colNames('tasks').includes(col), `tasks 缺少 ${col}`);
    }
    for (const col of [
      'run_id',
      'goal_id',
      'executor_id',
      'provider_id',
      'vendor_id',
      'model',
      'input_tokens',
      'cached_input_tokens',
      'output_tokens',
      'source',
      'price_known',
      'local_date',
    ]) {
      assert.ok(colNames('usage_records').includes(col), `usage_records 缺少 ${col}`);
    }
    for (const col of ['is_git', 'archived_at', 'branch', 'commit_ref', 'last_opened_at', 'dirty']) {
      assert.ok(colNames('projects').includes(col), `projects 缺少 ${col}`);
    }
    for (const col of ['archived_at', 'file_path']) {
      assert.ok(colNames('evidence').includes(col), `evidence 缺少 ${col}`);
    }

    // 断言已统一复用旧列，6 个同义列均不存在
    assert.ok(!colNames('goals').includes('archived'), 'goals 不应存在同义列 archived');
    assert.ok(!colNames('projects').includes('archived'), 'projects 不应存在同义列 archived');
    assert.ok(!colNames('projects').includes('head_branch'), 'projects 不应存在同义列 head_branch');
    assert.ok(!colNames('projects').includes('head_commit'), 'projects 不应存在同义列 head_commit');
    assert.ok(!colNames('approvals').includes('impact_json'), 'approvals 不应存在同义列 impact_json');
    assert.ok(!colNames('usage_records').includes('local_day'), 'usage_records 不应存在同义列 local_day');

    // usage_records.source 约束：允许 gateway / estimate / agent_event，拒绝非法值与 NULL
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO usage_records (id, provider_id, vendor_id, model, input_tokens, output_tokens, total_tokens, cost_rmb, source, local_date, recorded_at)
       VALUES ('u-ev', 'claude-code', NULL, 'claude-sonnet-4', 10, 5, 15, 0, 'agent_event', '2026-11-26', ?)`
    ).run(now);
    assert.equal(db.prepare("SELECT source FROM usage_records WHERE id = 'u-ev'").get<any>()?.source, 'agent_event');
    assert.throws(() =>
      db
        .prepare(
          `INSERT INTO usage_records (id, source, local_date, recorded_at) VALUES ('u-bad', 'foo', '2026-11-26', ?)`
        )
        .run(now)
    );
    assert.throws(() =>
      db
        .prepare(
          `INSERT INTO usage_records (id, source, local_date, recorded_at) VALUES ('u-null', NULL, '2026-11-26', ?)`
        )
        .run(now)
    );

    // 重复执行幂等
    const second = runMigrations(db);
    assert.deepEqual(second.applied, []);
    assert.deepEqual(second.skipped, ALL_VERSIONS);
    db.close();
  });

  test(`[${driver}] 004 已有库带样本数据升级到最新：数据不丢、usage_records/evidence 旧行与索引/触发器完整`, async () => {
    const dir = makeTempDir('nexus-mig-upgrade-');
    try {
      const file = path.join(dir, 'upgrade.db');
      const db = openDatabase(file, driver);
      const allMigrations = loadMigrations();
      const upTo4 = allMigrations.filter((m) => m.version <= 4);
      assert.deepEqual(runMigrations(db, upTo4).applied, [1, 2, 3, 4]);

      const now = '2026-11-26T10:00:00.000Z';
      const hash = 'a'.repeat(64);
      db.prepare(
        `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
         VALUES ('p1', 'demo', '/repo', 1, 'main', 'abc123', 'cand', 'def456', ?, ?)`
      ).run(now, now);
      db.prepare(
        `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, pinned, created_at, updated_at)
         VALUES ('g1', 'p1', '目标1', '做点事', 'single', 'claude', 'sonnet', 'single', 'claude', 'idle', 'single', 1, ?, ?)`
      ).run(now, now);
      db.prepare(
        `INSERT INTO goal_messages (id, goal_id, seq, sender_type, message_json, created_at)
         VALUES ('gm1', 'g1', 1, 'user', '{"text":"hi"}', ?)`
      ).run(now);
      db.prepare(
        `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
         VALUES ('t1', 'g1', 'p1', '1.', '任务1', '进行中', 'nexus/t1', ?, ?)`
      ).run(now, now);
      db.prepare(
        `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, queued_at, created_at, updated_at)
         VALUES ('r1', 't1', 'g1', 'fake', '已完成', 'abc123', ?, ?, ?)`
      ).run(now, now, now);
      db.prepare(
        `INSERT INTO approvals (id, goal_id, task_id, title, type, requester_actor_type, requester_id, requester_name, status, action_summary, commit_hash, created_at, updated_at)
         VALUES ('ap1', 'g1', 't1', '审批1', '敏感发布', 'AGENT', 'claude', 'Claude', '待审批', 'publish', 'abc123', ?, ?)`
      ).run(now, now);
      db.prepare(
        `INSERT INTO usage_records (id, run_id, project_id, provider_id, model, input_tokens, output_tokens, total_tokens, cost_rmb, source, local_date, recorded_at)
         VALUES ('u1', 'r1', 'p1', 'custom-api', 'sonnet', 100, 50, 150, 0.12, 'gateway', '2026-11-26', ?)`
      ).run(now);
      db.prepare(
        `INSERT INTO usage_records (id, run_id, project_id, provider_id, model, input_tokens, output_tokens, total_tokens, cost_rmb, source, local_date, recorded_at)
         VALUES ('u2', NULL, 'p1', 'codex', 'gpt-5.3-codex', 200, 80, 280, NULL, 'estimate', '2026-11-25', ?)`
      ).run(now);

      const oldTypes = ['设计稿', '代码Diff', '测试日志', '运行报告', '截屏存证', '客户回复'] as const;
      oldTypes.forEach((t, idx) => {
        db.prepare(
          `INSERT INTO evidence (id, task_id, goal_id, run_id, name, type, status, branch, commit_ref, sha256, size_bytes, content,
             submitter_actor_type, submitter_id, submitter_name, display_json, chain_json, version, created_at, updated_at)
           VALUES (?, 't1', 'g1', ?, ?, ?, '已核验', 'nexus/t1', 'abc123', ?, 12, 'sample-body', 'AGENT', 'claude', 'Claude', '{"k":1}', '[{"id":"c1"}]', 1, ?, ?)`
        ).run(`ev-${idx + 1}`, idx === 0 ? null : 'r1', `file-${idx + 1}`, t, hash, now, now);
      });
      // 带子表外键引用的历史记录，验证 009 重建 evidence 表时不会误删或破坏外键
      db.prepare(
        `INSERT INTO evidence_verifications (evidence_id, from_status, to_status, verified_by, verified_at, note, sha256_at_verify, integrity_checked)
         VALUES ('ev-1', '存证中', '已核验', 'u1', ?, 'ok', ?, 1)`
      ).run(now, hash);
      db.prepare(
        `INSERT INTO evidence_state_events (aggregate_id, sequence, event_type, actor_type, actor_id, created_at)
         VALUES ('ev-1', 1, 'evidence.created', 'AGENT', 'claude', ?)`
      ).run(now);
      db.close();

      // 重新打开并升级到 009
      const dbUpgraded = openDatabase(file, driver);
      const upgraded = runMigrations(dbUpgraded);
      assert.deepEqual(upgraded.skipped, [1, 2, 3, 4]);
      assert.deepEqual(upgraded.applied, ALL_VERSIONS.filter((v) => v > 4));

      // 外键开关恢复开启且全库外键无损坏
      assert.equal(Number(dbUpgraded.prepare('PRAGMA foreign_keys').get<{ foreign_keys: number }>()?.foreign_keys), 1);
      assert.deepEqual(dbUpgraded.prepare('PRAGMA foreign_key_check').all(), []);

      // 断言已有表样本数据完整且新列默认值正确
      const goal = dbUpgraded.prepare('SELECT id, pinned, archived_at, approval_mode FROM goals WHERE id = ?').get<any>('g1');
      assert.equal(Number(goal.pinned), 1);
      assert.equal(goal.archived_at, null);
      assert.equal(goal.approval_mode, 'on_request');

      const gm = dbUpgraded.prepare('SELECT kind, payload_json FROM goal_messages WHERE id = ?').get<any>('gm1');
      assert.equal(gm.kind, 'text');
      assert.equal(gm.payload_json, '{}');

      // 断言 007 重建 usage_records 后原有行一条不少、各列值不变、索引齐全，且支持 agent_event / 拒绝非法值
      const usageRows = dbUpgraded
        .prepare(
          `SELECT id, run_id, goal_id, project_id, executor_id, provider_id, vendor_id, model,
                  input_tokens, cached_input_tokens, output_tokens, total_tokens, cost_rmb,
                  source, price_known, local_date, recorded_at
           FROM usage_records ORDER BY id`
        )
        .all<any>();
      assert.equal(usageRows.length, 2);
      assert.deepEqual(
        {
          id: usageRows[0].id,
          run_id: usageRows[0].run_id,
          goal_id: usageRows[0].goal_id,
          project_id: usageRows[0].project_id,
          executor_id: usageRows[0].executor_id,
          provider_id: usageRows[0].provider_id,
          vendor_id: usageRows[0].vendor_id,
          model: usageRows[0].model,
          input_tokens: Number(usageRows[0].input_tokens),
          cached_input_tokens: usageRows[0].cached_input_tokens,
          output_tokens: Number(usageRows[0].output_tokens),
          total_tokens: Number(usageRows[0].total_tokens),
          cost_rmb: Number(usageRows[0].cost_rmb),
          source: usageRows[0].source,
          price_known: Number(usageRows[0].price_known),
          local_date: usageRows[0].local_date,
          recorded_at: usageRows[0].recorded_at,
        },
        {
          id: 'u1',
          run_id: 'r1',
          goal_id: null,
          project_id: 'p1',
          executor_id: null,
          provider_id: 'custom-api',
          vendor_id: null,
          model: 'sonnet',
          input_tokens: 100,
          cached_input_tokens: null,
          output_tokens: 50,
          total_tokens: 150,
          cost_rmb: 0.12,
          source: 'gateway',
          price_known: 1,
          local_date: '2026-11-26',
          recorded_at: now,
        }
      );
      assert.deepEqual(
        {
          id: usageRows[1].id,
          run_id: usageRows[1].run_id,
          goal_id: usageRows[1].goal_id,
          project_id: usageRows[1].project_id,
          executor_id: usageRows[1].executor_id,
          provider_id: usageRows[1].provider_id,
          vendor_id: usageRows[1].vendor_id,
          model: usageRows[1].model,
          input_tokens: Number(usageRows[1].input_tokens),
          cached_input_tokens: usageRows[1].cached_input_tokens,
          output_tokens: Number(usageRows[1].output_tokens),
          total_tokens: Number(usageRows[1].total_tokens),
          cost_rmb: usageRows[1].cost_rmb,
          source: usageRows[1].source,
          price_known: Number(usageRows[1].price_known),
          local_date: usageRows[1].local_date,
          recorded_at: usageRows[1].recorded_at,
        },
        {
          id: 'u2',
          run_id: null,
          goal_id: null,
          project_id: 'p1',
          executor_id: null,
          provider_id: 'codex',
          vendor_id: null,
          model: 'gpt-5.3-codex',
          input_tokens: 200,
          cached_input_tokens: null,
          output_tokens: 80,
          total_tokens: 280,
          cost_rmb: null,
          source: 'estimate',
          price_known: 1,
          local_date: '2026-11-25',
          recorded_at: now,
        }
      );

      const usageIndexes = dbUpgraded
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'usage_records' AND sql IS NOT NULL ORDER BY name")
        .all<{ name: string }>()
        .map((r) => r.name);
      assert.deepEqual(usageIndexes, ['ix_usage_local_date', 'ix_usage_run']);

      dbUpgraded
        .prepare(
          `INSERT INTO usage_records (id, run_id, project_id, provider_id, vendor_id, model, input_tokens, output_tokens, total_tokens, cost_rmb, source, local_date, recorded_at)
           VALUES ('u3', 'r1', 'p1', 'codex', NULL, 'gpt-5.3-codex', 30, 10, 40, 0, 'agent_event', '2026-11-26', ?)`
        )
        .run(now);
      assert.equal(dbUpgraded.prepare("SELECT source FROM usage_records WHERE id = 'u3'").get<any>()?.source, 'agent_event');
      assert.throws(() =>
        dbUpgraded
          .prepare(`INSERT INTO usage_records (id, source, local_date, recorded_at) VALUES ('u-bad', 'foo', '2026-11-26', ?)`)
          .run(now)
      );

      // 断言 evidence 全部旧行保留且 type 原样正确
      const evRows = dbUpgraded
        .prepare('SELECT id, run_id, name, type, status, content, archived_at, file_path FROM evidence ORDER BY id')
        .all<any>();
      assert.equal(evRows.length, oldTypes.length);
      oldTypes.forEach((t, idx) => {
        assert.equal(evRows[idx].id, `ev-${idx + 1}`);
        assert.equal(evRows[idx].type, t);
        assert.equal(evRows[idx].content, 'sample-body');
        assert.equal(evRows[idx].archived_at, null);
        assert.equal(evRows[idx].file_path, null);
      });
      assert.equal(dbUpgraded.prepare('SELECT COUNT(*) AS n FROM evidence_verifications').get<any>()!.n, 1);
      assert.equal(dbUpgraded.prepare('SELECT COUNT(*) AS n FROM evidence_state_events').get<any>()!.n, 1);

      // 断言索引与触发器已保留
      const evIndexes = dbUpgraded
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'evidence' AND sql IS NOT NULL ORDER BY name")
        .all<{ name: string }>()
        .map((r) => r.name);
      assert.deepEqual(evIndexes, ['ix_evidence_task', 'ux_evidence_run_name_type']);

      assert.throws(() => dbUpgraded.prepare("DELETE FROM evidence WHERE id = 'ev-1'").run(), /永久保留/);
      assert.throws(() => dbUpgraded.prepare("UPDATE evidence SET content = 'tampered' WHERE id = 'ev-1'").run(), /不可修改/);

      // 断言新类型「审批记录」可写入，且非法类型仍被拒绝，唯一索引继续生效
      dbUpgraded
        .prepare(
          `INSERT INTO evidence (id, task_id, goal_id, run_id, name, type, status, branch, commit_ref, sha256,
             submitter_actor_type, submitter_id, submitter_name, created_at, updated_at)
           VALUES ('ev-apv', 't1', 'g1', 'r1', 'approval-snapshot.json', '审批记录', '存证中', 'nexus/t1', 'abc123', ?,
             'SYSTEM', 'apv-svc', '审批服务', ?, ?)`
        )
        .run(hash, now, now);
      assert.equal(dbUpgraded.prepare("SELECT type FROM evidence WHERE id = 'ev-apv'").get<any>()?.type, '审批记录');

      assert.throws(() =>
        dbUpgraded
          .prepare(
            `INSERT INTO evidence (id, task_id, goal_id, run_id, name, type, status, branch, commit_ref, sha256,
               submitter_actor_type, submitter_id, submitter_name, created_at, updated_at)
             VALUES ('ev-dup', 't1', 'g1', 'r1', 'approval-snapshot.json', '审批记录', '存证中', 'nexus/t1', 'abc123', ?,
               'SYSTEM', 'apv-svc', '审批服务', ?, ?)`
          )
          .run(hash, now, now)
      );
      assert.throws(() =>
        dbUpgraded
          .prepare(
            `INSERT INTO evidence (id, task_id, goal_id, run_id, name, type, status, branch, commit_ref, sha256,
               submitter_actor_type, submitter_id, submitter_name, created_at, updated_at)
             VALUES ('ev-bad', 't1', 'g1', 'r1', 'bad.txt', '未知类型', '存证中', 'nexus/t1', 'abc123', ?,
               'SYSTEM', 'apv-svc', '审批服务', ?, ?)`
          )
          .run(hash, now, now)
      );

      // 升级后再次执行迁移幂等
      const again = runMigrations(dbUpgraded);
      assert.deepEqual(again.applied, []);
      assert.deepEqual(again.skipped, ALL_VERSIONS);
      dbUpgraded.close();
    } finally {
      await removeTempDirWithRetry(dir, 'migrate.test');
    }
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
