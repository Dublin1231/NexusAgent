import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunEventValidator } from '../agents/runEventValidator';
import type { AgentEvent } from '../agents/types';
import {
  createAgentSdkDecoder,
  createClaudeProtocolDecoder,
  createStreamJsonDecoder,
  decodeClaudeAsyncStream,
  decodeClaudeJsonl,
  decodeClaudeSdkMessages,
  detectClaudeProtocolFromText,
} from '../agents/claude/claudeProtocol';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(TEST_DIR, '..', 'agents', 'claude', 'fixtures');

const FIXED_CLOCK = () => '2026-11-28T00:00:00.000Z';

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

function validateAllEvents(events: AgentEvent[]) {
  const validator = new RunEventValidator();
  const accepted: AgentEvent[] = [];
  const unknownEvents: AgentEvent[] = [];
  let terminal: { succeeded: boolean; exitCode: number | null; message?: string } | undefined;

  for (let i = 0; i < events.length; i += 1) {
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

test('fixture 回放：cli-stream.jsonl（stream-json 回退路径）0 reject 且用量/终态正确', () => {
  const text = readFixture('cli-stream.jsonl');
  assert.equal(detectClaudeProtocolFromText(text), 'stream-json');

  const decoded = decodeClaudeJsonl(text, { clock: FIXED_CLOCK });
  assert.equal(decoded.protocol, 'stream-json');
  assert.deepEqual(decoded.diagnostics, []);
  assert.ok(decoded.state);
  assert.equal(decoded.state.sessionId, '0739835b-e60c-4aed-b929-1b5d000f219f');
  assert.equal(decoded.state.model, 'aws-quick/smart[1m]');
  assert.equal(decoded.state.terminationReason, 'completed');

  const { validator, unknownEvents, terminal } = validateAllEvents(decoded.events);
  assert.equal(validator.hasEnded, true);
  assert.deepEqual(terminal?.succeeded, true);
  assert.equal(terminal?.exitCode, 0);

  // system:hook_started / hook_response / informational / commands_changed 均以 unknown 保留
  assert.ok(unknownEvents.some((e) => e.type === 'claude.system.hook_started'));
  assert.ok(unknownEvents.some((e) => e.type === 'claude.system.hook_response'));
  assert.ok(unknownEvents.some((e) => e.type === 'claude.system.informational'));
  assert.ok(unknownEvents.some((e) => e.type === 'claude.system.commands_changed'));

  // 工具调用 item.started + item.completed 配对
  assert.ok(decoded.events.some((e) => e.type === 'item.started' && e.payload.itemId === 'call_a7def700e70b4f91ac8a1c67' && e.payload.kind === 'command'));
  assert.ok(decoded.events.some((e) => e.type === 'item.completed' && e.payload.itemId === 'call_a7def700e70b4f91ac8a1c67' && e.payload.status === 'completed'));

  // result.modelUsage 发射 isFinalAdjustment=true（cli-stream 无 message_delta，不误报 usage_mismatch）
  const usageEvs = decoded.events.filter((e) => e.type === 'usage.delta');
  assert.equal(usageEvs.length, 1);
  assert.equal(usageEvs[0].payload.isFinalAdjustment, true);
  assert.equal(usageEvs[0].payload.inputTokens, 110076);
  assert.equal(usageEvs[0].payload.outputTokens, 382);
  assert.equal(usageEvs[0].payload.cachedInputTokens, 65806);
  assert.equal(usageEvs[0].payload.costUsd, 0.592833);
});

test('fixture 回放：sdk-basic.jsonl（Agent SDK 首选路径）pid、流式文本、审批与用量对账完全一致', () => {
  const text = readFixture('sdk-basic.jsonl');
  assert.equal(detectClaudeProtocolFromText(text), 'agent-sdk');

  const decoded = decodeClaudeJsonl(text, { clock: FIXED_CLOCK });
  assert.equal(decoded.protocol, 'agent-sdk');
  assert.deepEqual(decoded.diagnostics, []);
  assert.ok(decoded.state);
  assert.equal(decoded.state.pid, 31492);
  assert.equal(decoded.state.sessionId, 'c4baf79d-3fa5-46ca-b400-93ceb7a41e1b');
  assert.equal(decoded.state.model, 'aws-quick/smart[1m]');
  assert.equal(decoded.state.terminationReason, 'completed');

  const { validator, terminal } = validateAllEvents(decoded.events);
  assert.equal(validator.hasEnded, true);
  assert.equal(terminal?.succeeded, true);
  assert.equal(terminal?.exitCode, 0);

  // 流式 thinking_delta 与 text_delta 通道区分，且不因完整 assistant 消息重复发 delta
  const reasoningDeltas = decoded.events.filter(
    (e) => e.type === 'item.text.delta' && e.payload.channel === 'reasoning_summary'
  );
  const assistantDeltas = decoded.events.filter(
    (e) => e.type === 'item.text.delta' && e.payload.channel === 'assistant'
  );
  assert.equal(reasoningDeltas.length, 45);
  assert.equal(assistantDeltas.length, 7);

  // canUseTool_request / canUseTool_response 通过 toolUseID 关联 callId
  const permReq = decoded.events.find((e) => e.type === 'permission.requested');
  const permRes = decoded.events.find((e) => e.type === 'permission.resolved');
  assert.equal(permReq?.payload.callId, 'call_d189f2c3222f4fc6be8faf69');
  assert.equal(permReq?.payload.tool, 'Write');
  assert.deepEqual(permReq?.payload.paths, ['C:\\Users\\<REDACTED>\\AppData\\Local\\Temp\\nexus-p2\\claude-sdk-basic\\hello.txt']);
  assert.equal(permRes?.payload.callId, 'call_d189f2c3222f4fc6be8faf69');
  assert.equal(permRes?.payload.decision, 'allow');

  // 用量：2 条 isFinalAdjustment=false 增量已覆盖终值，结束时不再重复发全量校正
  const deltaUsage = decoded.events.filter((e) => e.type === 'usage.delta' && e.payload.isFinalAdjustment === false);
  const finalUsage = decoded.events.filter((e) => e.type === 'usage.delta' && e.payload.isFinalAdjustment === true);
  assert.equal(deltaUsage.length, 2);
  assert.equal(finalUsage.length, 0);
  assert.equal(decoded.state.usageReconciliation.checked, true);
  assert.equal(decoded.state.usageReconciliation.matched, true);
  assert.deepEqual(decoded.state.usageReconciliation.sumDeltas, {
    inputTokens: 105282,
    cachedInputTokens: 65806,
    cacheCreationInputTokens: 0,
    outputTokens: 497,
  });
});

test('fixture 回放：sdk-approval.jsonl（allow / deny / delay60 三场景）精确验证 callId 关联与决定回传', () => {
  const lines = readFixture('sdk-approval.jsonl').split(/\r?\n/).filter(Boolean);
  const byScenario = new Map<string, string[]>();
  for (const line of lines) {
    const obj = JSON.parse(line) as { scenario: string };
    const list = byScenario.get(obj.scenario) ?? [];
    list.push(line);
    byScenario.set(obj.scenario, list);
  }

  assert.deepEqual([...byScenario.keys()], ['allow', 'deny', 'delay60']);

  const expectedByScenario: Record<string, { pid: number; callId: string; decision: 'allow' | 'deny'; toolStatus: 'completed' | 'failed'; message?: string }> = {
    allow: {
      pid: 38176,
      callId: 'call_03807ee7fb4741fc8004f06a',
      decision: 'allow',
      toolStatus: 'completed',
    },
    deny: {
      pid: 29276,
      callId: 'call_b8417533ed06430190876e1b',
      decision: 'deny',
      toolStatus: 'failed',
      message: 'Denied by Nexus P2 verification policy',
    },
    delay60: {
      pid: 23680,
      callId: 'call_2f6ba7ec9e8947ac8024acf0',
      decision: 'allow',
      toolStatus: 'failed', // delay60 内 `ls -la hello.txt` 返回 Exit code 2（文件已删）
    },
  };

  for (const [scenario, scenarioLines] of byScenario.entries()) {
    const decoded = decodeClaudeJsonl(scenarioLines.join('\n'), { protocol: 'agent-sdk', clock: FIXED_CLOCK });
    assert.deepEqual(decoded.diagnostics, [], `${scenario} 不应有解码诊断`);
    assert.ok(decoded.state);

    const exp = expectedByScenario[scenario];
    assert.equal(decoded.state.pid, exp.pid);

    const { validator, terminal } = validateAllEvents(decoded.events);
    assert.equal(validator.hasEnded, true);
    assert.equal(terminal?.succeeded, true);

    const req = decoded.events.find((e) => e.type === 'permission.requested');
    const res = decoded.events.find((e) => e.type === 'permission.resolved');
    const toolDone = decoded.events.find((e) => e.type === 'item.completed' && e.payload.itemId === exp.callId);

    assert.equal(req?.payload.callId, exp.callId);
    assert.equal(req?.payload.tool, 'Bash');
    assert.ok(typeof req?.payload.command === 'string' && req.payload.command.includes('hello.txt'));
    assert.equal(res?.payload.callId, exp.callId);
    assert.equal(res?.payload.decision, exp.decision);
    if (exp.message) {
      assert.equal(res?.payload.message, exp.message);
    }
    assert.equal(toolDone?.payload.status, exp.toolStatus);
  }
});

test('fixture 回放：sdk-steer-interrupt.jsonl 验证 interrupt() 异常归类为用户终止而非协议失败', () => {
  const text = readFixture('sdk-steer-interrupt.jsonl');
  const decoded = decodeClaudeJsonl(text, { clock: FIXED_CLOCK });

  assert.equal(decoded.protocol, 'agent-sdk');
  // interrupt() 后的 [ede_diagnostic] 异常不得产生 sdk_error / usage_mismatch 报错诊断
  assert.deepEqual(decoded.diagnostics, []);
  assert.ok(decoded.state);
  assert.equal(decoded.state.stopRequested, true);
  assert.equal(decoded.state.interrupted, true);
  assert.equal(decoded.state.terminationReason, 'user_interrupt');

  const { validator, terminal } = validateAllEvents(decoded.events);
  assert.equal(validator.hasEnded, true);
  assert.equal(terminal?.succeeded, false);

  const lastEv = decoded.events[decoded.events.length - 1];
  assert.equal(lastEv.type, 'turn.status');
  assert.equal(lastEv.payload.status, 'failed');
  assert.equal(lastEv.payload.outcome, 'interrupted');
  assert.equal(lastEv.payload.stopReason, 'user');

  // 依据 ARCHITECTURE §8.1：被中断时不以 result 覆盖 message_delta 累加值
  const finalAdj = decoded.events.filter((e) => e.type === 'usage.delta' && e.payload.isFinalAdjustment === true);
  assert.equal(finalAdj.length, 0);
  assert.equal(decoded.state.usageReconciliation.interrupted, true);
  assert.equal(decoded.state.usageReconciliation.sumDeltas.outputTokens, 179);
  assert.equal(decoded.state.usageReconciliation.finalModelUsage['aws-quick/smart[1m]']?.outputTokens, 472);
});

test('fixture 回放：P2b 录包（p2b-vr210-claude-clean / vr211b / vr212）全部 0 reject', () => {
  // 1. p2b-vr210-claude-clean.jsonl：subtype=success 但 is_error=true & api_error_status=403 必须判 failed
  const cleanText = readFixture('p2b-vr210-claude-clean.jsonl');
  assert.equal(detectClaudeProtocolFromText(cleanText), 'agent-sdk');
  const cleanDec = decodeClaudeJsonl(cleanText, { clock: FIXED_CLOCK });
  assert.deepEqual(cleanDec.diagnostics, []);
  const cleanVal = validateAllEvents(cleanDec.events);
  assert.equal(cleanVal.validator.hasEnded, true);
  assert.equal(cleanVal.terminal?.succeeded, false);
  const cleanLast = cleanDec.events[cleanDec.events.length - 1];
  assert.equal(cleanLast.payload.status, 'failed');
  assert.equal(cleanLast.payload.outcome, 'api_error');
  assert.equal(cleanLast.payload.apiErrorStatus, 403);

  // 2. p2b-vr210-claude-clean-vr211b.jsonl：canUseTool 无 toolUseID 时关联最近同名 tool_use；用量取 modelUsage 而非 result.usage
  const vr211bText = readFixture('p2b-vr210-claude-clean-vr211b.jsonl');
  assert.equal(detectClaudeProtocolFromText(vr211bText), 'agent-sdk');
  const vr211bDec = decodeClaudeJsonl(vr211bText, { clock: FIXED_CLOCK });
  assert.deepEqual(vr211bDec.diagnostics, []);
  const vr211bVal = validateAllEvents(vr211bDec.events);
  assert.equal(vr211bVal.validator.hasEnded, true);
  assert.equal(vr211bVal.terminal?.succeeded, true);

  const permReq = vr211bDec.events.find((e) => e.type === 'permission.requested');
  const permRes = vr211bDec.events.find((e) => e.type === 'permission.resolved');
  assert.equal(permReq?.payload.callId, 'call_b6e0162d329442ec8417d6f3');
  assert.equal(permRes?.payload.callId, 'call_b6e0162d329442ec8417d6f3');
  assert.equal(permRes?.payload.decision, 'allow');

  const usageFinal = vr211bDec.events.find((e) => e.type === 'usage.delta' && e.payload.isFinalAdjustment === true);
  assert.equal(usageFinal?.payload.inputTokens, 138312);
  assert.equal(usageFinal?.payload.outputTokens, 144);
  assert.equal(usageFinal?.payload.cachedInputTokens, 99369);

  // 3. p2b-vr212-claude.jsonl：P2b procguard 验收汇总日志（非协议流），fail-closed 返回 null 且 0 reject
  const vr212Text = readFixture('p2b-vr212-claude.jsonl');
  assert.equal(detectClaudeProtocolFromText(vr212Text), null);
  const vr212Auto = decodeClaudeJsonl(vr212Text, { clock: FIXED_CLOCK });
  assert.equal(vr212Auto.protocol, null);
  assert.equal(vr212Auto.events.length, 0);
  assert.equal(vr212Auto.diagnostics[0]?.kind, 'invalid_record');

  // 即使显式按 agent-sdk 逐行喂入也不抛错、0 reject
  const vr212Direct = decodeClaudeJsonl(vr212Text, { protocol: 'agent-sdk', clock: FIXED_CLOCK });
  assert.equal(vr212Direct.diagnostics.every((d) => d.kind === 'invalid_record'), true);
  validateAllEvents(vr212Direct.events);
});

test('实时接口测试：canUseTool 挂起/allow/deny 与 interrupt() 抛错分类 + 用量对账与 mismatch 诊断', async () => {
  // 1. 实时 Agent SDK 挂起审批（allow 与 deny+interrupt）
  const liveDecoder = createAgentSdkDecoder({ clock: FIXED_CLOCK });
  liveDecoder.recordSpawnPid(42001);
  assert.equal(liveDecoder.push({ type: 'system', subtype: 'init', session_id: 's-live', model: 'claude-sonnet-4-5', cwd: 'H:\\wt' }).events[0]?.payload.status, 'started');

  const reqEv = liveDecoder.recordCanUseToolRequest({
    toolName: 'Bash',
    input: { command: 'rm -rf tmp' },
    toolUseID: 'call_live_1',
  });
  assert.equal(reqEv.events[0]?.type, 'permission.requested');
  assert.equal(reqEv.events[0]?.payload.callId, 'call_live_1');
  assert.equal(reqEv.events[0]?.payload.command, 'rm -rf tmp');

  const denyEv = liveDecoder.recordCanUseToolResponse({
    toolName: 'Bash',
    toolUseID: 'call_live_1',
    decision: { behavior: 'deny', message: '高危删除被拒绝', interrupt: true, toolUseID: 'call_live_1' },
  });
  assert.equal(denyEv.events[0]?.type, 'permission.resolved');
  assert.equal(denyEv.events[0]?.payload.callId, 'call_live_1');
  assert.equal(denyEv.events[0]?.payload.decision, 'deny');
  assert.equal(denyEv.events[0]?.payload.message, '高危删除被拒绝');
  assert.equal(denyEv.events[0]?.payload.interrupt, true);

  // 2. 实时 interrupt()：先 markStopRequested()，再在 for await 抛错时归类为用户终止（无 result 消息也可安全收尾）
  const interruptDec = createAgentSdkDecoder({ clock: FIXED_CLOCK });
  const collected: AgentEvent[] = [];
  async function* throwingSdkStream() {
    yield { type: 'system', subtype: 'init', session_id: 's-int', model: 'claude-sonnet-4-5' };
    interruptDec.markStopRequested();
    throw new Error('Claude Code returned an error result: [ede_diagnostic] aborted');
  }
  for await (const ev of decodeClaudeSdkMessages(throwingSdkStream(), { decoder: interruptDec })) {
    collected.push(ev);
  }
  assert.equal(interruptDec.getState().interrupted, true);
  assert.equal(interruptDec.getState().terminationReason, 'user_interrupt');
  assert.deepEqual(interruptDec.getState().diagnostics, []);
  const intVal = validateAllEvents(collected);
  assert.equal(intVal.validator.hasEnded, true);
  assert.equal(collected[collected.length - 1].payload.outcome, 'interrupted');

  // 未置 stopRequested 且非中断特征的异常必须记为 sdk_error + failed
  const crashDec = createAgentSdkDecoder({ clock: FIXED_CLOCK });
  async function* crashingSdkStream() {
    yield { type: 'system', subtype: 'init', session_id: 's-crash', model: 'claude-sonnet-4-5' };
    throw new Error('EPIPE broken pipe');
  }
  const crashEvents: AgentEvent[] = [];
  for await (const ev of decodeClaudeSdkMessages(crashingSdkStream(), { decoder: crashDec })) {
    crashEvents.push(ev);
  }
  assert.equal(crashDec.getState().terminationReason, 'failed');
  assert.equal(crashDec.getState().diagnostics[0]?.kind, 'sdk_error');
  assert.equal(validateAllEvents(crashEvents).validator.hasEnded, true);

  // 3. 用量对账：不一致时记 usage_mismatch 诊断，不凭空补发差额；assistant.message.usage 即使非 0 也不入账
  const usageDec = createClaudeProtocolDecoder('stream-json', { clock: FIXED_CLOCK });
  const usageEvents: AgentEvent[] = [];
  const feed = (obj: unknown) => {
    const r = usageDec.push(obj);
    usageEvents.push(...r.events);
  };
  feed({ type: 'system', subtype: 'init', session_id: 's-u', model: 'claude-sonnet-4-5' });
  feed({
    type: 'assistant',
    message: {
      id: 'm1',
      model: 'claude-sonnet-4-5',
      content: [{ type: 'text', text: 'hi' }],
      usage: { input_tokens: 999999, output_tokens: 999999 },
    },
  });
  feed({
    type: 'stream_event',
    event: { type: 'message_delta', usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50 } },
  });
  feed({
    type: 'result',
    subtype: 'success',
    is_error: false,
    modelUsage: {
      'claude-sonnet-4-5': { inputTokens: 120, outputTokens: 25, cacheReadInputTokens: 50, cacheCreationInputTokens: 0, costUSD: 0.01 },
    },
  });
  usageEvents.push(...usageDec.finish(0).events);

  const uVal = validateAllEvents(usageEvents);
  assert.equal(uVal.validator.hasEnded, true);
  const deltaEvs = usageEvents.filter((e) => e.type === 'usage.delta');
  // 只有 1 条流式增量（100/20/50）+ 1 条补差增量（20/5/0），绝不把 assistant.message.usage (999999) 入账，也不重复发权威全量
  assert.equal(deltaEvs.length, 2);
  assert.equal(deltaEvs[0].payload.inputTokens, 100);
  assert.equal(deltaEvs[0].payload.isFinalAdjustment, false);
  assert.equal(deltaEvs[1].payload.inputTokens, 20);
  assert.equal(deltaEvs[1].payload.cachedInputTokens, 0);
  assert.equal(deltaEvs[1].payload.outputTokens, 5);
  assert.equal(deltaEvs[1].payload.isFinalAdjustment, true);
  assert.equal(deltaEvs[1].payload.costUsd, undefined);
  const state = usageDec.getState();
  assert.equal(state.usageReconciliation.checked, true);
  assert.equal(state.usageReconciliation.matched, false);
  assert.equal(state.diagnostics.some((d) => d.kind === 'usage_mismatch'), true);
});

test('容错测试：未知事件保留标记 unknown + 单条坏记录不中断整流 + decodeClaudeAsyncStream', async () => {
  const decoder = createStreamJsonDecoder({ clock: FIXED_CLOCK });
  const events: AgentEvent[] = [];
  const lines = [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-tol', model: 'claude-sonnet-4-5' }),
    '{broken_json_line',
    '12345',
    JSON.stringify({ type: 'future_claude_event', detail: { k: 'v' } }),
    JSON.stringify({ type: 'system', subtype: 'future_sub', info: 1 }),
    JSON.stringify({ type: 'stream_event', event: { type: 'future_stream_evt' } }),
    JSON.stringify({
      type: 'assistant',
      message: { id: 'm-ok', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: 'still alive' }] },
    }),
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      modelUsage: { 'claude-sonnet-4-5': { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.001 } },
    }),
  ];

  for (const line of lines) {
    const res = decoder.pushLine(line);
    events.push(...res.events);
  }
  events.push(...decoder.finish(0).events);

  const val = validateAllEvents(events);
  assert.equal(val.validator.hasEnded, true);
  assert.equal(val.terminal?.succeeded, true);
  assert.ok(val.unknownEvents.some((e) => e.type === 'claude.future_claude_event' && e.payload.unknown === true));
  assert.ok(val.unknownEvents.some((e) => e.type === 'claude.system.future_sub' && e.payload.unknown === true));
  assert.ok(val.unknownEvents.some((e) => e.type === 'claude.stream.future_stream_evt' && e.payload.unknown === true));
  assert.ok(events.some((e) => e.type === 'item.text.delta' && e.payload.text === 'still alive'));

  const diags = decoder.getState().diagnostics;
  assert.equal(diags.some((d) => d.kind === 'parse_error'), true);
  assert.equal(diags.some((d) => d.kind === 'invalid_record'), true);

  async function* genLines() {
    yield JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-async', model: 'm1' });
    yield JSON.stringify({ type: 'result', subtype: 'success', is_error: false, modelUsage: {} });
  }
  const streamed: AgentEvent[] = [];
  for await (const ev of decodeClaudeAsyncStream(genLines(), 'stream-json', { clock: FIXED_CLOCK })) {
    streamed.push(ev);
  }
  assert.deepEqual(
    streamed.map((e) => `${e.type}:${String(e.payload.status)}`),
    ['turn.status:started', 'turn.status:completed']
  );
});

