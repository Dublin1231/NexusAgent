import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEMO_API_BACKED_DEFAULTS,
  createPlatformStores,
  hasAnyApiBacked,
} from './platformStores';

interface RecordedCall {
  url: string;
  method: string;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ code: 0, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const BOOTSTRAP = {
  projects: [{ id: 'proj-api', name: '后端项目' }],
  conversations: [{ id: 'conv-api', title: '后端会话' }],
  tasks: [],
  approvals: [{ id: 'app-api', status: '待审批' }],
  evidenceFiles: [{ id: 'ev-api', name: '后端存证' }],
  runs: [],
};

const BUDGET = {
  level: 'ok',
  dailyBudgetRmb: 100,
  usedRmb: 50,
  ratio: 0.5,
  localDate: '2026-12-15',
  unpricedRecords: 0,
};

function paged<T>(items: T[]) {
  return { items, total: items.length, page: 1, pageSize: 100, hasMore: false };
}

function installFetch(calls: RecordedCall[]): () => void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url === '/api/v1/bootstrap') return jsonResponse(BOOTSTRAP);
    if (url.startsWith('/api/v1/model-providers')) {
      return jsonResponse(
        paged([
          { id: 'mp-api', name: '后端供应商', configured: true, enabled: true, models: ['gpt-5.3-codex'] },
        ])
      );
    }
    if (url.startsWith('/api/v1/executors')) {
      return jsonResponse(paged([{ id: 'exe-api', name: '后端执行器' }]));
    }
    if (url === '/api/v1/budget') return jsonResponse(BUDGET);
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
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

test('demo 默认标志：六个 store 均为 true', () => {
  assert.deepEqual(DEMO_API_BACKED_DEFAULTS, {
    budgetStore: true,
    settingsStore: true,
    goalsStore: true,
    runsStore: true,
    evidenceStore: true,
    inboxStore: true,
  });
  assert.deepEqual(createPlatformStores(false).apiBackedStores, { ...DEMO_API_BACKED_DEFAULTS });
});

test('real 下所有标志为 true，且覆盖参数不能把任何 store 设为 false', () => {
  const stores = createPlatformStores(true, { apiBackedOverrides: { budgetStore: false } });
  assert.deepEqual(stores.apiBackedStores, {
    budgetStore: true,
    settingsStore: true,
    goalsStore: true,
    runsStore: true,
    evidenceStore: true,
    inboxStore: true,
  });
});

test('demo 下覆盖参数只改对应标志', () => {
  const stores = createPlatformStores(false, {
    apiBackedOverrides: { goalsStore: false },
  });
  assert.deepEqual(stores.apiBackedStores, {
    budgetStore: true,
    settingsStore: true,
    goalsStore: false,
    runsStore: true,
    evidenceStore: true,
    inboxStore: true,
  });
});

test('real 下请求集合与改动前一致', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const stores = createPlatformStores(true);
    await stores.refreshApiBackedStores();
    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.url}`),
      [
        'GET /api/v1/bootstrap',
        'GET /api/v1/model-providers?page=1&pageSize=100',
        'GET /api/v1/executors?page=1&pageSize=100',
        'GET /api/v1/budget',
        'GET /api/v1/inbox',
        'GET /api/v1/notifications?limit=100',
      ]
    );
  } finally {
    restore();
  }
});

test('demo 默认请求集合为 bootstrap、providers、executors、budget、inbox、notifications', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const stores = createPlatformStores(false);
    await stores.refreshApiBackedStores();
    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.url}`),
      [
        'GET /api/v1/bootstrap',
        'GET /api/v1/model-providers?page=1&pageSize=100',
        'GET /api/v1/executors?page=1&pageSize=100',
        'GET /api/v1/budget',
        'GET /api/v1/inbox',
        'GET /api/v1/notifications?limit=100',
      ]
    );
  } finally {
    restore();
  }
});

test('demo + settings 覆盖：多出 providers 与 executors', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const stores = createPlatformStores(false, {
      apiBackedOverrides: { settingsStore: true },
    });
    await stores.refreshApiBackedStores();
    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.url}`),
      [
        'GET /api/v1/bootstrap',
        'GET /api/v1/model-providers?page=1&pageSize=100',
        'GET /api/v1/executors?page=1&pageSize=100',
        'GET /api/v1/budget',
        'GET /api/v1/inbox',
        'GET /api/v1/notifications?limit=100',
      ]
    );
  } finally {
    restore();
  }
});

test('demo 显式关闭 goals/runs 时 refreshApiBackedStores 不覆盖本地 goals store', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const stores = createPlatformStores(false, {
      apiBackedOverrides: { goalsStore: false, runsStore: false },
    });
    const snapshot = () => ({
      projects: stores.goalsStore.getState().projects,
      conversations: stores.goalsStore.getState().conversations,
      tasks: stores.goalsStore.getState().tasks,
    });
    const before = snapshot();

    await stores.refreshApiBackedStores();
    assert.deepEqual(snapshot(), before);

    const ok = await stores.realAction(async () => undefined, '已完成');
    assert.equal(ok, true);
    assert.deepEqual(snapshot(), before);
  } finally {
    restore();
  }
});

test('demo 默认下 refreshApiBackedStores 后 evidence/settings/budget 取自 API 快照', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const stores = createPlatformStores(false);
    await stores.refreshApiBackedStores();
    assert.deepEqual(
      stores.evidenceStore.getState().evidenceFiles.map((file) => file.id),
      ['ev-api']
    );
    assert.deepEqual(
      stores.settingsStore.getState().modelProviders.map((provider) => provider.id),
      ['mp-api']
    );
    assert.deepEqual(
      stores.settingsStore.getState().executors.map((executor) => executor.id),
      ['exe-api']
    );
    assert.equal(stores.budgetStore.getState().dailyUsedRmb, 50);
    assert.equal(stores.budgetStore.getState().dailyBudgetRmb, 100);
  } finally {
    restore();
  }
});

test('hasAnyApiBacked 真值表', () => {
  const none = {
    budgetStore: false,
    settingsStore: false,
    goalsStore: false,
    runsStore: false,
    evidenceStore: false,
    inboxStore: false,
  };
  assert.equal(hasAnyApiBacked(none), false);
  for (const key of Object.keys(none) as (keyof typeof none)[]) {
    assert.equal(hasAnyApiBacked({ ...none, [key]: true }), true);
  }
  assert.equal(hasAnyApiBacked({ ...none, inboxStore: true }), true);
  assert.equal(hasAnyApiBacked({ ...none, budgetStore: true, goalsStore: true }), true);
});
