import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatTextDeltaEventData, ChatTextFinishedEventData } from '../shared/apiContracts';
import type { ChatTextStreamListener } from '../services/sseClient';
import {
  createChatStreamStore,
  hasPersistedAgentAfterBaseline,
  type ChatTextSubscriber,
} from './chatStreamStore';

function delta(
  runId: string,
  sequence: number,
  text: string,
  channel = 'assistant'
): ChatTextDeltaEventData {
  return { runId, goalId: 'conv-1', sequence, text, channel };
}

function finished(
  runId: string,
  outcome: ChatTextFinishedEventData['outcome'],
  hasFinalMessage = true
): ChatTextFinishedEventData {
  return { runId, goalId: 'conv-1', outcome, hasFinalMessage };
}

function setup() {
  let listener: ChatTextStreamListener | null = null;
  let subscriptions = 0;
  let unsubscriptions = 0;
  const subscriber: ChatTextSubscriber = (runId, next) => {
    assert.ok(runId);
    subscriptions += 1;
    listener = next;
    return () => {
      unsubscriptions += 1;
    };
  };
  return {
    store: createChatStreamStore(subscriber),
    get listener() {
      assert.ok(listener);
      return listener;
    },
    get subscriptions() {
      return subscriptions;
    },
    get unsubscriptions() {
      return unsubscriptions;
    },
  };
}

test('RK-1b delta 按顺序累积，reasoning channel 与重复 sequence 被过滤', () => {
  const rig = setup();
  rig.store.getState().beginChatRun({ goalId: 'conv-1', runId: 'run-1' });
  rig.store.getState().connectChatStream('conv-1', true);

  rig.listener.onDelta(delta('run-1', 1, '甲'));
  rig.listener.onDelta(delta('run-1', 2, '不应出现', 'reasoning_summary'));
  rig.listener.onDelta(delta('run-1', 3, '乙'));
  rig.listener.onDelta(delta('run-1', 3, '重复'));

  const entry = rig.store.getState().byGoalId['conv-1'];
  assert.equal(entry.text, '甲乙');
  assert.equal(entry.lastSequence, 3);
  assert.equal(rig.subscriptions, 1);
});

test('RK-1b 只认当前 chat runId，其他 run 的 delta 不进入气泡', () => {
  const rig = setup();
  rig.store.getState().beginChatRun({ goalId: 'conv-1', runId: 'run-1' });
  rig.store.getState().connectChatStream('conv-1', true);

  rig.listener.onDelta(delta('run-other', 1, '错误'));
  rig.listener.onDelta(delta('run-1', 2, '正确'));

  assert.equal(rig.store.getState().byGoalId['conv-1'].text, '正确');
});

test('RK-1b 成功结束后临时气泡等待持久化 agent 消息替换且不重复', () => {
  const rig = setup();
  rig.store.getState().beginChatRun({
    goalId: 'conv-1',
    runId: 'run-1',
    baselineLastMessageId: 'user-1',
  });
  rig.store.getState().connectChatStream('conv-1', true);
  rig.listener.onDelta(delta('run-1', 1, '最终回答'));
  rig.listener.onFinished(finished('run-1', 'succeeded'));

  assert.equal(rig.store.getState().byGoalId['conv-1'].status, 'succeeded');
  const messages = [
    { id: 'agent-old', senderType: 'agent' as const },
    { id: 'user-1', senderType: 'user' as const },
    { id: 'user-2', senderType: 'user' as const },
  ];
  assert.equal(hasPersistedAgentAfterBaseline(messages, 'user-1'), false);
  assert.equal(
    hasPersistedAgentAfterBaseline(
      [...messages, { id: 'agent-final', senderType: 'agent' as const }],
      'user-1'
    ),
    true
  );
});

test('RK-1b 失败、取消或成功但无最终文字时临时气泡移除', () => {
  for (const [outcome, hasFinalMessage] of [
    ['failed', false],
    ['cancelled', false],
    ['succeeded', false],
  ] as const) {
    const rig = setup();
    rig.store.getState().beginChatRun({ goalId: 'conv-1', runId: 'run-1' });
    rig.store.getState().connectChatStream('conv-1', true);
    rig.listener.onDelta(delta('run-1', 1, '半截'));
    rig.listener.onFinished(finished('run-1', outcome, hasFinalMessage));
    assert.equal(rig.store.getState().byGoalId['conv-1'], undefined);
  }
});

test('RK-1b SSE 重连后清空临时文本并以后续事件为准，不补造历史', () => {
  const rig = setup();
  rig.store.getState().beginChatRun({ goalId: 'conv-1', runId: 'run-1' });
  rig.store.getState().connectChatStream('conv-1', true);
  rig.listener.onDelta(delta('run-1', 1, '断线前'));
  rig.listener.onReconnect?.();

  assert.equal(rig.store.getState().byGoalId['conv-1'].text, '');
  assert.equal(rig.store.getState().byGoalId['conv-1'].lastSequence, 0);

  rig.listener.onDelta(delta('run-1', 4, '重连后'));
  assert.equal(rig.store.getState().byGoalId['conv-1'].text, '重连后');
});

test('RK-1b demo/未启用时不订阅 chat text stream', () => {
  const rig = setup();
  rig.store.getState().beginChatRun({ goalId: 'conv-1', runId: 'run-1' });
  rig.store.getState().connectChatStream('conv-1', false);
  assert.equal(rig.subscriptions, 0);
});
