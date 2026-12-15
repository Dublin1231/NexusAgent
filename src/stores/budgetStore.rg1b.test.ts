import test from 'node:test';
import assert from 'node:assert/strict';
import { createBudgetStore } from './budgetStore';

interface RecordedCall {
  url: string;
  method: string;
  body?: unknown;
}

const BUDGET = {
  level: 'ok' as const,
  dailyBudgetRmb: 50,
  usedRmb: 12,
  ratio: 0.24,
  localDate: '2026-12-15',
  unpricedRecords: 0,
};

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ code: 0, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function installFetch(calls: RecordedCall[]): () => void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url === '/api/v1/budget' && init?.method === 'PUT') return jsonResponse(BUDGET);
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

function makeStore(isRealMode: boolean, apiBacked: boolean) {
  const toasts: string[] = [];
  const store = createBudgetStore(
    isRealMode,
    () => ({
      isRealMode,
      addToast: (title) => toasts.push(title),
    }),
    apiBacked
  );
  return { store, toasts };
}

test('demo 默认（apiBacked=false）：初始 18.4，recordCostUsage 本地累加，setDailyBudgetRmb 不发请求', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const { store } = makeStore(false, false);
    assert.equal(store.getState().dailyUsedRmb, 18.4);

    store.getState().recordCostUsage(1);
    assert.equal(store.getState().dailyUsedRmb, 19.4);

    const saved = await store.getState().setDailyBudgetRmb(60);
    assert.equal(saved, true);
    assert.equal(store.getState().dailyBudgetRmb, 60);
    assert.equal(calls.length, 0);
  } finally {
    restore();
  }
});

test('real 默认（apiBacked=true）：初始 0，recordCostUsage 不累加，setDailyBudgetRmb 走 PUT', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const { store } = makeStore(true, true);
    assert.equal(store.getState().dailyUsedRmb, 0);

    store.getState().recordCostUsage(1);
    assert.equal(store.getState().dailyUsedRmb, 0);

    const saved = await store.getState().setDailyBudgetRmb(50);
    assert.equal(saved, true);
    assert.deepEqual(calls, [
      { url: '/api/v1/budget', method: 'PUT', body: { dailyBudgetRmb: 50 } },
    ]);
    assert.equal(store.getState().dailyUsedRmb, 12);
    assert.equal(store.getState().dailyBudgetRmb, 50);
  } finally {
    restore();
  }
});

test('demo + apiBacked=true：初始 0，recordCostUsage 不累加，setDailyBudgetRmb 走 PUT', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const { store } = makeStore(false, true);
    assert.equal(store.getState().dailyUsedRmb, 0);

    store.getState().recordCostUsage(2);
    assert.equal(store.getState().dailyUsedRmb, 0);

    const saved = await store.getState().setDailyBudgetRmb(50);
    assert.equal(saved, true);
    assert.deepEqual(calls, [
      { url: '/api/v1/budget', method: 'PUT', body: { dailyBudgetRmb: 50 } },
    ]);
  } finally {
    restore();
  }
});
