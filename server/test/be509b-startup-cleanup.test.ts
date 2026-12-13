import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { ProjectItem } from '../../src/types/platform';
import { openDatabase, isDriverAvailable, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { createProjectRouter } from '../routes/projectRoutes';
import { createDemoProjectService } from '../services/projectService';
import { createSettingsService } from '../services/settingsService';
import { buildWorktreeBootstrapFields } from '../services/worktreeAdminService';
import { createWorktreeService, type WorktreeDto } from '../worktree';
import { runWorktreeStartupCleanup } from '../worktree/worktreeStartupCleanup';
import { removeTempDirWithRetry } from './helpers';

const DRIVER = isDriverAvailable('better-sqlite3') ? 'better-sqlite3' : 'node:sqlite';

function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-be509b-'));
  return Promise.resolve(fn(dir)).finally(() => removeTempDirWithRetry(dir, 'be509b-startup-cleanup'));
}

function rawGit(cwd: string, args: string[]): string {
  return execFileSync('git', ['--no-pager', '-c', 'core.longpaths=true', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      LC_ALL: 'C',
    },
  });
}

function initRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  rawGit(dir, ['init', '-b', 'main']);
  rawGit(dir, ['config', 'user.email', 'be509b@nexus.local']);
  rawGit(dir, ['config', 'user.name', 'Nexus BE509b Tester']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'be509b startup cleanup\n', 'utf8');
  rawGit(dir, ['add', '.']);
  rawGit(dir, ['commit', '-m', 'init']);
  return rawGit(dir, ['rev-parse', 'HEAD']).trim();
}

function seedProjectAndTasks(db: SqlDatabase, repoPath: string, taskIds: string[]): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES ('proj-be509b', 'BE509b Repo', ?, 1, 'main', 'HEAD', 'main', 'HEAD', ?, ?)`
  ).run(repoPath, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, created_at, updated_at)
     VALUES ('goal-be509b', 'proj-be509b', 'BE509b', 'startup cleanup', 'single', 'codex', 'gpt', 'single', 'codex', 'idle', 'single', ?, ?)`
  ).run(now, now);
  for (const taskId of taskIds) {
    db.prepare(
      `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
       VALUES (?, 'goal-be509b', 'proj-be509b', ?, ?, '进行中', ?, ?, ?)`
    ).run(taskId, taskId, `Task ${taskId}`, `nexus/${taskId}`, now, now);
  }
}

function insertMerge(
  db: SqlDatabase,
  taskId: string,
  finishedAt: string,
  mergeCommit: string
): void {
  db.prepare(
    `INSERT INTO merges (id, task_id, target_branch, strategy, status, merge_commit, created_at, finished_at)
     VALUES (?, ?, 'main', 'merge', 'succeeded', ?, ?, ?)`
  ).run(`merge-${taskId}`, taskId, mergeCommit, finishedAt, finishedAt);
}

async function mount(router: express.Router): Promise<{
  server: Server;
  api: (pathname: string, init?: RequestInit) => Promise<{ status: number; body: any }>;
}> {
  const app = express();
  app.use(express.json());
  app.use(router);
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    server,
    async api(pathname, init = {}) {
      const res = await fetch(baseUrl + pathname, init);
      return { status: res.status, body: await res.json() };
    },
  };
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

