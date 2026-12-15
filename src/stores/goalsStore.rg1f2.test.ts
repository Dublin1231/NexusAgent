import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoalsStore, type GoalsStoreDeps } from './goalsStore';
import type { ChatMessage, Conversation, ProjectItem, TaskNode } from '../types/platform';

interface RecordedCall {
  url: string;
  method: string;
  body?: unknown;
}

const PROJECT: ProjectItem = {
  id: 'proj-rg1f2',
  name: 'rg1f2 项目',
  status: '正常运行',
  branch: 'main',
  commit: 'abc1234',
  candidateBranch: 'main',
  candidateCommit: 'abc1234',
  updatedAt: '2026-12-15 10:00',
  directory: 'H:/tmp/rg1f2',
  isGit: true,
};

const DISPATCH_MSG: ChatMessage = {
  id: 'msg-dispatch',
  senderType: 'agent',
  agentName: '路由',
  timestamp: '刚刚',
  content: '建议派发',
  routerDispatch: {
    id: 'plan-1',
    intentSummary: '派发意图',
    totalEstimatedTokens: 1000,
    totalEstimatedCostRmb: 0.5,
    dispatched: false,
    steps: [
      {
        id: 'step-1',
        agentId: 'exec-codex',
        agentName: 'Codex',
        agentRole: '执行',
        taskSummary: '步骤一',
        estimatedTokens: 500,
        estimatedCostRmb: 0.25,
        status: 'pending',
      },
      {
        id: 'step-2',
        agentId: 'exec-codex',
        agentName: 'Codex',
        agentRole: '执行',
        taskSummary: '步骤二',
        estimatedTokens: 500,
        estimatedCostRmb: 0.25,
        status: 'pending',
      },
    ],
  },
};

const SPLIT_MSG: ChatMessage = {
  id: 'msg-split',
  senderType: 'agent',
  agentName: '路由',
  timestamp: '刚刚',
  content: '建议拆分',
  splitSuggestion: {
    id: 'sug-1',
    taskCount: 2,
    executorCount: 2,
    usageMultiplier: null,
    reason: '任务较多',
    status: 'pending',
    proposedPlan: {
      id: 'plan-split',
      intentSummary: '拆分计划',
      totalEstimatedTokens: 800,
      totalEstimatedCostRmb: 0.4,
      dispatched: false,
      steps: [
        {
          id: 'split-step-1',
          agentId: 'exec-codex',
          agentName: 'Codex',
          agentRole: '执行',
          taskSummary: '拆分任务一',
          estimatedTokens: 400,
          estimatedCostRmb: 0.2,
          status: 'pending',
        },
        {
          id: 'split-step-2',
          agentId: 'exec-codex',
          agentName: 'Codex',
          agentRole: '执行',
          taskSummary: '拆分任务二',
          estimatedTokens: 400,
          estimatedCostRmb: 0.2,
          status: 'pending',
        },
      ],
    },
  },
};

const CONVERSATION: Conversation = {
  id: 'conv-rg1f2',
  projectId: PROJECT.id,
  title: 'rg1f2 目标',
  pinned: false,
  updatedAt: '2026-12-15 10:00',
  mode: 'router',
  primaryAgentId: 'exec-codex',
  threadStatus: 'idle',
  approvalMode: 'full_access',
  messages: [DISPATCH_MSG, SPLIT_MSG],
  version: 5,
};

const TASK: TaskNode = {
  id: 'task-rg1f2',
  number: '1.',
  title: '待验收任务',
  description: '',
  status: '待审批',
  ownerId: 'exec-codex',
  ownerName: 'Codex',
  branch: 'main',
  startedAt: '2026-12-15 10:00',
  duration: '—',
  progress: 80,
  fileCount: 0,
  primaryFile: '—',
  additions: 0,
  deletions: 0,
  latestCommitMsg: '—',
  latestCommitHash: '—',
  latestCommitTime: '—',
  nextStep: '',
  notes: '',
  dependencies: [],
  version: 7,
};

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ code: 0, message: 'OK', data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function installFetch(calls: RecordedCall[], data: unknown = {}): () => void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return jsonResponse(data);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

