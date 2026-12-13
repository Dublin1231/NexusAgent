import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isParentChainBroken,
  matchProcessIdentities,
  type ProcessIdentity,
  type ProcessSnapshot,
} from '../process/windowsProcess';
import {
  ProcessIdentityUnavailableError,
  createProcessIdentityApi,
  createProcessIdentityWatcher,
} from '../process/processIdentity';

const CREATED_AT = '2026-12-10T01:02:03.000Z';
const REUSED_AT = '2026-12-10T04:05:06.000Z';

function snapshot(
  pid: number,
  createdAt: string,
  name = `process-${pid}`,
  ppid = 0
): ProcessSnapshot {
  return {
    pid,
    ppid,
    name,
    commandLine: `${name}.exe`,
    createdAt,
  };
}

test('matchProcessIdentities：同 pid 同 createdAt 判为真实残留', () => {
  const expected: ProcessIdentity[] = [{ pid: 100, createdAt: CREATED_AT }];
  const actual = snapshot(100, CREATED_AT);
  assert.deepEqual(matchProcessIdentities(expected, [actual]), {
    alive: [actual],
    reused: [],
  });
});

test('matchProcessIdentities：同 pid 不同 createdAt 判为 PID 复用', () => {
  const expected = { pid: 100, createdAt: CREATED_AT };
  const actual = snapshot(100, REUSED_AT, 'reused');
  assert.deepEqual(matchProcessIdentities([expected], [actual]), {
    alive: [],
    reused: [{ expected, actual }],
  });
});

test('matchProcessIdentities：pid 不在快照中判为已退出', () => {
  const expected: ProcessIdentity[] = [{ pid: 100, createdAt: CREATED_AT }];
  assert.deepEqual(matchProcessIdentities(expected, [snapshot(200, CREATED_AT)]), {
    alive: [],
    reused: [],
  });
});

test('matchProcessIdentities：多项混合返回真实残留与复用列表', () => {
  const expectedAlive = { pid: 100, createdAt: CREATED_AT };
  const expectedReused = { pid: 200, createdAt: CREATED_AT };
  const expectedExited = { pid: 300, createdAt: CREATED_AT };
  const actualAlive = snapshot(100, CREATED_AT);
  const actualReused = snapshot(200, REUSED_AT, 'reused');
  const snapshotRows = [actualAlive, actualReused, snapshot(400, CREATED_AT)];

  assert.deepEqual(
    matchProcessIdentities([expectedAlive, expectedReused, expectedExited], snapshotRows),
    {
      alive: [actualAlive],
      reused: [{ expected: expectedReused, actual: actualReused }],
    }
  );
});

test('isParentChainBroken：父进程不在快照里判为断链', () => {
  const child = snapshot(200, CREATED_AT, 'child', 100);
  assert.equal(isParentChainBroken(child, [child]), true);
});

test('isParentChainBroken：父 createdAt 晚于子进程判为 PID 复用断链', () => {
  const child = snapshot(200, CREATED_AT, 'child', 100);
  const reusedParent = snapshot(100, REUSED_AT, 'reused-parent');
  assert.equal(isParentChainBroken(child, [child, reusedParent]), true);
});

test('isParentChainBroken：父 createdAt 早于子进程判为未断链', () => {
  const parent = snapshot(100, CREATED_AT, 'parent');
  const child = snapshot(200, REUSED_AT, 'child', 100);
  assert.equal(isParentChainBroken(child, [parent, child]), false);
});

test('isParentChainBroken：ppid 为 0 判为未断链', () => {
  const root = snapshot(100, CREATED_AT, 'root', 0);
  assert.equal(isParentChainBroken(root, [root]), false);
});

test('processIdentity：同 pid 同 createdAt 判为同一进程', () => {
  const api = createProcessIdentityApi({
    isPidAliveFn: () => true,
    listProcessSnapshotsFn: () => [snapshot(100, CREATED_AT)],
  });
  const expected: ProcessIdentity = { pid: 100, createdAt: CREATED_AT };

  assert.deepEqual(api.capture([100]), [expected]);
  assert.deepEqual(api.live([expected]), [expected]);
  assert.equal(api.isAlive(expected), true);
});

