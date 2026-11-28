import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunEventValidator } from '../agents/runEventValidator';
import type { AgentEvent } from '../agents/types';
import {
  createAppServerDecoder,
  createExecJsonDecoder,
  decodeAppServerLines,
  decodeCodexAsyncStream,
  decodeCodexJsonl,
  detectCodexProtocolFromText,
} from '../agents/codex/codexProtocol';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(TEST_DIR, '..', 'agents', 'codex', 'fixtures');

const APP_SERVER_FIXTURES = [
  'appserver-basic.jsonl',
  'appserver-interrupt.jsonl',
  'appserver-approval-allow.jsonl',
  'appserver-approval-decline.jsonl',
  'appserver-approval-delay60.jsonl',
  'appserver-approval-filechange.jsonl',
  'p2b-vr210-codex-clean.jsonl',
  'p2b-vr210-codex-strict.jsonl',
  'p2b-vr211-codex-c.jsonl',
  'p2b-vr211-codex-c2.jsonl',
] as const;

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

function validateAllEvents(events: AgentEvent[]) {
  const validator = new RunEventValidator();
  const accepted: AgentEvent[] = [];
  const unknownEvents: AgentEvent[] = [];
  let terminal: { succeeded: boolean; exitCode: number | null; message?: string } | undefined;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    assert.equal(ev.sequence, i + 1, `sequence 应严格递增（期望 ${i + 1}，实际 ${ev.sequence}）`);
    assert.ok(typeof ev.at === 'string' && ev.at.length > 0, 'at 必须是非空字符串');
    assert.ok(typeof ev.type === 'string' && ev.type.length > 0, 'type 必须是非空字符串');
    assert.equal(typeof ev.payload, 'object');
    assert.notEqual(ev.payload, null);

    const outcome = validator.accept(ev);
    assert.notEqual(
      outcome.kind,
      'reject',
      `平台事件校验不应拒绝任何解码输出：type=${ev.type}, payload=${JSON.stringify(ev.payload)}, reason=${outcome.kind === 'reject' ? outcome.reason : ''}`
    );
    if (outcome.kind === 'accept') {
      accepted.push(ev);
      if (outcome.terminal) terminal = outcome.terminal;
    } else if (outcome.kind === 'diagnostic') {
      assert.equal(outcome.unknown, true);
      unknownEvents.push(ev);
    }
  }

  return { validator, accepted, unknownEvents, terminal };
}