function makeDeps(
  isRealMode: boolean,
  extra: {
    toasts?: string[];
    onRefresh?: () => void;
    onRealAction?: () => void;
    onCost?: (cost: number) => void;
  } = {}
): GoalsStoreDeps {
  return {
    isRealMode,
    getExecutors: () => [
      {
        id: 'exec-codex',
        name: 'Codex',
        providerId: 'codex',
        model: 'gpt-5.3-codex',
        roleTag: '执行',
        permission: '可写',
      },
    ],
    getActiveProviderId: () => 'codex',
    getSelectedModel: () => 'gpt-5.3-codex',
    isBudgetPaused: () => false,
    recordCostUsage: (cost) => extra.onCost?.(cost),
    setActiveModule: () => undefined,
    addToast: (title) => extra.toasts?.push(title),
    prependEvidence: () => undefined,
    refreshRealSnapshot: async () => {
      extra.onRefresh?.();
    },
    realAction: async (fn, okTitle) => {
      extra.onRealAction?.();
      await fn();
      extra.toasts?.push(okTitle);
      return true;
    },
  };
}

function seed(store: ReturnType<typeof createGoalsStore>) {
  store.getState().applyGoalsSnapshot({
    projects: [PROJECT],
    conversations: [{ ...CONVERSATION, messages: [DISPATCH_MSG, SPLIT_MSG] }],
    tasks: [TASK],
  });
}

test('demo 默认（isRealMode=false、apiBacked=false）：6 个门禁动作零 API 且保持本地行为', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  const toasts: string[] = [];
  let refreshed = 0;
  const costs: number[] = [];
  try {
    const store = createGoalsStore(
      false,
      () => makeDeps(false, { toasts, onRefresh: () => (refreshed += 1), onCost: (c) => costs.push(c) })
    );
    seed(store);

    await store.getState().confirmRouterDispatch(CONVERSATION.id, DISPATCH_MSG.id);
    const dispatchedMsg = store
      .getState()
      .conversations[0].messages.find((m) => m.id === DISPATCH_MSG.id);
    assert.equal(dispatchedMsg?.routerDispatch?.dispatched, true);
    assert.equal(dispatchedMsg?.routerDispatch?.steps[0].status, 'completed');
    assert.deepEqual(costs, [0.5]);
    assert.equal(refreshed, 0);

    store.getState().respondToSplitSuggestion(CONVERSATION.id, SPLIT_MSG.id, 'accept');
    const conv = store.getState().conversations[0];
    assert.equal(
      conv.messages.find((m) => m.id === SPLIT_MSG.id)?.splitSuggestion?.status,
      'accepted'
    );
    assert.equal(store.getState().tasks.length, 3);

    store.getState().createTaskFromInput('本地快速任务');
    assert.equal(store.getState().tasks.length, 4);
    assert.equal(store.getState().tasks[3].title, '本地快速任务');

    await store.getState().applyTaskAction(TASK.id, 'accept', TASK.version);
    assert.equal(store.getState().tasks.find((t) => t.id === TASK.id)?.status, '已完成');

    const ok = await store.getState().updateGoalApprovalMode(CONVERSATION.id, 'on_request');
    assert.equal(ok, true);
    assert.equal(store.getState().conversations[0].approvalMode, 'on_request');

    assert.deepEqual(calls, []);
    assert.equal(refreshed, 0);
  } finally {
    restore();
  }
});

test('apiBacked=true（isRealMode=false）：confirmRouterDispatch 调派发接口并刷新一次', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls, {
    goalId: CONVERSATION.id,
    status: 'dispatching',
    taskId: 'task-dispatched',
    runId: 'run-1',
    branch: 'work/rg1f2',
    queuePosition: 0,
    queueLength: 1,
  });
  const toasts: string[] = [];
  let refreshed = 0;
  try {
    const store = createGoalsStore(
      false,
      () => makeDeps(false, { toasts, onRefresh: () => (refreshed += 1) }),
      true
    );
    seed(store);

    await store.getState().confirmRouterDispatch(CONVERSATION.id, DISPATCH_MSG.id);

    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      [`POST /api/v1/goals/${CONVERSATION.id}/dispatch`]
    );
    assert.deepEqual(calls[0].body, { willExecuteCommand: true });
    assert.equal(refreshed, 1);
    const msg = store.getState().conversations[0].messages.find((m) => m.id === DISPATCH_MSG.id);
    assert.equal(msg?.routerDispatch?.dispatched, true);
    assert.ok(toasts.includes('已派发团队协作任务'));
  } finally {
    restore();
  }
});

