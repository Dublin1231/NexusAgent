import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matchProcessIdentities,
  type ProcessIdentity,
  type ProcessSnapshot,
} from '../process/windowsProcess';

const CREATED_AT = '2026-12-10T01:02:03.000Z';
const REUSED_AT = '2026-12-10T04:05:06.000Z';

function snapshot(pid: number, createdAt: string, name = `process-${pid}`): ProcessSnapshot {
  return {
    pid,
    ppid: 0,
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
