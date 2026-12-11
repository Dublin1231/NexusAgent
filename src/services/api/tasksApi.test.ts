import test from 'node:test';
import assert from 'node:assert/strict';
import { tasksApi } from './tasksApi';

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ code: 0, message: 'OK', data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

test('tasksApi：任务详情、提交、交付物分页与三种 state 动作使用真实路径和载荷', async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string; body?: string }[] = [];
  globalThis.fetch = (async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    return jsonResponse({
      id: 'task-1',
      status: '进行中',
      version: 3,
      items: [],
      total: 0,
      page: 2,
      pageSize: 5,
      hasMore: false,
    });
  }) as typeof fetch;

  try {
    const detail = await tasksApi.getTask('task/1');
    assert.equal(detail.id, 'task-1');

    await tasksApi.getTaskCommits('task/1', 12);
    await tasksApi.getTaskDeliverables('task/1', {
      page: 2,
      pageSize: 5,
      sort: 'name',
      order: 'asc',
    });
    await tasksApi.applyTaskState('task/1', 'cancel', 2);
    await tasksApi.applyTaskState('task/1', 'retry', 3, '重新执行');
    await tasksApi.applyTaskState('task/1', 'accept', 4);

    assert.deepEqual(calls, [
      {
        url: '/api/v1/tasks/task%2F1',
        method: 'GET',
        body: undefined,
      },
      {
        url: '/api/v1/tasks/task%2F1/commits?limit=12',
        method: 'GET',
        body: undefined,
      },
      {
        url: '/api/v1/tasks/task%2F1/deliverables?page=2&pageSize=5&sort=name&order=asc',
        method: 'GET',
        body: undefined,
      },
      {
        url: '/api/v1/tasks/task%2F1/state',
        method: 'PATCH',
        body: JSON.stringify({ action: 'cancel', expectedVersion: 2 }),
      },
      {
        url: '/api/v1/tasks/task%2F1/state',
        method: 'PATCH',
        body: JSON.stringify({
          action: 'retry',
          note: '重新执行',
          expectedVersion: 3,
        }),
      },
      {
        url: '/api/v1/tasks/task%2F1/state',
        method: 'PATCH',
        body: JSON.stringify({ action: 'accept', expectedVersion: 4 }),
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

async function assertApiError(
  status: number,
  code: number,
  message: string,
  taskId: string,
  action: 'cancel' | 'retry' | 'accept'
): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        code,
        message,
        errors: [{ field: 'task', rule: 'state', message }],
      }),
      {
        status,
        headers: { 'content-type': 'application/json' },
      }
    )) as typeof fetch;

  try {
    await assert.rejects(
      () => tasksApi.applyTaskState(taskId, action, 1),
      (error: { status?: number; code?: number; message?: string }) => {
        assert.equal(error.status, status);
        assert.equal(error.code, code);
        assert.equal(error.message, message);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('tasksApi：40400、版本冲突 40900 与 42230 的服务端原文透传', async () => {
  await assertApiError(404, 40400, '任务不存在：task-nope', 'task-nope', 'retry');
  await assertApiError(409, 40900, '任务版本冲突（期望 1，当前 2）', 'task-1', 'cancel');
  await assertApiError(422, 42230, '命令执行能力门禁未通过', 'task-1', 'retry');
});
