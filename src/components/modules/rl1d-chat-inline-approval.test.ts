import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ApprovalItem } from '../../types/platform';
import type { ApprovalDetail } from '../../services/api/approvalsApi';
import { createInboxStore, type InboxStoreDeps } from '../../stores/inboxStore';
import {
  ChatInlineApprovalCard,
  selectChatInlineApprovals,
} from '../chat/ChatInlineApprovalCard';

function makeApproval(overrides: Partial<ApprovalDetail> = {}): ApprovalDetail {
  return {
    id: 'app-current',
    goalId: 'goal-1',
    taskId: 'task-1',
    runId: 'run-1',
    title: '删除构建产物',
    type: '批量删除',
    requester: 'Codex',
    project: 'RL-1d',
    timestamp: '2026-12-17T00:00:00.000Z',
    status: '待审批',
    actionSummary: 'Bash 执行命令：rm -rf dist',
    impacts: [],
    evidenceSummary: [],
    reason: '检测到文件删除操作',
    validityNote: '',
    commitHash: 'abc1234',
    actionKind: 'delete',
    commandText: 'rm -rf dist',
    version: 1,
    ...overrides,
  };
}

function renderCard(approval: ApprovalDetail, isRealDataMode: boolean): string {
  return renderToStaticMarkup(
    React.createElement(ChatInlineApprovalCard, {
      approval,
      isRealDataMode,
      onApprove: () => {},
      onReject: () => {},
      onReturn: () => {},
    })
  );
}

function installWindow(confirmResult: boolean): { confirmCalls: number } {
  const state = { confirmCalls: 0 };
  (globalThis as any).window = {
    confirm: () => {
      state.confirmCalls += 1;
      return confirmResult;
    },
    prompt: () => '',
  };
  return state;
}

function restoreWindow(original: unknown): void {
  if (original === undefined) delete (globalThis as any).window;
  else (globalThis as any).window = original;
}

function makeDeps(): InboxStoreDeps {
  return {
    isRealMode: true,
    addToast: () => {},
    realAction: async () => true,
    navigateToEntity: () => {},
  };
}

test('RL-1d 选择器：只返回当前目标、当前任务下的待审批', () => {
  const approvals: ApprovalItem[] = [
    makeApproval({ id: 'app-goal', goalId: 'goal-1', taskId: undefined }),
    makeApproval({ id: 'app-task', goalId: undefined, taskId: 'task-1' }),
    makeApproval({ id: 'app-other', goalId: 'goal-other', taskId: 'task-other' }),
    makeApproval({ id: 'app-approved', goalId: 'goal-1', status: '已批准' }),
  ];
  const base = {
    isRealDataMode: true,
    spaceMode: 'single' as const,
    isStartPage: false,
    goal: { id: 'goal-1', goalTaskIds: ['task-1'] },
    approvals,
  };

  assert.deepEqual(
    selectChatInlineApprovals(base).map((item) => item.id),
    ['app-goal', 'app-task']
  );
  assert.deepEqual(
    selectChatInlineApprovals({ ...base, isRealDataMode: false }).map((item) => item.id),
    []
  );
  assert.deepEqual(
    selectChatInlineApprovals({ ...base, spaceMode: 'multi' }).map((item) => item.id),
    []
  );
  assert.deepEqual(
    selectChatInlineApprovals({ ...base, isStartPage: true }).map((item) => item.id),
    []
  );
});

test('RL-1d real：高危审批有展开原文控件，未展开时批准禁用', () => {
  const html = renderCard(makeApproval(), true);

  assert.match(html, /data-testid="chat-inline-approval-app-current"/);
  assert.match(html, /data-testid="chat-inline-approval-command-toggle-app-current"/);
  assert.match(html, /展开命令原文/);
  assert.match(html, /data-testid="chat-inline-approval-command-gate-app-current"/);
  assert.doesNotMatch(html, /data-testid="chat-inline-approval-command-text-app-current"/);
  assert.match(
    html,
    /data-testid="chat-inline-approval-approve-app-current"[^>]*disabled=""/,
    'real 高危审批未展开原文时批准按钮必须禁用'
  );
  assert.match(html, /data-testid="chat-inline-approval-return-unavailable-app-current"/);
});

test('RL-1d demo：不展示原文门禁，批准保持可用（沿用 demo 行为）', () => {
  const html = renderCard(makeApproval({ runId: null }), false);

  assert.doesNotMatch(html, /chat-inline-approval-command-section/);
  assert.doesNotMatch(html, /chat-inline-approval-command-toggle/);
  assert.doesNotMatch(html, /chat-inline-approval-command-gate/);
  assert.doesNotMatch(
    html,
    /data-testid="chat-inline-approval-approve-app-current"[^>]*disabled=""/,
    'demo 下批准按钮不应被原文门禁禁用'
  );
  assert.match(html, /data-testid="chat-inline-approval-return-app-current"/);
});

test('RL-1d 拒绝二次确认沿用 FE-06a：未确认不发请求，确认后走决策接口', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as any).window;
  const calls: Array<{ url: string; method: string }> = [];
  const store = createInboxStore(true, () => makeDeps());
  const approval = makeApproval();
  store.getState().applyInboxSnapshot([approval]);

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url.endsWith('/decision')) {
      return new Response(JSON.stringify({ code: 0, data: { ...approval, status: '已拒绝', version: 2 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ code: 0, data: { items: [], count: 0, counts: {
      approvals: 0, runs: 0, blockedTasks: 0, evidence: 0, resumableRuns: 0,
    }, generatedAt: '2026-12-17T00:00:00.000Z' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const cancelled = installWindow(false);
    store.getState().handleApprovalAction(approval.id, '已拒绝');
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(cancelled.confirmCalls, 1);
    assert.equal(calls.length, 0);
    assert.equal(store.getState().approvals[0].status, '待审批');

    installWindow(true);
    store.getState().handleApprovalAction(approval.id, '已拒绝');
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(calls[0]?.url, `/api/v1/approvals/${approval.id}/decision`);
    assert.equal(store.getState().approvals[0].status, '已拒绝');
  } finally {
    globalThis.fetch = originalFetch;
    restoreWindow(originalWindow);
  }
});

test('RL-1d R-13：内联卡源码与文案不出现“隔离外网 / 沙箱已断网”', () => {
  const source = readFileSync(
    new URL('../chat/ChatInlineApprovalCard.tsx', import.meta.url),
    'utf8'
  );
  const html = renderCard(makeApproval(), true);
  for (const banned of ['隔离外网', '沙箱已断网']) {
    assert.equal(source.includes(banned), false, `源码包含禁用文案：${banned}`);
    assert.equal(html.includes(banned), false, `渲染结果包含禁用文案：${banned}`);
  }
});
