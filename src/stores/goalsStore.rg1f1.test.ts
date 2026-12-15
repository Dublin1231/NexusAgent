import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoalsStore, type GoalsStoreDeps } from './goalsStore';
import { createPlatformStores } from './platformStores';
import { INITIAL_CONVERSATIONS } from '../data/initialData';

const BOOTSTRAP = {
  projects: [{ id: 'proj-api', name: '后端项目' }],
  conversations: [{ id: 'conv-api', title: '后端会话' }],
  tasks: [],
  approvals: [],
  evidenceFiles: [],
  runs: [],
};

interface RecordedCall {
  url: string;
  method: string;
  body?: unknown;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ code: 0, message: 'OK', data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function paged<T>(items: T[]) {
  return { items, total: items.length, page: 1, pageSize: 100, hasMore: false };
}

function installFetch(calls: RecordedCall[], overrides: Record<string, unknown> = {}): () => void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({
      url,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    if (overrides[url] !== undefined) return jsonResponse(overrides[url]);
    if (url === '/api/v1/bootstrap') return jsonResponse(BOOTSTRAP);
    if (url.startsWith('/api/v1/conversations/') && url.endsWith('/messages') && method === 'POST') {
      return jsonResponse({ delivery: 'next_turn', runId: null, notice: null });
    }
    if (url === '/api/v1/goals' && method === 'POST') {
      return jsonResponse({ goal: { id: 'conv-created', title: '新建目标' } });
    }
    if (url.startsWith('/api/v1/model-providers')) {
      return jsonResponse(
        paged([{ id: 'codex', name: '演示供应商', configured: true, enabled: true, models: ['gpt-5.3-codex'] }])
      );
    }
    if (url.startsWith('/api/v1/executors')) return jsonResponse(paged([]));
    if (url === '/api/v1/budget') {
      return jsonResponse({
        level: 'ok',
        dailyBudgetRmb: 100,
        usedRmb: 0,
        ratio: 0,
        localDate: '2026-12-15',
        unpricedRecords: 0,
      });
    }
    if (url === '/api/v1/inbox') {
      return jsonResponse({
        items: [],
        count: 0,
        counts: { approvals: 0, runs: 0, blockedTasks: 0, evidence: 0, resumableRuns: 0 },
        generatedAt: '2026-12-15T00:00:00.000Z',
      });
    }
    if (url.startsWith('/api/v1/notifications')) return jsonResponse({ items: [], total: 0, unreadCount: 0 });
    throw new Error(`unexpected request: ${method} ${url}`);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

function makeDeps(
  isRealMode: boolean,
  extra: { onRefresh?: () => void; toasts?: string[]; onModule?: (m: string) => void } = {}
): GoalsStoreDeps {
  return {
    isRealMode,
    getExecutors: () => [],
    getActiveProviderId: () => 'codex',
    getSelectedModel: () => 'gpt-5.3-codex',
    isBudgetPaused: () => false,
    recordCostUsage: () => undefined,
    setActiveModule: (m) => extra.onModule?.(m),
    addToast: (title) => extra.toasts?.push(title),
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

test('demo 默认：sendMessage 仍追加「对话后端未接入」提示，不发请求', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  const toasts: string[] = [];
  try {
    const store = createGoalsStore(false, () => makeDeps(false, { toasts }));
    const convId = INITIAL_CONVERSATIONS[0].id;
    const before = store.getState().conversations.find((c) => c.id === convId)?.messages.length ?? 0;

    await store.getState().sendMessage(convId, '你好', 'gpt-5.3-codex', 'single');

    const conv = store.getState().conversations.find((c) => c.id === convId);
    assert.equal(conv?.messages.length, before + 2);
    assert.ok(
      conv?.messages.some((m) =>
        String(m.content).includes('对话后端未接入。本次消息未发送给任何模型。')
      )
    );
    assert.deepEqual(calls, []);
    assert.ok(toasts.includes('对话后端未接入'));
  } finally {
    restore();
  }
});

test('apiBacked=true：appendGoalMessage 调用会话消息接口并触发刷新', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  let refreshed = 0;
  try {
    const store = createGoalsStore(false, () => makeDeps(false, { onRefresh: () => (refreshed += 1) }), true);
    store.getState().applyGoalsSnapshot({ projects: [], conversations: [], tasks: [] });

    const result = await store.getState().appendGoalMessage('conv-1', '补充要求', 'run-1');

    assert.deepEqual(result, { delivery: 'next_turn', runId: null, notice: null });
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      ['POST /api/v1/conversations/conv-1/messages']
    );
    assert.deepEqual(calls[0].body, { content: '补充要求', runId: 'run-1' });
    assert.equal(refreshed, 1);
  } finally {
    restore();
  }
});

test('apiBacked=true：sendMessage 走会话消息接口，不追加本地提示', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  let refreshed = 0;
  try {
    const store = createGoalsStore(false, () => makeDeps(false, { onRefresh: () => (refreshed += 1) }), true);
    store.getState().applyGoalsSnapshot({ projects: [], conversations: [], tasks: [] });

    await store.getState().sendMessage('conv-1', '继续', 'gpt-5.3-codex', 'single');

    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      ['POST /api/v1/conversations/conv-1/messages']
    );
    assert.deepEqual(calls[0].body, { content: '继续' });
    assert.deepEqual(store.getState().conversations, []);
    assert.equal(refreshed, 1);
  } finally {
    restore();
  }
});

