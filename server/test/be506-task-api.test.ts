import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  makeTempDir,
  removeTempDirWithRetry,
  setTaskStatusForTest,
  startTestServer,
  type TestServer,
} from './helpers';

const REAL = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' };

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=BE506 Test', '-c', 'user.email=be506@example.test', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function makeGitRepo(): string {
  const repo = makeTempDir('nexus-be506-repo-');
  git(repo, ['init', '-b', 'work/be506']);
  git(repo, ['commit', '--allow-empty', '-m', 'BE506 base']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'first\n', 'utf8');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-m', 'BE506 initial']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'first\nsecond\n', 'utf8');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-m', 'BE506 second']);
  return repo;
}

async function createTask(
  srv: TestServer,
  input: { title: string; ownerId?: string; branch?: string; projectId?: string }
) {
  const res = await srv.api('/api/v1/tasks', {
    method: 'POST',
    json: {
      title: input.title,
      ownerId: input.ownerId,
      branch: input.branch ?? 'work/be506',
      projectId: input.projectId,
    },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
}

async function withRealGit(
  fn: (ctx: { srv: TestServer; repo: string; projectId: string }) => Promise<void>
) {
  const repo = makeGitRepo();
  const srv = await startTestServer(REAL);
  try {
    const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: repo } });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    await fn({ srv, repo, projectId: opened.body.data.id });
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'be506-task-api.test');
  }
}

function insertWorktree(
  srv: TestServer,
  input: {
    id: string;
    taskId: string;
    projectId: string;
    repo: string;
    branch: string;
    status: string;
    baseCommit?: string;
  }
) {
  const now = new Date().toISOString();
  const headCommit =
    input.status === 'removed' ? '0'.repeat(40) : git(input.repo, ['rev-parse', 'HEAD']).trim();
  const baseCommit = input.baseCommit ?? headCommit;
  srv.db!
    .prepare(
      `INSERT INTO worktrees
        (id, task_id, project_id, path, branch, base_ref, base_commit, head_commit, status, dirty,
         removal_attempts, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'refs/heads/main', ?, ?, ?, 0, 0, 1, ?, ?)`
    )
    .run(
      input.id,
      input.taskId,
      input.projectId,
      input.repo,
      input.branch,
      baseCommit,
      headCommit,
      input.status,
      now,
      now
    );
}

test('BE-506 任务列表：编号/标题/分支搜索、执行者别名、状态过滤与非法参数', async () => {
  await withRealGit(async ({ srv, repo, projectId }) => {
    const alpha = await createTask(srv, {
      title: 'Alpha 搜索目标',
      ownerId: 'owner-alpha',
      branch: 'work/alpha',
      projectId,
    });
    await createTask(srv, {
      title: 'Beta 搜索目标',
      ownerId: 'owner-beta',
      branch: 'work/beta',
      projectId,
    });
    insertWorktree(srv, {
      id: 'wt-filter-alpha',
      taskId: alpha.id,
      projectId,
      repo,
      branch: 'work/be506',
      status: 'ready',
    });

    const byNumber = await srv.api(`/api/v1/tasks?q=${encodeURIComponent('1.')}`);
    assert.equal(byNumber.body.code, 0);
    assert.ok(byNumber.body.data.items.some((task: any) => task.id === alpha.id));

    const byTitle = await srv.api(`/api/v1/tasks?q=${encodeURIComponent('Alpha')}`);
    assert.deepEqual(byTitle.body.data.items.map((task: any) => task.id), [alpha.id]);
    assert.equal(byTitle.body.data.items[0].worktree.status, 'ready');
    assert.equal(byTitle.body.data.items[0].worktree.path, repo);

    const byBranch = await srv.api(`/api/v1/tasks?q=${encodeURIComponent('/beta')}`);
    assert.equal(byBranch.body.data.total, 1);
    assert.equal(byBranch.body.data.items[0].ownerId, 'owner-beta');

    const byExecutor = await srv.api('/api/v1/tasks?executorId=owner-beta');
    assert.equal(byExecutor.body.data.total, 1);
    assert.equal(byExecutor.body.data.items[0].title, 'Beta 搜索目标');

    const byStatus = await srv.api(`/api/v1/tasks?status=${encodeURIComponent('待开始')}`);
    assert.equal(byStatus.body.data.total, 2);

    const conflict = await srv.api('/api/v1/tasks?ownerId=owner-alpha&executorId=owner-beta');
    assert.equal(conflict.status, 422);
    assert.equal(conflict.body.code, 40002);

    const badPage = await srv.api('/api/v1/tasks?pageSize=101');
    assert.equal(badPage.status, 422);
    assert.equal(badPage.body.code, 40002);
  });
});

