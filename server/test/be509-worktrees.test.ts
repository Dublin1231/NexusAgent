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
import { openDatabase, isDriverAvailable, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { createSettingsService } from '../services/settingsService';
import { createWorktreeService } from '../worktree';
import { createWorktreeRouter } from '../routes/worktreeRoutes';
import { removeTempDirWithRetry } from './helpers';

const DRIVER = isDriverAvailable('better-sqlite3') ? 'better-sqlite3' : 'node:sqlite';

function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-be509-wt-'));
  return Promise.resolve(fn(dir)).finally(() => removeTempDirWithRetry(dir, 'be509-worktrees'));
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
  rawGit(dir, ['config', 'user.email', 'be509-wt@nexus.local']);
  rawGit(dir, ['config', 'user.name', 'Nexus BE509 Worktree Tester']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'be509 worktree\n', 'utf8');
  rawGit(dir, ['add', '.']);
  rawGit(dir, ['commit', '-m', 'init']);
  return rawGit(dir, ['rev-parse', 'HEAD']).trim();
}

function seedProjectAndTasks(db: SqlDatabase, repoPath: string, taskIds: string[]): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES ('proj-be509', 'BE509 Repo', ?, 1, 'main', 'HEAD', 'main', 'HEAD', ?, ?)`
  ).run(repoPath, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, created_at, updated_at)
     VALUES ('goal-be509', 'proj-be509', 'BE509', 'worktree', 'single', 'codex', 'gpt', 'single', 'codex', 'idle', 'single', ?, ?)`
  ).run(now, now);
  for (const taskId of taskIds) {
    db.prepare(
      `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
       VALUES (?, 'goal-be509', 'proj-be509', ?, ?, '进行中', ?, ?, ?)`
    ).run(taskId, taskId, `Task ${taskId}`, `nexus/${taskId}`, now, now);
  }
}

async function mount(router: express.Router): Promise<{
  server: Server;
  api: (pathname: string, init?: RequestInit & { json?: unknown }) => Promise<{ status: number; body: any }>;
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
      const headers: Record<string, string> = {
        ...((init.headers as Record<string, string>) || {}),
      };
      let requestBody = init.body;
      if (init.json !== undefined) {
        headers['content-type'] = 'application/json';
        requestBody = JSON.stringify(init.json);
      }
      const res = await fetch(baseUrl + pathname, { ...init, headers, body: requestBody });
      return { status: res.status, body: await res.json() };
    },
  };
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

test('worktree：列表、dirty/unmerged 40920、清理时跳过 dirty worktree', async () => {
  await withTempDir(async (tmp) => {
    const repo = path.join(tmp, 'repo');
    const base = initRepo(repo);
    const db: SqlDatabase = openDatabase(':memory:', DRIVER);
    runMigrations(db);
    const settings = createSettingsService(db);
    const worktrees = createWorktreeService({
      db,
      rootDir: path.join(tmp, 'worktrees-root'),
      platform: 'linux',
    });
    seedProjectAndTasks(db, repo, ['task-be509-a', 'task-be509-b']);

    const first = await worktrees.ensureForTask({
      projectId: 'proj-be509',
      projectSlug: 'be509',
      repoPath: repo,
      taskId: 'task-be509-a',
      taskShort: 'a',
      goalId: 'goal-be509',
    });
    const second = await worktrees.ensureForTask({
      projectId: 'proj-be509',
      projectSlug: 'be509',
      repoPath: repo,
      taskId: 'task-be509-b',
      taskShort: 'b',
      goalId: 'goal-be509',
    });
    const { server, api } = await mount(createWorktreeRouter({ worktrees, settings }));

    try {
      const list = await api('/api/v1/worktrees');
      assert.equal(list.status, 200);
      assert.equal(list.body.data.total, 2);
      assert.deepEqual(
        list.body.data.items.map((item: any) => item.id).sort(),
        [first.worktree.id, second.worktree.id].sort()
      );

      fs.writeFileSync(path.join(first.worktree.path, 'dirty.txt'), 'uncommitted\n', 'utf8');
      const dirty = await api(`/api/v1/worktrees/${first.worktree.id}`, { method: 'DELETE' });
      assert.equal(dirty.status, 409);
      assert.equal(dirty.body.code, ApiStatusCode.WORKTREE_PRECHECK_FAILED);
      assert.equal(dirty.body.reason, 'dirty');
      assert.equal(fs.existsSync(first.worktree.path), true);

      rawGit(first.worktree.path, ['add', '.']);
      rawGit(first.worktree.path, ['commit', '-m', 'unmerged work']);
      const unmerged = await api(`/api/v1/worktrees/${first.worktree.id}`, { method: 'DELETE' });
      assert.equal(unmerged.status, 409);
      assert.equal(unmerged.body.code, ApiStatusCode.WORKTREE_PRECHECK_FAILED);
      assert.equal(unmerged.body.reason, 'unmerged_commits');

      const old = new Date(Date.now() - 10 * 86_400_000).toISOString();
      db.prepare("UPDATE worktrees SET status = 'merged', updated_at = ? WHERE id IN (?, ?)").run(
        old,
        first.worktree.id,
        second.worktree.id
      );
      for (const [index, taskId] of ['task-be509-a', 'task-be509-b'].entries()) {
        db.prepare(
          `INSERT INTO merges (id, task_id, target_branch, strategy, status, merge_commit, created_at, finished_at)
           VALUES (?, ?, 'main', 'merge', 'succeeded', ?, ?, ?)`
        ).run(`merge-be509-${index}`, taskId, base, old, old);
      }

      fs.writeFileSync(path.join(second.worktree.path, 'dirty.txt'), 'uncommitted\n', 'utf8');
      settings.set('worktreeRetentionDays', 7);
      const cleanup = await api('/api/v1/worktrees/cleanup', { method: 'POST' });
      assert.equal(cleanup.status, 200, JSON.stringify(cleanup.body));
      assert.equal(cleanup.body.data.retentionDays, 7);
      const cleanupItems = cleanup.body.data.items as Array<{
        worktreeId: string;
        action: string;
        reason?: string;
      }>;
      const byId = new Map(cleanupItems.map((item) => [item.worktreeId, item]));
      assert.equal(byId.get(first.worktree.id)?.action, 'removed');
      assert.equal(fs.existsSync(first.worktree.path), false);
      assert.equal(byId.get(second.worktree.id)?.action, 'skipped');
      assert.match(byId.get(second.worktree.id)?.reason ?? '', /未提交改动/);
      assert.equal(fs.existsSync(second.worktree.path), true);

      const missing = await api('/api/v1/worktrees/not-found', { method: 'DELETE' });
      assert.equal(missing.status, 404);
      assert.equal(missing.body.code, ApiStatusCode.NOT_FOUND);
    } finally {
      await closeServer(server);
      db.close();
    }
  });
});
