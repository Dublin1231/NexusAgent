import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, isDriverAvailable, type SqlDatabase, type SqliteDriverName } from '../db/driver';
import { runMigrations, loadMigrations } from '../db/migrate';
import { EventHub, type StreamEvent } from '../events/eventHub';
import {
  EffectDeclarationError,
  PROCESS_LOSS_REASON,
  createOutbox,
  enqueueEffect,
  type Outbox,
  type OutboxOptions,
} from '../events/outbox';
import { appendStateEvent } from '../events/stateEvents';

const RETRYABLE_RM_CODES = new Set(['EPERM', 'EBUSY', 'ENOTEMPTY']);
const RM_MAX_RETRIES = 20;
const RM_RETRY_DELAY_MS = 100;

async function removeTempDirWithRetry(dir: string): Promise<void> {
  let retries = 0;
  while (true) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code ?? 'UNKNOWN';
      if (!RETRYABLE_RM_CODES.has(code)) {
        throw err;
      }
      if (retries >= RM_MAX_RETRIES) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`清理临时目录失败（dir=${dir}, code=${code}, retries=${retries}）：${message}`, {
          cause: err,
        });
      }
      retries += 1;
      console.warn(`[outbox.test] 清理临时目录遇 ${code}，第 ${retries}/${RM_MAX_RETRIES} 次重试：${dir}`);
      await new Promise((resolve) => setTimeout(resolve, RM_RETRY_DELAY_MS));
    }
  }
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const drivers: SqliteDriverName[] = (['better-sqlite3', 'node:sqlite'] as SqliteDriverName[]).filter(
  isDriverAvailable
);

interface Rig {
  db: SqlDatabase;
  hub: EventHub;
  outbox: Outbox;
  events: StreamEvent[];
  close: () => void;
}

function openRig(file: string, driver: SqliteDriverName, opts: OutboxOptions = {}): Rig {
  const db = openDatabase(file, driver);
  runMigrations(db);
  const hub = new EventHub(db);
  const outbox = createOutbox(db, hub, opts);
  const events: StreamEvent[] = [];
  hub.subscribe((e) => events.push(e));
  return { db, hub, outbox, events, close: () => db.close() };
}

