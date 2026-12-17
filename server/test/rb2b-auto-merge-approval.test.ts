import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_FAKE_SCRIPT, type FakeScript } from '../agents/fakeAgentAdapter';
import { isDriverAvailable, openDatabase, type SqliteDriverName } from '../db/driver';
import { loadMigrations, runMigrations } from '../db/migrate';
import { makeTempDir, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const REAL_FAKE = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' };

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'RB-2B Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'rb2b@example.invalid'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# RB-2B fixture\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'chore: init RB-2B fixture'], { cwd: dir, stdio: 'ignore' });
  return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
}

const writeOnStart: FakeScript = (task) => {
  fs.writeFileSync(path.join(task.workdir, 'rb2b-feature.txt'), 'feature\n', 'utf8');
  return DEFAULT_FAKE_SCRIPT(task);
};

async function openProject(srv: TestServer, dir: string): Promise<{ id: string; commit: string }> {
  const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return { id: opened.body.data.id, commit: opened.body.data.commit || '0000000' };
}

async function createPendingTask(srv: TestServer, projectId: string): Promise<{ goalId: string; taskId: string }> {
  const created = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: {
      projectId,
      prompt: '只读合并审批验证文档',
      divisionMode: 'single',
      providerId: 'fake',
      model: 'fake-model-v1',
    },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  return {
    goalId: created.body.data.goal.id,
    taskId: created.body.data.goal.goalTaskIds[0],
  };
}

async function startAndWait(srv: TestServer, taskId: string, commit: string): Promise<string> {
  const started = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId, commit } });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  await srv.runs.waitFor(started.body.data.id);
  return started.body.data.id;
}

function taskRow(srv: TestServer, taskId: string) {
  return srv.db!
    .prepare('SELECT status, version FROM tasks WHERE id = ?')
    .get<{ status: string; version: number }>(taskId)!;
}

function pendingMergeApprovals(srv: TestServer, taskId: string) {
  return srv.db!
    .prepare(
      `SELECT a.*, m.id AS merge_id
       FROM approvals a
       JOIN merges m ON m.approval_id = a.id
       WHERE a.task_id = ? AND a.action_kind = 'merge' AND a.status = '待审批'
       ORDER BY a.created_at, a.id`
    )
    .all<any>(taskId);
}

async function withServer(
  script: FakeScript,
  fn: (ctx: { srv: TestServer; repo: string; commit: string; projectId: string }) => Promise<void>
): Promise<void> {
  const repo = makeTempDir('rb2b-merge-');
  const srv = await startTestServer(REAL_FAKE, { fakeAdapter: { script, stepDelayMs: 0 } });
  try {
    const commit = initGitRepo(repo);
    const project = await openProject(srv, repo);
    await fn({ srv, repo, commit, projectId: project.id });
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rb2b-auto-merge-approval.test');
  }
}

test('RB-2b-a/c 成功且有变更：自动建单、任务待审批、显式请求返回同一张审批', async () => {
  await withServer(writeOnStart, async ({ srv, commit, projectId }) => {
    const { taskId } = await createPendingTask(srv, projectId);
    assert.equal(taskRow(srv, taskId).status, '待开始');
    const runId = await startAndWait(srv, taskId, commit);
    assert.equal(srv.runs.get(runId).outcome, 'succeeded');

    const task = taskRow(srv, taskId);
    assert.equal(task.status, '待审批');
    assert.equal(Number(task.version), 3);
    const approvals = pendingMergeApprovals(srv, taskId);
    assert.equal(approvals.length, 1);
    const approval = approvals[0];
    assert.equal(approval.type, '敏感发布');
    assert.equal(approval.action_kind, 'merge');
    assert.equal(approval.requester_actor_type, 'SYSTEM');
    assert.equal(approval.requester_id, 'merge-auto-requester');
    assert.equal(approval.requester_name, '平台（自动合并审批）');
    assert.equal(approval.rule_id, null);
    assert.equal(srv.db!.prepare("SELECT status FROM merges WHERE id = ?").get<any>(approval.merge_id).status, 'pending');
    assert.equal(
      Number(srv.db!.prepare("SELECT COUNT(*) AS n FROM changes WHERE task_id = ? AND status = 'pending'").get<any>(taskId).n),
      1
    );

    const repeated = await srv.api(`/api/v1/tasks/${taskId}/merge-request`, { method: 'POST', json: {} });
    assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
    assert.equal(repeated.body.data.approvalId, approval.id);
    assert.match(repeated.body.message, /replayed/);
    assert.equal(pendingMergeApprovals(srv, taskId).length, 1);
  });
});

