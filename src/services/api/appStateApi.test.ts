import test from 'node:test';
import assert from 'node:assert/strict';
import { appStateApi, onboardingAppStateApi } from './appStateApi';
import type { OnboardingAppState } from '../../types/platform';

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ code: 0, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const onboarding: OnboardingAppState = {
  completed: true,
  skipped: false,
  step: 3,
  unlimitedBudget: false,
  budgetRmb: 20,
  updatedAt: '2026-12-10T12:00:00.000Z',
};

test('appStateApi：读写指定 key，缺省值为 null', async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string; body?: string }[] = [];
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (init?.method === 'PUT') {
      return jsonResponse({
        key: 'onboarding',
        value: JSON.parse(String(init.body)).value,
        updatedAt: '2026-12-10T12:00:00.000Z',
      });
    }
    return jsonResponse({ key: 'onboarding', value: null, updatedAt: null });
  }) as typeof fetch;

  try {
    const missing = await onboardingAppStateApi.get();
    assert.equal(missing.value, null);

    const saved = await onboardingAppStateApi.put(onboarding);
    assert.deepEqual(saved.value, onboarding);

    const custom = await appStateApi.get<{ theme: string }>('ui:theme');
    assert.equal(custom.key, 'onboarding');

    assert.deepEqual(calls, [
      { url: '/api/v1/app-state/onboarding', method: 'GET', body: undefined },
      {
        url: '/api/v1/app-state/onboarding',
        method: 'PUT',
        body: JSON.stringify({ value: onboarding }),
      },
      { url: '/api/v1/app-state/ui%3Atheme', method: 'GET', body: undefined },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