function insertProject(db: SqlDatabase, id = 'p1') {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'proj', '/repo', 1, 'main', 'abc123', 'main', 'abc123', ?, ?)`
  ).run(id, now, now);
}

/** runs 的完整外键链：project → goal → task → run（可一次插入多个 run） */
function insertRunChain(db: SqlDatabase, ...runIds: string[]) {
  const now = new Date().toISOString();
  insertProject(db);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, created_at, updated_at)
     VALUES ('g1', 'p1', '目标', '做点事', 'single', 'claude', 'sonnet', 'single', 'claude', 'idle', 'single', ?, ?)`
  ).run(now, now);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
     VALUES ('t1', 'g1', 'p1', '1.', '任务', '进行中', 'nexus/t1', ?, ?)`
  ).run(now, now);
  for (const runId of runIds) {
    db.prepare(
      `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, queued_at, created_at, updated_at)
       VALUES (?, 't1', 'g1', 'fake', '运行中', 'abc123', ?, ?, ?)`
    ).run(runId, now, now, now);
  }
}

for (const driver of drivers) {
  test(`[${driver}] T1 提交后、flush 前崩溃：新实例启动补发，事件不丢、顺序不变、published 全为 1`, async () => {
    const dir = makeTempDir('nexus-outbox-t1-');
    try {
      const file = path.join(dir, 't1.db');
      const first = openRig(file, driver, { autoFlush: false });
      insertProject(first.db);
      first.db.transaction(() => {
        appendStateEvent(first.db, 'project_state_events', { aggregateId: 'p1', eventType: 'project.created', actorType: 'USER' });
        appendStateEvent(first.db, 'project_state_events', { aggregateId: 'p1', eventType: 'project.updated', actorType: 'AGENT' });
        appendStateEvent(first.db, 'project_state_events', { aggregateId: 'p1', eventType: 'project.updated', actorType: 'SYSTEM' });
      });
      assert.equal(first.events.length, 0, 'flush 之前不应发布');
      assert.deepEqual(
        first.db
          .prepare('SELECT id, published FROM sse_log ORDER BY id')
          .all<any>()
          .map((r) => ({ id: Number(r.id), published: Number(r.published) })),
        [
          { id: 1, published: 0 },
          { id: 2, published: 0 },
          { id: 3, published: 0 },
        ]
      );
      first.close();

      const second = openRig(file, driver);
      const recovered = second.outbox.recover();
      try {
        assert.equal(recovered.republished, 3);
        assert.deepEqual(
          second.events.map((e) => e.eventType),
          ['project.created', 'project.updated', 'project.updated']
        );
        assert.deepEqual(
          second.events.map((e) => e.revision),
          [1, 2, 3]
        );
        assert.deepEqual(
          second.db
            .prepare('SELECT id, published FROM sse_log ORDER BY id')
            .all<any>()
            .map((r) => ({ id: Number(r.id), published: Number(r.published) })),
          [
            { id: 1, published: 1 },
            { id: 2, published: 1 },
            { id: 3, published: 1 },
          ]
        );
        assert.equal(second.db.prepare('SELECT COUNT(*) AS n FROM project_state_events').get<any>()!.n, 3);
      } finally {
        second.close();
      }
    } finally {
      await removeTempDirWithRetry(dir);
    }
  });

  test(`[${driver}] T2 重复补发不重复发布：同一行不会被发布两次`, () => {
    const rig = openRig(':memory:', driver, { autoFlush: false });
    try {
      insertProject(rig.db);
      rig.db.transaction(() => {
        appendStateEvent(rig.db, 'project_state_events', { aggregateId: 'p1', eventType: 'project.created', actorType: 'USER' });
        appendStateEvent(rig.db, 'project_state_events', { aggregateId: 'p1', eventType: 'project.updated', actorType: 'USER' });
      });
      assert.equal(rig.outbox.flush(), 2);
      assert.equal(rig.events.length, 2);
      assert.equal(rig.outbox.flush(), 0);
      assert.equal(rig.outbox.recover().republished, 0);
      assert.equal(rig.events.length, 2);
      assert.deepEqual(
        rig.events.map((e) => e.revision),
        [1, 2]
      );
    } finally {
      rig.close();
    }
  });

  test(`[${driver}] T3 事务回滚：sse_log 不留行，也不发布`, () => {
    const rig = openRig(':memory:', driver);
    try {
      insertProject(rig.db);
      assert.throws(() =>
        rig.db.transaction(() => {
          appendStateEvent(rig.db, 'project_state_events', { aggregateId: 'p1', eventType: 'project.created', actorType: 'USER' });
          throw new Error('业务失败');
        })
      );
      assert.equal(rig.db.prepare('SELECT COUNT(*) AS n FROM sse_log').get<any>()!.n, 0);
      assert.equal(rig.db.prepare('SELECT COUNT(*) AS n FROM project_state_events').get<any>()!.n, 0);
      assert.equal(rig.events.length, 0);
    } finally {
      rig.close();
    }
  });

  test(`[${driver}] T4 未声明类别的副作用入队抛错，不入库`, () => {
    const rig = openRig(':memory:', driver);
    try {
      const base = { effectType: 'snapshot.commit', aggregateType: 'run', aggregateId: 'r1' };
      assert.throws(
        () => enqueueEffect(rig.db, { ...base, category: undefined as any }),
        (err: unknown) => err instanceof EffectDeclarationError && /未声明类别/.test((err as Error).message)
      );
      assert.throws(
        () => enqueueEffect(rig.db, { ...base, category: 'best_effort' as any }),
        (err: unknown) => err instanceof EffectDeclarationError && /未声明类别/.test((err as Error).message)
      );
      assert.throws(() => enqueueEffect(rig.db, { effectType: 'unknown.effect', category: 'replayable', aggregateType: 'run', aggregateId: 'r1' }));

      rig.outbox.registerEffect('snapshot.commit', { category: 'replayable', run: () => {} });
      assert.throws(
        () => enqueueEffect(rig.db, { ...base, category: 'process_bound' }),
        (err: unknown) => err instanceof EffectDeclarationError && /不一致/.test((err as Error).message)
      );
      assert.equal(rig.db.prepare('SELECT COUNT(*) AS n FROM outbox_effects').get<any>()!.n, 0);
    } finally {
      rig.close();
    }
  });

  test(`[${driver}] T5 重启后可重放类重新执行且幂等（执行两次结果相同）`, async () => {
    const dir = makeTempDir('nexus-outbox-t5-');
    try {
      const file = path.join(dir, 't5.db');
      const outputFile = path.join(dir, 'snapshot.json');
      const payload = { outputFile, content: { head: 'abc123' } };
      const effectType = 'snapshot.commit';
      const writeSnapshot = (effect: { payload: Record<string, unknown> }) => {
        fs.writeFileSync(String(effect.payload.outputFile), JSON.stringify(effect.payload.content));
      };

      const first = openRig(file, driver, { autoFlush: false, autoDispatchEffects: false });
      first.outbox.registerEffect(effectType, { category: 'replayable', run: writeSnapshot });
      insertProject(first.db);
      first.db.transaction(() => {
        first.outbox.enqueueEffect({ effectType, category: 'replayable', aggregateType: 'run', aggregateId: 'r1', payload });
      });
      // 模拟“副作用已执行、尚未落 done 就崩溃”
      first.db.prepare("UPDATE outbox_effects SET status = 'running'").run();
      first.close();

      const second = openRig(file, driver);
      second.outbox.registerEffect(effectType, { category: 'replayable', run: writeSnapshot });
      const recovered = second.outbox.recover();
      assert.equal(recovered.requeued, 1);
      await second.outbox.drainEffects();
      const firstRunContent = fs.readFileSync(outputFile, 'utf8');
      assert.equal(firstRunContent, JSON.stringify(payload.content));
      const row1 = second.db.prepare('SELECT status, attempt_count FROM outbox_effects').get<any>()!;
      assert.equal(row1.status, 'done');
      assert.equal(Number(row1.attempt_count), 1);
      second.close();

      // 再模拟一次同样的崩溃窗口：重启后重放必须得到相同结果
      const third = openRig(file, driver);
      third.outbox.registerEffect(effectType, { category: 'replayable', run: writeSnapshot });
      third.db.prepare("UPDATE outbox_effects SET status = 'running'").run();
      third.outbox.recover();
      await third.outbox.drainEffects();
      assert.equal(fs.readFileSync(outputFile, 'utf8'), firstRunContent);
      const row2 = third.db.prepare('SELECT status, attempt_count FROM outbox_effects').get<any>()!;
      assert.equal(row2.status, 'done');
      assert.equal(Number(row2.attempt_count), 2);
      third.close();
    } finally {
      await removeTempDirWithRetry(dir);
    }
  });

  test(`[${driver}] T6 重启后绑定进程类取消：取消原因与 run 终结事件同事务，失败则一起回滚`, async () => {
    const dir = makeTempDir('nexus-outbox-t6-');
    try {
      const file = path.join(dir, 't6.db');
      const first = openRig(file, driver, { autoFlush: false, autoDispatchEffects: false });
      insertRunChain(first.db, 'r1', 'r2');
      first.outbox.registerEffect('turn.start', { category: 'process_bound', run: () => {} });
      first.db.transaction(() => {
        first.outbox.enqueueEffect({ effectType: 'turn.start', category: 'process_bound', aggregateType: 'run', aggregateId: 'r1', payload: {} });
        first.outbox.enqueueEffect({ effectType: 'turn.start', category: 'process_bound', aggregateType: 'run', aggregateId: 'r2', payload: {} });
      });
      first.close();

      const second = openRig(file, driver);
      try {
        second.outbox.registerEffect('turn.start', { category: 'process_bound', run: () => {} });
        const finalizeRun = (db: SqlDatabase, effect: { aggregateId: string }, reason: string) => {
          appendStateEvent(db, 'run_state_events', {
            aggregateId: effect.aggregateId,
            eventType: 'run.interrupted',
            actorType: 'SYSTEM',
            payload: { reason },
          });
        };
        const recovered = second.outbox.recover({ cancelProcessBound: finalizeRun });
        assert.deepEqual(recovered, { republished: 0, requeued: 0, cancelled: 2 });
        const cancelled = second.db.prepare("SELECT aggregate_id, status, cancel_reason FROM outbox_effects ORDER BY id").all<any>();
        assert.deepEqual(
          cancelled.map((r) => ({ aggregateId: r.aggregate_id, status: r.status, cancelReason: r.cancel_reason })),
          [
            { aggregateId: 'r1', status: 'cancelled', cancelReason: PROCESS_LOSS_REASON },
            { aggregateId: 'r2', status: 'cancelled', cancelReason: PROCESS_LOSS_REASON },
          ]
        );
        const interrupted = second.db
          .prepare("SELECT aggregate_id FROM run_state_events WHERE event_type = 'run.interrupted' ORDER BY aggregate_id")
          .all<any>();
        assert.deepEqual(interrupted.map((r) => r.aggregate_id), ['r1', 'r2']);
      } finally {
        second.close();
      }

      // 回滚断言：终结事件写入失败时，取消与终结事件一起回滚
      const third = openRig(file, driver, { autoFlush: false, autoDispatchEffects: false });
      try {
        third.outbox.registerEffect('turn.start', { category: 'process_bound', run: () => {} });
        third.db.transaction(() => {
          third.outbox.enqueueEffect({ effectType: 'turn.start', category: 'process_bound', aggregateType: 'run', aggregateId: 'r1', payload: {} });
        });
      } finally {
        third.close();
      }

      const fourth = openRig(file, driver);
      try {
        assert.throws(
          () =>
            fourth.outbox.recover({
              cancelProcessBound: (db, effect, reason) => {
                appendStateEvent(db, 'run_state_events', {
                  aggregateId: effect.aggregateId,
                  eventType: 'run.interrupted',
                  actorType: 'SYSTEM',
                  payload: { reason },
                });
                throw new Error('终结事件写入失败');
              },
            }),
          /终结事件写入失败/
        );
        const stillPending = fourth.db
          .prepare("SELECT status, cancel_reason FROM outbox_effects WHERE aggregate_id = 'r1' AND status != 'cancelled'")
          .get<any>()!;
        assert.equal(stillPending.status, 'pending');
        assert.equal(stillPending.cancel_reason, null);
        assert.equal(fourth.db.prepare("SELECT COUNT(*) AS n FROM run_state_events WHERE event_type = 'run.interrupted'").get<any>()!.n, 2);
      } finally {
        fourth.close();
      }
    } finally {
      await removeTempDirWithRetry(dir);
    }
  });

  test(`[${driver}] T7 SSE 事件 ID 等于 sse_log.id`, () => {
    const rig = openRig(':memory:', driver, { autoFlush: false });
    try {
      insertProject(rig.db);
      rig.db.transaction(() => {
        appendStateEvent(rig.db, 'project_state_events', { aggregateId: 'p1', eventType: 'project.created', actorType: 'USER' });
        appendStateEvent(rig.db, 'project_state_events', { aggregateId: 'p1', eventType: 'project.updated', actorType: 'USER' });
      });
      rig.outbox.flush();
      const ids = rig.db.prepare('SELECT id FROM sse_log ORDER BY id').all<any>().map((r) => Number(r.id));
      assert.deepEqual(
        rig.events.map((e) => e.revision),
        ids
      );
      assert.deepEqual(ids, [1, 2]);
    } finally {
      rig.close();
    }
  });

  test(`[${driver}] 009 → 010 升级：sse_log 旧数据不丢、published 默认 1、outbox_effects 就绪`, () => {
    const db = openDatabase(':memory:', driver);
    try {
      const all = loadMigrations();
      const upTo9 = all.filter((m) => m.version <= 9);
      assert.deepEqual(runMigrations(db, upTo9).applied, [1, 2, 3, 4, 5, 6, 7, 8, 9]);

      insertProject(db);
      const oldAt = '2026-11-20T00:00:00.000Z';
      db.prepare(
        `INSERT INTO sse_log (aggregate_type, aggregate_id, goal_id, event_type, sequence, actor_type, created_at)
         VALUES ('project', 'p1', NULL, 'project.created', 1, 'USER', ?)`
      ).run(oldAt);

      const upgraded = runMigrations(db, all);
      assert.deepEqual(upgraded.skipped, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
      assert.deepEqual(upgraded.applied, [10]);

      const oldRow = db.prepare('SELECT id, event_type, created_at, published FROM sse_log').get<any>()!;
      assert.deepEqual(
        { id: Number(oldRow.id), eventType: oldRow.event_type, createdAt: oldRow.created_at, published: Number(oldRow.published) },
        { id: 1, eventType: 'project.created', createdAt: oldAt, published: 1 }
      );
      const cols = db.prepare('PRAGMA table_info(sse_log)').all<{ name: string }>().map((c) => c.name);
      assert.ok(cols.includes('published'));
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM projects').get<any>()!.n, 1);

      db.prepare(
        `INSERT INTO outbox_effects (effect_type, category, aggregate_type, aggregate_id, created_at, updated_at)
         VALUES ('snapshot.commit', 'replayable', 'run', 'r1', ?, ?)`
      ).run(oldAt, oldAt);
      assert.throws(() =>
        db
          .prepare(
            `INSERT INTO outbox_effects (effect_type, category, aggregate_type, aggregate_id, created_at, updated_at)
             VALUES ('x', 'best_effort', 'run', 'r1', ?, ?)`
          )
          .run(oldAt, oldAt)
      );
    } finally {
      db.close();
    }
  });
}
