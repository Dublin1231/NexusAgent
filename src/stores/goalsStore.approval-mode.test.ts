import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoalsStore, type GoalsStoreDeps } from './goalsStore';
import type { Conversation } from '../types/platform';

function makeDeps(toasts: string[], isRealMode: boolean): GoalsStoreDeps {
  return {
    isRealMode,
    getExecutors: () => [],
    getActiveProviderId: () => 'codex',
    getSelectedModel: () => 'gpt-5.3-codex',
    isBudgetPaused: () => false,
    recordCostUsage: () => undefined,
    setActiveModule: () => undefined,
    addToast: (title) => toasts.push(title),
    prependEvidence: () => undefined,
    refreshRealSnapshot: async () => undefined,
    realAction: async (fn, okTitle) => {
      await fn();
      toasts.push(okTitle);
      return true;
    },
  };
}

const goal: Conversation = {
  id: 'goal-re2a',
  projectId: 'proj-re2a',
  title: 'RE-2a 权限模式',
  pinned: false,
  updatedAt: '2026-12-13 10:00',
  mode: 'single',
  primaryAgentId: 'fake',
  threadStatus: 'idle',
  approvalMode: 'on_request',
  messages: [],
  version: 5,
};

test('goalsStore.updateGoalApprovalMode：真实模式 PATCH 带 expectedVersion，成功提示', async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string; body?: string }[] = [];
  const toasts: string[] = [];
  globalThis.fetch = (async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    return new Response(
      JSON.stringify({ code: 0, message: 'OK', data: { ...goal, approvalMode: 'full_access', version: 6 } }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const store = createGoalsStore(true, () => makeDeps(toasts, true));
    store.getState().applyGoalsSnapshot({ projects: [], conversations: [goal], tasks: [] });

    const ok = await store.getState().updateGoalApprovalMode(goal.id, 'full_access');

    assert.equal(ok, true);
    assert.deepEqual(calls, [
      {
        url: '/api/v1/goals/goal-re2a',
        method: 'PATCH',
        body: JSON.stringify({ approvalMode: 'full_access', expectedVersion: 5 }),
      },
    ]);
    assert.deepEqual(toasts, ['权限模式已更新']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('goalsStore.updateGoalApprovalMode：demo 只改本地会话，不发请求', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('demo 模式不应发请求');
  }) as typeof fetch;

  try {
    const toasts: string[] = [];
    const store = createGoalsStore(false, () => makeDeps(toasts, false));
    const target = store.getState().conversations.find((c) => c.id === 'conv-1');
    assert.equal(target?.approvalMode, 'full_access');

    const ok = await store.getState().updateGoalApprovalMode('conv-1', 'on_request');

    assert.equal(ok, true);
    assert.equal(fetchCalls, 0);
    assert.equal(
      store.getState().conversations.find((c) => c.id === 'conv-1')?.approvalMode,
      'on_request'
    );
    assert.deepEqual(toasts, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
