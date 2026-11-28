import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AgentAdapterError,
  KNOWN_AGENT_EVENT_TYPES,
  type AgentEvent,
  type AgentStartOptions,
  type PermissionDecision,
  type PermissionRequest,
  type SessionHooks,
} from '../agents/types';
import { FakeAgentAdapter, ManualFakeClock } from '../agents/fakeAgentAdapter';
import { RunEventValidator } from '../agents/runEventValidator';

const makeOpts = (
  hooks: SessionHooks,
  overrides: Partial<AgentStartOptions> = {}
): AgentStartOptions & { hooks: SessionHooks } => ({
  task: {
    taskId: 'task-1',
    goalId: 'goal-1',
    prompt: '实现适配器会话测试',
    workdir: 'H:\\tmp\\wt-1',
    model: 'test-model',
    permission: '需审批',
    ...overrides.task,
  },
  env: overrides.env ?? {},
  args: overrides.args,
  resumeSessionRef: overrides.resumeSessionRef,
  approvalMode: overrides.approvalMode,
  protocolPreference: overrides.protocolPreference,
  hooks,
});

const noopHooks: SessionHooks = {
  onPermissionRequest: async () => ({ behavior: 'deny', message: 'unexpected permission request' }),
};

const ev = (sequence: number, type: string, payload: Record<string, unknown> = {}, at = '2026-11-28T00:00:00.000Z'): AgentEvent => ({
  sequence,
  type,
  at,
  payload,
});

// ---------------------------------------------------------------- 1. Adapter + Session 生命周期（无状态多会话 + 能力/探测 + steer）
test('Adapter + Session 生命周期：无状态并发创建多个独立会话、detect 与 capabilityStatus', async () => {
  const clock = new ManualFakeClock('2026-11-28T01:00:00.000Z');
  const steered: string[] = [];
  const adapter = new FakeAgentAdapter({
    clock,
    capabilities: { steer: true },
    onSteer: (text) => steered.push(text),
  });

  const detected = await adapter.detect({ timeoutMs: 1000 });
  assert.equal(detected.installed, true);
  assert.equal(detected.loginState, 'unknown');

  const capStatus = adapter.capabilityStatus();
  assert.equal(capStatus.headless.status, 'verified');
  assert.equal(capStatus.approvalControl.status, 'verified');
  assert.equal(capStatus.usage.status, 'verified');
  assert.equal(capStatus.steer.status, 'verified');
  assert.equal(capStatus.processTreeKill.status, 'unverified');

  const s1 = await adapter.createSession(
    makeOpts(noopHooks, {
      task: { taskId: 't1', goalId: 'g1', prompt: 'run 1', workdir: 'w1', permission: '只读' },
      approvalMode: 'on_request',
      protocolPreference: 'app-server',
    })
  );
  const s2 = await adapter.createSession(
    makeOpts(noopHooks, {
      task: { taskId: 't2', goalId: 'g1', prompt: 'run 2', workdir: 'w2', permission: '只读' },
      resumeSessionRef: 'thread-prev-42',
      approvalMode: 'full_access',
      protocolPreference: 'agent-sdk',
    })
  );

  assert.equal(s1.pid, null);
  assert.equal(s1.sessionRef, 'fake-session-1');
  assert.equal(s2.sessionRef, 'thread-prev-42');

  await s1.steer('补充上下文');
  assert.deepEqual(steered, ['补充上下文']);

  const validator1 = new RunEventValidator();
  const validator2 = new RunEventValidator();
  const events1: AgentEvent[] = [];
  const events2: AgentEvent[] = [];

  for await (const e of s1.events()) {
    assert.equal(validator1.accept(e).kind, 'accept');
    events1.push(e);
  }
  for await (const e of s2.events()) {
    assert.equal(validator2.accept(e).kind, 'accept');
    events2.push(e);
  }

  assert.equal(validator1.hasEnded, true);
  assert.equal(validator2.hasEnded, true);
  assert.equal(events1[0].at, '2026-11-28T01:00:00.000Z');
  assert.deepEqual(
    events1.map((e) => e.type),
    ['turn.status', 'item.text.delta', 'item.completed', 'artifact.created', 'evidence.created', 'turn.status']
  );

  // 未开启 steer 的适配器应抛 AGENT_UNSUPPORTED
  const noSteerAdapter = new FakeAgentAdapter();
  const s3 = await noSteerAdapter.createSession(makeOpts(noopHooks));
  await assert.rejects(s3.steer('hi'), (err: unknown) => err instanceof AgentAdapterError && err.code === 'AGENT_UNSUPPORTED');
});

