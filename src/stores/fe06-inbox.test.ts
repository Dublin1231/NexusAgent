import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { NotificationItem } from '../types/platform';
import {
  approvalCommandText,
  isCredentialApproval,
  isHighRiskApproval,
  type ApprovalDetail,
} from '../services/api/approvalsApi';
import type { InboxItem, InboxSnapshot } from '../services/api/inboxApi';
import { createInboxStore, type InboxStoreDeps } from './inboxStore';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ code: 0, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function errorResponse(code: number, message: string, status = 422): Response {
  return new Response(JSON.stringify({ code, message }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeApproval(overrides: Partial<ApprovalDetail> = {}): ApprovalDetail {
  return {
    id: 'app-real',
    title: '生产发布审批',
    type: '敏感发布',
    requester: 'Codex',
    project: '测试项目',
    timestamp: '2026-12-11T00:00:00.000Z',
    status: '待审批',
    actionSummary: '合并 work/integration 到 main',
    impacts: [],
    evidenceSummary: [],
    reason: '发布',
    validityNote: '有效',
    commitHash: 'abc1234',
    runId: null,
    version: 1,
    actionKind: 'command',
    commandText: 'npm run deploy',
    ...overrides,
  };
}

function makeInboxItem(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    key: 'task:task-1',
    id: 'task-1',
    kind: 'blocked_task',
    category: 'task',
    title: '1. 阻塞任务',
    subtitle: '等待依赖',
    requester: 'Codex',
    projectName: '测试项目',
    status: '已阻塞',
    riskLevel: 'normal',
    urgent: false,
    waitSince: '2026-12-11T00:00:00.000Z',
    waitingMinutes: 5,
    waitText: '已等待 5 分钟',
    goalId: 'conv-1',
    taskId: 'task-1',
    runId: null,
    approvalId: null,
    evidenceId: null,
    blockKind: 'dependency',
    actionKind: null,
    targetModule: 'tasks',
    targetId: 'task-1',
    actions: ['unblock', 'view_detail'],
    canQuickDecide: false,
    canUnblock: true,
    canResume: false,
    resumeCwd: null,
    gateCode: null,
    gateMessage: null,
    ...overrides,
  };
}

function makeSnapshot(items: InboxItem[]): InboxSnapshot {
  return {
    items,
    count: items.length,
    counts: {
      approvals: items.filter((item) => item.kind === 'approval').length,
      runs: items.filter((item) => item.kind === 'run_intervention').length,
      blockedTasks: items.filter((item) => item.kind === 'blocked_task').length,
      evidence: items.filter((item) => item.kind === 'evidence_review').length,
      resumableRuns: items.filter((item) => item.kind === 'run_resume').length,
    },
    generatedAt: '2026-12-11T00:00:00.000Z',
  };
}

interface RecordedCall {
  url: string;
  method: string;
  body?: string;
}

function makeDeps(toasts: { title: string; description?: string }[]): InboxStoreDeps {
  return {
    isRealMode: true,
    addToast: (title, description) => toasts.push({ title, description }),
    realAction: async () => true,
    navigateToEntity: () => {},
  };
}

function installWindow(confirmResult: boolean, promptResult = ''): { confirmCalls: number } {
  const state = { confirmCalls: 0 };
  (globalThis as any).window = {
    confirm: () => {
      state.confirmCalls += 1;
      return confirmResult;
    },
    prompt: () => promptResult,
  };
  return state;
}

function restoreWindow(original: unknown): void {
  if (original === undefined) {
    delete (globalThis as any).window;
  } else {
    (globalThis as any).window = original;
  }
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 15));
}

test('real 拒绝：未二次确认不发请求，确认后按后端返回更新审批状态', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as any).window;
  const calls: RecordedCall[] = [];
  const toasts: { title: string; description?: string }[] = [];
  const deps = makeDeps(toasts);
  const store = createInboxStore(true, () => deps);
  const approval = makeApproval();
  store.getState().applyInboxSnapshot([approval]);

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (url.endsWith('/decision')) {
      return jsonResponse(makeApproval({ status: '已拒绝', version: 2 }));
    }
    return jsonResponse(makeSnapshot([]));
  }) as typeof fetch;

  try {
    const windowState = installWindow(false);
    store.getState().handleApprovalAction(approval.id, '已拒绝');
    await flush();
    assert.equal(windowState.confirmCalls, 1);
    assert.equal(calls.length, 0);
    assert.equal(store.getState().approvals[0].status, '待审批');

    installWindow(true);
    store.getState().handleApprovalAction(approval.id, '已拒绝');
    await flush();

    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, `/api/v1/approvals/${approval.id}/decision`);
    assert.deepEqual(JSON.parse(calls[0].body ?? '{}'), {
      decision: '已拒绝',
      expectedVersion: 1,
    });
    assert.equal(store.getState().approvals[0].status, '已拒绝');
    assert.equal(store.getState().approvals[0].version, 2);
  } finally {
    globalThis.fetch = originalFetch;
    restoreWindow(originalWindow);
  }
});

