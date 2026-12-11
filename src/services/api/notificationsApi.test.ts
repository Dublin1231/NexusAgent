import test from 'node:test';
import assert from 'node:assert/strict';
import { notificationsApi, type NotificationListResult } from './notificationsApi';
import type { NotificationItem } from '../../types/platform';

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ code: 0, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const notification: NotificationItem = {
  id: 'notif-1',
  category: '审批通知',
  title: '待审批',
  description: '请处理',
  timestamp: '2026-12-11T00:00:00.000Z',
  unread: true,
  targetModule: 'inbox',
  targetSubId: 'app-1',
};

test('notificationsApi：查询参数与全部已读请求', async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string; body?: string }[] = [];
  globalThis.fetch = (async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (String(input).includes('read-all')) {
      return jsonResponse({ updated: 1, unreadCount: 0 });
    }
    const result: NotificationListResult = { items: [notification], total: 1, unreadCount: 1 };
    return jsonResponse(result);
  }) as typeof fetch;

  try {
    const list = await notificationsApi.list({ category: '审批通知', unread: true, limit: 5 });
    assert.equal(list.items[0].id, 'notif-1');

    const marked = await notificationsApi.markAllRead('审批通知');
    assert.equal(marked.unreadCount, 0);

    await notificationsApi.markAllRead();

    const query = new URLSearchParams({ category: '审批通知', unread: 'true', limit: '5' });
    assert.deepEqual(calls, [
      {
        url: `/api/v1/notifications?${query.toString()}`,
        method: 'GET',
        body: undefined,
      },
      {
        url: '/api/v1/notifications/read-all',
        method: 'PATCH',
        body: JSON.stringify({ category: '审批通知' }),
      },
      {
        url: '/api/v1/notifications/read-all',
        method: 'PATCH',
        body: JSON.stringify({}),
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