// ---------------------------------------------------------------- 2. 新脚本：审批请求（hooks + respondPermission：allow / deny+continue / deny+interrupt）
test('FakeAgentAdapter [approval]：挂起等待 hooks.onPermissionRequest，允许后正常完成', async () => {
  const clock = new ManualFakeClock();
  const adapter = new FakeAgentAdapter({ script: 'approval', clock });

  let capturedReq: PermissionRequest | null = null;
  let resolveDecision!: (d: PermissionDecision) => void;
  const hooks: SessionHooks = {
    onPermissionRequest: (req) => {
      capturedReq = req;
      return new Promise<PermissionDecision>((resolve) => {
        resolveDecision = resolve;
      });
    },
  };

  const session = await adapter.createSession(makeOpts(hooks));
  const collected: AgentEvent[] = [];
  const validator = new RunEventValidator();
  let terminalSucceeded: boolean | undefined;

  const consumePromise = (async () => {
    for await (const e of session.events()) {
      const outcome = validator.accept(e);
      assert.equal(outcome.kind, 'accept');
      if (outcome.kind === 'accept' && outcome.terminal) {
        terminalSucceeded = outcome.terminal.succeeded;
      }
      collected.push(e);
    }
  })();

  // 等待消费协程推进到挂起审批
  for (let i = 0; i < 10 && !capturedReq; i++) {
    await Promise.resolve();
  }
  assert.ok(capturedReq, '应收到 permission.requested 并触发 onPermissionRequest');
  assert.equal(capturedReq!.callId, 'call-approval-1');
  assert.equal(collected.map((e) => e.type).join(','), 'turn.status,item.started,permission.requested');

  resolveDecision({ behavior: 'allow' });
  await consumePromise;

  assert.deepEqual(
    collected.map((e) => e.type),
    ['turn.status', 'item.started', 'permission.requested', 'permission.resolved', 'item.completed', 'turn.status']
  );
  assert.equal(collected[3].payload.decision, 'allow');
  assert.equal(terminalSucceeded, true);
});