test('app-server 全量 fixture 回放：信封/sequence/RunEventValidator 全部合法且无解码错误', () => {
  for (const fixtureName of APP_SERVER_FIXTURES) {
    const text = readFixture(fixtureName);
    const decoded = decodeCodexJsonl(text);

    assert.equal(decoded.protocol, 'app-server', `${fixtureName} 应识别为 app-server`);
    assert.deepEqual(decoded.diagnostics, [], `${fixtureName} 不应产生解码诊断`);
    assert.ok(decoded.events.length > 0, `${fixtureName} 应产出平台事件`);

    const { validator, terminal } = validateAllEvents(decoded.events);
    assert.equal(validator.hasEnded, true, `${fixtureName} 必须有唯一终态事件`);
    assert.ok(terminal, `${fixtureName} 必须产出 terminal 结果`);

  // 关键顺序：首个 turn.status 必为 started，且在 item.started / item.completed 之前，终态 turn.status 在最后
    const firstTurnIdx = decoded.events.findIndex((e) => e.type === 'turn.status');
    assert.ok(firstTurnIdx >= 0);
    assert.equal(decoded.events[firstTurnIdx].payload.status, 'started', `${fixtureName} 首个 turn.status 应为 started`);

    const lastEv = decoded.events[decoded.events.length - 1];
    assert.equal(lastEv.type, 'turn.status', `${fixtureName} 末条事件应为 turn.status`);
    assert.ok(
      lastEv.payload.status === 'completed' || lastEv.payload.status === 'failed',
      `${fixtureName} 末条 turn.status 应为终态`
    );

    if (fixtureName === 'appserver-basic.jsonl') {
      // 显式核对：未知运行时事件保留且标 unknown；非运行配置/启动事件已忽略
      assert.ok(decoded.events.some((e) => e.type === 'codex.thread.started' && e.payload.unknown === true));
      assert.ok(decoded.events.some((e) => e.type === 'codex.item.reasoning.summaryPartAdded' && e.payload.unknown === true));
      assert.ok(decoded.events.some((e) => e.type === 'codex.item.commandExecution.outputDelta' && e.payload.unknown === true));
      assert.ok(decoded.events.some((e) => e.type === 'codex.hook.started' && e.payload.unknown === true));
      assert.ok(decoded.events.some((e) => e.type === 'codex.hook.completed' && e.payload.unknown === true));
      assert.ok(decoded.events.some((e) => e.type === 'codex.remoteControl.status.changed' && e.payload.unknown === true));
      assert.ok(decoded.events.some((e) => e.type === 'item.text.delta' && e.payload.channel === 'reasoning_summary'));
      assert.ok(decoded.events.some((e) => e.type === 'item.text.delta' && e.payload.channel === 'assistant'));
      assert.ok(decoded.events.some((e) => e.type === 'turn.status' && e.payload.status === 'running' && e.payload.message === 'waitingOnApproval'));
      assert.ok(!decoded.events.some((e) => e.type.includes('configWarning') || e.type.includes('mcpServer') || e.type.includes('readState') || e.type.includes('initialize')));
    }

    if (fixtureName !== 'p2b-vr211-codex-c.jsonl' && fixtureName !== 'appserver-interrupt.jsonl') {
      const firstItemStarted = decoded.events.findIndex((e) => e.type === 'item.started');
      const firstItemCompleted = decoded.events.findIndex((e) => e.type === 'item.completed');
      assert.ok(firstItemStarted > firstTurnIdx, `${fixtureName}: item.started 应在 turn.started 之后`);
      assert.ok(firstItemCompleted > firstItemStarted, `${fixtureName}: item.completed 应在 item.started 之后`);
      assert.equal(terminal?.succeeded, true, `${fixtureName} 应判定成功`);
    }
  }
});

