import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvidenceStore, type EvidenceStoreDeps } from './evidenceStore';
import type { EvidencePage } from '../services/api/evidenceApi';

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ code: 0, message: 'OK', data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function evidenceRecord(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `${id}.log`,
    size: '2 KB',
    type: '审批记录',
    taskGroup: 'FE-07',
    taskGroupCompleteness: '1/1',
    taskId: 'task-1',
    taskTitle: '存证页接真实接口',
    submitter: 'local-user',
    updatedAt: '2026-12-11T10:00:00.000Z',
    status: '待归档',
    branch: 'feat/fe-07',
    commit: 'abc1234',
    hash: 'a'.repeat(64),
    chain: [],
    version: 2,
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

function createDeps(toasts: { title: string; description?: string; type?: string }[]): EvidenceStoreDeps {
  return {
    isRealMode: true,
    getExecutors: () => [],
    getCurrentProject: () => ({
      id: 'project-1',
      name: 'NexusAgent',
      status: '正常运行',
      branch: 'main',
      commit: 'abc1234',
      candidateBranch: 'main',
      candidateCommit: 'abc1234',
      updatedAt: '',
      directory: 'H:/NexusAgent-wt/fe-07',
    }),
    getActiveTaskId: () => 'task-1',
    addToast: (title, description, type) => toasts.push({ title, description, type }),
    realAction: async () => true,
  };
}

test('evidenceStore：真实列表排除已归档，并能加载归档、正文、证据链与缺失检测', async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  const responses = [
    page([
      evidenceRecord('ev-active'),
      evidenceRecord('ev-archived', { archivedAt: '2026-12-11T11:00:00.000Z' }),
    ]),
    page([evidenceRecord('ev-archived', { archivedAt: '2026-12-11T11:00:00.000Z' })]),
    {
      evidence: evidenceRecord('ev-active'),
      content: '审批通过记录',
      hashMatches: true,
    },
    {
      goalId: 'goal-1',
      items: [],
      events: [],
      total: 0,
    },
    {
      goalId: 'goal-1',
      items: [
        {
          taskId: 'task-1',
          taskNumber: '1.1',
          taskTitle: '存证页接真实接口',
          taskStatus: '已完成',
          ownerName: 'Codex',
          branch: 'feat/fe-07',
          expectedTypes: ['运行报告'],
          presentTypes: [],
          missingTypes: ['运行报告'],
        },
      ],
      total: 1,
      checkedTaskCount: 1,
    },
  ];

  globalThis.fetch = (async (input) => {
    calls.push(String(input));
    return jsonResponse(responses.shift());
  }) as typeof fetch;
  const toasts: { title: string; description?: string; type?: string }[] = [];
  const store = createEvidenceStore(true, () => createDeps(toasts));

  try {
    const listResult = await store.getState().refreshEvidenceList({
      status: '待归档',
      type: '审批记录',
    });
    assert.equal(listResult.ok, true);
    assert.deepEqual(
      store.getState().evidenceFiles.map((file) => file.id),
      ['ev-active']
    );
    assert.equal(store.getState().evidenceListLoading, false);

    const archivedResult = await store.getState().refreshArchivedEvidence({
      type: '审批记录',
    });
    assert.equal(archivedResult.ok, true);
    assert.equal(store.getState().archivedEvidenceFiles[0].archivedAt, '2026-12-11T11:00:00.000Z');

    const contentResult = await store.getState().loadEvidenceContent('ev-active');
    assert.equal(contentResult.ok, true);
    assert.equal(store.getState().evidenceContentById['ev-active'].content, '审批通过记录');

    const cachedContent = await store.getState().loadEvidenceContent('ev-active');
    assert.equal(cachedContent.ok, true);
    assert.equal(calls.filter((url) => url.includes('/content')).length, 1);

    const chainResult = await store.getState().loadGoalEvidenceChain('goal-1');
    assert.equal(chainResult.ok, true);
    assert.equal(store.getState().goalEvidenceChain?.goalId, 'goal-1');

    const missingResult = await store.getState().loadMissingEvidence('goal-1');
    assert.equal(missingResult.ok, true);
    assert.equal(store.getState().missingEvidence?.items[0].missingTypes[0], '运行报告');

    const listUrl = new URL(calls[0], 'http://local');
    assert.equal(listUrl.pathname, '/api/v1/evidence');
    assert.equal(listUrl.searchParams.get('status'), '待归档');
    assert.equal(listUrl.searchParams.get('type'), '审批记录');
    assert.equal(new URL(calls[1], 'http://local').pathname, '/api/v1/evidence/archived/list');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('evidenceStore：核验、单个归档和批量归档更新状态并刷新列表', async () => {
  const originalFetch = globalThis.fetch;
  const responses = [
    evidenceRecord('ev-1', { status: '已核验', verifiedBy: 'local-user', version: 3 }),
    page([evidenceRecord('ev-1', { status: '已核验', verifiedBy: 'local-user', version: 3 })]),
    evidenceRecord('ev-1', { archivedAt: '2026-12-11T12:00:00.000Z' }),
    page([]),
    page([evidenceRecord('ev-1', { archivedAt: '2026-12-11T12:00:00.000Z' })]),
    {
      items: [evidenceRecord('ev-1', { archivedAt: '2026-12-11T13:00:00.000Z' })],
      archivedIds: ['ev-1'],
      replayedIds: [],
    },
    page([]),
    page([evidenceRecord('ev-1', { archivedAt: '2026-12-11T13:00:00.000Z' })]),
  ];
  globalThis.fetch = (async () => jsonResponse(responses.shift())) as typeof fetch;
  const toasts: { title: string; description?: string; type?: string }[] = [];
  const store = createEvidenceStore(true, () => createDeps(toasts));
  store.getState().applyEvidenceSnapshot([evidenceRecord('ev-1') as never]);

  try {
    const verified = await store.getState().submitVerification(
      'ev-1',
      '已核验',
      '人工核验通过',
      2
    );
    assert.equal(verified.ok, true);
    assert.equal(store.getState().evidenceFiles[0].status, '已核验');

    const archived = await store.getState().archiveEvidenceFile('ev-1', '归档保留正文');
    assert.equal(archived.ok, true);
    assert.deepEqual(
      store.getState().evidenceFiles.map((file) => file.id),
      []
    );
    assert.equal(store.getState().archivedEvidenceFiles.length, 1);

    const batch = await store.getState().archiveEvidenceBatch(['ev-1'], '批量归档');
    assert.equal(batch.ok, true);
    assert.deepEqual(batch.ok ? batch.data.archivedIds : [], ['ev-1']);
    assert.ok(toasts.some((toast) => toast.title === '批量归档完成'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('evidenceStore：核验错误保留服务端错误码与原文，搜索使用真实列表后本地匹配', async () => {
  const originalFetch = globalThis.fetch;
  const responses = [
    new Response(
      JSON.stringify({
        code: 40901,
        message: '存证内容与登记时的 SHA-256 不一致，拒绝核验',
      }),
      { status: 409, headers: { 'content-type': 'application/json' } }
    ),
    page([
      evidenceRecord('ev-1', { name: '审批通过记录.log' }),
      evidenceRecord('ev-2', { name: '运行报告.log', type: '运行报告' }),
    ]),
  ];
  globalThis.fetch = (async () => {
    const response = responses.shift()!;
    return response instanceof Response ? response : jsonResponse(response);
  }) as typeof fetch;
  const toasts: { title: string; description?: string; type?: string }[] = [];
  const store = createEvidenceStore(true, () => createDeps(toasts));
  store.getState().applyEvidenceSnapshot([evidenceRecord('ev-1') as never]);

  try {
    const result = await store.getState().submitVerification(
      'ev-1',
      '已核验',
      '人工核验通过',
      2
    );
    assert.equal(result.ok, false);
    assert.equal(result.ok ? undefined : result.error.code, 40901);
    assert.equal(
      store.getState().lastEvidenceError?.message,
      '存证内容与登记时的 SHA-256 不一致，拒绝核验'
    );
    assert.ok(
      toasts.some(
        (toast) =>
          toast.description ===
          '存证内容与登记时的 SHA-256 不一致，拒绝核验（错误码 40901）'
      )
    );

    const search = await store.getState().searchEvidence('审批通过');
    assert.equal(search.ok, true);
    assert.deepEqual(
      search.ok ? search.data.map((file) => file.id) : [],
      ['ev-1']
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
