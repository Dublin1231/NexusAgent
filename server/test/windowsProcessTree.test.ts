import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectProcessTreePidsFromSnapshot,
  isGenuineParent,
  isParentChainBroken,
  type ProcessSnapshot,
} from '../process/windowsProcess';

function proc(pid: number, ppid: number, createdAt: string): ProcessSnapshot {
  return { pid, ppid, name: `p${pid}`, commandLine: `p${pid}.exe`, createdAt };
}

test('collectProcessTreePidsFromSnapshot：按 ppid 递归整棵进程树', () => {
  const snapshot = [
    proc(1, 0, '2026-12-13T04:30:17.0000000Z'),
    proc(2, 1, '2026-12-13T04:30:18.0000000Z'),
    proc(3, 2, '2026-12-13T04:30:19.0000000Z'),
  ];
  assert.deepEqual(collectProcessTreePidsFromSnapshot(1, snapshot), [1, 2, 3]);
});

test('collectProcessTreePidsFromSnapshot：父 createdAt 晚于子进程（PID 复用）时丢弃整条边', () => {
  const snapshot = [
    proc(100, 0, '2026-12-13T04:30:17.0000000Z'),
    proc(48844, 100, '2026-12-13T04:30:18.0000000Z'),
    proc(11780, 48844, '2026-12-13T03:40:49.0000000Z'),
    proc(20000, 11780, '2026-12-13T03:40:50.0000000Z'),
  ];
  assert.deepEqual(collectProcessTreePidsFromSnapshot(100, snapshot), [100, 48844]);
});

test('collectProcessTreePidsFromSnapshot：父子 createdAt 相等视为真父子', () => {
  const createdAt = '2026-12-13T04:30:17.0000000Z';
  const snapshot = [proc(1, 0, createdAt), proc(2, 1, createdAt)];
  assert.deepEqual(collectProcessTreePidsFromSnapshot(1, snapshot), [1, 2]);
});

test('collectProcessTreePidsFromSnapshot：父进程不在快照时子进程不纳入，根始终返回', () => {
  const snapshot = [proc(2, 999, '2026-12-13T04:30:18.0000000Z')];
  assert.deepEqual(collectProcessTreePidsFromSnapshot(1, snapshot), [1]);
  assert.deepEqual(collectProcessTreePidsFromSnapshot(999, snapshot), [999]);
});

test('collectProcessTreePidsFromSnapshot：ppid 自环与循环不死循环', () => {
  const self = [proc(7, 7, '2026-12-13T04:30:17.0000000Z')];
  assert.deepEqual(collectProcessTreePidsFromSnapshot(7, self), [7]);

  const cycle = [
    proc(8, 9, '2026-12-13T04:30:17.0000000Z'),
    proc(9, 8, '2026-12-13T04:30:17.0000000Z'),
  ];
  assert.deepEqual(
    collectProcessTreePidsFromSnapshot(8, cycle).sort((a, b) => a - b),
    [8, 9]
  );
});

test('collectProcessTreePidsFromSnapshot：空快照只返回根', () => {
  assert.deepEqual(collectProcessTreePidsFromSnapshot(42, []), [42]);
});

test('isGenuineParent：父存在且 createdAt 不晚于子进程才算真父子', () => {
  const child = proc(2, 1, '2026-12-13T04:30:18.0000000Z');
  assert.equal(isGenuineParent(null, child), false);
  assert.equal(isGenuineParent(proc(1, 0, '2026-12-13T04:30:17.0000000Z'), child), true);
  assert.equal(isGenuineParent(proc(1, 0, '2026-12-13T04:30:18.0000000Z'), child), true);
  assert.equal(isGenuineParent(proc(1, 0, '2026-12-13T04:30:19.0000000Z'), child), false);
});

test('isParentChainBroken：保留原有语义', () => {
  const child = proc(2, 1, '2026-12-13T04:30:18.0000000Z');
  assert.equal(isParentChainBroken(child, [child]), true);
  assert.equal(
    isParentChainBroken(child, [proc(1, 0, '2026-12-13T04:30:19.0000000Z'), child]),
    true
  );
  assert.equal(
    isParentChainBroken(child, [proc(1, 0, '2026-12-13T04:30:17.0000000Z'), child]),
    false
  );
  assert.equal(isParentChainBroken(proc(1, 0, '2026-12-13T04:30:17.0000000Z'), []), false);
});
