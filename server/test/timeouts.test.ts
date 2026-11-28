import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_HEARTBEAT_IDLE_MS,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_RUN_TIMEOUTS_MS,
  MINUTE_MS,
  RunTimeoutTracker,
  createRunTimeoutTracker,
  type HeartbeatNotice,
  type TimeoutClass,
  type TimerClearTimeout,
  type TimerHandle,
  type TimerSetTimeout,
} from '../process/timeouts';

class FakeClock {
  private currentMs: number;
  private nextId = 1;
  private readonly timers = new Map<number, { fireAt: number; fn: () => void }>();

  constructor(initialMs = 1_764_300_000_000) {
    this.currentMs = initialMs;
  }

  now = (): number => this.currentMs;

  setTimeoutFn: TimerSetTimeout = (fn, ms) => {
    const id = this.nextId++;
    const delay = Math.max(0, ms);
    this.timers.set(id, { fireAt: this.currentMs + delay, fn });
    return id as unknown as TimerHandle;
  };

  clearTimeoutFn: TimerClearTimeout = (handle) => {
    const id = handle as unknown as number;
    this.timers.delete(id);
  };

  get activeTimerCount(): number {
    return this.timers.size;
  }

  advanceBy(ms: number): void {
    if (ms < 0) throw new Error(`FakeClock 不支持倒退：${ms}`);
    const target = this.currentMs + ms;
    while (true) {
      let earliestId: number | null = null;
      let earliestAt = Infinity;
      for (const [id, entry] of this.timers.entries()) {
        if (entry.fireAt <= target && entry.fireAt < earliestAt) {
          earliestAt = entry.fireAt;
          earliestId = id;
        }
      }
      if (earliestId === null) break;
      const entry = this.timers.get(earliestId)!;
      this.timers.delete(earliestId);
      this.currentMs = entry.fireAt;
      entry.fn();
    }
    this.currentMs = target;
  }
}

test('T1 分级超时：chat(5m) / coding(30m) / long(120m) 阈值前不触发、阈值时触发一次', () => {
  assert.equal(DEFAULT_RUN_TIMEOUTS_MS.chat, 5 * MINUTE_MS);
  assert.equal(DEFAULT_RUN_TIMEOUTS_MS.coding, 30 * MINUTE_MS);
  assert.equal(DEFAULT_RUN_TIMEOUTS_MS.long, 120 * MINUTE_MS);
  assert.equal(DEFAULT_HEARTBEAT_IDLE_MS, 3 * MINUTE_MS);
  assert.equal(DEFAULT_HEARTBEAT_INTERVAL_MS, 1 * MINUTE_MS);

  const cases: Array<{ cls: TimeoutClass; expectedMs: number }> = [
    { cls: 'chat', expectedMs: 5 * MINUTE_MS },
    { cls: 'coding', expectedMs: 30 * MINUTE_MS },
    { cls: 'long', expectedMs: 120 * MINUTE_MS },
  ];

  for (const { cls, expectedMs } of cases) {
    const clock = new FakeClock();
    const timeouts: Array<{ runId: string; reason: string; at: number }> = [];
    const tracker = createRunTimeoutTracker({
      runId: `run-${cls}`,
      timeoutClass: cls,
      now: clock.now,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
      onTimeout: (runId, reason) => timeouts.push({ runId, reason, at: clock.now() }),
    });

    clock.advanceBy(expectedMs - 1);
    assert.equal(timeouts.length, 0, `${cls} 在阈值前 1ms 不应触发`);

    clock.advanceBy(1);
    assert.equal(timeouts.length, 1, `${cls} 到达阈值时应触发一次`);
    assert.equal(timeouts[0].runId, `run-${cls}`);
    assert.match(timeouts[0].reason, new RegExp(cls));

    clock.advanceBy(60 * MINUTE_MS);
    assert.equal(timeouts.length, 1, `${cls} 超时后不应重复触发`);
    assert.equal(tracker.getSnapshot().timedOut, true);
  }
});

test('T2 暂停扣除：运行 10m -> 暂停 20m -> 继续，coding 档不在墙钟 30m 触发而是在有效 30m 触发', () => {
  const clock = new FakeClock();
  const startAt = clock.now();
  const timeouts: Array<{ runId: string; reason: string; at: number }> = [];

  const tracker = new RunTimeoutTracker({
    runId: 'run-t2',
    timeoutClass: 'coding',
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    onTimeout: (runId, reason) => timeouts.push({ runId, reason, at: clock.now() }),
  });

  clock.advanceBy(10 * MINUTE_MS);
  assert.equal(tracker.getElapsedMs(), 10 * MINUTE_MS);
  assert.equal(timeouts.length, 0);

  tracker.pause();
  clock.advanceBy(20 * MINUTE_MS);
  assert.equal(clock.now() - startAt, 30 * MINUTE_MS);
  assert.equal(timeouts.length, 0, '墙钟 30m 且处于暂停态时不应触发');
  assert.equal(tracker.getPausedMs(), 20 * MINUTE_MS);
  assert.equal(tracker.getElapsedMs(), 10 * MINUTE_MS);

  tracker.resume();
  clock.advanceBy(1);
  assert.equal(timeouts.length, 0, '恢复后墙钟 30m+1ms 不应触发');

  clock.advanceBy(20 * MINUTE_MS - 2);
  assert.equal(timeouts.length, 0, '有效运行 29m59.999s 时不应触发');

  clock.advanceBy(1);
  assert.equal(timeouts.length, 1, '有效运行满 30m（墙钟 50m）时触发');
  assert.equal(timeouts[0].at - startAt, 50 * MINUTE_MS);
  assert.equal(tracker.getSnapshot().pausedMs, 20 * MINUTE_MS);
});