test('apiBacked=true：respondToSplitSuggestion 走 realAction 调拆分接口，不做本地拆分', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls, { ok: true });
  const toasts: string[] = [];
  let realActions = 0;
  try {
    const store = createGoalsStore(
      false,
      () => makeDeps(false, { toasts, onRealAction: () => (realActions += 1) }),
      true
    );
    seed(store);

    store.getState().respondToSplitSuggestion(CONVERSATION.id, SPLIT_MSG.id, 'accept');
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      [`POST /api/v1/goals/${CONVERSATION.id}/split`]
    );
    assert.deepEqual(calls[0].body, { decision: 'accept', suggestionId: 'sug-1' });
    assert.equal(realActions, 1);
    assert.equal(store.getState().tasks.length, 1);
    assert.equal(
      store.getState().conversations[0].messages.find((m) => m.id === SPLIT_MSG.id)?.splitSuggestion
        ?.status,
      'pending'
    );
    assert.ok(toasts.includes('已确认拆分'));
  } finally {
    restore();
  }
});

test('apiBacked=true：createTaskFromInput 仍提示未接入，不调 API 不写本地任务（toast 遗留）', () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls);
  const toasts: string[] = [];
  try {
    const store = createGoalsStore(false, () => makeDeps(false, { toasts }), true);
    seed(store);

    store.getState().createTaskFromInput('不应创建的任务');

    assert.deepEqual(calls, []);
    assert.equal(store.getState().tasks.length, 1);
    assert.ok(toasts.includes('新建任务未接入'));
  } finally {
    restore();
  }
});

test('apiBacked=true：applyTaskAction 走 realAction 调 state 接口，不写本地伪状态', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls, { ...TASK, status: '已完成', version: 8 });
  const toasts: string[] = [];
  let realActions = 0;
  try {
    const store = createGoalsStore(
      false,
      () => makeDeps(false, { toasts, onRealAction: () => (realActions += 1) }),
      true
    );
    seed(store);

    await store.getState().applyTaskAction(TASK.id, 'accept', TASK.version);

    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      [`PATCH /api/v1/tasks/${TASK.id}/state`]
    );
    assert.deepEqual(calls[0].body, { action: 'accept', expectedVersion: 7 });
    assert.equal(realActions, 1);
    assert.equal(store.getState().tasks[0].status, '待审批');
    assert.ok(toasts.includes('任务已确认验收'));
  } finally {
    restore();
  }
});

test('apiBacked=true：updateGoalApprovalMode 走 realAction 调 PATCH 目标，不做本地写入', async () => {
  const calls: RecordedCall[] = [];
  const restore = installFetch(calls, { ...CONVERSATION, approvalMode: 'on_request', version: 6 });
  const toasts: string[] = [];
  let realActions = 0;
  try {
    const store = createGoalsStore(
      false,
      () => makeDeps(false, { toasts, onRealAction: () => (realActions += 1) }),
      true
    );
    seed(store);

    const ok = await store.getState().updateGoalApprovalMode(CONVERSATION.id, 'on_request');

    assert.equal(ok, true);
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      [`PATCH /api/v1/goals/${CONVERSATION.id}`]
    );
    assert.deepEqual(calls[0].body, { approvalMode: 'on_request', expectedVersion: 5 });
    assert.equal(realActions, 1);
    assert.equal(store.getState().conversations[0].approvalMode, 'full_access');
    assert.ok(toasts.includes('权限模式已更新'));
  } finally {
    restore();
  }
});
