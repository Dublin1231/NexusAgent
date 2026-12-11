import test from 'node:test';
import assert from 'node:assert/strict';
import { pricingApi } from './pricingApi';

interface FetchCall {
  url: string;
  method: string;
  body?: unknown;
}

function stubFetch(payloads: unknown[]) {
  const original = globalThis.fetch;
  const calls: FetchCall[] = [];
  let index = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return new Response(
      JSON.stringify({ code: 0, message: 'OK', data: payloads[index++] }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

test('价格表读取与写入使用真实契约', async () => {
  const row = {
    id: 'price-1',
    vendor_id: 'vendor-1',
    model_pattern: 'deepseek-*',
    input_per_mtok_rmb: 1,
    cached_input_per_mtok_rmb: null,
    output_per_mtok_rmb: 2,
    source: 'user',
    updated_at: '2026-12-11T00:00:00.000Z',
  };
  const stub = stubFetch([{ items: [row] }, row]);
  try {
    const list = await pricingApi.list();
    const saved = await pricingApi.upsert({
      modelPattern: 'deepseek-*',
      vendorId: 'vendor-1',
      inputPerMtokRmb: 1,
      cachedInputPerMtokRmb: null,
      outputPerMtokRmb: 2,
    });

    assert.deepEqual(list.items, [row]);
    assert.deepEqual(saved, row);
    assert.deepEqual(
      stub.calls.map((call) => [call.method, call.url]),
      [
        ['GET', '/api/v1/pricing'],
        ['PUT', '/api/v1/pricing'],
      ]
    );
    assert.deepEqual(stub.calls[1].body, {
      modelPattern: 'deepseek-*',
      vendorId: 'vendor-1',
      inputPerMtokRmb: 1,
      cachedInputPerMtokRmb: null,
      outputPerMtokRmb: 2,
    });
  } finally {
    stub.restore();
  }
});