test('T3 pause/resume 幂等：重复 pause 不重复计入 paused_ms，重复 resume 不重复排期', () => {
  const clock = new FakeClock();
  const timeouts: Array<{ runId: string; reason: string }> = [];

  const tracker = createRunTimeoutTracker({
    runId: 'run-t3',
    timeoutClass: 'coding',
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    onTimeout: (runId, reason) => timeouts.push({ runId, reason }),
  });

  // 未暂停时重复 resume 为幂等 no-op
  tracker.resume();
  tracker.resume();

  clock.advanceBy(5 * MINUTE_MS);
  tracker.pause();
  clock.advanceBy(4 * MINUTE_MS);
  tracker.pause(); // 重复 pause 不应覆盖 pauseStartedAt
  clock.advanceBy(6 * MINUTE_MS);
  tracker.pause(); // 再次重复 pause

  assert.equal(tracker.getPausedMs(), 10 * MINUTE_MS);
  assert.equal(tracker.getElapsedMs(), 5 * MINUTE_MS);

  tracker.resume();
  clock.advanceBy(5 * MINUTE_MS);
  tracker.resume(); // 重复 resume 不应影响计时或定时器
  tracker.resume();

  assert.equal(tracker.getPausedMs(), 10 * MINUTE_MS);
  assert.equal(tracker.getElapsedMs(), 10 * MINUTE_MS);
  assert.equal(timeouts.length, 0);

  clock.advanceBy(20 * MINUTE_MS - 1);
  assert.equal(timeouts.length, 0);
  clock.advanceBy(1);
  assert.equal(timeouts.length, 1);
});

test('T4 计时口径：turnEnded 后停止计时、收尾耗时不计入，turnStarted 后继续累计', () => {
  const clock = new FakeClock();
  const timeouts: Array<{ runId: string; reason: string }> = [];
  const notices: HeartbeatNotice[] = [];

  const tracker = createRunTimeoutTracker({
    runId: 'run-t4',
    timeoutClass: 'chat', // 5 分钟
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    onTimeout: (runId, reason) => timeouts.push({ runId, reason }),
    onHeartbeatNotice: (notice) => notices.push(notice),
  });

  // Turn 1 运行 3 分钟后结束
  clock.advanceBy(3 * MINUTE_MS);
  assert.equal(notices.length, 1, 'Turn 1 第 3 分钟应触发 1 次无输出提示');
  tracker.turnEnded();
  tracker.turnEnded(); // 幂等

  // 平台收尾（快照提交、清理）耗时 15 分钟，远超 chat 5 分钟阈值，但不得计入也不得触发超时/心跳
  clock.advanceBy(15 * MINUTE_MS);
  assert.equal(tracker.getElapsedMs(), 3 * MINUTE_MS);
  assert.equal(timeouts.length, 0);
  assert.equal(notices.length, 1);

  // Turn 2 开始，继续累计剩余 2 分钟
  tracker.turnStarted();
  tracker.turnStarted(); // 幂等
  clock.advanceBy(2 * MINUTE_MS - 1);
  assert.equal(timeouts.length, 0);
  assert.equal(tracker.getElapsedMs(), 5 * MINUTE_MS - 1);

  clock.advanceBy(1);
  assert.equal(timeouts.length, 1);
  assert.equal(tracker.getElapsedMs(), 5 * MINUTE_MS);
  assert.equal(notices.length, 1, 'Turn 2 在 2m 触发超时前不应发出 3m 无输出提示');
});

