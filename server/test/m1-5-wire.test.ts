import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { buildRealDomainHooks, stopRuntimeServices } from '../app';
import { openDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import type { DispatchResult } from '../orchestrator/dispatcher';
import { createDomainService, type DomainHooks } from '../services/domainService';
import { createDomainRouter } from '../routes/domainRoutes';

async function createRig(
  hooksOrFactory: DomainHooks | ((db: ReturnType<typeof openDatabase>) => DomainHooks) = {}
) {
  const db = openDatabase(':memory:', 'auto');
  runMigrations(db);
  const hooks = typeof hooksOrFactory === 'function' ? hooksOrFactory(db) : hooksOrFactory;
  const app = express();
  app.use(express.json());
  app.use(createDomainRouter(db, createDomainService(db, hooks), {} as never));
  const server: Server = await new Promise((resolve) => {
    const value = app.listen(0, '127.0.0.1', () => resolve(value));
  });
  const { port } = server.address() as AddressInfo;
  return {
    db,
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
    async state(taskId: string) {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${taskId}`);
      return { status: response.status, body: await response.json() };
    },
    async retry(taskId: string) {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${taskId}/state`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'retry', expectedVersion: 1 }),
      });
      return { status: response.status, body: await response.json() };
    },
  };
}

function seedTask(db: ReturnType<typeof openDatabase>, id: string, status: string) {
  db.prepare(
    `INSERT INTO projects
       (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit,
        status, version, created_at, updated_at)
     VALUES (?, ?, ?, 0, 'main', '0000000', '', '', '正常运行', 1, ?, ?)`
  ).run(
    `project-${id}`,
    `Project ${id}`,
    `H:/tmp/${id}`,
    '2026-12-11T00:00:00.000Z',
    '2026-12-11T00:00:00.000Z'
  );
  const createdAt = '2026-12-11T00:00:00.000Z';
  db.prepare(
    `INSERT INTO goals
       (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id,
        thread_status, goal_kind, goal_auto_classified, split_suggestion_dismissed, version,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, 'auto', 'codex', 'gpt-5.3-codex', 'single', 'codex',
             'idle', 'single', 0, 0, 1, ?, ?)`
  ).run(`goal-${id}`, `project-${id}`, `Goal ${id}`, `Goal ${id}`, createdAt, createdAt);
  db.prepare(
    `INSERT INTO tasks (id, project_id, number, title, status, branch, progress, version, created_at, updated_at)
     VALUES (?, ?, '1.', ?, ?, 'work/m1-5', 0, 1, ?, ?)`
  ).run(id, `project-${id}`, id, status, '2026-12-11T00:00:00.000Z', '2026-12-11T00:00:00.000Z');
  db.prepare("UPDATE tasks SET goal_id = ? WHERE id = ?").run(`goal-${id}`, id);
}

test('M1-5 W：app 层无 goal_id 的 retry 返回 404、不派发且任务不变', async () => {
  const dispatched: Array<{ goalId: string; taskId?: string }> = [];
  const rig = await createRig((db) =>
    buildRealDomainHooks({
      db,
      dispatcher: {
        dispatchGoal: async (goalId, _actor, options = {}) => {
          dispatched.push({ goalId, taskId: options.taskId });
          return { goalId } as DispatchResult;
        },
        cancelQueued: async () => {
          throw new Error('未预期的取消排队');
        },
      },
      runs: { terminate: () => ({}) as ReturnType<Parameters<typeof buildRealDomainHooks>[0]['runs']['terminate']> },
    })
  );
  try {
    seedTask(rig.db, 'task-no-goal', '已阻塞');
    rig.db.prepare('UPDATE tasks SET goal_id = NULL WHERE id = ?').run('task-no-goal');
    const result = await rig.retry('task-no-goal');
    assert.equal(result.status, 404, JSON.stringify(result.body));
    assert.equal(result.body.code, ApiStatusCode.NOT_FOUND);
    assert.equal(result.body.message, '任务未绑定目标，无法重新派发：task-no-goal');
    assert.deepEqual(dispatched, []);
    const state = (await rig.state('task-no-goal')).body.data;
    assert.equal(state.status, '已阻塞');
    assert.equal(state.version, 1);
  } finally {
    await rig.close();
  }
});

test('M1-5 W：app 层有 goal_id 的 retry 派发一次并传入目标任务', async () => {
  const dispatched: Array<{ goalId: string; taskId?: string }> = [];
  const rig = await createRig((db) =>
    buildRealDomainHooks({
      db,
      dispatcher: {
        dispatchGoal: async (goalId, _actor, options = {}) => {
          dispatched.push({ goalId, taskId: options.taskId });
          return { goalId } as DispatchResult;
        },
        cancelQueued: async () => {
          throw new Error('未预期的取消排队');
        },
      },
      runs: { terminate: () => ({}) as ReturnType<Parameters<typeof buildRealDomainHooks>[0]['runs']['terminate']> },
    })
  );
  try {
    seedTask(rig.db, 'task-with-goal', '已阻塞');
    const result = await rig.retry('task-with-goal');
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(dispatched, [{ goalId: 'goal-task-with-goal', taskId: 'task-with-goal' }]);
    const state = (await rig.state('task-with-goal')).body.data;
    assert.equal(state.status, '进行中');
    assert.equal(state.version, 2);
  } finally {
    await rig.close();
  }
});

test('M1-5 W：注入 retry 依赖后任务操作真实生效', async () => {
  let called = 0;
  const rig = await createRig({
    redispatchTask: async () => {
      called += 1;
    },
  });
  try {
    seedTask(rig.db, 'task-wired', '已阻塞');
    const result = await rig.retry('task-wired');
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(called, 1);
    assert.equal((await rig.state('task-wired')).body.data.status, '进行中');
  } finally {
    await rig.close();
  }
});

test('M1-5 W：未注入依赖时 42230 fail-closed 且不改任务状态', async () => {
  const rig = await createRig();
  try {
    seedTask(rig.db, 'task-fail-closed', '已阻塞');
    const result = await rig.retry('task-fail-closed');
    assert.equal(result.status, 422);
    assert.equal(result.body.code, ApiStatusCode.CAPABILITY_GATE_FAILED);
    assert.match(result.body.message, /redispatchTask/);
    assert.equal((await rig.state('task-fail-closed')).body.data.status, '已阻塞');
  } finally {
    await rig.close();
  }
});

test('M1-5 W：原有接口锚点仍在，关闭时 inbox 先停且 db 最后 close', async () => {
  const calls: string[] = [];
  stopRuntimeServices({
    inboxRouter: { stop: () => calls.push('inbox') },
    evidenceAutoRegistrar: { stop: () => calls.push('evidence') },
    conversationCards: { stop: () => calls.push('cards') },
    db: { close: () => calls.push('db') },
  });
  assert.deepEqual(calls, ['inbox', 'evidence', 'cards', 'db']);

  const rig = await createRig();
  try {
    const contracts = await fetch(`${rig.baseUrl}/api/v1/contracts`);
    assert.equal(contracts.status, 404);
    const anchor = await fetch(`${rig.baseUrl}/api/v1/tasks/task-missing`);
    assert.equal(anchor.status, 404);
    assert.equal((await anchor.json()).code, ApiStatusCode.NOT_FOUND);
  } finally {
    await rig.close();
  }
});