test('app-server 审批回放：allow / decline / delay60 / filechange / vr210 / vr211-c2 全部精确关联 callId 与路径', () => {
  // 1. allow
  {
    const res = decodeCodexJsonl(readFixture('appserver-approval-allow.jsonl'));
    const reqs = res.events.filter((e) => e.type === 'permission.requested');
    const ress = res.events.filter((e) => e.type === 'permission.resolved');
    assert.equal(reqs.length, 1);
    assert.equal(ress.length, 1);
    assert.equal(reqs[0].payload.tool, 'commandExecution');
    assert.equal(reqs[0].payload.callId, ress[0].payload.callId);
    assert.equal(ress[0].payload.decision, 'allow');
    assert.equal(res.events.at(-1)?.payload.status, 'completed');
    assert.equal(res.events.at(-1)?.payload.exitCode, 0);
  }

  // 2. decline（拒绝后命令 item.completed 状态为 failed/declined，turn 仍可继续说明原因并完成）
  {
    const res = decodeCodexJsonl(readFixture('appserver-approval-decline.jsonl'));
    const reqs = res.events.filter((e) => e.type === 'permission.requested');
    const ress = res.events.filter((e) => e.type === 'permission.resolved');
    assert.equal(reqs.length, 1);
    assert.equal(ress.length, 1);
    assert.equal(reqs[0].payload.callId, ress[0].payload.callId);
    assert.equal(ress[0].payload.decision, 'deny');
    const declinedItem = res.events.find(
      (e) => e.type === 'item.completed' && e.payload.itemId === reqs[0].payload.callId
    );
    assert.equal(declinedItem?.payload.status, 'failed');
    assert.equal((declinedItem?.payload.detail as Record<string, unknown>)?.rawStatus, 'declined');
  }

  // 3. delay60（两次 commandExecution 审批）
  {
    const res = decodeCodexJsonl(readFixture('appserver-approval-delay60.jsonl'));
    const reqs = res.events.filter((e) => e.type === 'permission.requested');
    const ress = res.events.filter((e) => e.type === 'permission.resolved');
    assert.equal(reqs.length, 2);
    assert.equal(ress.length, 2);
    assert.equal(reqs[0].payload.callId, ress[0].payload.callId);
    assert.equal(reqs[1].payload.callId, ress[1].payload.callId);
    assert.equal(ress[0].payload.decision, 'allow');
    assert.equal(ress[1].payload.decision, 'allow');
    assert.ok(res.events.some((e) => e.type === 'codex.item.commandExecution.outputDelta'));
  }

  // 4. filechange / vr210（按 itemId 从前置 item/started 关联出 paths）
  for (const name of ['appserver-approval-filechange.jsonl', 'p2b-vr210-codex-clean.jsonl', 'p2b-vr210-codex-strict.jsonl']) {
    const res = decodeCodexJsonl(readFixture(name));
    const reqs = res.events.filter((e) => e.type === 'permission.requested');
    const ress = res.events.filter((e) => e.type === 'permission.resolved');
    assert.ok(reqs.length >= 1);
    assert.equal(reqs.length, ress.length);
    for (let i = 0; i < reqs.length; i++) {
      assert.equal(reqs[i].payload.tool, 'fileChange');
      assert.equal(reqs[i].payload.callId, ress[i].payload.callId);
      assert.equal(ress[i].payload.decision, 'allow');
      assert.ok(
        Array.isArray(reqs[i].payload.paths) && (reqs[i].payload.paths as string[]).length > 0,
        `${name} fileChange 审批应从 item/started 关联出 paths`
      );
    }
    assert.ok(res.events.some((e) => e.type === 'artifact.created' && e.payload.kind === 'diff'));
  }

  // 5. vr211-codex-c2（3 次 commandExecution 全部 decline + account/rateLimits/updated）
  {
    const res = decodeCodexJsonl(readFixture('p2b-vr211-codex-c2.jsonl'));
    const reqs = res.events.filter((e) => e.type === 'permission.requested');
    const ress = res.events.filter((e) => e.type === 'permission.resolved');
    assert.equal(reqs.length, 3);
    assert.equal(ress.length, 3);
    assert.ok(ress.every((r) => r.payload.decision === 'deny'));
    assert.ok(res.events.some((e) => e.type === 'codex.account.rateLimits.updated'));
  }
});

test('app-server 用量回放：usage.delta 携带 thread/start.model 且 last 累加与 total 完全对账', () => {
  const usageFixtures = [
    'appserver-basic.jsonl',
    'appserver-approval-allow.jsonl',
    'appserver-approval-decline.jsonl',
    'appserver-approval-delay60.jsonl',
    'appserver-approval-filechange.jsonl',
    'p2b-vr210-codex-clean.jsonl',
    'p2b-vr210-codex-strict.jsonl',
    'p2b-vr211-codex-c2.jsonl',
  ];

  for (const name of usageFixtures) {
    const res = decodeCodexJsonl(readFixture(name));
    assert.equal(res.state?.protocol, 'app-server');
    if (res.state?.protocol !== 'app-server') continue;

    assert.equal(res.state.model, 'workbuddy-ai/deepseek-v4.1-flash-sg');
    assert.equal(res.state.usageReconciliation.checked, true);
    assert.equal(res.state.usageReconciliation.matched, true, `${name} last 累加应与末条 total 一致`);

    const usageEvents = res.events.filter((e) => e.type === 'usage.delta');
    assert.ok(usageEvents.length >= 2);
    for (const u of usageEvents) {
      assert.equal(u.payload.model, 'workbuddy-ai/deepseek-v4.1-flash-sg');
      assert.equal(u.payload.source, 'agent_event');
      assert.equal(u.payload.isFinalAdjustment, false);
    }

    const sumInput = usageEvents.reduce((acc, e) => acc + Number(e.payload.inputTokens), 0);
    const sumCached = usageEvents.reduce((acc, e) => acc + Number(e.payload.cachedInputTokens ?? 0), 0);
    const sumOutput = usageEvents.reduce((acc, e) => acc + Number(e.payload.outputTokens), 0);

    assert.equal(sumInput, res.state.usageFinalTotal?.inputTokens);
    assert.equal(sumCached, res.state.usageFinalTotal?.cachedInputTokens);
    assert.equal(sumOutput, res.state.usageFinalTotal?.outputTokens);
  }
});

