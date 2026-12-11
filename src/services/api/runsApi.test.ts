import test from 'node:test';
import assert from 'node:assert/strict';
import { runsApi } from './runsApi';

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

test('listRuns 适配 BE-508a 分页对象与状态过滤参数', async () => {
  const page = {
    items: [{ id: 'run-1' }],
    total: 21,
    page: 2,
    pageSize: 10,
    hasMore: true,
  };
  const stub = stubFetch([page]);
  try {
    const result = await runsApi.listRuns({
      page: 2,
      pageSize: 10,
      statuses: ['等待中', '运行中'],
      order: 'desc',
      sort: 'queuedAt',
    });
    assert.deepEqual(result, page);
    assert.match(stub.calls[0].url, /^\/api\/v1\/runs\?/);
    const url = new URL(stub.calls[0].url, 'http://local');
    assert.equal(url.searchParams.get('page'), '2');
    assert.equal(url.searchParams.get('pageSize'), '10');
    assert.deepEqual(url.searchParams.getAll('status'), ['等待中', '运行中']);
  } finally {
    stub.restore();
  }
});

test('步骤、日志与单事件接口使用 afterSeq / sequence 游标', async () => {
  const stub = stubFetch([
    { items: [], total: 0, nextAfterSeq: 42, hasMore: true },
    [{ seq: 7, stream: 'stdout', chunk: 'ok' }],
    { runId: 'run-1', sequence: 42, type: 'item.completed', payload: {}, receivedAt: 'now' },
  ]);
  try {
    await runsApi.getRunSteps('run/1', {
      afterSeq: 42,
      limit: 50,
      q: 'npm test',
      kind: 'command',
      status: 'completed',
    });
    await runsApi.getRunLogs('run/1', 7);
    await runsApi.getRunEvent('run/1', 42);

    const stepsUrl = new URL(stub.calls[0].url, 'http://local');
    assert.equal(stepsUrl.pathname, '/api/v1/runs/run%2F1/steps');
    assert.equal(stepsUrl.searchParams.get('afterSeq'), '42');
    assert.equal(stepsUrl.searchParams.get('limit'), '50');
    assert.equal(stepsUrl.searchParams.get('q'), 'npm test');
    assert.equal(stepsUrl.searchParams.get('kind'), 'command');
    assert.equal(stepsUrl.searchParams.get('status'), 'completed');
    assert.equal(
      stub.calls[1].url,
      '/api/v1/runs/run%2F1/logs?afterSeq=7'
    );
    assert.equal(
      stub.calls[2].url,
      '/api/v1/runs/run%2F1/events/42'
    );
  } finally {
    stub.restore();
  }
});

test('终止、队列操作与能力查询使用真实路由', async () => {
  const stub = stubFetch([
    { id: 'run-1', status: '已终止' },
    { cancelled: true },
    { promoted: true },
    { adapterId: 'codex-cli', capabilityStatus: { steer: { status: 'unverified' } } },
  ]);
  try {
    await runsApi.terminateRun('run-1');
    await runsApi.cancelQueuedRun('run-1');
    await runsApi.promoteQueuedRun('run-1');
    const capabilities = await runsApi.getRunCapabilities('codex-cli');

    assert.equal(capabilities.adapterId, 'codex-cli');
    assert.deepEqual(
      stub.calls.map((call) => `${call.method} ${call.url}`),
      [
        'POST /api/v1/runs/run-1/terminate',
        'POST /api/v1/runs/run-1/cancel-queue',
        'POST /api/v1/runs/run-1/promote',
        'GET /api/v1/agents/codex-cli/capabilities',
      ]
    );
  } finally {
    stub.restore();
  }
});

test('saveEvidence 走运行存证真实路由且不发送客户端哈希', async () => {
  const saved = {
    id: 'ev-1',
    name: '执行测试-执行凭证.log',
    type: '测试日志' as const,
    status: '待归档',
    sha256: 'a'.repeat(64),
  };
  const stub = stubFetch([saved]);
  try {
    const result = await runsApi.saveEvidence('run-1', {
      name: saved.name,
      type: '测试日志',
      content: '执行测试',
    });
    assert.deepEqual(result, saved);
    assert.equal(stub.calls[0].method, 'POST');
    assert.equal(stub.calls[0].url, '/api/v1/runs/run-1/save-evidence');
    assert.deepEqual(stub.calls[0].body, {
      name: saved.name,
      type: '测试日志',
      content: '执行测试',
    });
  } finally {
    stub.restore();
  }
});