test('FakeAgentAdapter [approval]：通过 respondPermission 回传 deny+interrupt=true 中止运行，deny+interrupt=false 退回继续', async () => {
  const clock = new ManualFakeClock();
  const adapter = new FakeAgentAdapter({ script: 'approval', clock });

  // Case A: deny + interrupt = true（via session.respondPermission）
  const hangingHooks: SessionHooks = {
    onPermissionRequest: () => new Promise<PermissionDecision>(() => {}),
  };
  const sAbort = await adapter.createSession(makeOpts(hangingHooks));
  const eventsAbort: AgentEvent[] = [];
  const validatorAbort = new RunEventValidator();
  let abortTerminal: { succeeded: boolean; exitCode: number | null; message?: string } | undefined;

  const pAbort = (async () => {
    for await (const e of sAbort.events()) {
      const out = validatorAbort.accept(e);
      assert.equal(out.kind, 'accept');
      if (out.kind === 'accept' && out.terminal) abortTerminal = out.terminal;
      eventsAbort.push(e);
    }
  })();

  for (let i = 0; i < 10 && eventsAbort.length < 3; i++) {
    await Promise.resolve();
  }
  assert.equal(eventsAbort.at(-1)?.type, 'permission.requested');
  await sAbort.respondPermission('call-approval-1', { behavior: 'deny', message: '禁止删除目录', interrupt: true });
  await pAbort;

  assert.deepEqual(
    eventsAbort.map((e) => e.type),
    ['turn.status', 'item.started', 'permission.requested', 'permission.resolved', 'item.completed', 'turn.status']
  );
  assert.equal(eventsAbort[3].payload.decision, 'deny');
  assert.equal(eventsAbort[3].payload.interrupt, true);
  assert.equal(abortTerminal?.succeeded, false);
  assert.equal(abortTerminal?.exitCode, 1);
  assert.equal(abortTerminal?.message, '禁止删除目录');

  // Case B: deny + interrupt = false（退回修改后继续完成）
  const sContinue = await adapter.createSession(makeOpts(hangingHooks));
  const eventsContinue: AgentEvent[] = [];
  const validatorContinue = new RunEventValidator();
  let continueTerminal: { succeeded: boolean; exitCode: number | null } | undefined;

  const pContinue = (async () => {
    for await (const e of sContinue.events()) {
      const out = validatorContinue.accept(e);
      assert.equal(out.kind, 'accept');
      if (out.kind === 'accept' && out.terminal) continueTerminal = out.terminal;
      eventsContinue.push(e);
    }
  })();

  for (let i = 0; i < 10 && eventsContinue.length < 3; i++) {
    await Promise.resolve();
  }
  await sContinue.respondPermission('call-approval-1', { behavior: 'deny', message: '请改用安全目录', interrupt: false });
  await pContinue;

  assert.deepEqual(
    eventsContinue.map((e) => e.type),
    ['turn.status', 'item.started', 'permission.requested', 'permission.resolved', 'item.completed', 'item.text.delta', 'turn.status']
  );
  assert.equal(continueTerminal?.succeeded, true);
  assert.equal(continueTerminal?.exitCode, 0);

  // Case C: 挂起审批期间被 stop('user', 5000) 中断，不阻塞等待 graceMs
  const sStopped = await adapter.createSession(makeOpts(hangingHooks));
  const eventsStopped: AgentEvent[] = [];
  const pStopped = (async () => {
    for await (const e of sStopped.events()) eventsStopped.push(e);
  })();
  for (let i = 0; i < 10 && eventsStopped.length < 3; i++) {
    await Promise.resolve();
  }
  const resStop = await sStopped.stop('user', 5_000);
  await pStopped;
  assert.deepEqual(resStop, { leaked: [] });
  assert.equal(sStopped.isForceKilled, false);
});

// ---------------------------------------------------------------- 3. 新脚本：用量（多次 usage.delta）
test('FakeAgentAdapter [usage]：输出多次 usage.delta 增量事件并校验通过', async () => {
  const clock = new ManualFakeClock();
  const adapter = new FakeAgentAdapter({ script: 'usage', clock });
  const session = await adapter.createSession(makeOpts(noopHooks));

  const validator = new RunEventValidator();
  const events: AgentEvent[] = [];
  let terminalSucceeded = false;

  for await (const e of session.events()) {
    const out = validator.accept(e);
    assert.equal(out.kind, 'accept');
    if (out.kind === 'accept' && out.terminal) terminalSucceeded = out.terminal.succeeded;
    events.push(e);
  }

  const usages = events.filter((e) => e.type === 'usage.delta');
  assert.equal(usages.length, 3);
  const sumInput = usages.reduce((acc, e) => acc + Number(e.payload.inputTokens), 0);
  const sumCached = usages.reduce((acc, e) => acc + Number(e.payload.cachedInputTokens ?? 0), 0);
  const sumOutput = usages.reduce((acc, e) => acc + Number(e.payload.outputTokens), 0);
  assert.equal(sumInput, 1700);
  assert.equal(sumCached, 500);
  assert.equal(sumOutput, 550);
  assert.equal(usages[2].payload.isFinalAdjustment, true);
  assert.equal(terminalSucceeded, true);
});