test('T5 心跳：3 分钟无输出按分钟递增提示且不触发超时，onOutput 更新 last_output_at 并重置', () => {
  const clock = new FakeClock();
  const timeouts: Array<{ runId: string; reason: string }> = [];
  const notices: HeartbeatNotice[] = [];

  const tracker = createRunTimeoutTracker({
    runId: 'run-t5',
    timeoutClass: 'coding',
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    onTimeout: (runId, reason) => timeouts.push({ runId, reason }),
    onHeartbeatNotice: (notice) => notices.push(notice),
  });

  clock.advanceBy(3 * MINUTE_MS - 1);
  assert.equal(notices.length, 0);

  clock.advanceBy(1);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].silentMinutes, 3);
  assert.equal(notices[0].message, '已 3 分钟无输出');
  assert.equal(timeouts.length, 0);

  clock.advanceBy(1 * MINUTE_MS);
  assert.equal(notices.length, 2);
  assert.equal(notices[1].silentMinutes, 4);
  assert.equal(notices[1].message, '已 4 分钟无输出');
  assert.equal(timeouts.length, 0);

  clock.advanceBy(1 * MINUTE_MS);
  assert.equal(notices.length, 3);
  assert.equal(notices[2].silentMinutes, 5);
  assert.equal(notices[2].message, '已 5 分钟无输出');
  assert.equal(timeouts.length, 0);

  // 收到新输出：更新 last_output_at 并重置无输出计时
  clock.advanceBy(30_000);
  tracker.onOutput();
  const outputAt = clock.now();
  assert.equal(tracker.getSnapshot().lastOutputAt, outputAt);
  assert.equal(tracker.getSnapshot().lastOutputAtIso, new Date(outputAt).toISOString());
  assert.equal(tracker.getSilentMs(), 0);

  clock.advanceBy(3 * MINUTE_MS - 1);
  assert.equal(notices.length, 3, '重置后未满 3 分钟不应再次提示');

  clock.advanceBy(1);
  assert.equal(notices.length, 4);
  assert.equal(notices[3].silentMinutes, 3);
  assert.equal(notices[3].message, '已 3 分钟无输出');
  assert.equal(notices[3].lastOutputAt, outputAt);
  assert.equal(timeouts.length, 0);
});

test('T6 dispose：清理所有定时器，之后不再有任何回调', () => {
  const clock = new FakeClock();
  const timeouts: Array<{ runId: string; reason: string }> = [];
  const notices: HeartbeatNotice[] = [];

  const tracker = createRunTimeoutTracker({
    runId: 'run-t6',
    timeoutClass: 'chat',
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    onTimeout: (runId, reason) => timeouts.push({ runId, reason }),
    onHeartbeatNotice: (notice) => notices.push(notice),
  });

  assert.equal(clock.activeTimerCount, 2);
  clock.advanceBy(2 * MINUTE_MS);
  tracker.dispose();
  tracker.dispose(); // 幂等

  assert.equal(clock.activeTimerCount, 0);
  assert.equal(tracker.getSnapshot().disposed, true);

  // dispose 之后任何调用或时间推进都不能重新激活定时器或触发回调
  tracker.pause();
  tracker.resume();
  tracker.turnEnded();
  tracker.turnStarted();
  tracker.onOutput();
  clock.advanceBy(60 * MINUTE_MS);

  assert.equal(clock.activeTimerCount, 0);
  assert.equal(timeouts.length, 0);
  assert.equal(notices.length, 0);
});

test('T7 自定义阈值覆盖默认值（timeoutsMs 映射覆盖与单次 timeoutMs 覆盖）', () => {
  const clock = new FakeClock();
  const customMapTimeouts: string[] = [];
  const directTimeouts: string[] = [];
  const fallbackLongTimeouts: string[] = [];

  // 1) 通过 timeoutsMs 覆盖 chat/coding，未覆盖的 long 仍保持默认 120m
  createRunTimeoutTracker({
    runId: 'run-t7-chat',
    timeoutClass: 'chat',
    timeoutsMs: { chat: 90_000, coding: 45_000 },
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    onTimeout: (runId) => customMapTimeouts.push(runId),
  });
  createRunTimeoutTracker({
    runId: 'run-t7-long',
    timeoutClass: 'long',
    timeoutsMs: { chat: 90_000, coding: 45_000 },
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    onTimeout: (runId) => fallbackLongTimeouts.push(runId),
  });
  // 2) 直接传入 timeoutMs，优先级高于 timeoutsMs
  createRunTimeoutTracker({
    runId: 'run-t7-direct',
    timeoutClass: 'coding',
    timeoutsMs: { coding: 45_000 },
    timeoutMs: 12_000,
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    onTimeout: (runId) => directTimeouts.push(runId),
  });

  clock.advanceBy(11_999);
  assert.deepEqual(directTimeouts, []);
  clock.advanceBy(1);
  assert.deepEqual(directTimeouts, ['run-t7-direct']);

  clock.advanceBy(90_000 - 12_000 - 1);
  assert.deepEqual(customMapTimeouts, []);
  clock.advanceBy(1);
  assert.deepEqual(customMapTimeouts, ['run-t7-chat']);
  assert.deepEqual(fallbackLongTimeouts, []);

  clock.advanceBy(120 * MINUTE_MS - 90_000 - 1);
  assert.deepEqual(fallbackLongTimeouts, []);
  clock.advanceBy(1);
  assert.deepEqual(fallbackLongTimeouts, ['run-t7-long']);

  assert.throws(
    () =>
      createRunTimeoutTracker({
        runId: 'invalid',
        timeoutMs: 0,
        onTimeout: () => {},
      }),
    RangeError
  );
});
