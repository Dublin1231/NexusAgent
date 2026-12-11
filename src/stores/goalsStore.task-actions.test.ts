import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoalsStore, type GoalsStoreDeps } from './goalsStore';
import type { TaskNode } from '../types/platform';

const task: TaskNode = {
  id: 'task-real-actions',
  number: '1.',
  title: '真实任务动作',
  description: '',
  status: '待审批',
  ownerId: 'exec-codex',
  ownerName: 'Codex',
  branch: 'work/fe-02',
  startedAt: '2026-12-11 10:00',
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

function makeDeps(toasts: string[]): GoalsStoreDeps {
  return {
    isRealMode: true,
    getExecutors: () => [],
    getActiveProviderId: () => 'codex',
    getSelectedModel: () => 'gpt-5.3-codex',
    isBudgetPaused: () => false,
    recordCostUsage: () => undefined,
    setActiveModule: () => undefined,
    addToast: (title) => toasts.push(title),
    prependEvidence: () => undefined,
    refreshRealSnapshot: async () => undefined,
    realAction: async (fn, okTitle) => {
      await fn();
      toasts.push(okTitle);
      return true;
    },
  };
}

test('goalsStore.applyTaskAction：真实模式调用 state 接口并携带版本，不写本地伪状态', async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string; body?: string }[] = [];
  const toasts: string[] = [];
  globalThis.fetch = (async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    return new Response(
      JSON.stringify({
        code: 0,
        message: 'OK',
        data: { ...task, status: '已完成', version: 8 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const store = createGoalsStore(true, () => makeDeps(toasts));
    store.getState().applyGoalsSnapshot({
      projects: [],
      conversations: [],
      tasks: [task],
    });

    await store.getState().applyTaskAction(task.id, 'accept', task.version);

    assert.deepEqual(calls, [
      {
        url: '/api/v1/tasks/task-real-actions/state',
        method: 'PATCH',
        body: JSON.stringify({ action: 'accept', expectedVersion: 7 }),
      },
    ]);
    assert.deepEqual(store.getState().tasks[0], task);
    assert.deepEqual(toasts, ['任务已确认验收']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('goalsStore.createTaskFromInput：真实模式不插入本地伪任务', () => {
  const toasts: string[] = [];
  const store = createGoalsStore(true, () => makeDeps(toasts));
  store.getState().createTaskFromInput('真实模式不应伪造任务');
  assert.deepEqual(store.getState().tasks, []);
  assert.deepEqual(toasts, ['新建任务未接入']);
});