// ---------------------------------------------------------------- 4. 新脚本：长时间无输出（全程假时钟，0ms 真实等待）
test('FakeAgentAdapter [long-silence]：全程假时钟推进 240s 后恢复输出并正常结束', async () => {
  const clock = new ManualFakeClock('2026-11-28T02:00:00.000Z');
  const adapter = new FakeAgentAdapter({ script: 'long-silence', silentDelayMs: 240_000, clock });
  const session = await adapter.createSession(makeOpts(noopHooks));

  const validator = new RunEventValidator();
  const events: AgentEvent[] = [];
  let done = false;

  const consumePromise = (async () => {
    for await (const e of session.events()) {
      assert.equal(validator.accept(e).kind, 'accept');
      events.push(e);
    }
    done = true;
  })();

  for (let i = 0; i < 10 && clock.pendingWaiterCount === 0; i++) {
    await Promise.resolve();
  }
  assert.equal(events.length, 2);
  assert.equal(clock.pendingWaiterCount, 1);

  // 推进 180s：仍在静默中
  await clock.advance(180_000);
  assert.equal(done, false);
  assert.equal(events.length, 2);

  // 再推进 60s（总计 240s）：恢复输出并结束
  await clock.advance(60_000);
  await consumePromise;

  assert.equal(done, true);
  assert.deepEqual(
    events.map((e) => e.type),
    ['turn.status', 'item.text.delta', 'heartbeat', 'item.text.delta', 'turn.status']
  );
  assert.equal(events[2].at, '2026-11-28T02:04:00.000Z');
  assert.equal(events[2].payload.silentMs, 240_000);
});

// ---------------------------------------------------------------- 5. 新脚本：非 0 退出
test('FakeAgentAdapter [nonzero-exit]：发射 failed + 非 0 exitCode，终态判定失败', async () => {
  const clock = new ManualFakeClock();
  const adapter = new FakeAgentAdapter({ script: 'nonzero-exit', exitCode: 17, clock });
  const session = await adapter.createSession(makeOpts(noopHooks));

  const validator = new RunEventValidator();
  const events: AgentEvent[] = [];
  let terminal: { succeeded: boolean; exitCode: number | null; message?: string } | undefined;

  for await (const e of session.events()) {
    const out = validator.accept(e);
    assert.equal(out.kind, 'accept');
    if (out.kind === 'accept' && out.terminal) terminal = out.terminal;
    events.push(e);
  }

  assert.deepEqual(
    events.map((e) => e.type),
    ['turn.status', 'item.started', 'item.text.delta', 'item.completed', 'turn.status']
  );
  assert.equal(validator.hasEnded, true);
  assert.equal(terminal?.succeeded, false);
  assert.equal(terminal?.exitCode, 17);
});