test('BE-506 旧的 PATCH /tasks/:id/status 已关闭：返回 404 且 status/version 不变', async () => {
  await withRealGit(async ({ srv, projectId }) => {
    const task = await createTask(srv, { title: '旧状态路由关闭', projectId });
    const closed = await srv.api(`/api/v1/tasks/${task.id}/status`, {
      method: 'PATCH',
      json: { status: '进行中', expectedVersion: 1 },
    });
    assert.equal(closed.status, 404, JSON.stringify(closed.body));
    assert.equal(closed.body.code, 40400);

    const unchanged = (await srv.api(`/api/v1/tasks/${task.id}`)).body.data;
    assert.equal(unchanged.status, '待开始');
    assert.equal(unchanged.version, 1);
  });
});

test('BE-506 worktree 字段：无记录/ready/removed 三态均返回真实值', async () => {
  await withRealGit(async ({ srv, repo, projectId }) => {
    const none = await createTask(srv, { title: '无 worktree', projectId });
    assert.equal(none.worktree, null);

    const ready = await createTask(srv, { title: 'ready worktree', projectId });
    insertWorktree(srv, {
      id: 'wt-ready',
      taskId: ready.id,
      projectId,
      repo,
      branch: 'work/be506',
      status: 'ready',
    });

    const removed = await createTask(srv, { title: 'removed worktree', projectId });
    insertWorktree(srv, {
      id: 'wt-removed',
      taskId: removed.id,
      projectId,
      repo: path.join(repo, 'already-removed'),
      branch: 'work/removed',
      status: 'removed',
    });

    const readyDetail = await srv.api(`/api/v1/tasks/${ready.id}`);
    assert.deepEqual(readyDetail.body.data.worktree, {
      id: 'wt-ready',
      path: repo,
      branch: 'work/be506',
      headCommit: git(repo, ['rev-parse', 'HEAD']).trim(),
      status: 'ready',
      dirty: false,
    });

    const removedDetail = await srv.api(`/api/v1/tasks/${removed.id}`);
    assert.equal(removedDetail.body.data.worktree.status, 'removed');
    assert.equal(removedDetail.body.data.worktree.path, path.join(repo, 'already-removed'));
    assert.equal(removedDetail.body.data.worktree.dirty, false);
  });
});