test('BE-509b worktree 启动清理：过期项严格 40920，未过期不动', async () => {
  await withTempDir(async (tmp) => {
    const repo = path.join(tmp, 'repo');
    const base = initRepo(repo);
    const db = openDatabase(':memory:', DRIVER);
    runMigrations(db);
    const settings = createSettingsService(db);
    settings.set('worktreeRetentionDays', 7);
    const worktrees = createWorktreeService({
      db,
      rootDir: path.join(tmp, 'worktrees-root'),
      platform: 'linux',
    });
    const taskIds = ['task-a', 'task-b', 'task-c', 'task-d'];
    seedProjectAndTasks(db, repo, taskIds);

    try {
      const created = new Map<string, WorktreeDto>();
      for (const taskId of taskIds) {
        const result = await worktrees.ensureForTask({
          projectId: 'proj-be509b',
          projectSlug: 'be509b',
          repoPath: repo,
          taskId,
          taskShort: taskId.slice('task-'.length),
          goalId: 'goal-be509b',
        });
        created.set(taskId, result.worktree);
      }

      const oldFinishedAt = '2026-11-01T00:00:00.000Z';
      const recentFinishedAt = '2026-12-10T00:00:00.000Z';
      for (const taskId of taskIds) {
        db.prepare("UPDATE worktrees SET status = 'merged' WHERE task_id = ?").run(taskId);
      }
      insertMerge(db, 'task-a', oldFinishedAt, base);
      insertMerge(db, 'task-b', oldFinishedAt, base);
      insertMerge(db, 'task-c', oldFinishedAt, base);
      insertMerge(db, 'task-d', recentFinishedAt, base);

      const dirtyPath = created.get('task-b')!.path;
      fs.writeFileSync(path.join(dirtyPath, 'dirty.txt'), 'uncommitted\n', 'utf8');

      const unmergedPath = created.get('task-c')!.path;
      fs.writeFileSync(path.join(unmergedPath, 'unmerged.txt'), 'unmerged\n', 'utf8');
      rawGit(unmergedPath, ['add', '.']);
      rawGit(unmergedPath, ['commit', '-m', 'unmerged work']);

      const report = await runWorktreeStartupCleanup({
        db,
        worktrees,
        settings,
        now: () => new Date('2026-12-11T00:00:00.000Z'),
      });

      assert.deepEqual(Object.keys(report).sort(), [
        'cutoff',
        'items',
        'removed',
        'removing',
        'retentionDays',
        'scanned',
        'skipped',
      ]);
      assert.equal(report.retentionDays, 7);
      assert.equal(report.cutoff, '2026-12-04T00:00:00.000Z');
      assert.equal(report.scanned, 4);
      assert.equal(report.removed, 1);
      assert.equal(report.removing, 0);
      assert.equal(report.skipped, 3);

      const byTask = new Map(report.items.map((item) => [item.taskId, item]));
      const itemA = byTask.get('task-a')!;
      const itemB = byTask.get('task-b')!;
      const itemC = byTask.get('task-c')!;
      const itemD = byTask.get('task-d')!;

      assert.deepEqual(Object.keys(itemA).sort(), [
        'action',
        'code',
        'mergeFinishedAt',
        'path',
        'reason',
        'reasonCode',
        'taskId',
        'worktreeId',
      ]);
      assert.equal(itemA.action, 'removed');
      assert.equal(fs.existsSync(created.get('task-a')!.path), false);
      assert.equal(
        db.prepare('SELECT status FROM worktrees WHERE task_id = ?').get<{ status: string }>('task-a')?.status,
        'removed'
      );

      assert.equal(itemB.action, 'skipped');
      assert.equal(itemB.code, ApiStatusCode.WORKTREE_PRECHECK_FAILED);
      assert.equal(itemB.reasonCode, 'dirty');
      assert.match(itemB.reason, /未提交改动/);
      assert.equal(fs.existsSync(created.get('task-b')!.path), true);

      assert.equal(itemC.action, 'skipped');
      assert.equal(itemC.code, ApiStatusCode.WORKTREE_PRECHECK_FAILED);
      assert.equal(itemC.reasonCode, 'unmerged_commits');
      assert.match(itemC.reason, /未合并提交/);
      assert.equal(fs.existsSync(created.get('task-c')!.path), true);

      assert.equal(itemD.action, 'skipped');
      assert.equal(itemD.code, null);
      assert.match(itemD.reason, /未满 7 天/);
      assert.equal(fs.existsSync(created.get('task-d')!.path), true);
    } finally {
      db.close();
    }
  });
});

