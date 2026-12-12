import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { localDateOf } from '../services/budgetService';
import {
  makeTempDir,
  removeTempDirWithRetry,
  startTestServer,
  type TestServer,
} from './helpers';

const REAL_FAKE = {
  NEXUS_DATA_MODE: 'real',
  NEXUS_FS_MODE: 'real',
  NEXUS_ADAPTER: 'fake',
} as const;

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RB-1C Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'rb1c@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

async function openProject(srv: TestServer, dir: string): Promise<{ id: string; commit: string }> {
  const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return { id: opened.body.data.id, commit: opened.body.data.commit || '0000000' };
}

async function createGoalTask(srv: TestServer, projectId: string, prompt: string): Promise<{ goalId: string; taskId: string }> {
  const created = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: {
      projectId,
      prompt,
      divisionMode: 'single',
      providerId: 'codex',
      model: 'gpt-5.3-codex',
    },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const goalId = created.body.data.goal.id;
  const taskId = created.body.data.goal.goalTaskIds[0];
  assert.ok(taskId);
  const row = srv.db!
    .prepare('SELECT status FROM tasks WHERE id = ?')
    .get<{ status: string }>(taskId);
  assert.equal(row?.status, '待开始');
  return { goalId, taskId };
}

function firstReason(res: { body: any }): string | null {
  return res.body?.data?.reasons?.[0]?.reason ?? null;
}

test('RB-1C POST /runs：合法任务从待开始派发，完成后拒绝重复派发', async () => {
  const projectDir = makeTempDir('rb1c-git-');
  const srv = await startTestServer(REAL_FAKE);
  try {
    const commit = initGitRepo(projectDir);
    const project = await openProject(srv, projectDir);
    const { goalId, taskId } = await createGoalTask(srv, project.id, '方案评审文档，输出评审结论');

    const started = await srv.api('/api/v1/runs', {
      method: 'POST',
      json: { taskId, commit },
    });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal(started.body.data.taskId, taskId);
    assert.equal(started.body.data.goalId, goalId);
    await srv.runs.waitFor(started.body.data.id);
    assert.equal(srv.runs.get(started.body.data.id).outcome, 'succeeded');

    const repeated = await srv.api('/api/v1/runs', {
      method: 'POST',
      json: { taskId, commit },
    });
    const dispatcherRepeat = await srv.api(`/api/v1/goals/${goalId}/dispatch`, {
      method: 'POST',
      json: {},
    });
    assert.equal(repeated.status, 422);
    assert.equal(repeated.body.code, ApiStatusCode.DISPATCH_PRECHECK_FAILED);
    assert.equal(firstReason(repeated), 'no_tasks');
    assert.equal(repeated.status, dispatcherRepeat.status);
    assert.equal(repeated.body.code, dispatcherRepeat.body.code);
    assert.equal(firstReason(repeated), firstReason(dispatcherRepeat));
  } finally {
    await srv.close();
    await removeTempDirWithRetry(projectDir, 'rb1c-runs-precheck valid');
  }
});

test('RB-1C POST /runs：非 Git、goal-less、taskId 不存在均与 Dispatcher 同码拒绝', async () => {
  const gitDir = makeTempDir('rb1c-git-');
  const plainDir = makeTempDir('rb1c-plain-');
  const srv = await startTestServer(REAL_FAKE);
  try {
    initGitRepo(gitDir);
    const gitProject = await openProject(srv, gitDir);
    await createGoalTask(srv, gitProject.id, '占用 Git 项目');

    const plainProject = await openProject(srv, plainDir);
    const { goalId: nonGitGoalId, taskId: nonGitTaskId } = await createGoalTask(
      srv,
      plainProject.id,
      '非 Git 项目任务'
    );
    const nonGit = await srv.api('/api/v1/runs', {
      method: 'POST',
      json: { taskId: nonGitTaskId, commit: plainProject.commit },
    });
    const dispatcherNonGit = await srv.api(`/api/v1/goals/${nonGitGoalId}/dispatch`, {
      method: 'POST',
      json: {},
    });
    assert.equal(nonGit.status, 422);
    assert.equal(nonGit.body.code, ApiStatusCode.DISPATCH_PRECHECK_FAILED);
    assert.equal(firstReason(nonGit), 'not_git');
    assert.equal(nonGit.status, dispatcherNonGit.status);
    assert.equal(nonGit.body.code, dispatcherNonGit.body.code);
    assert.equal(firstReason(nonGit), firstReason(dispatcherNonGit));

    const goalLessTask = await srv.api('/api/v1/tasks', {
      method: 'POST',
      json: { title: '没有目标的任务' },
    });
    assert.equal(goalLessTask.status, 200, JSON.stringify(goalLessTask.body));
    const noGoal = await srv.api('/api/v1/runs', {
      method: 'POST',
      json: { taskId: goalLessTask.body.data.id, commit: '0000000' },
    });
    assert.equal(noGoal.status, 422);
    assert.equal(noGoal.body.code, ApiStatusCode.DISPATCH_PRECHECK_FAILED);
    assert.equal(firstReason(noGoal), 'no_goal');

    const missing = await srv.api('/api/v1/runs', {
      method: 'POST',
      json: { taskId: 'task-rb1c-missing', commit: '0000000' },
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, ApiStatusCode.NOT_FOUND);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(gitDir, 'rb1c-runs-precheck git');
    await removeTempDirWithRetry(plainDir, 'rb1c-runs-precheck plain');
  }
});

test('RB-1C POST /runs：预算暂停保留 40904', async () => {
  const projectDir = makeTempDir('rb1c-git-');
  const srv = await startTestServer(REAL_FAKE);
  try {
    const commit = initGitRepo(projectDir);
    const project = await openProject(srv, projectDir);
    const { taskId } = await createGoalTask(srv, project.id, '预算方案评审文档');
    const today = localDateOf(new Date());
    srv.db!
      .prepare(
        "INSERT INTO usage_records (id, cost_rmb, source, local_date, recorded_at) VALUES ('u-rb1c-paused', 10, 'gateway', ?, 'x')"
      )
      .run(today);
    assert.equal((await srv.api('/api/v1/budget', { method: 'PUT', json: { dailyBudgetRmb: 10 } })).status, 200);

    const blocked = await srv.api('/api/v1/runs', {
      method: 'POST',
      json: { taskId, commit },
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, ApiStatusCode.BUDGET_PAUSED);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(projectDir, 'rb1c-runs-precheck budget');
  }
});
