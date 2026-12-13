import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationsApi, type ConversationSearchPage } from '../services/api/conversationsApi';
import {
  INITIAL_GOAL_SEARCH_STATE,
  createGoalSearchRunner,
  goalSearchErrorText,
  type GoalSearchState,
} from './useGoalSearch';

function searchPage(overrides: Partial<ConversationSearchPage> = {}): ConversationSearchPage {
  return {
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    hasMore: false,
    q: '关键字',
    kinds: ['output', 'file', 'task'],
    ...overrides,
  };
}

function collector() {
  const states: GoalSearchState[] = [];
  return {
    states,
    emit: (state: GoalSearchState) => states.push(state),
    last: () => states[states.length - 1],
  };
}

test('createGoalSearchRunner：请求 URL 与 q/kinds 参数符合后端契约', async () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(
      JSON.stringify({ code: 0, message: 'OK', data: searchPage({ q: '共享 关键字' }) }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;
  try {
    const { emit, last } = collector();
    const runner = createGoalSearchRunner('goal/1', emit, conversationsApi.search);

    await runner.run('  共享 关键字  ');

    assert.equal(calls.length, 1);
    const url = new URL(calls[0], 'http://local');
    assert.equal(url.pathname, '/api/v1/goals/goal%2F1/search');
    assert.equal(url.searchParams.get('q'), '共享 关键字');
    assert.equal(url.searchParams.get('kinds'), 'output,file,task');
    assert.equal(last()?.status, 'success');
    assert.equal(last()?.query, '共享 关键字');
  } finally {
    globalThis.fetch = original;
  }
});

test('createGoalSearchRunner：空关键词不发请求，空结果落为 success 且 items 为空', async () => {
  let calls = 0;
  const { emit, last } = collector();
  const runner = createGoalSearchRunner('g1', emit, async () => {
    calls++;
    return searchPage({ q: '无结果' });
  });

  await runner.run('   ');
  assert.equal(calls, 0);
  assert.equal(last(), INITIAL_GOAL_SEARCH_STATE);

  await runner.run('无结果');
  assert.equal(calls, 1);
  assert.equal(last()?.status, 'success');
  assert.deepEqual(last()?.items, []);
  assert.equal(last()?.total, 0);
});

test('createGoalSearchRunner：错误原文透传，非标准错误回退提示', async () => {
  const { emit, last } = collector();
  const runner = createGoalSearchRunner('g1', emit, async () => {
    throw { status: 422, code: 42200, message: 'q 最多 200 个字符' };
  });

  await runner.run('超长关键词');

  assert.equal(last()?.status, 'error');
  assert.equal(last()?.error, 'q 最多 200 个字符');
  assert.equal(goalSearchErrorText({ status: 500 }), '搜索失败，请重试');
});

test('createGoalSearchRunner：同一关键词并发只发一次请求，完成后可再次检索', async () => {
  let calls = 0;
  let resolvePending: (page: ConversationSearchPage) => void = () => {};
  const pending = new Promise<ConversationSearchPage>((resolve) => {
    resolvePending = resolve;
  });
  const { emit } = collector();
  const runner = createGoalSearchRunner('g1', emit, async () => {
    calls++;
    return pending;
  });

  const first = runner.run('alpha');
  const second = runner.run('  alpha  ');
  assert.equal(calls, 1);

  resolvePending(searchPage({ q: 'alpha' }));
  await Promise.all([first, second]);
  assert.equal(calls, 1);

  await runner.run('alpha');
  assert.equal(calls, 2);
});

test('createGoalSearchRunner：过期响应不覆盖后发起的检索结果', async () => {
  const resolvers: Array<(page: ConversationSearchPage) => void> = [];
  const { emit, last } = collector();
  const runner = createGoalSearchRunner('g1', emit, async (_goalId, q) => {
    return new Promise<ConversationSearchPage>((resolve) => {
      resolvers.push((page) => resolve({ ...page, q }));
    });
  });

  const slow = runner.run('旧关键词');
  const fast = runner.run('新关键词');
  resolvers[1](searchPage({ total: 2 }));
  await fast;
  resolvers[0](searchPage({ total: 9 }));
  await slow;

  assert.equal(last()?.status, 'success');
  assert.equal(last()?.query, '新关键词');
  assert.equal(last()?.total, 2);
});
