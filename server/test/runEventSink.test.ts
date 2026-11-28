import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentEvent } from '../agents/types';
import { FakeAgentAdapter, ManualFakeClock as AdapterFakeClock } from '../agents/fakeAgentAdapter';
import {
  DEFAULT_LOG_BUFFER_SIZE,
  DEFAULT_LOG_FLUSH_INTERVAL_MS,
  createRunEventSink,
  type ProjectedRunStep,
  type ProjectedRunUsage,
  type RunLogChunk,
  type TimerClearTimeout,
  type TimerHandle,
  type TimerSetTimeout,
} from '../orchestrator/runEventSink';

class FakeTimerClock {
  private currentMs: number;
  private nextId = 1;
  private readonly timers = new Map<number, { fireAt: number; fn: () => void }>();

  constructor(initialMs = Date.parse('2026-11-28T00:00:00.000Z')) {
    this.currentMs = initialMs;
  }

  now = (): number => this.currentMs;

  nowIso = (): string => new Date(this.currentMs).toISOString();

  setTimeoutFn: TimerSetTimeout = (fn, ms) => {
    const id = this.nextId++;
    this.timers.set(id, { fireAt: this.currentMs + Math.max(0, ms), fn });
    return id as unknown as TimerHandle;
  };

  clearTimeoutFn: TimerClearTimeout = (handle) => {
    this.timers.delete(handle as unknown as number);
  };

  get activeTimers(): number {
    return this.timers.size;
  }