test('42230：展示后端 message 原文，不追加本地错误码', async () => {
  const originalFetch = globalThis.fetch;
  const calls: RecordedCall[] = [];
  const toasts: { title: string; description?: string }[] = [];
  const deps = makeDeps(toasts);
  const store = createInboxStore(true, () => deps);
  const message =
    'Codex 进程树隔离尚未验证通过，暂不可派发命令类任务（42230），请改用 Claude Code 或等待 VR-212 通过';

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (url.endsWith('/unblock')) {
      return errorResponse(42230, message);
    }
    return jsonResponse(makeSnapshot([]));
  }) as typeof fetch;

  try {
    const ok = await store.getState().unblockTask('task-codex', '尝试解除');
    assert.equal(ok, false);
    assert.equal(calls[0].url, '/api/v1/tasks/task-codex/unblock');
    assert.equal(calls[0].method, 'POST');
    const errorToast = toasts.find((item) => item.title === '操作未成功');
    assert.ok(errorToast);
    assert.equal(errorToast.description, message);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('real 通知：拉取列表、全部已读并在成功后刷新', async () => {
  const originalFetch = globalThis.fetch;
  const calls: RecordedCall[] = [];
  const toasts: { title: string; description?: string }[] = [];
  const deps = makeDeps(toasts);
  const store = createInboxStore(true, () => deps);
  const notification: NotificationItem = {
    id: 'notif-real',
    category: '审批通知',
    title: '待您审批',
    description: '请处理',
    timestamp: '2026-12-11T00:00:00.000Z',
    unread: true,
    targetModule: 'inbox',
    targetSubId: 'app-real',
  };
  let read = false;

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (url.includes('read-all')) {
      read = true;
      return jsonResponse({ updated: 1, unreadCount: 0 });
    }
    return jsonResponse({
      items: [{ ...notification, unread: !read }],
      total: 1,
      unreadCount: read ? 0 : 1,
    });
  }) as typeof fetch;

  try {
    await store.getState().refreshNotifications();
    assert.equal(store.getState().notifications[0].unread, true);

    store.getState().markAllNotificationsRead();
    await flush();

    assert.equal(calls[1].url, '/api/v1/notifications/read-all');
    assert.equal(calls[1].method, 'PATCH');
    assert.equal(store.getState().notifications[0].unread, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('real 收件箱：refreshInbox 写入后端排序结果与计数', async () => {
  const originalFetch = globalThis.fetch;
  const toasts: { title: string; description?: string }[] = [];
  const deps = makeDeps(toasts);
  const store = createInboxStore(true, () => deps);
  const item = makeInboxItem();

  globalThis.fetch = (async () =>
    jsonResponse(makeSnapshot([item]))) as typeof fetch;

  try {
    await store.getState().refreshInbox();
    assert.equal(store.getState().inboxItems.length, 1);
    assert.equal(store.getState().inboxItems[0].key, 'task:task-1');
    assert.equal(store.getState().inboxCounts.blockedTasks, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('demo：拒绝不弹确认、退回仍要求意见，全程不调用 fetch', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as any).window;
  const toasts: { title: string; description?: string }[] = [];
  const deps = makeDeps(toasts);
  const store = createInboxStore(false, () => deps);
  let fetchCalls = 0;

  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('demo 不应请求 real API');
  }) as typeof fetch;

  try {
    const windowState = installWindow(false, '缺少回滚方案');
    store.getState().handleApprovalAction('app-1', '已拒绝');
    assert.equal(windowState.confirmCalls, 0);
    assert.equal(store.getState().approvals.find((a) => a.id === 'app-1')?.status, '已拒绝');

    store.getState().handleApprovalAction('app-2', '驳回');
    const returned = store.getState().approvals.find((a) => a.id === 'app-2');
    assert.equal(returned?.status, '已驳回');
    assert.equal(returned?.decisionComment, '缺少回滚方案');

    store.getState().markAllNotificationsRead();
    assert.equal(store.getState().notifications.every((n) => !n.unread), true);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    restoreWindow(originalWindow);
  }
});

test('审批判定：credential 独立识别，命令原文缺省回落 actionSummary', () => {
  const credential = makeApproval({ actionKind: 'credential', commandText: null });
  assert.equal(isHighRiskApproval(credential), true);
  assert.equal(isCredentialApproval(credential), true);
  assert.equal(approvalCommandText(credential), credential.actionSummary);

  const normal = makeApproval({ actionKind: null, type: '外部通知', commandText: null });
  assert.equal(isHighRiskApproval(normal), false);
  assert.equal(isCredentialApproval(normal), false);
});

test(`源码守卫：无“${['隔离', '外网'].join('')}”，real 接线与高危/凭据锚点存在`, () => {
  const bannedCopy = ['隔离', '外网'].join('');
  const srcDir = path.resolve('src');
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return [full];
    });

  const sources = walk(srcDir).filter(
    (file) => (file.endsWith('.ts') || file.endsWith('.tsx')) && !file.includes('.test.')
  );
  for (const file of sources) {
    assert.equal(
      readFileSync(file, 'utf8').includes(bannedCopy),
      false,
      `${file} 不得出现“${bannedCopy}”`
    );
  }

  const topBar = readFileSync(
    path.resolve('src/components/layout/ProjectTopBar.tsx'),
    'utf8'
  );
  assert.match(topBar, /refreshNotifications/);
  assert.match(topBar, /inboxItems/);
  assert.match(topBar, /canQuickDecide/);
  assert.match(topBar, /topbar-notifications-btn/);

  const inboxModule = readFileSync(
    path.resolve('src/components/modules/InboxModule.tsx'),
    'utf8'
  );
  assert.match(inboxModule, /approval-command-toggle/);
  assert.match(inboxModule, /approval-credential-note/);
  assert.match(inboxModule, /commandReviewRequired/);

  const directThread = readFileSync(
    path.resolve('src/components/modules/DirectThreadComponents.tsx'),
    'utf8'
  );
  assert.match(directThread, /goal-approval-command-toggle-/);
  assert.match(directThread, /goal-approval-credential-note-/);
});
