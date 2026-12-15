import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvidenceStore, type EvidenceStoreDeps } from './evidenceStore';
import type { EvidencePage } from '../services/api/evidenceApi';

interface RecordedCall {
  url: string;
  method: string;
  body?: string;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ code: 0, message: 'OK', data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function evidenceRecord(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `${id}.log`,
    size: '2 KB',
    type: '审批记录',
    taskGroup: 'RG-1c',
    taskGroupCompleteness: '1/1',
    taskId: 'task-1',
    taskTitle: '存证 demo API',
    submitter: 'local-user',
    updatedAt: '2026-12-15T00:00:00.000Z',
    status: '待归档',
    branch: 'rg/1c',
    commit: 'abc1234',
    hash: 'a'.repeat(64),
    chain: [],
    version: 1,
    runId: 'run-1',
    goalId: 'goal-1',
    archivedAt: null,
    ...overrides,
  };
}

function page(items: unknown[]): EvidencePage {
  return {
    items: items as EvidencePage['items'],
    total: items.length,
    page: 1,
    pageSize: items.length,
    hasMore: false,
  };
}

function createDeps(isRealMode: boolean): EvidenceStoreDeps {
  return {
    isRealMode,
    getExecutors: () => [],
    getCurrentProject: () => ({
      id: 'project-1',
      name: 'NexusAgent',
      status: '正常运行',
      branch: 'rg/1c',
      commit: 'abc1234',
      candidateBranch: 'rg/1c',
      candidateCommit: 'abc1234',
      updatedAt: '',
      directory: 'H:/NexusAgent-wt/rg-1c',
    }),
    getActiveTaskId: () => 'task-1',
    addToast: () => undefined,
    realAction: async () => true,
  };
}

function installFetch(calls: RecordedCall[], responses: Array<Response | unknown>): () => void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    const response = responses.shift();
    if (response === undefined) throw new Error(`unexpected request: ${String(input)}`);
    return response instanceof Response ? response : jsonResponse(response);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('waitFor timeout');
}

test('[RG-1c] demo 默认不调用 API，保持本地演示行为', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls, []);
  try {
    const store = createEvidenceStore(false, () => createDeps(false), false);
    assert.ok(store.getState().evidenceFiles.length > 0);
    assert.equal(store.getState().activeEvidenceId, 'ev-5');

    const list = await store.getState().refreshEvidenceList();
    assert.equal(list.ok, true);
    assert.equal(calls.length, 0);

    const archived = await store.getState().archiveEvidenceFile('ev-5');
    assert.equal(archived.ok, false);
    assert.match(archived.ok ? '' : archived.error.message, /不支持归档/);
    assert.equal(calls.length, 0);
  } finally {
    restore();
  }
});

test('[RG-1c] demo override apiBacked：列表、核验、归档都走 API', async () => {
  const calls: RecordedCall[] = [];
  const responses = [
    page([evidenceRecord('ev-1')]),
    evidenceRecord('ev-1', { status: '已核验', version: 2 }),
    page([evidenceRecord('ev-1', { status: '已核验', version: 2 })]),
    evidenceRecord('ev-1', { status: '已核验', archivedAt: '2026-12-15T01:00:00.000Z' }),
    page([]),
    page([evidenceRecord('ev-1', { archivedAt: '2026-12-15T01:00:00.000Z' })]),
  ];
  const restore = installFetch(calls, responses);
  try {
    const store = createEvidenceStore(false, () => createDeps(false), true);
    assert.deepEqual(store.getState().evidenceFiles, []);
    assert.equal(store.getState().activeEvidenceId, '');
    store.getState().applyEvidenceSnapshot([evidenceRecord('ev-1') as never]);

    const list = await store.getState().refreshEvidenceList();
    assert.equal(list.ok, true);
    assert.deepEqual(
      store.getState().evidenceFiles.map((file) => file.id),
      ['ev-1']
    );

    const verified = await store.getState().submitVerification('ev-1', '已核验', '人工核验通过', 1);
    assert.equal(verified.ok, true);
    assert.equal(store.getState().evidenceFiles[0].status, '已核验');

    const archived = await store.getState().archiveEvidenceFile('ev-1', '保留正文');
    assert.equal(archived.ok, true);
    assert.deepEqual(store.getState().evidenceFiles, []);
    assert.equal(store.getState().archivedEvidenceFiles[0].id, 'ev-1');

    assert.deepEqual(
      calls.map((call) => `${call.method} ${new URL(call.url, 'http://local').pathname}`),
      [
        'GET /api/v1/evidence',
        'PATCH /api/v1/evidence/ev-1/verify',
        'GET /api/v1/evidence',
        'POST /api/v1/evidence/ev-1/archive',
        'GET /api/v1/evidence',
        'GET /api/v1/evidence/archived/list',
      ]
    );
  } finally {
    restore();
  }
});

