import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoalsStore, type GoalsStoreDeps } from '../../src/stores/goalsStore';

interface ToastRecord {
  title: string;
  description?: string;
  type?: string;
}

function makeDeps(extra: {
  onRefresh?: () => void;
  toasts?: ToastRecord[];
} = {}): GoalsStoreDeps {
  return {
    isRealMode: true,
    getExecutors: () => [],
    getActiveProviderId: () => 'codex',
    getSelectedModel: () => 'gpt-5.3-codex',
    isBudgetPaused: () => false,
    recordCostUsage: () => undefined,
    setActiveModule: () => undefined,
    addToast: (title, description, type) => {
      extra.toasts?.push({ title, description, type });
    },
    prependEvidence: () => undefined,
    refreshRealSnapshot: async () => {
      extra.onRefresh?.();
    },
    realAction: async (fn) => {
      await fn();
      return true;
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('RJ-1a goalsStore real 发送：收到 chat_run 后刷新快照，不追加本地假消息', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  let refreshed = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? 'GET',
      url: String(input),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return jsonResponse({
      code: 0,
      message: 'OK',
      data: { delivery: 'chat_run', runId: 'run-1', taskId: 'task-1' },
    });
  }) as typeof fetch;
  try {
    const store = createGoalsStore(true, () => makeDeps({ onRefresh: () => (refreshed += 1) }));
    store.getState().applyGoalsSnapshot({ projects: [], conversations: [], tasks: [] });

    await store.getState().sendMessage('conv-1', '第一句话', 'gpt-5.3-codex', 'single');

    assert.deepEqual(calls, [
      {
        method: 'POST',
        url: '/api/v1/conversations/conv-1/messages',
        body: { content: '第一句话' },
      },
    ]);
    assert.equal(refreshed, 1);
    assert.deepEqual(store.getState().conversations, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('RJ-1a goalsStore real 发送：接口错误沿用 toast 并附原因码', async () => {
  const originalFetch = globalThis.fetch;
  const toasts: ToastRecord[] = [];
  globalThis.fetch = (async () =>
    jsonResponse(
      { code: 42210, message: '执行者预检失败', data: null },
      422
    )) as typeof fetch;
  try {
    const store = createGoalsStore(true, () => makeDeps({ toasts }));
    store.getState().applyGoalsSnapshot({ projects: [], conversations: [], tasks: [] });

    await store.getState().sendMessage('conv-1', '第一句话', 'gpt-5.3-codex', 'single');

    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].title, '消息追加未成功');
    assert.equal(toasts[0].description, '执行者预检失败（原因码：42210）');
    assert.equal(toasts[0].type, 'danger');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