test('BE-509b bootstrap 字段：从实际仓库与数据库生成孤儿目录和保留天数', async () => {
  await withTempDir(async (tmp) => {
    const repo = path.join(tmp, 'repo');
    const base = initRepo(repo);
    const knownPath = path.join(tmp, 'known-worktree');
    const orphanPath = path.join(tmp, 'orphan-worktree');
    rawGit(repo, ['worktree', 'add', '-b', 'known-branch', knownPath, base]);
    rawGit(repo, ['worktree', 'add', '-b', 'orphan-branch', orphanPath, base]);

    const db = openDatabase(':memory:', DRIVER);
    runMigrations(db);
    const settings = createSettingsService(db);
    settings.set('worktreeRetentionDays', 9);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
       VALUES ('proj-bootstrap', 'Bootstrap Repo', ?, 1, 'main', 'HEAD', 'main', 'HEAD', ?, ?)`
    ).run(repo, now, now);
    db.prepare(
      `INSERT INTO tasks (id, project_id, number, title, status, branch, created_at, updated_at)
       VALUES ('task-known', 'proj-bootstrap', 'known', 'Known', '进行中', 'known-branch', ?, ?)`
    ).run(now, now);
    db.prepare(
      `INSERT INTO worktrees (id, task_id, project_id, path, branch, base_ref, base_commit, status, dirty, removal_attempts, version, created_at, updated_at)
       VALUES ('wt-known', 'task-known', 'proj-bootstrap', ?, 'known-branch', 'refs/heads/main', ?, 'ready', 0, 0, 1, ?, ?)`
    ).run(knownPath, base, now, now);

    try {
      const fields = await buildWorktreeBootstrapFields({ db, settings });
      assert.deepEqual(Object.keys(fields).sort(), ['orphanedDiskWorktrees', 'worktreeRetentionDays']);
      assert.equal(fields.worktreeRetentionDays, 9);
      assert.equal(fields.orphanedDiskWorktrees.length, 1);
      assert.equal(path.resolve(fields.orphanedDiskWorktrees[0].path), path.resolve(orphanPath));
      assert.equal(path.resolve(fields.orphanedDiskWorktrees[0].repoPath), path.resolve(repo));
      assert.match(fields.orphanedDiskWorktrees[0].branch ?? '', /orphan-branch/);
      assert.equal(fields.orphanedDiskWorktrees[0].head, base);
    } finally {
      db.close();
    }
  });
});

test('BE-509b demo wrapper：refresh/archive 转发到内存项目服务', async () => {
  const db = openDatabase(':memory:', DRIVER);
  runMigrations(db);
  const project: ProjectItem = {
    id: 'proj-demo-be509b',
    name: 'Demo Project',
    status: '正常运行',
    branch: 'main',
    commit: 'abc1234',
    candidateBranch: 'main',
    candidateCommit: 'abc1234',
    updatedAt: '2026-12-11T00:00:00.000Z',
    directory: 'H:/demo/be509b',
    isGit: true,
  };
  const projects = createDemoProjectService(db, [project], 'demo');
  const { server, api } = await mount(
    createProjectRouter(
      projects,
      (_req: express.Request, _res: express.Response, next: express.NextFunction) => next()
    )
  );

  try {
    const refreshed = await api(
      `/api/v1/projects/${encodeURIComponent(project.id)}/refresh`,
      { method: 'POST' }
    );
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.body.data.id, project.id);
    assert.equal(refreshed.body.data.lastOpenedAt, null);
    assert.equal(refreshed.body.data.dirty, false);

    const before = await api('/api/v1/projects');
    assert.equal(before.body.data.length, 1);

    const archived = await api(
      `/api/v1/projects/${encodeURIComponent(project.id)}/archive`,
      { method: 'POST' }
    );
    assert.equal(archived.status, 200);
    assert.equal(archived.body.data.id, project.id);
    assert.equal(typeof archived.body.data.archivedAt, 'string');

    const after = await api('/api/v1/projects');
    assert.equal(after.body.data.length, 0);

    const missing = await api('/api/v1/projects/missing/refresh', { method: 'POST' });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, ApiStatusCode.NOT_FOUND);
  } finally {
    await closeServer(server);
    db.close();
  }
});
