import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, openStream, makeTempDir } from './helpers';
import { openDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { EventHub, startPruneSchedule } from '../events/eventHub';

const REAL = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };

test('SSE：ready + 心跳 + 实时事件（id = revision 单调递增）', async () => {
  const srv = await startTestServer(REAL, { stream: { heartbeatMs: 30 } });
  // 预置一条已发布事件作为 revision 基线：实时事件从 id=2 开始，且预置事件不会被当作实时事件重放。
  const seeded = srv.db!
    .prepare(
      "INSERT INTO sse_log (aggregate_type, aggregate_id, goal_id, event_type, sequence, actor_type, created_at, published) VALUES ('project', 'project-seed', NULL, 'project.created', 1, 'SYSTEM', ?, 1)"
    )
    .run(new Date().toISOString());
  assert.equal(seeded.lastInsertRowid, 1);
  const s = await openStream(srv.baseUrl, '/api/v1/stream');
  try {
    assert.equal(s.res.status, 200);
    assert.match(s.res.headers.get('content-type') || '', /text\/event-stream/);
    await s.waitFor((e) => e.some((x) => x.event === 'ready'));
    assert.equal(s.events.find((x) => x.event === 'ready')!.data.latestRevision, 1);
    await s.waitFor((e) => e.some((x) => x.event === 'heartbeat'));
    await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '触发一条事件' } });
    await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '再触发一条事件' } });
    await s.waitFor(
      (e) =>
        e.some((x) => x.event === 'task.created' && x.id === '2') &&
        e.some((x) => x.event === 'task.created' && x.id === '3')
    );
    const ids = s.events.filter((x) => x.id).map((x) => Number(x.id));
    assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
    assert.ok(ids.length > 0 && ids.every((id, i) => i === 0 || id > ids[i - 1]), '带 id 的事件必须严格升序');
    assert.ok(ids.every((id) => id > 1), '实时事件 id 必须大于预置 revision');
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(
      s.events.filter((x) => x.event === 'task.created').map((x) => x.id),
      ['2', '3'],
      '两条 task.created 的 id 依次为 2、3'
    );
    const created = s.events.find((x) => x.event === 'task.created')!;
    assert.equal(created.data.aggregateType, 'task');
    assert.ok(!('title' in created.data), '只推送变化通知，不推送业务数据');
    assert.ok(s.events.filter((x) => x.event === 'heartbeat').every((x) => x.id === undefined), '心跳不带 id');
  } finally {
    await s.close();
    await srv.close();
  }
});

test('SSE：Last-Event-ID 续传只补发之后的事件（内存窗口）', async () => {
  const srv = await startTestServer(REAL);
  try {
    for (let i = 0; i < 3; i++) await srv.api('/api/v1/tasks', { method: 'POST', json: { title: `任务 ${i}` } });
    const s = await openStream(srv.baseUrl, '/api/v1/stream', { 'last-event-id': '1' });
    await s.waitFor(
      (e) =>
        e.some((x) => x.event === 'task.created' && x.id === '2') &&
        e.some((x) => x.event === 'task.created' && x.id === '3')
    );
    const ids = s.events.filter((x) => x.id).map((x) => x.id);
    assert.deepEqual(ids, [...ids].sort((a, b) => Number(a) - Number(b)));
    assert.ok(ids.length > 0 && ids.every((id, i) => i === 0 || Number(id) > Number(ids[i - 1])), '带 id 的事件必须严格升序');
    assert.ok(ids.every((id) => Number(id) > 1), '续传事件 id 必须大于 Last-Event-ID');
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(
      s.events.filter((x) => x.event === 'task.created').map((x) => x.id),
      ['2', '3'],
      '两条 task.created 的 id 依次为 2、3'
    );
    assert.equal(s.events.find((x) => x.event === 'ready')!.data.replaySource, 'memory');
    await s.close();
  } finally {
    await srv.close();
  }
});

test('SSE：内存窗口外但磁盘保留期内 → 磁盘重放；超出保留期 → 409 + 40903 REVISION_GAP + latestRevision', async () => {
  const srv = await startTestServer(REAL, { stream: { memoryMaxEvents: 2 } });
  try {
    for (let i = 0; i < 5; i++) await srv.api('/api/v1/tasks', { method: 'POST', json: { title: `任务 ${i}` } });
    assert.equal(srv.hub.memorySize, 2);
    const disk = await openStream(srv.baseUrl, '/api/v1/stream', { 'last-event-id': '1' });
    await disk.waitFor((e) => e.filter((x) => x.event === 'task.created').length === 4);
    assert.equal(disk.events.find((x) => x.event === 'ready')!.data.replaySource, 'disk');
    await disk.close();

    // 模拟磁盘 7 天保留期已清理掉最早的事件
    srv.db!.prepare("UPDATE sse_log SET created_at = '2000-01-01T00:00:00.000Z' WHERE id <= 3").run();
    assert.equal(srv.hub.pruneDisk(), 3);
    const gap = await fetch(srv.baseUrl + '/api/v1/stream', { headers: { 'x-nexus-local-token': 'test-token-placeholder', 'last-event-id': '1' } });
    assert.equal(gap.status, 409);
    const body = await gap.json();
    assert.equal(body.code, 40903);
    assert.equal(body.latestRevision, 5);
    // 状态事件本身永久保留，不受清理影响
    assert.equal(srv.db!.prepare('SELECT COUNT(*) AS n FROM task_state_events').get<any>()!.n, 5);
  } finally {
    await srv.close();
  }
});