test('RB-2b-b/d 只读任务无变更：不自动建单，显式请求可置为待审批', async () => {
  await withServer(DEFAULT_FAKE_SCRIPT, async ({ srv, commit, projectId }) => {
    const { taskId } = await createPendingTask(srv, projectId);
    const runId = await startAndWait(srv, taskId, commit);
    assert.equal(srv.runs.get(runId).outcome, 'succeeded');
    assert.equal(taskRow(srv, taskId).status, '进行中');
    assert.equal(pendingMergeApprovals(srv, taskId).length, 0);
    assert.equal(
      Number(srv.db!.prepare('SELECT COUNT(*) AS n FROM changes WHERE task_id = ?').get<any>(taskId).n),
      0
    );

    const requested = await srv.api(`/api/v1/tasks/${taskId}/merge-request`, { method: 'POST', json: {} });
    assert.equal(requested.status, 200, JSON.stringify(requested.body));
    assert.equal(requested.body.data.approval.actionKind, 'merge');
    assert.equal(taskRow(srv, taskId).status, '待审批');
    assert.equal(pendingMergeApprovals(srv, taskId).length, 1);
  });
});

for (const decision of ['已拒绝', '驳回'] as const) {
  test(`RB-2b-${decision === '已拒绝' ? 'e' : 'f'} ${decision}：任务回退进行中并可重新派发`, async () => {
    await withServer(writeOnStart, async ({ srv, commit, projectId }) => {
      const { taskId } = await createPendingTask(srv, projectId);
      const firstRunId = await startAndWait(srv, taskId, commit);
      assert.equal(srv.runs.get(firstRunId).outcome, 'succeeded');
      const first = pendingMergeApprovals(srv, taskId)[0];
      assert.ok(first);
      assert.equal(taskRow(srv, taskId).status, '待审批');

      const decided = await srv.api(`/api/v1/approvals/${first.id}/decision`, {
        method: 'POST',
        json: { decision, expectedVersion: Number(first.version), comment: '请补充后再合并' },
      });
      assert.equal(decided.status, 200, JSON.stringify(decided.body));
      const rolledBack = taskRow(srv, taskId);
      assert.equal(rolledBack.status, '进行中');
      assert.equal(Number(rolledBack.version), 4);

      const secondRun = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId, commit } });
      assert.equal(secondRun.status, 200, JSON.stringify(secondRun.body));
      await srv.runs.waitFor(secondRun.body.data.id);
      assert.equal(srv.runs.get(secondRun.body.data.id).outcome, 'succeeded');
      const secondApprovals = pendingMergeApprovals(srv, taskId);
      assert.equal(secondApprovals.length, 1);
      assert.notEqual(secondApprovals[0].id, first.id);
      assert.equal(taskRow(srv, taskId).status, '待审批');
    });
  });
}

const drivers: SqliteDriverName[] = (['better-sqlite3', 'node:sqlite'] as SqliteDriverName[]).filter(
  isDriverAvailable
);

for (const driver of drivers) {
  test(`[${driver}] RB-2b-h 旧库迁移 019 后可读，partial unique index 拦住重复待审批合并`, () => {
    const db = openDatabase(':memory:', driver);
    try {
      runMigrations(db, loadMigrations().filter((migration) => migration.version < 19));
      const now = '2026-12-12T00:00:00.000Z';
      db.prepare(
        `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
         VALUES ('p-rb2b', 'RB-2B', 'C:/rb2b', 1, 'main', 'abc1234', 'main', 'abc1234', ?, ?)`
      ).run(now, now);
      db.prepare(
        `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id,
           thread_status, goal_kind, created_at, updated_at)
         VALUES ('g-rb2b', 'p-rb2b', 'RB-2B', 'merge', 'single', 'fake', 'fake-model-v1', 'single', 'fake',
           'idle', 'single', ?, ?)`
      ).run(now, now);
      db.prepare(
        `INSERT INTO tasks (id, goal_id, project_id, number, title, status, owner_id, branch, created_at, updated_at)
         VALUES ('t-rb2b', 'g-rb2b', 'p-rb2b', '1.', 'RB-2B', '待审批', 'fake', 'nexus/rb2b', ?, ?)`
      ).run(now, now);
      const insertApproval = db.prepare(
        `INSERT INTO approvals (id, goal_id, task_id, title, type, requester_actor_type, requester_id, requester_name,
           status, action_summary, commit_hash, action_kind, rule_id, created_at, updated_at)
         VALUES (?, 'g-rb2b', 't-rb2b', '合并', '敏感发布', 'SYSTEM', 'merge-auto-requester', '平台（自动合并审批）',
           ?, '合并', 'abc1234', 'merge', NULL, ?, ?)`
      );
      insertApproval.run('app-rb2b-old', '待审批', now, now);

      assert.deepEqual(runMigrations(db).applied, [19, 20, 21]);
      assert.equal(db.prepare("SELECT status FROM approvals WHERE id = 'app-rb2b-old'").get<any>().status, '待审批');
      const index = db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'ux_approvals_pending_merge_task'")
        .get<{ sql: string }>();
      assert.match(index!.sql, /WHERE action_kind = 'merge' AND status = '待审批'/);
      assert.throws(() => insertApproval.run('app-rb2b-dup', '待审批', now, now), /UNIQUE constraint failed: approvals\.task_id/);
      insertApproval.run('app-rb2b-rejected', '已拒绝', now, now);
    } finally {
      db.close();
    }
  });
}
