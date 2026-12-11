import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InboxModule } from '../components/modules/InboxModule';
import { canOfferRunResume, type InboxItem, type InboxSnapshot } from '../services/api/inboxApi';
import type { RunListItemDto } from '../services/api/runsApi';
import { toRunViewModel } from '../utils/runsPanelHelpers';
import { createInboxStore, type InboxStoreDeps } from './inboxStore';
import { createPlatformStores, PlatformStoresContext } from './platformStores';

const CODEX_GATE_MESSAGE =
  'Codex 进程树隔离尚未验证通过，暂不可派发命令类任务（42230），请改用 Claude Code 或等待 VR-212 通过';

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

function makeRunResumeItem(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    key: 'run_resume:run-interrupted',
    id: 'run-interrupted',
    kind: 'run_resume',
    category: 'run',
    title: '被中断的运行',
    subtitle: '应用关闭时中断',
    requester: 'Codex',
    projectName: '测试项目',
    status: '已终止',
    riskLevel: 'normal',
    urgent: true,
    waitSince: '2026-12-11T00:00:00.000Z',
    waitingMinutes: 8,
    waitText: '已等待 8 分钟',
    goalId: 'goal-1',
    taskId: 'task-1',
    runId: 'run-interrupted',
    approvalId: null,
    evidenceId: null,
    blockKind: null,
    actionKind: null,
    targetModule: 'runs',
    targetId: 'run-interrupted',
    actions: ['resume', 'view_detail'],
    canQuickDecide: false,
    canUnblock: false,
    canResume: true,
    resumeCwd: 'H:\\NexusAgent-wt\\run-interrupted',
    gateCode: null,
    gateMessage: null,
    ...overrides,
  };
}

function makeRunDto(): RunListItemDto {
  return {
    id: 'run-interrupted',
    taskId: 'task-1',
    goalId: 'goal-1',
    adapterId: 'codex-cli',
    status: '已终止',
    outcome: 'interrupted',
    failureReason: '应用关闭时中断',
    commit: 'abcdef0',
    priority: 0,
    exitCode: null,
    model: 'gpt-5.3-codex',
    totalTokens: 1200,
    durationMs: 60_000,
    cwd: 'H:\\NexusAgent-wt\\run-interrupted',
    willExecuteCommand: true,
    queuedAt: '2026-12-11T00:00:00.000Z',
    startedAt: '2026-12-11T00:01:00.000Z',
    endedAt: '2026-12-11T00:02:00.000Z',
    version: 2,
    queuePosition: null,
    branch: 'feat/fe-06b',
    taskTitle: '被中断的运行',
    executorName: 'Codex',
    inputTokens: 800,
    outputTokens: 400,
    costRmb: 0.12,
    usageSource: 'gateway',
  };
}

function renderInbox(item: InboxItem): string {
  const registry = createPlatformStores(true);
  const run = toRunViewModel(makeRunDto());
  registry.runsStore.setState({ runs: [run], activeRunId: run.id, runsLoaded: true });
  registry.inboxStore.setState({
    inboxItems: [item],
    inboxCounts: {
      approvals: 0,
      runs: 1,
      blockedTasks: 0,
      evidence: 0,
      resumableRuns: 1,
    },
    inboxGeneratedAt: '2026-12-11T00:00:00.000Z',
  });
  return renderToStaticMarkup(
    React.createElement(
      PlatformStoresContext.Provider,
      { value: registry },
      React.createElement(InboxModule)
    )
  );
}

function makeSnapshot(items: InboxItem[]): InboxSnapshot {
  return {
    items,
    count: items.length,
    counts: {
      approvals: 0,
      runs: 0,
      blockedTasks: 0,
      evidence: 0,
      resumableRuns: items.length,
    },
    generatedAt: '2026-12-11T00:00:00.000Z',
  };
}

interface RecordedCall {
  url: string;
  method: string;
}

function makeDeps(toasts: { title: string; description?: string }[]): InboxStoreDeps {
  return {
    isRealMode: true,
    addToast: (title, description) => toasts.push({ title, description }),
    realAction: async () => true,
    navigateToEntity: () => {},
  };
}

test('S-13 入口显示：canResume=true 且 actions 含 resume 时渲染可用继续按钮', () => {
  const html = renderInbox(makeRunResumeItem());
  const button = html.match(/<button[^>]*data-testid="run-resume-btn"[^>]*>[\s\S]*?<\/button>/);

  assert.ok(button, '应渲染 run-resume-btn');
  assert.match(button[0], /继续运行/);
  assert.doesNotMatch(button[0], /disabled/);
  assert.match(html, /被中断的运行/);
  assert.doesNotMatch(html, /run-resume-unavailable/);
  assert.doesNotMatch(html, /注入指令并恢复/);
});

test('S-13 入口隐藏：能力门禁未通过或 actions 不含 resume 时不渲染按钮，但展示门禁原文', () => {
  const gatedHtml = renderInbox(
    makeRunResumeItem({
      canResume: false,
      actions: ['view_detail'],
      gateCode: 42230,
      gateMessage: CODEX_GATE_MESSAGE,
    })
  );

  assert.doesNotMatch(gatedHtml, /data-testid="run-resume-btn"/);
  assert.match(gatedHtml, /data-testid="inbox-gate-message"/);
  assert.match(gatedHtml, new RegExp(CODEX_GATE_MESSAGE));
  assert.match(gatedHtml, /被中断的运行/);
  assert.doesNotMatch(gatedHtml, /注入指令并恢复/);

  const actionMismatchHtml = renderInbox(
    makeRunResumeItem({ canResume: true, actions: ['view_detail'] })
  );
  assert.doesNotMatch(actionMismatchHtml, /data-testid="run-resume-btn"/);
});