test('BE-506 用户任务操作：仅 cancel/retry/accept，其他 action 与非法转换明确拒绝', async () => {
  await withRealGit(async ({ srv, projectId }) => {
    const goalResponse = await srv.api('/api/v1/goals', {
      method: 'POST',
      json: {
        projectId,
        prompt: '可取消的评审任务',
        divisionMode: 'single',
        providerId: 'codex',
        model: 'gpt-5.3-codex',
        autoDispatch: false,
      },
    });
    assert.equal(goalResponse.status, 200, JSON.stringify(goalResponse.body));
    const taskId = goalResponse.body.data.goal.goalTaskIds[0];
    const task = (await srv.api(`/api/v1/tasks/${taskId}`)).body.data;
    const cancel = await srv.api(`/api/v1/tasks/${task.id}/state`, {
      method: 'PATCH',
      json: { action: 'cancel', note: '不再执行', expectedVersion: 1 },
    });
    assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
    assert.equal(cancel.body.data.status, '已阻塞');
    assert.equal(cancel.body.data.version, 2);
    const blocked = srv.db!.prepare('SELECT block_kind, block_detail FROM tasks WHERE id = ?').get<any>(task.id);
    assert.equal(blocked.block_kind, 'other');
    assert.equal(blocked.block_detail, '不再执行');

    const retry = await srv.api(`/api/v1/tasks/${task.id}/state`, {
      method: 'PATCH',
      json: { action: 'retry', note: '重新执行', expectedVersion: 2 },
    });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(retry.body.data.status, '进行中');
    assert.equal(retry.body.data.progress, 0);
    const unblocked = srv.db!.prepare('SELECT block_kind, block_detail FROM tasks WHERE id = ?').get<any>(task.id);
    assert.equal(unblocked.block_kind, null);
    assert.equal(unblocked.block_detail, null);

    const unbound = await createTask(srv, { title: '无目标可重试任务', projectId });
    const unboundCancel = await srv.api(`/api/v1/tasks/${unbound.id}/state`, {
      method: 'PATCH',
      json: { action: 'cancel', note: '先阻塞', expectedVersion: 1 },
    });
    assert.equal(unboundCancel.status, 200, JSON.stringify(unboundCancel.body));
    const unboundRetry = await srv.api(`/api/v1/tasks/${unbound.id}/state`, {
      method: 'PATCH',
      json: { action: 'retry', note: '未绑定目标', expectedVersion: 2 },
    });
    assert.equal(unboundRetry.status, 404, JSON.stringify(unboundRetry.body));
    assert.equal(unboundRetry.body.code, 40400);
    const unboundState = await srv.api(`/api/v1/tasks/${unbound.id}`);
    assert.equal(unboundState.body.data.status, '已阻塞');
    assert.equal(unboundState.body.data.version, 2);

    const acceptance = await createTask(srv, { title: '待验收任务', projectId });
    setTaskStatusForTest(srv, acceptance.id, '待审批', 3);
    const accept = await srv.api(`/api/v1/tasks/${acceptance.id}/state`, {
      method: 'PATCH',
      json: { action: 'accept', note: '验收通过', expectedVersion: 3 },
    });
    assert.equal(accept.status, 200, JSON.stringify(accept.body));
    assert.equal(accept.body.data.status, '已完成');
    assert.equal(accept.body.data.progress, 100);

    const unsupported = await srv.api(`/api/v1/tasks/${task.id}/state`, {
      method: 'PATCH',
      json: { action: 'delete', expectedVersion: 3 },
    });
    assert.equal(unsupported.status, 422);
    assert.equal(unsupported.body.code, 40002);

    const running = await createTask(srv, { title: '进行中可取消任务', projectId });
    setTaskStatusForTest(srv, running.id, '进行中', 2);
    const runningCancel = await srv.api(`/api/v1/tasks/${running.id}/state`, {
      method: 'PATCH',
      json: { action: 'cancel', note: '新契约允许进行中取消', expectedVersion: 2 },
    });
    assert.equal(runningCancel.status, 200, JSON.stringify(runningCancel.body));
    assert.equal(runningCancel.body.data.status, '已阻塞');

    const illegalCancel = await srv.api(`/api/v1/tasks/${acceptance.id}/state`, {
      method: 'PATCH',
      json: { action: 'cancel', expectedVersion: 4 },
    });
    assert.equal(illegalCancel.status, 409);
    assert.equal(illegalCancel.body.code, 40003);

    const missing = await srv.api('/api/v1/tasks/task-nope/state', {
      method: 'PATCH',
      json: { action: 'retry', expectedVersion: 1 },
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 40400);
  });
});

test('BE-506 commits 来自 worktree 分支真实 git；无 worktree/removed 返回空', async () => {
  await withRealGit(async ({ srv, repo, projectId }) => {
    const task = await createTask(srv, { title: '真实提交任务', projectId });
    insertWorktree(srv, {
      id: 'wt-commits',
      taskId: task.id,
      projectId,
      repo,
      branch: 'work/be506',
      status: 'ready',
      baseCommit: git(repo, ['rev-parse', 'HEAD~2']).trim(),
    });

    const commits = await srv.api(`/api/v1/tasks/${task.id}/commits?limit=10`);
    assert.equal(commits.status, 200, JSON.stringify(commits.body));
    assert.equal(commits.body.data.worktree.id, 'wt-commits');
    assert.deepEqual(commits.body.data.items.map((item: any) => item.subject), ['BE506 second', 'BE506 initial']);
    assert.equal(commits.body.data.items[0].hash, git(repo, ['rev-parse', 'HEAD']).trim());

    const noWorktree = await createTask(srv, { title: '无提交任务', projectId });
    const empty = await srv.api(`/api/v1/tasks/${noWorktree.id}/commits`);
    assert.deepEqual(empty.body.data, { items: [], worktree: null });

    const removed = await createTask(srv, { title: 'removed 提交任务', projectId });
    insertWorktree(srv, {
      id: 'wt-commits-removed',
      taskId: removed.id,
      projectId,
      repo: path.join(repo, 'removed-worktree'),
      branch: 'work/be506',
      status: 'removed',
    });
    const removedResult = await srv.api(`/api/v1/tasks/${removed.id}/commits`);
    assert.deepEqual(removedResult.body.data.items, []);
    assert.equal(removedResult.body.data.worktree.status, 'removed');

    const badLimit = await srv.api(`/api/v1/tasks/${task.id}/commits?limit=0`);
    assert.equal(badLimit.status, 422);
    assert.equal(badLimit.body.code, 40002);
    const missing = await srv.api('/api/v1/tasks/task-nope/commits');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 40400);
  });
});

