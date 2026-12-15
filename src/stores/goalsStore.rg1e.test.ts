import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoalsStore, type GoalsStoreDeps } from './goalsStore';
import { createPlatformStores } from './platformStores';
import { INITIAL_CONVERSATIONS, INITIAL_PROJECTS, INITIAL_TASKS } from '../data/initialData';
import type { ProjectItem } from '../types/platform';

const BOOTSTRAP = {
  projects: [{ id: 'proj-api', name: '后端项目' }],
  conversations: [{ id: 'conv-api', title: '后端会话' }],
  tasks: [],
  approvals: [],
  evidenceFiles: [],
  runs: [],
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ code: 0, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeDeps(isRealMode: boolean): GoalsStoreDeps {
  return {
    isRealMode,
    getExecutors: () => [],
    getActiveProviderId: () => 'codex',
    getSelectedModel: () => 'gpt-5.3-codex',
    isBudgetPaused: () => false,
    recordCostUsage: () => undefined,
    setActiveModule: () => undefined,
    addToast: () => undefined,
    prependEvidence: () => undefined,
    refreshRealSnapshot: async () => undefined,
    realAction: async (fn) => {
      await fn();
      return true;
    },
  };
}

function installFetch(calls: string[]): () => void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === '/api/v1/bootstrap') return jsonResponse(BOOTSTRAP);
    if (url === '/api/v1/goals/conv-1/context') {
      return jsonResponse({
        goalId: 'conv-1',
        title: '后端会话',
        project: null,
        executor: null,
        branch: null,
        status: 'idle',
        usage: null,
        startedAt: '2026-12-15T00:00:00.000Z',
        updatedAt: '2026-12-15T00:00:00.000Z',
      });
    }
    if (url === '/api/v1/goals/conv-1/subagents') return jsonResponse([]);
    if (url === '/api/v1/inbox') {
      return jsonResponse({
        items: [],
        count: 0,
        counts: { approvals: 0, runs: 0, blockedTasks: 0, evidence: 0, resumableRuns: 0 },
        generatedAt: '2026-12-15T00:00:00.000Z',
      });
    }
    if (url.startsWith('/api/v1/notifications')) {
      return jsonResponse({ items: [], total: 0, unreadCount: 0 });
    }
    if (url.startsWith('/api/v1/model-providers')) {
      return jsonResponse({
        items: [
          { id: 'codex', name: '演示供应商', configured: true, enabled: true, models: ['gpt-5.3-codex'] },
        ],
        total: 1,
        page: 1,
        pageSize: 100,
        hasMore: false,
      });
    }
    if (url.startsWith('/api/v1/executors')) {
      return jsonResponse({ items: [], total: 0, page: 1, pageSize: 100, hasMore: false });
    }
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
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

test('demo 默认：初始 projects/conversations/tasks 等于 INITIAL_*', () => {
  const store = createGoalsStore(false, () => makeDeps(false));
  const state = store.getState();
  assert.deepEqual(state.projects, INITIAL_PROJECTS);
  assert.deepEqual(
    state.conversations,
    INITIAL_CONVERSATIONS.map((c) => ({ ...c, approvalMode: 'full_access' as const }))
  );
  assert.deepEqual(state.tasks, INITIAL_TASKS);
});

test('apiBacked=true：初始为空，applyGoalsSnapshot 后等于快照内容', () => {
  const store = createGoalsStore(false, () => makeDeps(false), true);
  assert.deepEqual(store.getState().projects, []);
  assert.deepEqual(store.getState().conversations, []);
  assert.deepEqual(store.getState().tasks, []);

  const projects = [{ ...INITIAL_PROJECTS[0], id: 'proj-snap' }] as ProjectItem[];
  store.getState().applyGoalsSnapshot({
    projects,
    conversations: [],
    tasks: [],
  });
  assert.deepEqual(store.getState().projects, projects);
  assert.deepEqual(store.getState().conversations, []);
  assert.deepEqual(store.getState().tasks, []);
});

test('real 不变：初始为空，loadConversationContext 仍请求 context/subagents', async () => {
  const calls: string[] = [];
  const restore = installFetch(calls);
  try {
    const store = createGoalsStore(true, () => makeDeps(true));
    assert.deepEqual(store.getState().projects, []);
    assert.deepEqual(store.getState().conversations, []);
    assert.deepEqual(store.getState().tasks, []);

    await store.getState().loadConversationContext('conv-1');
    assert.deepEqual(calls, [
      '/api/v1/goals/conv-1/context',
      '/api/v1/goals/conv-1/subagents',
    ]);
  } finally {
    restore();
  }
});

test('demo 默认：loadConversationContext 不发请求、不覆盖本地数据', async () => {
  const calls: string[] = [];
  const restore = installFetch(calls);
  try {
    const store = createGoalsStore(false, () => makeDeps(false));
    const before = store.getState().conversations;
    await store.getState().loadConversationContext('conv-1');
    assert.deepEqual(calls, []);
    assert.equal(store.getState().conversations, before);
  } finally {
    restore();
  }
});

test('demo + goalsStore 覆盖：初始为空，refreshApiBackedStores 写入 bootstrap 快照', async () => {
  const calls: string[] = [];
  const restore = installFetch(calls);
  try {
    const stores = createPlatformStores(false, {
      apiBackedOverrides: { goalsStore: true },
    });
    assert.equal(stores.apiBackedStores.goalsStore, true);
    assert.deepEqual(stores.goalsStore.getState().projects, []);

    await stores.refreshApiBackedStores();
    const state = stores.goalsStore.getState();
    assert.deepEqual(state.projects, BOOTSTRAP.projects);
    assert.deepEqual(state.conversations, BOOTSTRAP.conversations);
    assert.deepEqual(state.tasks, []);

    await state.loadConversationContext('conv-1');
    assert.ok(calls.includes('/api/v1/goals/conv-1/context'));
    assert.ok(calls.includes('/api/v1/goals/conv-1/subagents'));
  } finally {
    restore();
  }
});

test('demo 显式关闭 goals 时 refreshApiBackedStores 不覆盖 goals 本地数据', async () => {
  const calls: string[] = [];
  const restore = installFetch(calls);
  try {
    const stores = createPlatformStores(false, { apiBackedOverrides: { goalsStore: false } });
    const before = {
      projects: stores.goalsStore.getState().projects,
      conversations: stores.goalsStore.getState().conversations,
      tasks: stores.goalsStore.getState().tasks,
    };
    await stores.refreshApiBackedStores();
    assert.deepEqual(stores.goalsStore.getState().projects, before.projects);
    assert.deepEqual(stores.goalsStore.getState().conversations, before.conversations);
    assert.deepEqual(stores.goalsStore.getState().tasks, before.tasks);
  } finally {
    restore();
  }
});
