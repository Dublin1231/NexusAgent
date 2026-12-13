import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEvidence, normalizeTask, readDataMode, realApi } from './realDataApi';

interface FetchCall {
  url: string;
  method: string;
  body?: any;
  headers: Record<string, string>;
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
      headers: (init?.headers as Record<string, string>) ?? {},
    });
    const data = payloads[index++];
    return new Response(JSON.stringify({ code: 0, message: 'OK', data }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

test('readDataMode：没有 document 时默认 demo', () => {
  assert.equal(readDataMode(), 'demo');
});

test('normalizeTask：后端 null 字段只做占位展示', () => {
  const t = normalizeTask({ id: 't', status: '待开始', fileCount: null, duration: null, latestCommitHash: null, goalId: 'conv-1' });
  assert.equal(t.fileCount, 0);
  assert.equal(t.duration, '—');
  assert.equal(t.latestCommitHash, '—');
  assert.equal(t.goalId, 'conv-1');
  assert.equal(normalizeEvidence({ size: null, taskGroupCompleteness: null }).size, '—');
});

test('realApi 预算：读取 null 预算与设置/清除预算', async () => {
  const stub = stubFetch([
    { level: 'unset', dailyBudgetRmb: null, usedRmb: 0, ratio: null, localDate: '2026-11-25', unpricedRecords: 0 },
    { level: 'ok', dailyBudgetRmb: 120, usedRmb: 0, ratio: 0, localDate: '2026-11-25', unpricedRecords: 0 },
    { level: 'unset', dailyBudgetRmb: null, usedRmb: 0, ratio: null, localDate: '2026-11-25', unpricedRecords: 0 },
  ]);
  try {
    const initial = await realApi.getBudget();
    assert.equal(initial.dailyBudgetRmb, null);
    assert.equal(initial.usedRmb, 0);

    const set = await realApi.setBudget(120);
    assert.equal(set.dailyBudgetRmb, 120);
    assert.equal(stub.calls[1].method, 'PUT');
    assert.deepEqual(stub.calls[1].body, { dailyBudgetRmb: 120 });

    await realApi.setBudget(null);
    assert.deepEqual(stub.calls[2].body, { dailyBudgetRmb: null });
  } finally {
    stub.restore();
  }
});

test('realApi 模型来源：读取列表、创建厂商只回传脱敏字段、删除厂商', async () => {
  const vendor = {
    id: 'vendor-1',
    name: 'Kimi',
    protocol: 'openai',
    baseUrl: 'https://api.example.invalid/v1',
    models: ['kimi-k2'],
    requiresKey: true,
    hasKey: true,
    apiKeyLast4: 'abcd',
    preset: false,
  };
  const stub = stubFetch([
    { items: [{ id: 'codex', kind: 'subscription', loggedIn: null, accountLabel: null, models: ['gpt-5'] }] },
    vendor,
    { id: 'vendor-1', deleted: true },
  ]);
  try {
    const providers = await realApi.listModelProviders();
    assert.equal(providers[0].id, 'codex');
    assert.equal(providers[0].loggedIn, null);

    const created = await realApi.createModelProvider({
      name: 'Kimi',
      protocol: 'openai',
      baseUrl: 'https://api.example.invalid/v1',
      models: ['kimi-k2'],
      requiresKey: true,
      apiKey: 'unit' + '-test-key-abcd',
    });
    assert.equal(created.apiKeyLast4, 'abcd');
    assert.equal('apiKey' in created, false);
    assert.equal(stub.calls[1].method, 'POST');
    assert.equal(stub.calls[1].body.apiKey, 'unit' + '-test-key-abcd');
    assert.ok(stub.calls[1].headers['idempotency-key']);

    const deleted = await realApi.deleteModelProvider('vendor-1');
    assert.deepEqual(deleted, { id: 'vendor-1', deleted: true });
    assert.match(stub.calls[2].url, /\/api\/v1\/model-providers\/vendor-1$/);
  } finally {
    stub.restore();
  }
});

test('realApi 执行者：读取列表、创建与带 expectedVersion 更新', async () => {
  const exec = { id: 'exec-1', name: 'Codex', providerId: 'codex', model: 'gpt-5', roleTag: '实现', permission: '可写', version: 1 };
  const stub = stubFetch([
    { items: [exec] },
    exec,
    { ...exec, permission: '只读', version: 2 },
  ]);
  try {
    const list = await realApi.listExecutors();
    assert.equal(list[0].version, 1);

    const created = await realApi.createExecutor({
      name: 'Codex',
      providerId: 'codex',
      model: 'gpt-5',
      roleTag: '实现',
      permission: '可写',
    });
    assert.equal(created.id, 'exec-1');
    assert.equal(stub.calls[1].method, 'POST');
    assert.ok(stub.calls[1].headers['idempotency-key']);

    const updated = await realApi.updateExecutor('exec-1', { permission: '只读' }, 1);
    assert.equal(updated.version, 2);
    assert.equal(stub.calls[2].method, 'PATCH');
    assert.deepEqual(stub.calls[2].body, { permission: '只读', expectedVersion: 1 });
  } finally {
    stub.restore();
  }
});

test('realApi 模型来源 / 执行者：按分页契约逐页拉全量', async () => {
  const provider = { id: 'codex', kind: 'subscription', loggedIn: null, accountLabel: null, models: ['gpt-5'] };
  const exec = { id: 'exec-1', name: 'Codex', providerId: 'codex', model: 'gpt-5', roleTag: '实现', permission: '可写', version: 1 };
  const stub = stubFetch([
    { items: [provider], total: 2, page: 1, pageSize: 100, hasMore: true },
    { items: [{ ...provider, id: 'claude-code' }], total: 2, page: 2, pageSize: 100, hasMore: false },
    { items: [exec], total: 2, page: 1, pageSize: 100, hasMore: true },
    { items: [{ ...exec, id: 'exec-2' }], total: 2, page: 2, pageSize: 100, hasMore: false },
  ]);
  try {
    const providers = await realApi.listModelProviders();
    assert.deepEqual(
      providers.map((item) => item.id),
      ['codex', 'claude-code']
    );
    const executors = await realApi.listExecutors();
    assert.deepEqual(
      executors.map((item) => item.id),
      ['exec-1', 'exec-2']
    );
    assert.match(stub.calls[0].url, /\/api\/v1\/model-providers\?page=1&pageSize=100$/);
    assert.match(stub.calls[1].url, /\/api\/v1\/model-providers\?page=2&pageSize=100$/);
    assert.match(stub.calls[2].url, /\/api\/v1\/executors\?page=1&pageSize=100$/);
    assert.match(stub.calls[3].url, /\/api\/v1\/executors\?page=2&pageSize=100$/);
  } finally {
    stub.restore();
  }
});

test('realApi 运行：列表按 BE-508a 分页对象消费并继续支持步骤游标', async () => {
  const list = {
    items: [
      {
        id: 'run-1',
        taskId: 'task-1',
        adapterId: 'codex-cli',
        status: '运行中',
        taskTitle: '运行页真实接口',
      },
    ],
    total: 1,
    page: 1,
    pageSize: 30,
    hasMore: false,
  };
  const steps = { items: [], total: 0, nextAfterSeq: 12, hasMore: false };
  const stub = stubFetch([list, steps]);
  try {
    const page = await realApi.listRuns({ page: 1, pageSize: 30 });
    assert.equal(page.items[0].id, 'run-1');
    assert.equal(page.hasMore, false);

    const stepPage = await realApi.getRunSteps('run-1', { afterSeq: 12 });
    assert.equal(stepPage.nextAfterSeq, 12);
    assert.match(stub.calls[0].url, /^\/api\/v1\/runs\?/);
    assert.match(stub.calls[1].url, /\/api\/v1\/runs\/run-1\/steps\?afterSeq=12/);
  } finally {
    stub.restore();
  }
});