test('BE-506 deliverables 只来自该任务真实存证，无存证为空，不混入其他任务', async () => {
  await withRealGit(async ({ srv, projectId }) => {
    const task = await createTask(srv, { title: '有交付物任务', projectId });
    const other = await createTask(srv, { title: '其他任务', projectId });
    const now = new Date().toISOString();
    const content = '真实运行日志';
    const sha256 = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
    srv.db!
      .prepare(
        `INSERT INTO evidence
          (id, task_id, goal_id, run_id, name, type, status, branch, commit_ref, sha256, size_bytes, content,
           submitter_actor_type, submitter_id, submitter_name, chain_json, version, created_at, updated_at)
         VALUES (?, ?, NULL, NULL, ?, '运行报告', '待归档', ?, ?, ?, ?, ?, 'SYSTEM', 'be506-test', 'BE506 Test', '[]', 1, ?, ?)`
      )
      .run(
        'ev-be506-1',
        task.id,
        'run-report.txt',
        task.branch,
        'abcdef0',
        sha256,
        Buffer.byteLength(content, 'utf8'),
        content,
        now,
        now
      );
    srv.db!
      .prepare(
        `INSERT INTO evidence
          (id, task_id, goal_id, run_id, name, type, status, branch, commit_ref, sha256, size_bytes, content,
           submitter_actor_type, submitter_id, submitter_name, chain_json, version, created_at, updated_at)
         VALUES (?, ?, NULL, NULL, ?, '测试日志', '已核验', ?, ?, ?, ?, ?, 'SYSTEM', 'be506-test', 'BE506 Test', '[]', 1, ?, ?)`
      )
      .run(
        'ev-be506-other',
        other.id,
        'other.log',
        other.branch,
        'abcdef0',
        sha256,
        3,
        'other',
        now,
        now
      );

    const result = await srv.api(`/api/v1/tasks/${task.id}/deliverables`);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.data.total, 1);
    assert.equal(result.body.data.items[0].id, 'ev-be506-1');
    assert.equal(result.body.data.items[0].type, '运行报告');
    assert.equal(result.body.data.items[0].sha256, sha256);
    assert.equal(result.body.data.items[0].sizeBytes, Buffer.byteLength(content, 'utf8'));

    const empty = await createTask(srv, { title: '无交付物任务', projectId });
    const emptyResult = await srv.api(`/api/v1/tasks/${empty.id}/deliverables`);
    assert.deepEqual(emptyResult.body.data, { items: [], total: 0 });

    const missing = await srv.api('/api/v1/tasks/task-nope/deliverables');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 40400);
  });
});