test('apiBacked=true：submitStartPagePrompt 调用目标创建接口并刷新', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  let refreshed = 0;
  const modules: string[] = [];
  try {
    const store = createGoalsStore(
      false,
      () => makeDeps(false, { onRefresh: () => (refreshed += 1), onModule: (m) => modules.push(m) }),
      true
    );
    store.getState().applyGoalsSnapshot({ projects: [], conversations: [], tasks: [] });

    await store.getState().submitStartPagePrompt('做一次安全检查', 'gpt-5.3-codex', false);

    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      ['POST /api/v1/goals']
    );
    assert.deepEqual(calls[0].body, {
      projectId: 'proj-cs',
      prompt: '做一次安全检查',
      divisionMode: 'auto',
      providerId: 'codex',
      model: 'gpt-5.3-codex',
      autoDispatch: false,
      approvalMode: 'on_request',
    });
    assert.equal(refreshed, 1);
    assert.equal(store.getState().activeConversationId, 'conv-created');
    assert.equal(store.getState().isStartPage, false);
    assert.deepEqual(modules, ['chat']);
  } finally {
    restore();
  }
});

test('demo 默认：submitStartPagePrompt 不发请求，仍创建本地目标', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const store = createGoalsStore(false, () => makeDeps(false));
    const before = store.getState().conversations.length;

    await store.getState().submitStartPagePrompt('修复登录页文案错别字', 'gpt-5.3-codex');

    assert.deepEqual(calls, []);
    assert.ok(store.getState().conversations.length > before);
    assert.equal(store.getState().isStartPage, false);
  } finally {
    restore();
  }
});

test('real 不变：sendMessage / appendGoalMessage / submitStartPagePrompt 仍走接口', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const store = createGoalsStore(true, () => makeDeps(true));

    await store.getState().sendMessage('conv-1', '继续', 'gpt-5.3-codex', 'single');
    await store.getState().appendGoalMessage('conv-1', '补充');
    await store.getState().submitStartPagePrompt('做一次安全检查', 'gpt-5.3-codex', false);

    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      [
        'POST /api/v1/conversations/conv-1/messages',
        'POST /api/v1/conversations/conv-1/messages',
        'POST /api/v1/goals',
      ]
    );
  } finally {
    restore();
  }
});

test('平台工厂：demo + goals 覆盖 true 时 sendMessage 走接口', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const stores = createPlatformStores(false, { apiBackedOverrides: { goalsStore: true } });
    assert.equal(stores.apiBackedStores.goalsStore, true);
    const convId = INITIAL_CONVERSATIONS[0].id;

    await stores.goalsStore.getState().sendMessage(convId, 'hello', 'gpt-5.3-codex', 'single');

    assert.ok(calls.some((c) => c.method === 'POST' && c.url === `/api/v1/conversations/${convId}/messages`));
    assert.ok(calls.some((c) => c.url === '/api/v1/bootstrap'));
  } finally {
    restore();
  }
});

test('平台工厂：demo 显式关闭 goals 时 sendMessage 不发会话消息请求', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const stores = createPlatformStores(false, { apiBackedOverrides: { goalsStore: false } });
    assert.equal(stores.apiBackedStores.goalsStore, false);
    const convId = INITIAL_CONVERSATIONS[0].id;

    await stores.goalsStore.getState().sendMessage(convId, 'hello', 'gpt-5.3-codex', 'single');

    assert.ok(!calls.some((c) => c.url.endsWith('/messages')));
    const conv = stores.goalsStore.getState().conversations.find((c) => c.id === convId);
    assert.ok(
      conv?.messages.some((m) => String(m.content).includes('对话后端未接入'))
    );
  } finally {
    restore();
  }
});