test('可续接判定只认 kind/canResume/actions 三项后端证据', () => {
  assert.equal(canOfferRunResume(makeRunResumeItem()), true);
  assert.equal(canOfferRunResume(makeRunResumeItem({ canResume: false })), false);
  assert.equal(canOfferRunResume(makeRunResumeItem({ actions: ['view_detail'] })), false);
  assert.equal(
    canOfferRunResume(makeRunResumeItem({ kind: 'run_intervention' as InboxItem['kind'] })),
    false
  );
});

test('42230：POST /runs/:id/resume 后原样展示 TASKS 文案，不追加本地错误码', async () => {
  const originalFetch = globalThis.fetch;
  const calls: RecordedCall[] = [];
  const toasts: { title: string; description?: string }[] = [];
  const store = createInboxStore(true, () => makeDeps(toasts));
  store.setState({ inboxItems: [makeRunResumeItem()] });

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url.endsWith('/resume')) return errorResponse(42230, CODEX_GATE_MESSAGE);
    return jsonResponse(
      makeSnapshot([
        makeRunResumeItem({
          canResume: false,
          actions: ['view_detail'],
          gateCode: 42230,
          gateMessage: CODEX_GATE_MESSAGE,
        }),
      ])
    );
  }) as typeof fetch;

  try {
    const ok = await store.getState().resumeRun('run-interrupted', '被中断的运行');

    assert.equal(ok, false);
    assert.deepEqual(calls[0], {
      url: '/api/v1/runs/run-interrupted/resume',
      method: 'POST',
    });
    const toast = toasts.find((item) => item.title === '继续运行未成功');
    assert.ok(toast);
    assert.equal(toast.description, CODEX_GATE_MESSAGE);
    assert.equal(store.getState().inboxItems.length, 1);
    assert.equal(store.getState().inboxItems[0].canResume, false);
    assert.equal(store.getState().inboxItems[0].gateCode, 42230);
    assert.equal(store.getState().resumePendingRunId, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('其他错误：保留后端错误码与原文', async () => {
  const originalFetch = globalThis.fetch;
  const toasts: { title: string; description?: string }[] = [];
  const store = createInboxStore(true, () => makeDeps(toasts));

  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url.endsWith('/resume')) {
      return errorResponse(50000, '原生续接执行失败', 500);
    }
    return jsonResponse(makeSnapshot([]));
  }) as typeof fetch;

  try {
    const ok = await store.getState().resumeRun('run-interrupted');
    assert.equal(ok, false);
    const toast = toasts.find((item) => item.title === '继续运行未成功');
    assert.ok(toast);
    assert.equal(toast.description, '原生续接执行失败（50000）');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('续接成功：发送一次 POST，刷新 inbox 并给出明确成功反馈', async () => {
  const originalFetch = globalThis.fetch;
  const calls: RecordedCall[] = [];
  const toasts: { title: string; description?: string }[] = [];
  const store = createInboxStore(true, () => makeDeps(toasts));
  store.setState({ inboxItems: [makeRunResumeItem()] });

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url.endsWith('/resume')) return jsonResponse({ id: 'run-interrupted', status: '运行中' });
    return jsonResponse(makeSnapshot([]));
  }) as typeof fetch;

  try {
    const ok = await store.getState().resumeRun('run-interrupted', '被中断的运行');

    assert.equal(ok, true);
    assert.deepEqual(calls, [
      { url: '/api/v1/runs/run-interrupted/resume', method: 'POST' },
      { url: '/api/v1/inbox', method: 'GET' },
    ]);
    assert.equal(store.getState().inboxItems.length, 0);
    const toast = toasts.find((item) => item.title === '已继续运行');
    assert.ok(toast);
    assert.equal(toast.description, '被中断的运行 已按原会话续接');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('防重复提交：第一次未完成时第二次直接拒绝，不产生第二次请求', async () => {
  const originalFetch = globalThis.fetch;
  let postCalls = 0;
  let resolvePost: ((response: Response) => void) | undefined;
  const toasts: { title: string; description?: string }[] = [];
  const store = createInboxStore(true, () => makeDeps(toasts));

  globalThis.fetch = ((input, init) => {
    const url = String(input);
    if (url.endsWith('/resume') && init?.method === 'POST') {
      postCalls += 1;
      return new Promise<Response>((resolve) => {
        resolvePost = resolve;
      });
    }
    return Promise.resolve(jsonResponse(makeSnapshot([])));
  }) as typeof fetch;

  try {
    const first = store.getState().resumeRun('run-interrupted', '被中断的运行');
    assert.equal(store.getState().resumePendingRunId, 'run-interrupted');

    const second = await store.getState().resumeRun('run-interrupted', '被中断的运行');
    assert.equal(second, false);
    assert.equal(postCalls, 1);

    assert.ok(resolvePost);
    resolvePost(jsonResponse({ id: 'run-interrupted', status: '运行中' }));
    assert.equal(await first, true);
    assert.equal(postCalls, 1);
    assert.equal(store.getState().resumePendingRunId, null);
    assert.equal(toasts.filter((item) => item.title === '已继续运行').length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('demo 模式不请求真实续接接口', async () => {
  const originalFetch = globalThis.fetch;
  const toasts: { title: string; description?: string }[] = [];
  const store = createInboxStore(false, () => makeDeps(toasts));
  let fetchCalls = 0;

  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('demo 不应请求 real API');
  }) as typeof fetch;

  try {
    assert.equal(await store.getState().resumeRun('run-interrupted'), false);
    assert.equal(fetchCalls, 0);
    assert.equal(toasts.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