// ---------------------------------------------------------------- 6. 新脚本：需强杀（忽略 interrupt，交由上层 stop 强杀）
test('FakeAgentAdapter [force-kill]：忽略 interrupt()，必须由上层 stop(reason, graceMs) 走假时钟强杀', async () => {
  const clock = new ManualFakeClock('2026-11-28T03:00:00.000Z');
  const adapter = new FakeAgentAdapter({
    script: 'force-kill',
    clock,
    pid: 4242,
    leakedPidsOnForceKill: [],
  });
  const session = await adapter.createSession(makeOpts(noopHooks));
  assert.equal(session.pid, 4242);

  const validator = new RunEventValidator();
  const events: AgentEvent[] = [];
  let streamExited = false;

  const consumePromise = (async () => {
    for await (const e of session.events()) {
      assert.equal(validator.accept(e).kind, 'accept');
      events.push(e);
    }
    streamExited = true;
  })();

  for (let i = 0; i < 10 && events.length < 2; i++) {
    await Promise.resolve();
  }
  assert.deepEqual(
    events.map((e) => e.type),
    ['turn.status', 'item.started']
  );

  // 调用协议层 interrupt()：该脚本忽略 interrupt，事件流不会结束
  await session.interrupt();
  await clock.advance(1_000);
  assert.equal(streamExited, false);
  assert.equal(validator.hasEnded, false);

  // 交由上层调用 stop('timeout', 5000)：等待 graceMs 后强杀
  const stopPromise = session.stop('timeout', 5_000);
  for (let i = 0; i < 10 && clock.pendingWaiterCount === 0; i++) {
    await Promise.resolve();
  }
  await clock.advance(4_999);
  assert.equal(streamExited, false);

  await clock.advance(1);
  const stopResult = await stopPromise;
  await consumePromise;

  assert.deepEqual(stopResult, { leaked: [] });
  assert.equal(streamExited, true);
  assert.equal(validator.hasEnded, false, '被强杀的会话流直接中断，不会发射 completed');
});

