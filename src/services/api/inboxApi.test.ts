import test from 'node:test';
import assert from 'node:assert/strict';
import { inboxApi, type InboxSnapshot } from './inboxApi';

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ code: 0, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const snapshot: InboxSnapshot = {
  items: [],
  count: 0,
  counts: { approvals: 0, runs: 0, blockedTasks: 0, evidence: 0, resumableRuns: 0 },
  generatedAt: '2026-12-11T00:00:00.000Z',
};

test('inboxApi：读取聚合列表并使用编码后的任务 id 提交解除请求', async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string; body?: string }[] = [];
  globalThis.fetch = (async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (String(input).endsWith('/unblock')) {
      return jsonResponse({ task: { id: 'task/1' }, blockKind: 'dependency', unblocked: true });
    }
    return jsonResponse(snapshot);
  }) as typeof fetch;

  try {
    const inbox = await inboxApi.getInbox();
    assert.equal(inbox.count, 0);

    const withNote = await inboxApi.unblockTask('task/1', '依赖已完成');
    assert.equal(withNote.unblocked, true);

    await inboxApi.unblockTask('task-2');

    assert.deepEqual(calls, [
      { url: '/api/v1/inbox', method: 'GET', body: undefined },
      {
        url: '/api/v1/tasks/task%2F1/unblock',
        method: 'POST',
        body: JSON.stringify({ note: '依赖已完成' }),
      },
      {
        url: '/api/v1/tasks/task-2/unblock',
        method: 'POST',
        body: JSON.stringify({}),
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
