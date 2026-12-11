import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVIDENCE_TYPES,
  evidenceApi,
  formatEvidenceApiError,
  normalizeEvidenceRecord,
  toEvidenceApiError,
  type EvidencePage,
} from './evidenceApi';

test('evidenceApi：EVIDENCE_TYPES 包含审批记录', () => {
  assert.ok(EVIDENCE_TYPES.includes('审批记录'));
});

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
    archivedAt: null,
    ...overrides,
  };
}

test('evidenceApi：列表、归档列表、内容、证据链和缺失检测走真实路由', async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string }[] = [];
  const pages: EvidencePage[] = [
    {
      items: [normalizeEvidenceRecord(evidenceRecord('ev-active'))],
      total: 1,
      page: 1,
      pageSize: 20,
      hasMore: false,
    },
    {
      items: [
        normalizeEvidenceRecord(
          evidenceRecord('ev-archived', { archivedAt: '2026-12-11T11:00:00.000Z' })
        ),
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      hasMore: false,
    },
  ];
  const responses = [
    pages[0],
    pages[1],
    {
      evidence: evidenceRecord('ev-active'),
      content: '审批通过记录',
      hashMatches: true,
    },
    {
      goalId: 'goal-1',
      items: [],
      events: [
        {
          id: 'evt-1',
          evidenceId: 'ev-active',
          evidenceName: 'ev-active.log',
          kind: 'approval',
          action: 'approval_decided',
          title: '审批 · 已批准',
          description: '审批完成',
          timestamp: '2026-12-11T12:00:00.000Z',
          status: 'completed',
          runId: null,
          mergeId: null,
          approvalId: 'approval-1',
        },
      ],
      total: 0,
    },
    {
      goalId: 'goal-1',
      items: [],
      total: 0,
      checkedTaskCount: 2,
    },
  ];

  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET' });
    return jsonResponse(responses.shift());
  }) as typeof fetch;

  try {
    const list = await evidenceApi.listEvidence({
      status: '待归档',
      type: '审批记录',
      taskId: 'task/1',
      page: 2,
      pageSize: 5,
      sort: 'createdAt',
      order: 'asc',
    });
    assert.equal(list.items[0].type, '审批记录');
    assert.equal(list.items[0].size, '2 KB');

    const archived = await evidenceApi.listArchivedEvidence({ type: '审批记录' });
    assert.equal(archived.items[0].archivedAt, '2026-12-11T11:00:00.000Z');

    const content = await evidenceApi.getEvidenceContent('ev/active');
    assert.equal(content.content, '审批通过记录');
    assert.equal(content.hashMatches, true);

    const chain = await evidenceApi.getGoalEvidenceChain('goal/1');
    assert.equal(chain.events[0].kind, 'approval');

    const missing = await evidenceApi.getGoalEvidenceMissing('goal/1');
    assert.equal(missing.checkedTaskCount, 2);

    assert.equal(calls[0].method, 'GET');
    assert.equal(new URL(calls[0].url, 'http://local').pathname, '/api/v1/evidence');
    assert.equal(new URL(calls[0].url, 'http://local').searchParams.get('status'), '待归档');
    assert.equal(new URL(calls[0].url, 'http://local').searchParams.get('type'), '审批记录');
    assert.equal(new URL(calls[0].url, 'http://local').searchParams.get('taskId'), 'task/1');
    assert.equal(new URL(calls[1].url, 'http://local').pathname, '/api/v1/evidence/archived/list');
    assert.equal(new URL(calls[2].url, 'http://local').pathname, '/api/v1/evidence/ev%2Factive/content');
    assert.equal(new URL(calls[3].url, 'http://local').pathname, '/api/v1/goals/goal%2F1/evidence-chain');
    assert.equal(
      new URL(calls[4].url, 'http://local').pathname,
      '/api/v1/goals/goal%2F1/evidence-missing'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('evidenceApi：核验、单个归档和批量归档携带完整请求体', async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const responses = [
    evidenceRecord('ev-verify', { status: '已核验', verifiedBy: 'local-user' }),
    evidenceRecord('ev-archive', {
      archivedAt: '2026-12-11T13:00:00.000Z',
    }),
    {
      items: [evidenceRecord('ev-archive')],
      archivedIds: ['ev-archive'],
      replayedIds: [],
    },
  ];

  globalThis.fetch = (async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return jsonResponse(responses.shift());
  }) as typeof fetch;

  try {
    const verified = await evidenceApi.verifyEvidence('ev/verify', {
      status: '已核验',
      note: '人工核验通过',
      expectedVersion: 3,
    });
    assert.equal(verified.status, '已核验');

    await evidenceApi.archiveEvidence('ev/archive', '归档保留正文');
    await evidenceApi.archiveEvidenceBatch(['ev/archive'], '批量归档');

    assert.deepEqual(calls[0].body, {
      status: '已核验',
      note: '人工核验通过',
      expectedVersion: 3,
      confirm: true,
    });
    assert.deepEqual(calls[1].body, { note: '归档保留正文' });
    assert.deepEqual(calls[2].body, { ids: ['ev/archive'], note: '批量归档' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('evidenceApi：后端错误保留原始错误码与原文', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        code: 40901,
        message: '存证内容与登记时的 SHA-256 不一致，拒绝核验',
      }),
      {
        status: 409,
        headers: { 'content-type': 'application/json' },
      }
    )) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        evidenceApi.verifyEvidence('ev-1', {
          status: '已核验',
          note: '人工核验通过',
          expectedVersion: 1,
        }),
      (err) => {
        const apiError = toEvidenceApiError(err);
        assert.equal(apiError.status, 409);
        assert.equal(apiError.code, 40901);
        assert.equal(apiError.message, '存证内容与登记时的 SHA-256 不一致，拒绝核验');
        assert.equal(
          formatEvidenceApiError(apiError),
          '存证内容与登记时的 SHA-256 不一致，拒绝核验（错误码 40901）'
        );
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
