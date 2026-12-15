import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSettingsStore,
  INITIAL_MODEL_PROVIDERS,
  REAL_MODEL_PROVIDERS,
} from './settingsStore';
import { INITIAL_EXECUTORS } from '../data/agentCatalog';
import type { ExecutorConfig, CustomModelVendor } from '../types/platform';

interface RecordedCall {
  url: string;
  method: string;
  body?: unknown;
}

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ code: 0, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const CREATED_EXECUTOR: ExecutorConfig = {
  id: 'exec-api',
  name: '后端执行者',
  providerId: 'codex',
  model: 'gpt-5.3-codex',
  roleTag: '联调',
  permission: '需审批',
  version: 1,
};

const CREATED_VENDOR: CustomModelVendor = {
  id: 'vendor-api',
  name: '后端厂商',
  protocol: 'openai',
  baseUrl: 'https://api.example.com',
  models: ['m1'],
  requiresKey: true,
  hasKey: true,
  preset: false,
};

function installFetch(calls: RecordedCall[]): () => void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url === '/api/v1/executors' && init?.method === 'POST') {
      return jsonResponse(CREATED_EXECUTOR);
    }
    if (url === '/api/v1/executors/exec-api' && init?.method === 'PATCH') {
      return jsonResponse({ ...CREATED_EXECUTOR, name: '改名' });
    }
    if (url === '/api/v1/executors/exec-api' && init?.method === 'DELETE') {
      return jsonResponse({ id: 'exec-api', deleted: true });
    }
    if (url === '/api/v1/model-providers' && init?.method === 'POST') {
      return jsonResponse(CREATED_VENDOR);
    }
    if (url === '/api/v1/model-providers/vendor-api' && init?.method === 'DELETE') {
      return jsonResponse({ id: 'vendor-api', deleted: true });
    }
    throw new Error(`unexpected request: ${url} ${init?.method ?? 'GET'}`);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

function makeStore(isRealMode: boolean, apiBacked: boolean) {
  let refreshes = 0;
  const store = createSettingsStore(
    isRealMode,
    () => ({
      isRealMode,
      addToast: () => {},
      refreshRealSnapshot: async () => {
        refreshes += 1;
      },
    }),
    apiBacked
  );
  return {
    store,
    refreshes: () => refreshes,
  };
}

test('demo 默认（apiBacked=false）：providers/executors 等于 INITIAL_*，改 provider 走本地', () => {
  const { store, refreshes } = makeStore(false, false);
  assert.deepEqual(store.getState().modelProviders, INITIAL_MODEL_PROVIDERS);
  assert.deepEqual(store.getState().executors, INITIAL_EXECUTORS);

  store.getState().updateModelProvider('codex', (prev) => ({ ...prev, accountLabel: '本地' }));
  assert.equal(store.getState().modelProviders.find((p) => p.id === 'codex')?.accountLabel, '本地');
  assert.equal(refreshes(), 0);
});

test('real 默认（apiBacked=true）：初始值不变，仍为 REAL_* 与空执行者', () => {
  const { store } = makeStore(true, true);
  assert.deepEqual(store.getState().modelProviders, REAL_MODEL_PROVIDERS);
  assert.deepEqual(store.getState().executors, []);
});

test('demo + apiBacked=true：初始值切到快照前 REAL_* 与空执行者', () => {
  const { store } = makeStore(false, true);
  assert.deepEqual(store.getState().modelProviders, REAL_MODEL_PROVIDERS);
  assert.deepEqual(store.getState().executors, []);
  assert.equal(store.getState().isRealDataMode, false);
});

test('demo + apiBacked=true：executor 增删改与 vendor 增删都走 API', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const { store, refreshes } = makeStore(false, true);

    const created = await store.getState().addExecutor({
      name: '后端执行者',
      providerId: 'codex',
      model: 'gpt-5.3-codex',
      roleTag: '联调',
      permission: '需审批',
    });
    assert.equal(created?.id, 'exec-api');

    store.getState().applySettingsSnapshot([], [CREATED_EXECUTOR]);
    assert.equal(await store.getState().updateExecutor('exec-api', { name: '改名' }), true);
    assert.equal(await store.getState().deleteExecutor('exec-api'), true);

    const vendor = await store.getState().createModelVendor({
      name: '后端厂商',
      protocol: 'openai',
      baseUrl: 'https://api.example.com',
      models: ['m1'],
      requiresKey: true,
      apiKey: 'sk-test',
    });
    assert.equal(vendor?.id, 'vendor-api');
    assert.equal(await store.getState().deleteModelVendor('vendor-api'), true);

    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.url}`),
      [
        'POST /api/v1/executors',
        'PATCH /api/v1/executors/exec-api',
        'DELETE /api/v1/executors/exec-api',
        'POST /api/v1/model-providers',
        'DELETE /api/v1/model-providers/vendor-api',
      ]
    );
    assert.equal(refreshes(), 5);
  } finally {
    restore();
  }
});