test('app-server 中断与网络失败回放：interrupt 回放出 interrupted 语义，vr211-c 回放出 failed 与 error 诊断事件', () => {
  // interrupt
  {
    const res = decodeCodexJsonl(readFixture('appserver-interrupt.jsonl'));
    const { validator, terminal } = validateAllEvents(res.events);
    assert.equal(validator.hasEnded, true);
    assert.equal(terminal?.succeeded, false);
    assert.equal(terminal?.exitCode, null);

    const endEv = res.events.at(-1)!;
    assert.equal(endEv.type, 'turn.status');
    assert.equal(endEv.payload.status, 'failed');
    assert.equal(endEv.payload.outcome, 'interrupted');
    assert.equal(endEv.payload.codexStatus, 'interrupted');
    assert.equal(endEv.payload.message, 'interrupted');
  }

  // 502 error + failed turn
  {
    const res = decodeCodexJsonl(readFixture('p2b-vr211-codex-c.jsonl'));
    const { validator, terminal, unknownEvents } = validateAllEvents(res.events);
    assert.equal(validator.hasEnded, true);
    assert.equal(terminal?.succeeded, false);
    assert.ok(unknownEvents.some((e) => e.type === 'codex.error'));
    assert.ok(res.events.some((e) => e.type === 'turn.status' && e.payload.status === 'running' && e.payload.message === 'systemError'));

    const endEv = res.events.at(-1)!;
    assert.equal(endEv.type, 'turn.status');
    assert.equal(endEv.payload.status, 'failed');
    assert.match(String(endEv.payload.message), /502 Bad Gateway/);
  }
});

test('exec-basic.jsonl 回放：覆盖 exec-json 全路径并识别 exit_code=128 假成功', () => {
  const res = decodeCodexJsonl(readFixture('exec-basic.jsonl'), {
    processExitCode: 0,
    defaultModel: 'gpt-5-codex',
  });

  assert.equal(res.protocol, 'exec-json');
  assert.equal(res.state?.protocol, 'exec-json');
  const { validator, terminal, unknownEvents } = validateAllEvents(res.events);
  assert.equal(validator.hasEnded, true);

  // thread.started 保留标记 unknown
  assert.ok(unknownEvents.some((e) => e.type === 'codex.exec.thread.started'));

  // item.completed 覆盖 error / reasoning / agent_message / file_change / command_execution
  const completed = res.events.filter((e) => e.type === 'item.completed');
  assert.ok(completed.some((e) => e.payload.title === 'error' && e.payload.status === 'failed'));
  assert.ok(completed.some((e) => e.payload.title === 'reasoning'));
  assert.ok(completed.some((e) => e.payload.title === 'assistant'));
  assert.ok(completed.some((e) => e.payload.kind === 'file_change'));
  assert.ok(completed.some((e) => e.payload.kind === 'command' && e.payload.itemId === 'item_9' && e.payload.status === 'failed'));

  // usage.delta 取自 turn.completed.usage
  const usageEv = res.events.find((e) => e.type === 'usage.delta');
  assert.ok(usageEv);
  assert.equal(usageEv!.payload.model, 'gpt-5-codex');
  assert.equal(usageEv!.payload.inputTokens, 195287);
  assert.equal(usageEv!.payload.cachedInputTokens, 183552);
  assert.equal(usageEv!.payload.outputTokens, 3954);

  // VR-201 假成功识别（内部 item_9 exit_code=128 失败，虽然 CLI 退出码为 0）
  assert.equal(terminal?.succeeded, false);
  assert.equal(terminal?.exitCode, 128);
  assert.ok(res.diagnostics.some((d) => d.kind === 'exec_false_success'));
  if (res.state?.protocol === 'exec-json') {
    assert.equal(res.state.execFalseSuccess.detected, true);
    assert.equal(res.state.execFalseSuccess.cliExitCode, 0);
    assert.equal(res.state.execFalseSuccess.failedCommands[0]?.itemId, 'item_9');
    assert.equal(res.state.execFalseSuccess.failedCommands[0]?.exitCode, 128);
  }
});