test('SSE：目标流只推该目标相关事件；缺 token 401；Last-Event-ID 非法 400', async () => {
  const srv = await startTestServer({});
  try {
    const s = await openStream(srv.baseUrl, '/api/v1/conversations/conv-1/stream');
    await s.waitFor((e) => e.some((x) => x.event === 'ready'));
    await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '不属于 conv-1' } });
    const a = (await srv.api('/api/v1/approvals?goalId=conv-1&status=' + encodeURIComponent('待审批'))).body.data.items[0];
    await srv.api(`/api/v1/approvals/${a.id}/decision`, { method: 'POST', json: { decision: '驳回', comment: '补充', expectedVersion: 1 } });
    await s.waitFor((e) => e.some((x) => x.event === 'approval.decided'));
    assert.ok(!s.events.some((x) => x.event === 'task.created'), '不属于该目标的事件不推送');
    await s.close();

    assert.equal((await fetch(srv.baseUrl + '/api/v1/stream')).status, 401);
    const bad = await fetch(srv.baseUrl + '/api/v1/stream', { headers: { 'x-nexus-local-token': 'test-token-placeholder', 'last-event-id': 'abc' } });
    assert.equal(bad.status, 400);
  } finally {
    await srv.close();
  }
});

test('SSE：事务回滚的事件不会推送也不会进入重放日志', async () => {
  const srv = await startTestServer(REAL);
  try {
    const before = srv.hub.latestRevision;
    const r = await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '依赖不存在会回滚', dependencies: ['task-nope'] } });
    assert.equal(r.body.code, 40400);
    assert.equal(srv.hub.latestRevision, before);
    assert.equal(srv.hub.memorySize, 0);
  } finally {
    await srv.close();
  }
});

test('SSE：pruneDisk 启动时清理一次、按小时调度并 unref', () => {
  const db = openDatabase(':memory:');
  runMigrations(db);
  try {
    const hub = new EventHub(db);
    const insertOld = () =>
      db
        .prepare(
          "INSERT INTO sse_log (aggregate_type, aggregate_id, goal_id, event_type, sequence, actor_type, created_at) VALUES ('task', 'task-old', NULL, 'task.created', 1, 'USER', '2000-01-01T00:00:00.000Z')"
        )
        .run();
    insertOld();
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sse_log').get<any>()!.n, 1);

    const intervals: { fn: () => void; ms: number }[] = [];
    const handles: { unrefCalled: boolean }[] = [];
    const cleared: unknown[] = [];
    const setIntervalFn = ((fn: () => void, ms: number) => {
      const handle = {
        unrefCalled: false,
        unref() {
          this.unrefCalled = true;
        },
      };
      handles.push(handle);
      intervals.push({ fn, ms });
      return handle;
    }) as unknown as typeof setInterval;
    const clearIntervalFn = ((handle: unknown) => {
      cleared.push(handle);
    }) as unknown as typeof clearInterval;

    const stop = startPruneSchedule(hub, { intervalMs: 3_600_000, setIntervalFn, clearIntervalFn });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sse_log').get<any>()!.n, 0, '启动时立即清理');
    assert.equal(intervals.length, 1);
    assert.equal(intervals[0].ms, 3_600_000);
    assert.equal(handles[0].unrefCalled, true);

    insertOld();
    intervals[0].fn();
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sse_log').get<any>()!.n, 0, '定时器触发后再次清理');
    stop();
    assert.equal(cleared.length, 1);
  } finally {
    db.close();
  }
});

test('SSE：服务启动时清理过期 sse_log', async () => {
  const dataDir = makeTempDir('nexus-prune-');
  const env = { ...REAL, NEXUS_DATA_DIR: dataDir };
  const srv1 = await startTestServer(env);
  try {
    srv1.db!
      .prepare(
        "INSERT INTO sse_log (aggregate_type, aggregate_id, goal_id, event_type, sequence, actor_type, created_at) VALUES ('task', 'task-old', NULL, 'task.created', 1, 'USER', '2000-01-01T00:00:00.000Z')"
      )
      .run();
    assert.equal(srv1.db!.prepare('SELECT COUNT(*) AS n FROM sse_log').get<any>()!.n, 1);
  } finally {
    await srv1.close({ keepData: true });
  }

  const srv2 = await startTestServer(env);
  try {
    assert.equal(srv2.db!.prepare('SELECT COUNT(*) AS n FROM sse_log').get<any>()!.n, 0);
  } finally {
    await srv2.close();
  }
});
