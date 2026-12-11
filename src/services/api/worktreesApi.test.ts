import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorktreeListPath, describeWorktreeError, worktreesApi } from './worktreesApi';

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

test('worktree 列表查询串用 URLSearchParams 编码中文、空格、&、=、#', () => {
  const path = buildWorktreeListPath({
    projectId: '项目 A&=#1',
    status: 'in_use',
  });
  const url = new URL(path, 'http://local');
  assert.equal(url.pathname, '/api/v1/worktrees');
  assert.equal(url.searchParams.get('projectId'), '项目 A&=#1');
  assert.equal(url.searchParams.get('status'), 'in_use');
  assert.match(path, /%E9%A1%B9%E7%9B%AE\+A%26%3D%231/);
});

test('worktree 列表、清理与删除使用真实路由', async () => {
  const stub = stubFetch([
    { items: [], total: 0 },
    { retentionDays: 7, items: [], total: 0 },
    {
      worktreeId: 'wt-1',
      path: 'C:/worktrees/wt-1',
      branch: 'work/wt-1',
      branchPreserved: true,
      status: 'removed',
      attempts: 1,
      nextRetryAt: null,
      usedNativeFallback: false,
      pruned: false,
    },
  ]);
  try {
    await worktreesApi.list();
    await worktreesApi.cleanup();
    await worktreesApi.remove('wt/1');

    assert.deepEqual(
      stub.calls.map((call) => [call.method, call.url]),
      [
        ['GET', '/api/v1/worktrees'],
        ['POST', '/api/v1/worktrees/cleanup'],
        ['DELETE', '/api/v1/worktrees/wt%2F1'],
      ]
    );
  } finally {
    stub.restore();
  }
});

test('40920 保留后端原文并补充 reason 提示', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        code: 40920,
        message: '分支 work/wt-1 相对 main 仍有 2 个未合并提交，请确认放弃后再删除',
        reason: 'unmerged_commits',
      }),
      { status: 409, headers: { 'content-type': 'application/json' } }
    )) as typeof fetch;
  try {
    await assert.rejects(
      () => worktreesApi.remove('wt-1'),
      (error: { code?: number; message: string }) => {
        const view = describeWorktreeError(error as never);
        assert.equal(error.code, 40920);
        assert.equal(view.reason, 'unmerged_commits');
        assert.match(view.message, /2 个未合并提交/);
        return true;
      }
    );
  } finally {
    globalThis.fetch = original;
  }
});