test('exec-json 干净成功路径：无失败命令且 CLI 退出码 0 判成功', () => {
  const lines = [
    JSON.stringify({ type: 'thread.started', thread_id: 'th-ok' }),
    JSON.stringify({ type: 'turn.started' }),
    JSON.stringify({ type: 'item.started', item: { id: 'cmd1', type: 'command_execution', command: 'echo ok', status: 'in_progress' } }),
    JSON.stringify({ type: 'item.completed', item: { id: 'cmd1', type: 'command_execution', command: 'echo ok', exit_code: 0, status: 'completed' } }),
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 5 } }),
  ];
  const res = decodeCodexJsonl(lines.join('\n'), { processExitCode: 0, clock: () => '2026-11-28T00:00:00.000Z' });
  const { terminal } = validateAllEvents(res.events);
  assert.equal(terminal?.succeeded, true);
  assert.equal(terminal?.exitCode, 0);
  if (res.state?.protocol === 'exec-json') {
    assert.equal(res.state.execFalseSuccess.detected, false);
  }
});

test('未知事件保留不丢弃（app-server / exec-json）且与 RunEventValidator 一致', () => {
  // app-server 未知事件 + 已有已知事件 + 流中保留
  const appLines = [
    JSON.stringify({ seq: 1, ts: '2026-11-28T00:00:00.000Z', dir: 'server->client', message: { method: 'turn/started', params: { threadId: 't1', turn: { id: 'u1' } } } }),
    JSON.stringify({ seq: 2, ts: '2026-11-28T00:00:01.000Z', dir: 'server->client', message: { method: 'future/customFeature', params: { foo: 'bar', nested: { n: 1 } } } }),
    JSON.stringify({ seq: 3, ts: '2026-11-28T00:00:02.000Z', dir: 'server->client', message: { method: 'turn/completed', params: { threadId: 't1', turn: { id: 'u1', status: 'completed' } } } }),
  ];
  const appRes = decodeAppServerLines(appLines);
  const appVal = validateAllEvents(appRes.events);
  assert.equal(appVal.unknownEvents.length, 1);
  assert.equal(appVal.unknownEvents[0].type, 'codex.future.customFeature');
  assert.equal(appVal.unknownEvents[0].payload.unknown, true);
  assert.deepEqual(appVal.unknownEvents[0].payload.params, { foo: 'bar', nested: { n: 1 } });
  assert.equal(appVal.terminal?.succeeded, true);

  // exec-json 未知事件
  const execLines = [
    JSON.stringify({ type: 'turn.started' }),
    JSON.stringify({ type: 'future.experimental_event', payload: { x: 42 } }),
    JSON.stringify({ type: 'turn.completed' }),
  ];
  const execRes = decodeCodexJsonl(execLines.join('\n'), { clock: () => '2026-11-28T00:00:00.000Z' });
  const execVal = validateAllEvents(execRes.events);
  assert.equal(execVal.unknownEvents.length, 1);
  assert.equal(execVal.unknownEvents[0].type, 'codex.exec.future.experimental_event');
  assert.equal(execVal.unknownEvents[0].payload.unknown, true);
  assert.equal(execVal.terminal?.succeeded, true);
});