test('已录 fixture Claude 事件类型 100% 覆盖核对', () => {
  const seenProtocolTypes = new Set<string>();
  const seenWrapperKinds = new Set<string>();

  const protocolFixtures = [
    'cli-stream.jsonl',
    'sdk-basic.jsonl',
    'sdk-approval.jsonl',
    'sdk-steer-interrupt.jsonl',
    'p2b-vr210-claude-clean.jsonl',
    'p2b-vr210-claude-clean-vr211b.jsonl',
  ];

  for (const name of protocolFixtures) {
    for (const line of readFixture(name).split(/\r?\n/).filter(Boolean)) {
      const obj = JSON.parse(line) as {
        kind?: string;
        payload?: Record<string, unknown>;
        message?: Record<string, unknown>;
        type?: string;
        subtype?: string;
        event?: Record<string, unknown>;
      };
      if (obj.kind) {
        seenWrapperKinds.add(obj.kind);
      }
      const msg = obj.kind === 'sdk_message' ? (obj.payload ?? obj.message) : obj.kind ? null : obj;
      if (msg && typeof msg.type === 'string') {
        if (msg.type === 'system' || msg.type === 'result') {
          seenProtocolTypes.add(`${msg.type}:${String(msg.subtype ?? '')}`);
        } else if (msg.type === 'stream_event' && msg.event && typeof msg.event === 'object') {
          const ev = msg.event as { type?: string; delta?: { type?: string }; content_block?: { type?: string } };
          if (ev.content_block?.type) {
            seenProtocolTypes.add(`stream_event:${ev.type}:${ev.content_block.type}`);
          } else if (ev.delta?.type) {
            seenProtocolTypes.add(`stream_event:${ev.type}:${ev.delta.type}`);
          } else {
            seenProtocolTypes.add(`stream_event:${String(ev.type ?? '')}`);
          }
        } else if ((msg.type === 'assistant' || msg.type === 'user') && msg.message && typeof msg.message === 'object') {
          const content = (msg.message as { content?: Array<{ type?: string }> }).content;
          if (Array.isArray(content)) {
            for (const blk of content) {
              if (blk && typeof blk.type === 'string') {
                seenProtocolTypes.add(`${msg.type}:${blk.type}`);
              }
            }
          }
        }
      }
    }
  }

  assert.deepEqual([...seenWrapperKinds].sort(), [
    'canUseTool',
    'canUseTool_request',
    'canUseTool_response',
    'error',
    'interrupt_called',
    'sdk_message',
    'spawn_hook',
    'steer_pushed',
  ]);

  assert.deepEqual([...seenProtocolTypes].sort(), [
    'assistant:text',
    'assistant:thinking',
    'assistant:tool_use',
    'result:error_during_execution',
    'result:success',
    'stream_event:content_block_delta:input_json_delta',
    'stream_event:content_block_delta:text_delta',
    'stream_event:content_block_delta:thinking_delta',
    'stream_event:content_block_start:text',
    'stream_event:content_block_start:thinking',
    'stream_event:content_block_start:tool_use',
    'stream_event:content_block_stop',
    'stream_event:message_delta',
    'stream_event:message_start',
    'stream_event:message_stop',
    'system:commands_changed',
    'system:hook_response',
    'system:hook_started',
    'system:informational',
    'system:init',
    'system:status',
    'system:thinking_tokens',
    'user:text',
    'user:tool_result',
  ]);
});