test('[RG-1c] apiBacked 删除映射为归档，登记走 POST /evidence', async () => {
  const calls: RecordedCall[] = [];
  const responses = [
    evidenceRecord('ev-del', { archivedAt: '2026-12-15T02:00:00.000Z' }),
    page([]),
    page([evidenceRecord('ev-del', { archivedAt: '2026-12-15T02:00:00.000Z' })]),
    evidenceRecord('ev-new', { name: 'rg1c.md', type: '运行报告', runId: 'run-1' }),
  ];
  const restore = installFetch(calls, responses);
  try {
    const store = createEvidenceStore(false, () => createDeps(false), true);
    store.getState().applyEvidenceSnapshot([evidenceRecord('ev-del') as never]);

    store.getState().deleteEvidenceFile('ev-del');
    await waitFor(() => store.getState().evidenceFiles.length === 0);
    assert.deepEqual(store.getState().evidenceFiles, []);
    assert.equal(store.getState().archivedEvidenceFiles[0].id, 'ev-del');

    const registered = store.getState().registerOutputEvidence({
      name: 'rg1c.md',
      type: '运行报告',
      taskTitle: 'RG-1c',
      content: '# RG-1c',
      runId: 'run-1',
    });
    assert.equal(registered.added, true);
    await waitFor(() => calls.some((call) => call.method === 'POST' && call.url === '/api/v1/evidence'));
    await waitFor(() => store.getState().evidenceFiles[0]?.id === 'ev-new');

    const post = calls.find(
      (call) => call.method === 'POST' && call.url === '/api/v1/evidence'
    );
    assert.deepEqual(JSON.parse(post!.body!), {
      taskId: 'task-1',
      runId: 'run-1',
      name: 'rg1c.md',
      type: '运行报告',
      content: '# RG-1c',
      branch: 'rg/1c',
    });
    assert.deepEqual(
      calls.map((call) => `${call.method} ${new URL(call.url, 'http://local').pathname}`),
      [
        'POST /api/v1/evidence/ev-del/archive',
        'GET /api/v1/evidence',
        'GET /api/v1/evidence/archived/list',
        'POST /api/v1/evidence',
      ]
    );
  } finally {
    restore();
  }
});

test('[RG-1c] apiBacked 的 addEvidenceFile 也通过最近运行登记到 POST /evidence', async () => {
  const calls: RecordedCall[] = [];
  const responses = [
    { items: [{ id: 'run-latest' }], total: 1, page: 1, pageSize: 1, hasMore: false },
    evidenceRecord('ev-added', { name: '压测报告#192.log', type: '测试日志', runId: 'run-latest' }),
  ];
  const restore = installFetch(calls, responses);
  try {
    const store = createEvidenceStore(false, () => createDeps(false), true);
    assert.equal(
      store.getState().addEvidenceFile('压测报告#192.log', '测试日志', '3. 后端流式服务与事件存储'),
      ''
    );
    await waitFor(() => store.getState().evidenceFiles[0]?.id === 'ev-added');

    const runList = calls.find((call) => new URL(call.url, 'http://local').pathname === '/api/v1/runs');
    assert.equal(runList?.method, 'GET');
    const runQuery = new URL(runList!.url, 'http://local').searchParams;
    assert.equal(runQuery.get('taskId'), 'task-1');
    assert.equal(runQuery.get('pageSize'), '1');

    const post = calls.find(
      (call) => call.method === 'POST' && call.url === '/api/v1/evidence'
    );
    assert.deepEqual(JSON.parse(post!.body!), {
      taskId: 'task-1',
      runId: 'run-latest',
      name: '压测报告#192.log',
      type: '测试日志',
      content: '# 压测报告#192.log\n\n该存证文件已通过自动化流水线校验，关联任务：3. 后端流式服务与事件存储',
      branch: 'rg/1c',
    });
  } finally {
    restore();
  }
});
