import test from 'node:test';
import assert from 'node:assert/strict';
import type { ApprovalItem, NotificationItem } from '../types/platform';
import type { InboxSnapshot } from '../services/api/inboxApi';
import { createInboxStore, type InboxStoreDeps } from './inboxStore';

interface RecordedCall {
  url: string;
  method: string;
  body?: string;
}

interface RecordedToast {
  title: string;
  description?: string;
  type?: string;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ code: 0, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function errorResponse(message: string, status = 500): Response {
  return new Response(JSON.stringify({ code: 50001, message }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeDeps(toasts: RecordedToast[]): InboxStoreDeps {
  return {
    isRealMode: false,
    addToast: (title, description, type) => toasts.push({ title, description, type }),
    realAction: async () => true,
    navigateToEntity: () => {},
  };
}

function makeNotification(overrides: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id: 'notif-demo-api',
    category: '审批通知',
    title: '演示通知',
    description: '来自 demo SQLite',
    timestamp: '2026-12-13T00:00:00.000Z',
    unread: true,
    targetModule: 'inbox',
    targetSubId: 'app-demo-api',
    ...overrides,
  };
}

function makeApproval(overrides: Partial<ApprovalItem> = {}): ApprovalItem {
  return {
    id: 'app-demo-api',
    title: '演示审批',
    type: '敏感发布',
    requester: 'Codex',
    project: '演示项目',
    timestamp: '2026-12-13T00:00:00.000Z',
    status: '待审批',
    actionSummary: '发布演示版本',
    impacts: [],
    evidenceSummary: [],
    reason: '演示',
    validityNote: '有效',
    commitHash: 'abc1234',
    runId: null,
    version: 1,
    ...overrides,
  };
}

function emptySnapshot(): InboxSnapshot {
  return {
    items: [],
    count: 0,
    counts: {
      approvals: 0,
      runs: 0,
      blockedTasks: 0,
      evidence: 0,
      resumableRuns: 0,
    },
    generatedAt: '2026-12-13T00:00:00.000Z',
  };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

test('demo + apiBacked：通知与收件箱首次加载都走 API', async () => {
  const originalFetch = globalThis.fetch;
  const calls: RecordedCall[] = [];
  const notification = makeNotification();
  const snapshot = emptySnapshot();
  const store = createInboxStore(false, () => makeDeps([]), true);

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (url.startsWith('/api/v1/notifications')) {
      return jsonResponse({ items: [notification], total: 1, unreadCount: 1 });
    }
    if (url === '/api/v1/inbox') return jsonResponse(snapshot);
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;

  try {
    assert.equal(store.getState().notifications.length, 0);
    assert.deepEqual(store.getState().approvals, []);

    await store.getState().refreshNotifications();
    await store.getState().refreshInbox();

    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.url}`),
      ['GET /api/v1/notifications?limit=100', 'GET /api/v1/inbox']
    );
    assert.equal(store.getState().notifications[0].id, notification.id);
    assert.equal(store.getState().inboxGeneratedAt, snapshot.generatedAt);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('demo + apiBacked：全部已读调用 PATCH 并用列表响应刷新', async () => {
  const originalFetch = globalThis.fetch;
  const calls: RecordedCall[] = [];
  const notification = makeNotification();
  const store = createInboxStore(false, () => makeDeps([]), true);
  store.getState().applyNotificationsSnapshot([notification]);

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({
      url,
      method,
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (url === '/api/v1/notifications/read-all' && method === 'PATCH') {
      return jsonResponse({ updated: 1, unreadCount: 0 });
    }
    if (url === '/api/v1/notifications?limit=100') {
      return jsonResponse({ items: [{ ...notification, unread: false }], total: 1, unreadCount: 0 });
    }
    throw new Error(`unexpected request: ${method} ${url}`);
  }) as typeof fetch;

  try {
    store.getState().markAllNotificationsRead();
    await flush();

    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.url}`),
      ['PATCH /api/v1/notifications/read-all', 'GET /api/v1/notifications?limit=100']
    );
    assert.equal(store.getState().notifications[0].unread, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('demo + apiBacked：审批决策调用接口并按响应更新', async () => {
  const originalFetch = globalThis.fetch;
  const calls: RecordedCall[] = [];
  const store = createInboxStore(false, () => makeDeps([]), true);
  store.getState().applyInboxSnapshot([makeApproval()]);

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({
      url,
      method,
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (url === '/api/v1/approvals/app-demo-api/decision' && method === 'POST') {
      return jsonResponse(makeApproval({ status: '已批准', version: 2 }));
    }
    if (url === '/api/v1/inbox') return jsonResponse(emptySnapshot());
    throw new Error(`unexpected request: ${method} ${url}`);
  }) as typeof fetch;

  try {
    store.getState().handleApprovalAction('app-demo-api', '已批准');
    await flush();

    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, '/api/v1/approvals/app-demo-api/decision');
    assert.deepEqual(JSON.parse(calls[0].body ?? '{}'), {
      decision: '已批准',
      expectedVersion: 1,
    });
    assert.equal(store.getState().approvals[0].status, '已批准');
    assert.equal(store.getState().approvals[0].version, 2);
    assert.equal(calls.some((call) => call.url === '/api/v1/inbox'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('demo + apiBacked：接口失败展示 danger toast 与后端原文', async () => {
  const originalFetch = globalThis.fetch;
  const toasts: RecordedToast[] = [];
  const message = 'demo 收件箱操作被后端拒绝：版本已变化';
  const store = createInboxStore(false, () => makeDeps(toasts), true);
  store.getState().applyInboxSnapshot([makeApproval()]);

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.endsWith('/decision') && init?.method === 'POST') {
      return errorResponse(message, 409);
    }
    if (url === '/api/v1/inbox') return jsonResponse(emptySnapshot());
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;

  try {
    store.getState().handleApprovalAction('app-demo-api', '已批准');
    await flush();

    const failure = toasts.find((toast) => toast.title === '操作未成功');
    assert.ok(failure);
    assert.equal(failure.description, message);
    assert.equal(failure.type, 'danger');
    assert.equal(store.getState().approvals[0].status, '待审批');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