// ---------------------------------------------------------------- 7. RunEventValidator：新事件正反例 & 未知事件保留策略
test('RunEventValidator：扩展事件类型清单与 §5.2 对齐，正反例校验严格生效', () => {
  assert.deepEqual([...KNOWN_AGENT_EVENT_TYPES], [
    'turn.status',
    'item.text.delta',
    'item.started',
    'item.completed',
    'permission.requested',
    'permission.resolved',
    'usage.delta',
    'artifact.created',
    'evidence.created',
    'heartbeat',
  ]);

  // 正例：覆盖 Codex/Claude 两家形态的归一化事件
  const v = new RunEventValidator();
  assert.equal(v.accept(ev(1, 'turn.status', { status: 'started' })).kind, 'accept');
  assert.equal(v.accept(ev(2, 'item.text.delta', { channel: 'reasoning_summary', text: '思考中' })).kind, 'accept');
  assert.equal(v.accept(ev(3, 'item.started', { itemId: 'cmd-1', kind: 'command', title: 'npm test' })).kind, 'accept');
  assert.equal(v.accept(ev(4, 'item.started', { itemId: 'fc-1', kind: 'file_change' })).kind, 'accept');
  assert.equal(v.accept(ev(5, 'item.started', { itemId: 'tl-1', kind: 'tool' })).kind, 'accept');
  assert.equal(v.accept(ev(6, 'item.started', { itemId: 'msg-1', kind: 'message' })).kind, 'accept');
  assert.equal(
    v.accept(ev(7, 'permission.requested', { callId: 'c1', tool: 'Write', paths: ['a.txt'], raw: { id: 7 } })).kind,
    'accept'
  );
  assert.equal(v.accept(ev(8, 'permission.resolved', { callId: 'c1', decision: 'auto' })).kind, 'accept');
  assert.equal(
    v.accept(ev(9, 'permission.resolved', { callId: 'c2', decision: { behavior: 'deny', message: '拒绝' } })).kind,
    'accept'
  );
  assert.equal(
    v.accept(ev(10, 'usage.delta', { model: 'gpt-5', inputTokens: 100, cachedInputTokens: 20, outputTokens: 50, source: 'agent_event' })).kind,
    'accept'
  );
  assert.equal(v.accept(ev(11, 'item.completed', { itemId: 'cmd-1', kind: 'command', status: 'completed' })).kind, 'accept');
  assert.equal(v.accept(ev(12, 'heartbeat', { silentMs: 180000 })).kind, 'accept');
  const end = v.accept(ev(13, 'turn.status', { status: 'completed', exitCode: 0 }));
  assert.equal(end.kind, 'accept');
  assert.equal(end.kind === 'accept' && end.terminal?.succeeded, true);

  // 反例：必填字段缺失或类型非法均 reject
  const badCases: Array<[string, AgentEvent]> = [
    ['turn.status 非法 status', ev(1, 'turn.status', { status: 'paused' })],
    ['turn.status 非整数 exitCode', ev(1, 'turn.status', { status: 'completed', exitCode: 1.5 })],
    ['item.text.delta 缺 text', ev(1, 'item.text.delta', { channel: 'assistant' })],
    ['item.text.delta 非法 channel', ev(1, 'item.text.delta', { channel: 'system', text: 'hi' })],
    ['item.started 缺 itemId', ev(1, 'item.started', { kind: 'command' })],
    ['item.started 非法 kind', ev(1, 'item.started', { itemId: 'i1', kind: 'unknown_kind' })],
    ['item.completed 缺 itemId', ev(1, 'item.completed', { kind: 'tool' })],
    ['item.completed 非法 status', ev(1, 'item.completed', { itemId: 'i1', kind: 'tool', status: 'running' })],
    ['permission.requested 缺 callId', ev(1, 'permission.requested', { tool: 'Bash' })],
    ['permission.requested 缺 tool', ev(1, 'permission.requested', { callId: 'c1' })],
    ['permission.requested 非法 paths', ev(1, 'permission.requested', { callId: 'c1', tool: 'Write', paths: [123] })],
    ['permission.resolved 缺 callId', ev(1, 'permission.resolved', { decision: 'allow' })],
    ['permission.resolved 非法 decision', ev(1, 'permission.resolved', { callId: 'c1', decision: 'maybe' })],
    ['permission.resolved deny 对象缺 message', ev(1, 'permission.resolved', { callId: 'c1', decision: { behavior: 'deny' } })],
    ['usage.delta 缺 model', ev(1, 'usage.delta', { inputTokens: 1, outputTokens: 1, source: 'agent_event' })],
    ['usage.delta 负数 inputTokens', ev(1, 'usage.delta', { model: 'm', inputTokens: -1, outputTokens: 1, source: 'agent_event' })],
    ['usage.delta NaN outputTokens', ev(1, 'usage.delta', { model: 'm', inputTokens: 1, outputTokens: Number.NaN, source: 'agent_event' })],
    ['usage.delta 缺 source', ev(1, 'usage.delta', { model: 'm', inputTokens: 1, outputTokens: 1 })],
    ['artifact.created 缺 content', ev(1, 'artifact.created', { name: 'a', kind: 'diff' })],
    ['evidence.created 缺 type', ev(1, 'evidence.created', { name: 'e', content: 'x' })],
    ['heartbeat 负数 silentMs', ev(1, 'heartbeat', { silentMs: -5 })],
    ['信封缺 at', ev(1, 'heartbeat', {}, '')],
  ];

  for (const [label, badEv] of badCases) {
    const validator = new RunEventValidator();
    const res = validator.accept(badEv);
    assert.equal(res.kind, 'reject', `${label} 应被拒绝，实际：${JSON.stringify(res)}`);
  }
});

test('RunEventValidator：未知事件类型保留原文并标记 unknown=true，不丢弃且不中断运行', () => {
  const v = new RunEventValidator();
  assert.equal(v.accept(ev(1, 'turn.status', { status: 'started' })).kind, 'accept');

  const rawUnknown = ev(2, 'codex.remoteControl.status', { status: 'disabled', nested: { flag: true } });
  const diag = v.accept(rawUnknown);
  assert.equal(diag.kind, 'diagnostic');
  if (diag.kind === 'diagnostic') {
    assert.equal(diag.unknown, true);
    assert.deepEqual(diag.event, rawUnknown);
  }
  assert.equal(v.hasEnded, false);

  const end = v.accept(ev(3, 'turn.status', { status: 'completed', exitCode: 0 }));
  assert.equal(end.kind, 'accept');
  assert.equal(end.kind === 'accept' && end.terminal?.succeeded, true);
});
