import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isParentChainBroken,
  matchProcessIdentities,
  type ProcessIdentity,
  type ProcessSnapshot,
} from '../process/windowsProcess';
import { createProcessIdentityApi } from '../process/processIdentity';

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