test('processIdentity：同 pid 不同 createdAt 判为 PID 复用，既不存活也不误报', () => {
  const api = createProcessIdentityApi({
    isPidAliveFn: () => true,
    listProcessSnapshotsFn: () => [snapshot(100, REUSED_AT, 'reused')],
  });
  const expected: ProcessIdentity = { pid: 100, createdAt: CREATED_AT };

  assert.deepEqual(api.live([expected]), []);
  assert.equal(api.isAlive(expected), false);
});

test('RD1-A processIdentity：快照读取抛错时抛 ProcessIdentityUnavailableError，不伪造身份', () => {
  const api = createProcessIdentityApi({
    isPidAliveFn: () => true,
    listProcessSnapshotsFn: () => {
      throw new Error('CIM down');
    },
  });
  const expected: ProcessIdentity = { pid: 100, createdAt: CREATED_AT };

  assert.throws(() => api.snapshot(), ProcessIdentityUnavailableError);
  assert.throws(() => api.capture([100]), ProcessIdentityUnavailableError);
  assert.throws(() => api.live([expected]), ProcessIdentityUnavailableError);
  assert.throws(() => api.isAlive(expected), ProcessIdentityUnavailableError);
});

test('RD1-A processIdentity：capture/live 传入共享快照时不再重复读取 CIM', () => {
  let calls = 0;
  const api = createProcessIdentityApi({
    isPidAliveFn: () => true,
    listProcessSnapshotsFn: () => {
      calls += 1;
      return [snapshot(100, CREATED_AT), snapshot(200, CREATED_AT)];
    },
  });
  const rows = api.snapshot();
  const expected: ProcessIdentity = { pid: 100, createdAt: CREATED_AT };

  assert.deepEqual(api.capture([100, 200], rows).map((row) => row.pid), [100, 200]);
  assert.deepEqual(api.live([expected], rows), [expected]);
  assert.equal(api.isAlive(expected, rows), true);
  assert.equal(calls, 1, '同一轮多身份应共用一份快照');
});

test('RD1-A watcher：PID 全部不存活时只做廉价预检，不读 CIM', () => {
  let calls = 0;
  const api = createProcessIdentityApi({
    isPidAliveFn: () => false,
    listProcessSnapshotsFn: () => {
      calls += 1;
      return [snapshot(100, CREATED_AT)];
    },
  });
  const watcher = createProcessIdentityWatcher(api, { isPidAliveFn: () => false });
  const expected: ProcessIdentity = { pid: 100, createdAt: CREATED_AT };

  assert.deepEqual(watcher.poll([100], [expected]), []);
  assert.equal(calls, 0);
  assert.equal(watcher.snapshotCalls, 0);
});

test('RD1-A watcher：15 秒确认窗口内单条记录 CIM 调用不超过 61 次（改前约 300 次）', () => {
  let clock = 0;
  const api = createProcessIdentityApi({
    isPidAliveFn: () => true,
    listProcessSnapshotsFn: () => [snapshot(100, CREATED_AT)],
  });
  const watcher = createProcessIdentityWatcher(api, {
    isPidAliveFn: () => true,
    now: () => clock,
  });
  const expected: ProcessIdentity = { pid: 100, createdAt: CREATED_AT };

  let alive = 0;
  for (let elapsed = 0; elapsed < 15_000; elapsed += 50) {
    clock = elapsed;
    alive += watcher.poll([100], [expected]).length > 0 ? 1 : 0;
  }

  assert.equal(alive, 300, '模拟 15 秒内每 50ms 轮询一次');
  assert.equal(watcher.snapshotCalls, 60, '每 250ms 一次快照，15 秒内 60 次');
});

test('RD1-A watcher：同一轮多个身份共用一次快照', () => {
  let calls = 0;
  const api = createProcessIdentityApi({
    isPidAliveFn: () => true,
    listProcessSnapshotsFn: () => {
      calls += 1;
      return [snapshot(100, CREATED_AT), snapshot(200, CREATED_AT)];
    },
  });
  const watcher = createProcessIdentityWatcher(api, { isPidAliveFn: () => true });
  const expected: ProcessIdentity[] = [
    { pid: 100, createdAt: CREATED_AT },
    { pid: 200, createdAt: CREATED_AT },
  ];

  assert.deepEqual(
    watcher.poll([100, 200], expected).map((identity) => identity.pid),
    [100, 200]
  );
  assert.equal(calls, 1);
  assert.equal(watcher.snapshotCalls, 1);
});
