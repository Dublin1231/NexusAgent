import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlatformStores } from './platformStores';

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

function paged<T>(items: T[]) {
  return { items, total: items.length, page: 1, pageSize: 100, hasMore: false };
}

const RUN_DTO = {
  id: 'run-3',
  taskId: 'task-2',
  goalId: null,
  adapterId: 'exec-claude',
  status: '已完成' as const,
  outcome: 'succeeded' as const,
  failureReason: null,
  commit: 'HEAD',
  priority: 0,
  exitCode: null,
  model: 'claude-sonnet-4',
  totalTokens: 15200,
  durationMs: 138000,
  cwd: '/workspace',
  willExecuteCommand: null,
  queuedAt: '2026-12-15T01:00:00.000Z',
  startedAt: '2026-12-15T01:00:00.000Z',
  endedAt: '2026-12-15T01:02:18.000Z',
  version: 1,
  queuePosition: null,
  branch: 'main',
  taskTitle: '系统架构设计与接口规约',
  executorName: 'Claude Code',
  inputTokens: null,
  outputTokens: null,
  costRmb: 0.35,
  usageSource: null,
};

const STEP_DTO = {
  seq: 1,
  kind: 'command',
  title: '系统架构文档版本校验与评审',
  status: 'completed',
  detail: {},
  itemId: null,
  sourceSequence: 1,
  command: 'npm test',
  startedAt: '2026-12-15T01:00:00.000Z',
  endedAt: '2026-12-15T01:00:01.000Z',
  durationMs: 1000,
};

function installFetch(calls: RecordedCall[]): () => void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method });
    if (url === '/api/v1/runs/run-3/save-evidence') {
      return jsonResponse({
        id: 'ev-saved',
        name: '系统架构文档版本校验与评审-执行凭证.log',
        type: '测试日志',
        status: 'saved',
        sha256: 'a'.repeat(64),
      });
    }
    if (url.startsWith('/api/v1/runs/run-3/steps')) {
      return jsonResponse({ items: [STEP_DTO], total: 1, nextAfterSeq: 1, hasMore: false });
    }
    if (url.startsWith('/api/v1/runs')) {
      return jsonResponse({ items: [RUN_DTO], total: 1, page: 1, pageSize: 30, hasMore: false });
    }
    if (url.startsWith('/api/v1/evidence')) {
      return jsonResponse(paged([{ id: 'ev-api', name: '后端存证', type: '测试日志', status: 'saved' }]));
    }
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

test('demo 默认六个 store 全部 apiBacked', () => {
  const stores = createPlatformStores(false);
  assert.deepEqual(stores.apiBackedStores, {
    budgetStore: true,
    settingsStore: true,
    goalsStore: true,
    runsStore: true,
    evidenceStore: true,
    inboxStore: true,
  });
});

test('saveRunStepAsEvidence 成功后接线 refreshEvidenceList 发出 evidence 列表请求', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  try {
    const stores = createPlatformStores(false);
    await stores.runsStore.getState().loadRuns();
    await stores.runsStore.getState().loadRunSteps('run-3');

    const run = stores.runsStore.getState().runs[0];
    assert.equal(run.steps.length, 1);

    await stores.runsStore.getState().saveRunStepAsEvidence(run.id, run.steps[0].id);

    const saveIndex = calls.findIndex(
      (call) => call.method === 'POST' && call.url === '/api/v1/runs/run-3/save-evidence'
    );
    const listIndex = calls.findIndex(
      (call, index) =>
        index > saveIndex && call.method === 'GET' && call.url.startsWith('/api/v1/evidence')
    );
    assert.ok(saveIndex >= 0);
    assert.ok(listIndex > saveIndex);
  } finally {
    restore();
  }
});