test('解码失败 / 单条坏记录不中断整流，且未记录审批 / 用量偏差 / 非协议文件均 fail-closed', async () => {
  // 1. 单条坏 JSON 与非法 payload 混入正常流：不抛错、记诊断、后续有效事件正常产出
  const mixedLines = [
    '{not valid json',
    JSON.stringify([1, 2, 3]),
    JSON.stringify({ seq: 1, ts: '2026-11-28T00:00:00.000Z', dir: 'server->client', message: { method: 'turn/started', params: { threadId: 't1', turn: { id: 'u1' } } } }),
    JSON.stringify({ seq: 2, ts: '2026-11-28T00:00:01.000Z', dir: 'server->client', message: { method: 'item/agentMessage/delta', params: { delta: 12345 } } }),
    JSON.stringify({ seq: 3, ts: '2026-11-28T00:00:02.000Z', dir: 'server->client', message: { method: 'item/agentMessage/delta', params: { itemId: 'm1', delta: 'ok' } } }),
    JSON.stringify({ seq: 4, ts: '2026-11-28T00:00:03.000Z', dir: 'server->client', message: { method: 'thread/tokenUsage/updated', params: { tokenUsage: { last: { inputTokens: 10, outputTokens: 5 }, total: { inputTokens: 99, outputTokens: 99 } } } } }),
    JSON.stringify({ seq: 5, ts: '2026-11-28T00:00:04.000Z', dir: 'server->client', message: { method: 'item/commandExecution/requestApproval', id: 7, params: { itemId: 'call_x', command: 'rm -rf a' } } }),
    JSON.stringify({ seq: 6, ts: '2026-11-28T00:00:05.000Z', dir: 'server->client', message: { method: 'serverRequest/resolved', params: { requestId: 7 } } }),
    JSON.stringify({ seq: 7, ts: '2026-11-28T00:00:06.000Z', dir: 'server->client', message: { method: 'turn/completed', params: { threadId: 't1', turn: { id: 'u1', status: 'completed' } } } }),
  ];
  const res = decodeAppServerLines(mixedLines);
  const val = validateAllEvents(res.events);
  assert.equal(val.validator.hasEnded, true);
  assert.ok(res.events.some((e) => e.type === 'item.text.delta' && e.payload.text === 'ok'));
  // 未记录审批决定必须 fail-closed 记为 deny
  const resolvedEv = res.events.find((e) => e.type === 'permission.resolved');
  assert.equal(resolvedEv?.payload.callId, 'call_x');
  assert.equal(resolvedEv?.payload.decision, 'deny');
  // 诊断覆盖：parse_error、invalid_record、invalid_payload、missing_model、unresolved_approval、usage_mismatch
  const diagKinds = new Set(res.diagnostics.map((d) => d.kind));
  assert.ok(diagKinds.has('parse_error'));
  assert.ok(diagKinds.has('invalid_record'));
  assert.ok(diagKinds.has('invalid_payload'));
  assert.ok(diagKinds.has('missing_model'));
  assert.ok(diagKinds.has('unresolved_approval'));
  assert.ok(diagKinds.has('usage_mismatch'));

  // 2. exec-json 单条坏记录不中断 + 非协议 wrapper 文件（p2b-vr212-codex.jsonl）fail-closed
  const execDec = createExecJsonDecoder({ clock: () => '2026-11-28T00:00:00.000Z' });
  assert.equal(execDec.pushLine('{broken').diagnostics[0]?.kind, 'parse_error');
  assert.equal(execDec.pushLine(JSON.stringify({ type: 'turn.started' })).events[0]?.type, 'turn.status');
  assert.equal(execDec.finish().events[0]?.payload.status, 'failed');

  assert.equal(detectCodexProtocolFromText(readFixture('p2b-vr212-codex.jsonl')), null);
  const nonProto = decodeCodexJsonl(readFixture('p2b-vr212-codex.jsonl'));
  assert.equal(nonProto.protocol, null);
  assert.equal(nonProto.events.length, 0);
  assert.equal(nonProto.diagnostics[0]?.kind, 'invalid_record');

  // 3. 实时裸 app-server 流 + recordApprovalDecision + decodeCodexAsyncStream
  const liveDecoder = createAppServerDecoder({ clock: () => '2026-11-28T00:00:00.000Z' });
  liveDecoder.pushRecord({ id: 2, result: { thread: { id: 'th-live' }, model: 'm-live' } });
  liveDecoder.pushRecord({ method: 'turn/started', params: { threadId: 'th-live', turn: { id: 'tu-live' } } });
  liveDecoder.pushRecord({ method: 'item/commandExecution/requestApproval', id: 0, params: { itemId: 'c-live', command: 'echo 1' } });
  liveDecoder.recordApprovalDecision(0, 'accept');
  const resolvedLive = liveDecoder.pushRecord({ method: 'serverRequest/resolved', params: { requestId: 0 } });
  assert.equal(resolvedLive.events[0]?.payload.callId, 'c-live');
  assert.equal(resolvedLive.events[0]?.payload.decision, 'allow');

  async function* genLines() {
    yield JSON.stringify({ type: 'turn.started' });
    yield JSON.stringify({ type: 'turn.completed' });
  }
  const streamed: AgentEvent[] = [];
  for await (const ev of decodeCodexAsyncStream(genLines(), 'exec-json', { clock: () => '2026-11-28T00:00:00.000Z' })) {
    streamed.push(ev);
  }
  assert.deepEqual(
    streamed.map((e) => `${e.type}:${String(e.payload.status)}`),
    ['turn.status:started', 'turn.status:completed']
  );
});

