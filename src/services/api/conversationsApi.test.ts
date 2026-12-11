import test from 'node:test';
import assert from 'node:assert/strict';
import {
  conversationsApi,
  dispatchReasons,
  type ConversationMessagePage,
  type DispatchGoalResult,
  type SendUserMessageResult,
} from './conversationsApi';

interface FetchCall {
  url: string;
  method: string;
  body?: unknown;
  headers?: Record<string, string>;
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
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    return new Response(
      JSON.stringify({ code: 0, message: 'OK', data: payloads[index++] }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test('conversationsApi：消息分页、运行中追加与上下文接口走真实路由', async () => {
  const messages: ConversationMessagePage = { messages: [{ id: 'm1' }], nextCursor: 12, hasMore: true };
  const sent: SendUserMessageResult = { delivery: 'steer', runId: 'run-1', notice: null };
  const context = { goalId: 'goal/1', title: '真实目标', project: null, executor: null, branch: null, status: 'running', usage: null, startedAt: 'now', updatedAt: 'now' };
  const stub = stubFetch([messages, sent, context]);
  try {
    assert.deepEqual(await conversationsApi.listMessages('goal/1', 7, 25), messages);
    assert.match(stub.calls[0].url, /^\/api\/v1\/conversations\/goal%2F1\/messages\?cursor=7&pageSize=25$/);

    assert.deepEqual(await conversationsApi.sendMessage('goal/1', '补充要求', 'run-1'), sent);
    assert.equal(stub.calls[1].method, 'POST');
    assert.deepEqual(stub.calls[1].body, { content: '补充要求', runId: 'run-1' });

    assert.deepEqual(await conversationsApi.context('goal/1'), context);
    assert.equal(stub.calls[2].url, '/api/v1/goals/goal%2F1/context');
  } finally {
    stub.restore();
  }
});

test('conversationsApi：子执行者、目标内搜索与派发接口携带真实参数', async () => {
  const subagents = [{ id: 'sa-1', status: 'running' }];
  const searchPage = { items: [], total: 0, page: 1, pageSize: 20, hasMore: false, q: '关键字', kinds: ['output'] };
  const dispatch: DispatchGoalResult = { goalId: 'g1', status: 'dispatching', taskId: 't1', runId: 'r1', branch: 'work/g1', queuePosition: 0, queueLength: 1 };
  const stub = stubFetch([subagents, searchPage, dispatch]);
  try {
    assert.deepEqual(await conversationsApi.subagents('g1'), subagents);
    assert.equal(stub.calls[0].url, '/api/v1/goals/g1/subagents');

    assert.deepEqual(await conversationsApi.search('g1', '关键字', ['output']), searchPage);
    const searchUrl = new URL(stub.calls[1].url, 'http://local');
    assert.equal(searchUrl.pathname, '/api/v1/goals/g1/search');
    assert.equal(searchUrl.searchParams.get('q'), '关键字');
    assert.deepEqual(searchUrl.searchParams.getAll('kinds'), ['output']);

    assert.deepEqual(await conversationsApi.dispatch('g1', { willExecuteCommand: true, priority: 2 }), dispatch);
    assert.equal(stub.calls[2].method, 'POST');
    assert.deepEqual(stub.calls[2].body, { willExecuteCommand: true, priority: 2 });
    assert.ok(stub.calls[2].headers?.['idempotency-key']?.startsWith('dispatch-g1-'));
  } finally {
    stub.restore();
  }
});

test('dispatchReasons：读取 42210 data.reasons 原文', () => {
  const reasons = dispatchReasons({
    code: 42210,
    data: { reasons: [{ reason: 'not_git', message: '当前项目不是 Git 仓库' }] },
  });
  assert.deepEqual(reasons, ['当前项目不是 Git 仓库']);
  assert.deepEqual(dispatchReasons({ code: 42210 }), []);
});