  advanceBy(ms: number): void {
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

function makeEvent(
  sequence: number,
  type: string,
  payload: Record<string, unknown>,
  at = '2026-11-28T00:00:00.000Z'
): AgentEvent {
  return { sequence, type, at, payload };
}

test('T1 1 万条 item.text.delta（FakeAgentAdapter 风格脚本）：100ms 合并节流、上屏延迟 ≤ 1 秒、≤8KB 切分', async () => {
  const clock = new FakeTimerClock();
  const adapterClock = new AdapterFakeClock('2026-11-28T00:00:00.000Z');
  const adapter = new FakeAgentAdapter({
    clock: adapterClock,
    script: () => {
      const list: Array<Omit<AgentEvent, 'at'>> = [{ sequence: 1, type: 'turn.status', payload: { status: 'started' } }];
      for (let i = 1; i <= 10_000; i += 1) {
        list.push({
          sequence: i + 1,
          type: 'item.text.delta',
          payload: { channel: 'assistant', itemId: 'msg-burst', text: `line-${i}: ok\n` },
        });
      }
      list.push({ sequence: 10_002, type: 'turn.status', payload: { status: 'completed', exitCode: 0 } });
      return list;
    },
  });

  const session = await adapter.createSession({
    task: {
      taskId: 'task-10k',
      goalId: 'goal-10k',
      prompt: '压测 1 万条日志增量',
      workdir: 'H:\\tmp\\wt',
      permission: '只读',
    },
    env: {},
    hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
  });

  const emittedLogs: Array<{ chunk: RunLogChunk; visibleAtMs: number }> = [];
  const sink = createRunEventSink({
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    emitLog: (_runId, chunk) => {
      // 模拟通过 emitLog 投递到前端 SSE 通道的即时可见时刻
      emittedLogs.push({ chunk, visibleAtMs: clock.now() });
    },
  });

  const enqueuedAtBySeq = new Map<number, number>();
  let deltaCount = 0;

  for await (const ev of session.events()) {
    const consumeAt = clock.now();
    const res = sink.consume('run-10k', ev);
    if (ev.type === 'item.text.delta') {
      deltaCount += 1;
      assert.equal(res.kind, 'log_buffered');
      enqueuedAtBySeq.set(ev.sequence, consumeAt);
      // 每 1000 条推进 20ms，模拟高频流式到达跨越多个节流窗口
      if (deltaCount % 1000 === 0) {
        clock.advanceBy(20);
      }
    } else {
      assert.equal(res.kind, 'ignored');
    }
  }

  assert.equal(deltaCount, 10_000);
  // 最后一个窗口尚未到期，推进 100ms 触发最后一次合并上屏
  clock.advanceBy(DEFAULT_LOG_FLUSH_INTERVAL_MS);

  assert.ok(emittedLogs.length > 0, '应输出合并后的 run.log chunk');
  assert.ok(emittedLogs.length < 100, `1 万条日志应按 100ms 窗口合并（实际 emitLog 次数=${emittedLogs.length}）`);

  const coveredSeqs = new Set<number>();
  for (const item of emittedLogs) {
    assert.ok(item.chunk.byteLength <= 8 * 1024, `单个 chunk 不应超过 8KB，实际 ${item.chunk.byteLength}`);
    assert.equal(item.chunk.sseEvent.event, 'run.log');
    assert.equal(item.chunk.sseEvent.data.runId, 'run-10k');
    assert.equal(item.chunk.sseEvent.data.stream, 'assistant');
    for (const srcSeq of item.chunk.sourceSequences) {
      coveredSeqs.add(srcSeq);
      const enqueuedAt = enqueuedAtBySeq.get(srcSeq)!;
      const latencyMs = item.visibleAtMs - enqueuedAt;
      assert.ok(latencyMs >= 0 && latencyMs <= 1000, `上屏延迟应 ≤ 1000ms，seq=${srcSeq} 实际=${latencyMs}ms`);
    }
  }
  assert.equal(coveredSeqs.size, 10_000, '1 万条增量应全部无遗漏进入已发布 chunk');

  const mergedText = emittedLogs.map((x) => x.chunk.chunk).join('');
  assert.ok(mergedText.includes('line-1: ok\n'));
  assert.ok(mergedText.includes('line-10000: ok\n'));
});

test('T2 item.started / item.completed → projectStep：kind/title/status/detail_json 映射与重复投影幂等 seq', () => {
  const steps: ProjectedRunStep[] = [];
  const sink = createRunEventSink({
    projectStep: (_runId, step) => steps.push(step),
  });

  // 1. item.started（command）
  sink.consume(
    'run-step-1',
    makeEvent(
      2,
      'item.started',
      { itemId: 'cmd-1', kind: 'command', title: '运行测试 Authorization: Bearer secret123', detail: { cmd: 'npm test', apiKey: 'sk-1234567890' } },
      '2026-11-28T00:00:01.000Z'
    )
  );
  // 2. 重复投影同一 item.started：保持相同的 seq=1 与 startedAt
  sink.consume(
    'run-step-1',
    makeEvent(
      2,
      'item.started',
      { itemId: 'cmd-1', kind: 'command', title: '运行测试 Authorization: Bearer secret123', detail: { cmd: 'npm test' } },
      '2026-11-28T00:00:01.500Z'
    )
  );
  // 3. item.completed（复用 seq=1，补齐 endedAt，且继承 title）
  sink.consume(
    'run-step-1',
    makeEvent(
      3,
      'item.completed',
      { itemId: 'cmd-1', kind: 'command', status: 'failed', detail: { exitCode: 2 }, summary: '测试失败' },
      '2026-11-28T00:00:04.000Z'
    )
  );
  // 4. 未经 item.started 直接来的 item.completed（如 DEFAULT_FAKE_SCRIPT）：分配 seq=2
  sink.consume(
    'run-step-1',
    makeEvent(
      4,
      'item.completed',
      { itemId: 'fc-1', kind: 'file_change', detail: { path: 'a.ts' } },
      '2026-11-28T00:00:05.000Z'
    )
  );

  assert.equal(steps.length, 4);

  assert.equal(steps[0].seq, 1);
  assert.equal(steps[0].kind, 'command');
  assert.equal(steps[0].status, 'running');
  assert.equal(steps[0].startedAt, '2026-11-28T00:00:01.000Z');
  assert.equal(steps[0].endedAt, null);
  assert.ok(!steps[0].title.includes('secret123'), 'title 应经过脱敏');
  assert.ok(!steps[0].detailJson.includes('sk-1234567890'), 'detail_json 应经过脱敏');

  assert.equal(steps[1].seq, 1, '重复投影同一事件应复用同一 seq 满足 UNIQUE(run_id, seq)');
  assert.equal(steps[1].startedAt, '2026-11-28T00:00:01.000Z');

  assert.equal(steps[2].seq, 1);
  assert.equal(steps[2].status, 'failed');
  assert.equal(steps[2].startedAt, '2026-11-28T00:00:01.000Z');
  assert.equal(steps[2].endedAt, '2026-11-28T00:00:04.000Z');
  assert.equal(steps[2].sseEvent.event, 'run.step');
  assert.deepEqual(steps[2].sseEvent.data, {
    runId: 'run-step-1',
    step: { seq: 1, kind: 'command', title: steps[2].title, status: 'failed' },
  });
  const parsedDetail = JSON.parse(steps[2].detailJson);
  assert.equal(parsedDetail.itemId, 'cmd-1');
  assert.equal(parsedDetail.summary, '测试失败');
  assert.deepEqual(parsedDetail.detail, { exitCode: 2 });

  assert.equal(steps[3].seq, 2);
  assert.equal(steps[3].kind, 'file_change');
  assert.equal(steps[3].title, '变更文件');
  assert.equal(steps[3].status, 'completed');
  assert.equal(steps[3].startedAt, '2026-11-28T00:00:05.000Z');
  assert.equal(steps[3].endedAt, '2026-11-28T00:00:05.000Z');
});

test('T3 usage.delta → emitUsage 参数正确，且不影响非投影类型（turn.status/permission/artifact/evidence/heartbeat）', () => {
  const usages: ProjectedRunUsage[] = [];
  const steps: ProjectedRunStep[] = [];
  const logs: RunLogChunk[] = [];
  const clock = new FakeTimerClock();

  const sink = createRunEventSink({
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    projectStep: (_runId, s) => steps.push(s),
    emitLog: (_runId, c) => logs.push(c),
    emitUsage: (_runId, u) => usages.push(u),
    resolveCostRmb: ({ inputTokens, outputTokens }) => Number(((inputTokens * 0.001 + outputTokens * 0.002) / 1000).toFixed(6)),
  });

  // 已被 runService / RunSupervisor 处理的事件应返回 ignored 且不触发任何回调
  for (const [idx, type] of [
    'turn.status',
    'permission.requested',
    'permission.resolved',
    'artifact.created',
    'evidence.created',
    'heartbeat',
    'unknown.custom.event',
  ].entries()) {
    const res = sink.consume('run-u', makeEvent(idx + 1, type, { status: 'running' }));
    assert.equal(res.kind, 'ignored');
  }
  clock.advanceBy(1000);
  assert.equal(steps.length, 0);
  assert.equal(logs.length, 0);
  assert.equal(usages.length, 0);

  sink.consume(
    'run-u',
    makeEvent(8, 'usage.delta', {
      model: 'gpt-5',
      inputTokens: 1200,
      cachedInputTokens: 300,
      outputTokens: 150,
      source: 'agent_event',
      costUsd: 0.01,
    })
  );
  sink.consume(
    'run-u',
    makeEvent(9, 'usage.delta', {
      model: 'gpt-5',
      inputTokens: 100,
      outputTokens: 50,
      source: 'agent_event',
      isFinalAdjustment: true,
    })
  );

  assert.equal(usages.length, 2);
  assert.equal(usages[0].totalTokens, 1350);
  assert.equal(usages[0].cachedInputTokens, 300);
  assert.equal(usages[0].costUsd, 0.01);
  assert.equal(usages[0].costRmb, 0.0015);
  assert.equal(usages[0].sseEvent.event, 'run.usage');
  assert.deepEqual(usages[0].sseEvent.data, {
    runId: 'run-u',
    tokens: 1350,
    inputTokens: 1200,
    cachedInputTokens: 300,
    outputTokens: 150,
    model: 'gpt-5',
    costRmb: 0.0015,
    source: 'agent_event',
    isFinalAdjustment: false,
  });

  assert.deepEqual(usages[1].cumulative, {
    inputTokens: 1300,
    cachedInputTokens: 300,
    outputTokens: 200,
    totalTokens: 1500,
  });
  assert.equal(usages[1].isFinalAdjustment, true);
});

test('T4 环形缓冲超过 logBufferSize 后挤出最早记录，getLogs(runId, afterSeq) 精确切片且不返回已挤出记录', () => {
  const clock = new FakeTimerClock();
  const emitted: RunLogChunk[] = [];
  const sink = createRunEventSink({
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    logBufferSize: 5,
    logFlushIntervalMs: 50,
    emitLog: (_runId, chunk) => emitted.push(chunk),
  });

  // 默认配置常量检查
  assert.equal(DEFAULT_LOG_BUFFER_SIZE, 2000);
  assert.equal(DEFAULT_LOG_FLUSH_INTERVAL_MS, 100);

  // 制造 8 个独立窗口，产生 seq 1..8 共 8 条 log chunk（容量 5，应只保留 4..8）
  for (let i = 1; i <= 8; i += 1) {
    sink.consume('run-ring', makeEvent(i, 'item.text.delta', { channel: 'assistant', text: `chunk-${i}` }));
    clock.advanceBy(50);
  }

  assert.equal(emitted.length, 8);
  assert.deepEqual(
    sink.getLogs('run-ring', 0).map((c) => c.seq),
    [4, 5, 6, 7, 8]
  );
  // afterSeq 精确过滤：不多不少
  assert.deepEqual(
    sink.getLogs('run-ring', 5).map((c) => ({ seq: c.seq, chunk: c.chunk })),
    [
      { seq: 6, chunk: 'chunk-6' },
      { seq: 7, chunk: 'chunk-7' },
      { seq: 8, chunk: 'chunk-8' },
    ]
  );
  assert.deepEqual(sink.getLogs('run-ring', 8), []);
  // afterSeq 落在已被挤出的区域（如 2），只返回缓冲区内现存的 4..8
  assert.deepEqual(
    sink.getLogs('run-ring', 2).map((c) => c.seq),
    [4, 5, 6, 7, 8]
  );
  // 不同 runId 互不干扰
  assert.deepEqual(sink.getLogs('other-run', 0), []);
});

test('T5 默认 logBufferSize=2000 溢出淘汰、多 channel 不混拼与 dispose() 彻底清理状态', () => {
  const clock = new FakeTimerClock();
  const sink = createRunEventSink({
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
  });

  // 2005 个窗口：验证默认上限 2000
  for (let i = 1; i <= 2005; i += 1) {
    sink.consume('run-2k', makeEvent(i, 'item.text.delta', { channel: 'assistant', text: `m${i}` }));
    clock.advanceBy(DEFAULT_LOG_FLUSH_INTERVAL_MS);
  }
  const logs2k = sink.getLogs('run-2k', 0);
  assert.equal(logs2k.length, 2000);
  assert.equal(logs2k[0].seq, 6);
  assert.equal(logs2k[logs2k.length - 1].seq, 2005);

  // 同窗口内不同 channel 不混拼；pending 定时器在 dispose 时取消
  sink.consume('run-dispose', makeEvent(1, 'item.started', { itemId: 's1', kind: 'tool', title: '步1' }));
  sink.consume('run-dispose', makeEvent(2, 'item.text.delta', { channel: 'reasoning_summary', text: '思考1' }));
  sink.consume('run-dispose', makeEvent(3, 'item.text.delta', { channel: 'assistant', text: '回答1' }));
  assert.equal(clock.activeTimers, 1);

  const flushed = sink.flushLogs('run-dispose');
  assert.equal(flushed.length, 2);
  assert.equal(flushed[0].stream, 'reasoning_summary');
  assert.equal(flushed[0].chunk, '思考1');
  assert.equal(flushed[1].stream, 'assistant');
  assert.equal(flushed[1].chunk, '回答1');
  assert.equal(clock.activeTimers, 0);

  // 再次入队但未 flush，直接 dispose 应清定时器与全部内存状态
  sink.consume('run-dispose', makeEvent(4, 'item.text.delta', { channel: 'assistant', text: '未刷出' }));
  assert.equal(clock.activeTimers, 1);
  sink.dispose('run-dispose');
  assert.equal(clock.activeTimers, 0);
  assert.deepEqual(sink.getLogs('run-dispose', 0), []);
  assert.deepEqual(sink.getStats('run-dispose'), {
    bufferedLogs: 0,
    pendingDeltas: 0,
    stepCount: 0,
    lastLogSeq: 0,
  });

  // dispose 后重新消费同一 runId，seq 从 1 重新计数，不复用旧状态
  const stepRes = sink.consume('run-dispose', makeEvent(1, 'item.started', { itemId: 's1', kind: 'tool', title: '新步1' }));
  assert.equal(stepRes.kind, 'step');
  if (stepRes.kind === 'step') {
    assert.equal(stepRes.step.seq, 1);
  }
  sink.consume('run-dispose', makeEvent(2, 'item.text.delta', { channel: 'assistant', text: '新日志' }));
  clock.advanceBy(DEFAULT_LOG_FLUSH_INTERVAL_MS);
  const afterDisposeLogs = sink.getLogs('run-dispose', 0);
  assert.equal(afterDisposeLogs.length, 1);
  assert.equal(afterDisposeLogs[0].seq, 1);
  assert.equal(afterDisposeLogs[0].chunk, '新日志');
});

test('T6 纯函数边界检查：runEventSink.ts 不直接 import 数据库驱动、outbox 或 eventHub', () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const sinkPath = path.resolve(testDir, '../orchestrator/runEventSink.ts');
  const source = fs.readFileSync(sinkPath, 'utf8');

  assert.doesNotMatch(source, /\bbetter-sqlite3\b/);
  assert.doesNotMatch(source, /\bnode:sqlite\b/);
  assert.doesNotMatch(source, /\bdb\/driver\b/);
  assert.doesNotMatch(source, /\bevents\/outbox\b/);
  assert.doesNotMatch(source, /\bevents\/eventHub\b/);
  assert.doesNotMatch(source, /\bevents\/stateEvents\b/);
});