test('已录 fixture Codex 事件类型 100% 覆盖核对', () => {
  const seenAppMethods = new Set<string>();
  for (const name of APP_SERVER_FIXTURES) {
    for (const line of readFixture(name).split(/\r?\n/).filter(Boolean)) {
      const obj = JSON.parse(line) as { dir?: string; message?: { method?: string } };
      if (obj.dir === 'server->client' && obj.message?.method) {
        seenAppMethods.add(obj.message.method);
      }
    }
  }
  const seenExecTypes = new Set<string>();
  for (const line of readFixture('exec-basic.jsonl').split(/\r?\n/).filter(Boolean)) {
    const obj = JSON.parse(line) as { type?: string };
    if (obj.type) seenExecTypes.add(obj.type);
  }

  assert.deepEqual([...seenAppMethods].sort(), [
    'account/rateLimits/updated',
    'configWarning',
    'error',
    'hook/completed',
    'hook/started',
    'item/agentMessage/delta',
    'item/commandExecution/outputDelta',
    'item/commandExecution/requestApproval',
    'item/completed',
    'item/fileChange/requestApproval',
    'item/reasoning/summaryPartAdded',
    'item/reasoning/summaryTextDelta',
    'item/started',
    'mcpServer/startupStatus/updated',
    'remoteControl/status/changed',
    'serverRequest/resolved',
    'thread/readState/changed',
    'thread/started',
    'thread/status/changed',
    'thread/tokenUsage/updated',
    'turn/completed',
    'turn/diff/updated',
    'turn/started',
    'warning',
  ]);
  assert.deepEqual([...seenExecTypes].sort(), [
    'item.completed',
    'item.started',
    'thread.started',
    'turn.completed',
    'turn.started',
  ]);
});
