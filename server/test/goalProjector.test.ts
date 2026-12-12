import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { projectGoal } from '../services/goalProjector';
import { makeTempDir, removeTempDirWithRetry, setTaskStatusForTest, startTestServer, type TestServer } from './helpers';

const REAL = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };
const OLD = '2020-01-01T00:00:00.000Z';

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Goal Projector Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'goal@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

let seq = 0;

interface Rig {
  db: SqlDatabase;
  projectId: string;
  goalId: string;
}

function addTask(db: SqlDatabase, goalId: string, projectId: string, status: string): string {
  seq += 1;
  const id = `task-gp-${seq}`;
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, branch, created_at, updated_at)
     VALUES (?, ?, ?, ?, '投影测试任务', '', ?, 'work/test', ?, ?)`
  ).run(id, goalId, projectId, `${seq}.`, status, OLD, OLD);
  return id;
}

function addRun(db: SqlDatabase, goalId: string, taskId: string, status: string): string {
  seq += 1;
  const id = `run-gp-${seq}`;
  db.prepare(
    `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, queued_at, created_at, updated_at)
     VALUES (?, ?, ?, 'fake', ?, 'a1b2c3d', ?, ?, ?)`
  ).run(id, taskId, goalId, status, OLD, OLD, OLD);
  return id;
}

function addApproval(db: SqlDatabase, goalId: string | null, taskId: string | null, status = '待审批'): string {
  seq += 1;
  const id = `app-gp-${seq}`;
  db.prepare(
    `INSERT INTO approvals (id, goal_id, task_id, title, type, requester_actor_type, requester_id, requester_name,
       project_name, status, action_summary, commit_hash, created_at, updated_at)
     VALUES (?, ?, ?, '投影测试审批', '敏感发布', 'SYSTEM', 'test', '测试', '', ?, '发布', 'a1b2c3d', ?, ?)`
  ).run(id, goalId, taskId, status, OLD, OLD);
  return id;
}

function setup(taskStatuses: string[] = []): Rig & { taskIds: string[] } {
  seq += 1;
  const db = openDatabase(':memory:');
  runMigrations(db);
  const projectId = `proj-gp-${seq}`;
  const goalId = `goal-gp-${seq}`;
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, '投影测试项目', '/tmp/gp', 0, 'main', 'abc1234', 'main', 'abc1234', ?, ?)`
  ).run(projectId, OLD, OLD);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id,
       thread_status, goal_kind, approval_mode, last_activity_at, created_at, updated_at)
     VALUES (?, ?, '投影测试目标', '做点事', 'single', 'fake', 'm-fake', 'single', 'fake',
       'idle', 'single', 'on_request', NULL, ?, ?)`
  ).run(goalId, projectId, OLD, OLD);
  const taskIds = taskStatuses.map((status) => addTask(db, goalId, projectId, status));
  return { db, projectId, goalId, taskIds };
}

function goalState(db: SqlDatabase, goalId: string) {
  return db
    .prepare('SELECT thread_status, version, last_activity_at, updated_at FROM goals WHERE id = ?')
    .get<{ thread_status: string; version: number; last_activity_at: string | null; updated_at: string }>(goalId)!;
}

function goalUpdatedEvents(db: SqlDatabase, goalId: string) {
  return db
    .prepare(
      `SELECT event_type, actor_type, actor_id, payload_json FROM goal_state_events
       WHERE aggregate_id = ? ORDER BY sequence`
    )
    .all<{ event_type: string; actor_type: string; actor_id: string | null; payload_json: string }>(goalId);
}

test('goalProjector：无运行/无审批/有未完成任务 → idle；零任务 → idle', () => {
  const unfinished = setup(['进行中']);
  assert.equal(projectGoal(unfinished.db, unfinished.goalId), 'idle');
  assert.equal(goalState(unfinished.db, unfinished.goalId).thread_status, 'idle');
  assert.equal(goalUpdatedEvents(unfinished.db, unfinished.goalId).length, 0);
  unfinished.db.close();

  const empty = setup([]);
  assert.equal(projectGoal(empty.db, empty.goalId), 'idle');
  assert.equal(goalState(empty.db, empty.goalId).thread_status, 'idle');
  empty.db.close();
});

test('goalProjector：等待中与运行中的 run 都投影为 running', () => {
  const waiting = setup(['进行中']);
  addRun(waiting.db, waiting.goalId, waiting.taskIds[0], '等待中');
  assert.equal(projectGoal(waiting.db, waiting.goalId), 'running');
  waiting.db.close();

  const running = setup(['进行中']);
  addRun(running.db, running.goalId, running.taskIds[0], '运行中');
  assert.equal(projectGoal(running.db, running.goalId), 'running');
  running.db.close();
});

test('goalProjector：待人工干预 run 与挂任务的待审批 approval 都投影为 pending_approval', () => {
  const awaiting = setup(['进行中']);
  addRun(awaiting.db, awaiting.goalId, awaiting.taskIds[0], '待人工干预');
  assert.equal(projectGoal(awaiting.db, awaiting.goalId), 'pending_approval');
  awaiting.db.close();

  const byTask = setup(['进行中']);
  addApproval(byTask.db, null, byTask.taskIds[0]);
  assert.equal(projectGoal(byTask.db, byTask.goalId), 'pending_approval');
  byTask.db.close();

  const byGoal = setup(['进行中']);
  addApproval(byGoal.db, byGoal.goalId, null);
  assert.equal(projectGoal(byGoal.db, byGoal.goalId), 'pending_approval');
  byGoal.db.close();
});

test('goalProjector：多任务全部已完成 → done；零任务不会被空集合判成 done', () => {
  const done = setup(['已完成', '已完成']);
  assert.equal(projectGoal(done.db, done.goalId), 'done');
  assert.equal(goalState(done.db, done.goalId).thread_status, 'done');
  done.db.close();

  const mixed = setup(['已完成', '进行中']);
  assert.equal(projectGoal(mixed.db, mixed.goalId), 'idle');
  mixed.db.close();

  const empty = setup([]);
  assert.notEqual(projectGoal(empty.db, empty.goalId), 'done');
  empty.db.close();
});

test('goalProjector：优先级 running > pending_approval > done > idle', () => {
  const runningWins = setup(['已完成']);
  addApproval(runningWins.db, runningWins.goalId, null);
  addRun(runningWins.db, runningWins.goalId, runningWins.taskIds[0], '等待中');
  assert.equal(projectGoal(runningWins.db, runningWins.goalId), 'running');
  runningWins.db.close();

  const approvalWins = setup(['已完成']);
  addApproval(approvalWins.db, approvalWins.goalId, null);
  assert.equal(projectGoal(approvalWins.db, approvalWins.goalId), 'pending_approval');
  approvalWins.db.close();

  const doneWins = setup(['已完成']);
  assert.equal(projectGoal(doneWins.db, doneWins.goalId), 'done');
  doneWins.db.close();

  const idleLast = setup(['进行中']);
  assert.equal(projectGoal(idleLast.db, idleLast.goalId), 'idle');
  idleLast.db.close();
});

test('goalProjector：状态变化 version 递增并写 goal.updated；状态不变不追加事件', () => {
  const rig = setup(['进行中']);
  addRun(rig.db, rig.goalId, rig.taskIds[0], '运行中');

  assert.equal(projectGoal(rig.db, rig.goalId), 'running');
  const first = goalState(rig.db, rig.goalId);
  assert.equal(first.version, 2);
  const events = goalUpdatedEvents(rig.db, rig.goalId);
  assert.equal(events.length, 1);
  assert.equal(events[0].event_type, 'goal.updated');
  assert.equal(events[0].actor_type, 'SYSTEM');
  assert.equal(events[0].actor_id, 'goal-projector');
  assert.deepEqual(JSON.parse(events[0].payload_json), { threadStatus: 'running', version: 2 });

  rig.db.prepare("UPDATE goals SET last_activity_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(rig.goalId);
  assert.equal(projectGoal(rig.db, rig.goalId), 'running');
  const second = goalState(rig.db, rig.goalId);
  assert.equal(second.version, 2);
  assert.notEqual(second.last_activity_at, '2000-01-01T00:00:00.000Z');
  assert.equal(goalUpdatedEvents(rig.db, rig.goalId).length, 1);
  rig.db.close();
});

test('goalProjector：每次投影都刷新 last_activity_at 与 updated_at', () => {
  const rig = setup([]);
  assert.equal(goalState(rig.db, rig.goalId).last_activity_at, null);
  projectGoal(rig.db, rig.goalId);
  const first = goalState(rig.db, rig.goalId);
  assert.ok(first.last_activity_at);
  assert.notEqual(first.updated_at, OLD);

  rig.db.prepare("UPDATE goals SET last_activity_at = '2000-01-01T00:00:00.000Z', updated_at = ? WHERE id = ?").run(OLD, rig.goalId);
  projectGoal(rig.db, rig.goalId);
  const second = goalState(rig.db, rig.goalId);
  assert.notEqual(second.last_activity_at, '2000-01-01T00:00:00.000Z');
  assert.notEqual(second.updated_at, OLD);
  assert.equal(second.version, 1);
  rig.db.close();
});

async function withReal(fn: (srv: TestServer, projectId: string) => Promise<void>): Promise<void> {
  const dir = makeTempDir('nexus-gp-');
  const srv = await startTestServer(REAL);
  try {
    initGitRepo(dir);
    const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    await fn(srv, opened.body.data.id);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(dir, 'goalProjector.test');
  }
}

async function createSingleGoal(srv: TestServer, projectId: string): Promise<{ goalId: string; taskId: string }> {
  const created = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: {
      projectId,
      prompt: '整理投影需求文档',
      divisionMode: 'single',
      providerId: 'codex',
      model: 'gpt-5.3-codex',
    },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const goalId = created.body.data.goal.id;
  const tasks = await srv.api(`/api/v1/tasks?goalId=${goalId}`);
  assert.equal(tasks.body.data.total, 1);
  return { goalId, taskId: tasks.body.data.items[0].id };
}

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`等待超时：${label}`);
}

test('集成：任务经 state accept 完成后 → 目标 done，threadStatus=done 可筛选', async () => {
  await withReal(async (srv, projectId) => {
    const { goalId, taskId } = await createSingleGoal(srv, projectId);

    assert.equal((await srv.api(`/api/v1/goals/${goalId}`)).body.data.threadStatus, 'idle');

    setTaskStatusForTest(srv, taskId, '待审批', 3);
    const finished = await srv.api(`/api/v1/tasks/${taskId}/state`, {
      method: 'PATCH',
      json: { action: 'accept', expectedVersion: 3 },
    });
    assert.equal(finished.status, 200, JSON.stringify(finished.body));
    assert.equal((await srv.api(`/api/v1/goals/${goalId}`)).body.data.threadStatus, 'done');

    const filtered = await srv.api('/api/v1/goals?threadStatus=done');
    assert.equal(filtered.status, 200, JSON.stringify(filtered.body));
    assert.deepEqual(
      filtered.body.data.items.map((g: any) => g.id),
      [goalId]
    );
  });
});

test('集成：run 入队/开始/终态驱动目标在 running 与 idle 之间切换', async () => {
  const dir = makeTempDir('nexus-gp-run-');
  const srv = await startTestServer(
    { ...REAL, NEXUS_ADAPTER: 'fake' },
    { fakeAdapter: { stepDelayMs: 200 } }
  );
  try {
    const commit = initGitRepo(dir);
    const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    const { goalId, taskId } = await createSingleGoal(srv, opened.body.data.id);

    const created = await srv.api('/api/v1/runs', {
      method: 'POST',
      json: { taskId, commit },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.data.status, '等待中');
    assert.equal((await srv.api(`/api/v1/goals/${goalId}`)).body.data.threadStatus, 'running');

    const runId = created.body.data.id;
    await waitUntil(
      () => srv.db!.prepare('SELECT status FROM runs WHERE id = ?').get<{ status: string }>(runId)?.status === '运行中',
      'run 进入运行中',
      15000
    );
    assert.equal((await srv.api(`/api/v1/goals/${goalId}`)).body.data.threadStatus, 'running');

    await srv.runs.waitFor(runId);
    assert.equal(srv.runs.get(runId).status, '已完成');
    const detail = await srv.api(`/api/v1/goals/${goalId}`);
    assert.equal(detail.body.data.threadStatus, 'idle');
    const projected = srv.db!
      .prepare("SELECT payload_json FROM goal_state_events WHERE aggregate_id = ? AND event_type = 'goal.updated' ORDER BY sequence")
      .all<{ payload_json: string }>(goalId)
      .map((e) => JSON.parse(e.payload_json).threadStatus);
    assert.deepEqual(projected, ['running', 'idle']);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(dir, 'goalProjector.run');
  }
});

test('集成：审批创建 → pending_approval，决策后回到 idle', async () => {
  await withReal(async (srv, projectId) => {
    const { goalId, taskId } = await createSingleGoal(srv, projectId);
    const created = await srv.api('/api/v1/approvals', {
      method: 'POST',
      json: {
        taskId,
        title: '投影审批',
        type: '敏感发布',
        actionSummary: '发布到 main',
        commitHash: 'a1b2c3d',
      },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal((await srv.api(`/api/v1/goals/${goalId}`)).body.data.threadStatus, 'pending_approval');

    const decided = await srv.api(`/api/v1/approvals/${created.body.data.id}/decision`, {
      method: 'POST',
      json: { decision: '已批准', expectedVersion: 1 },
    });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal((await srv.api(`/api/v1/goals/${goalId}`)).body.data.threadStatus, 'idle');
  });
});
