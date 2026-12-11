import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import express from 'express';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { SqliteDriverPreference } from '../config';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { DomainError } from '../errors';
import type { Dispatcher } from '../orchestrator/dispatcher';
import { createDomainRouter } from '../routes/domainRoutes';
import { createDomainService, type DomainHooks } from '../services/domainService';
import { makeTempDir, removeTempDirWithRetry } from './helpers';

const DRIVER = (process.env.NEXUS_SQLITE_DRIVER || 'auto') as SqliteDriverPreference;
const NOW = '2026-12-11T08:00:00.000Z';
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_C = 'c'.repeat(64);

interface Rig {
  db: SqlDatabase;
  server: Server;
  api: (pathname: string, init?: RequestInit & { json?: unknown }) => Promise<{ status: number; body: any }>;
  close: () => Promise<void>;
}

async function createRig(hooks: DomainHooks = {}): Promise<Rig> {
  const db = openDatabase(':memory:', DRIVER);
  runMigrations(db);
  const domain = createDomainService(db, hooks);
  const app = express();
  app.use(express.json());
  app.use(createDomainRouter(db, domain, {} as Dispatcher));
  const server: Server = await new Promise((resolve) => {
    const value = app.listen(0, '127.0.0.1', () => resolve(value));
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    db,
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
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

function seedProject(db: SqlDatabase, repo = '/tmp/be506b-repo'): void {
  db.prepare(
    `INSERT INTO projects
       (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit,
        status, version, created_at, updated_at)
     VALUES ('proj-be506b', 'BE506b', ?, 1, 'work/be506', ?, '', '', '正常运行', 1, ?, ?)`
  ).run(repo, 'f'.repeat(40), NOW, NOW);
}

function seedTask(
  db: SqlDatabase,
  input: {
    id: string;
    title?: string;
    status: '待开始' | '进行中' | '待审批' | '已阻塞' | '已完成';
    version?: number;
    projectId?: string;
  }
): void {
  db.prepare(
    `INSERT INTO tasks
       (id, project_id, number, title, status, branch, progress, version, created_at, updated_at)
     VALUES (?, ?, '1.', ?, ?, 'work/be506', 0, ?, ?, ?)`
  ).run(input.id, input.projectId ?? null, input.title ?? input.id, input.status, input.version ?? 1, NOW, NOW);
}

function seedRun(
  db: SqlDatabase,
  input: {
    id: string;
    taskId: string;
    status: '等待中' | '运行中' | '待人工干预' | '已完成' | '已终止';
    outcome?: 'succeeded' | 'failed' | 'cancelled' | 'timeout' | null;
  }
): void {
  db.prepare(
    `INSERT INTO runs
       (id, task_id, adapter_id, status, outcome, commit_ref, queued_at, started_at, ended_at, created_at, updated_at)
     VALUES (?, ?, 'fake', ?, ?, 'abcdef0', ?, ?, ?, ?, ?)`
  ).run(
    input.id,
    input.taskId,
    input.status,
    input.outcome ?? null,
    NOW,
    input.status === '等待中' ? null : NOW,
    input.status === '已完成' || input.status === '已终止' ? NOW : null,
    NOW,
    NOW
  );
}

function seedEvidence(
  db: SqlDatabase,
  input: {
    id: string;
    taskId: string;
    name: string;
    updatedAt: string;
    archivedAt?: string | null;
    type?: '设计稿' | '代码Diff' | '测试日志' | '运行报告' | '截屏存证' | '客户回复';
  }
): void {
  db.prepare(
    `INSERT INTO evidence
       (id, task_id, goal_id, run_id, name, type, status, branch, commit_ref, sha256, size_bytes, content,
        submitter_actor_type, submitter_id, submitter_name, chain_json, version, created_at, updated_at, archived_at)
     VALUES (?, ?, NULL, NULL, ?, ?, '待归档', 'work/be506', 'abcdef0', ?, 3, 'abc',
             'SYSTEM', 'be506b-test', 'BE506b Test', '[]', 1, ?, ?, ?)`
  ).run(
    input.id,
    input.taskId,
    input.name,
    input.type ?? '运行报告',
    crypto.createHash('sha256').update('abc').digest('hex'),
    input.updatedAt,
    input.updatedAt,
    input.archivedAt ?? null
  );
}

function git(cwd: string, args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'commit.gpgsign=false',
      '-c',
      'user.name=BE506b Test',
      '-c',
      'user.email=be506b@example.test',
      ...args,
    ],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  ).trim();
}

function makeRepoWithThreeCommits(): { repo: string; base: string; head: string; latest: string } {
  const repo = makeTempDir('nexus-be506b-repo-');
  git(repo, ['init', '-b', 'work/be506']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'base\n', 'utf8');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-m', 'BE506b base']);
  const base = git(repo, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'base\nhead\n', 'utf8');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-m', 'BE506b head']);
  const head = git(repo, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'base\nhead\nlatest\n', 'utf8');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-m', 'BE506b latest']);
  const latest = git(repo, ['rev-parse', 'HEAD']);
  return { repo, base, head, latest };
}

test('BE-506b commits：按 base_commit..head 截断；缺 base_commit 时不回退全历史', async () => {
  const fixture = makeRepoWithThreeCommits();
  const rig = await createRig();
  try {
    seedProject(rig.db, fixture.repo);
    seedTask(rig.db, { id: 'task-commits', status: '进行中', projectId: 'proj-be506b' });
    rig.db
      .prepare(
        `INSERT INTO worktrees
           (id, task_id, project_id, path, branch, base_ref, base_commit, head_commit, status, dirty,
            removal_attempts, version, created_at, updated_at)
         VALUES ('wt-commits', 'task-commits', 'proj-be506b', ?, 'work/be506', 'refs/heads/work/be506', ?, ?,
                 'ready', 0, 0, 1, ?, ?)`
      )
      .run(fixture.repo, fixture.base, fixture.head, NOW, NOW);

    const bounded = await rig.api('/api/v1/tasks/task-commits/commits?limit=10');
    assert.equal(bounded.status, 200, JSON.stringify(bounded.body));
    assert.equal(bounded.body.data.historyBounded, true);
    assert.equal(bounded.body.data.baseCommit, fixture.base);
    assert.equal(bounded.body.data.headCommit, fixture.head);
    assert.deepEqual(
      bounded.body.data.items.map((item: any) => item.subject),
      ['BE506b head']
    );
    assert.deepEqual(
      bounded.body.data.items.map((item: any) => item.hash),
      [fixture.head]
    );
    assert.equal(bounded.body.data.items.some((item: any) => item.hash === fixture.base), false);
    assert.equal(bounded.body.data.items.some((item: any) => item.hash === fixture.latest), false);

    rig.db.prepare("UPDATE worktrees SET base_commit = '' WHERE id = 'wt-commits'").run();
    const missingBase = await rig.api('/api/v1/tasks/task-commits/commits?limit=10');
    assert.equal(missingBase.status, 200, JSON.stringify(missingBase.body));
    assert.deepEqual(missingBase.body.data.items, []);
    assert.equal(missingBase.body.data.baseCommit, null);
    assert.equal(missingBase.body.data.headCommit, fixture.head);
    assert.equal(missingBase.body.data.historyBounded, false);
    assert.equal(missingBase.body.data.boundaryReason, 'base_commit_missing');
  } finally {
    await rig.close();
    await removeTempDirWithRetry(fixture.repo, 'be506b-commits');
  }
});

test('BE-506b deliverables：readPageQuery 分页、归档项默认保留、每项带 archivedAt', async () => {
  const rig = await createRig();
  try {
    seedTask(rig.db, { id: 'task-deliverables', status: '进行中' });
    seedEvidence(rig.db, {
      id: 'ev-new',
      taskId: 'task-deliverables',
      name: 'new.log',
      updatedAt: '2026-12-11T10:00:00.000Z',
    });
    seedEvidence(rig.db, {
      id: 'ev-archived',
      taskId: 'task-deliverables',
      name: 'archived.log',
      updatedAt: '2026-12-11T09:00:00.000Z',
      archivedAt: '2026-12-11T09:30:00.000Z',
    });
    seedEvidence(rig.db, {
      id: 'ev-old',
      taskId: 'task-deliverables',
      name: 'old.log',
      updatedAt: '2026-12-11T08:00:00.000Z',
    });

    const compatible = await rig.api('/api/v1/tasks/task-deliverables/deliverables');
    assert.equal(compatible.status, 200, JSON.stringify(compatible.body));
    assert.equal(compatible.body.data.items.length, 3);
    assert.equal(compatible.body.data.total, 3);
    assert.equal('page' in compatible.body.data, false);
    assert.equal(compatible.body.data.items.some((item: any) => item.id === 'ev-archived'), true);
    for (const item of compatible.body.data.items) {
      assert.equal(Object.prototype.hasOwnProperty.call(item, 'archivedAt'), true);
    }
    assert.equal(
      compatible.body.data.items.find((item: any) => item.id === 'ev-archived').archivedAt,
      '2026-12-11T09:30:00.000Z'
    );

    const page = await rig.api('/api/v1/tasks/task-deliverables/deliverables?page=2&pageSize=1&sort=updatedAt&order=desc');
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.equal(page.body.data.total, 3);
    assert.equal(page.body.data.page, 2);
    assert.equal(page.body.data.pageSize, 1);
    assert.equal(page.body.data.hasMore, true);
    assert.deepEqual(page.body.data.items.map((item: any) => item.id), ['ev-archived']);
    assert.equal(page.body.data.items[0].archivedAt, '2026-12-11T09:30:00.000Z');

    const badPage = await rig.api('/api/v1/tasks/task-deliverables/deliverables?pageSize=101');
    assert.equal(badPage.status, 422);
    assert.equal(badPage.body.code, ApiStatusCode.VALIDATION_FAILED);
  } finally {
    await rig.close();
  }
});

test('BE-506b retry 成功：调用重新派发入口，再落任务进行中状态', async () => {
  const calls: Array<{ taskId: string; actor: string }> = [];
  const rig = await createRig({
    redispatchTask: async (taskId, actor) => {
      calls.push({ taskId, actor: actor.id });
      seedRun(rig.db, { id: 'run-redispatched', taskId, status: '等待中' });
      return { runId: 'run-redispatched' };
    },
  });
  try {
    seedTask(rig.db, { id: 'task-retry', title: 'retry', status: '已阻塞', version: 2 });
    const res = await rig.api('/api/v1/tasks/task-retry/state', {
      method: 'PATCH',
      json: { action: 'retry', note: '重新执行', expectedVersion: 2 },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.status, '进行中');
    assert.equal(res.body.data.progress, 0);
    assert.equal(res.body.data.version, 3);
    assert.deepEqual(calls, [{ taskId: 'task-retry', actor: 'local-user' }]);
    assert.equal(
      rig.db.prepare("SELECT status FROM runs WHERE id = 'run-redispatched'").get<{ status: string }>()?.status,
      '等待中'
    );
  } finally {
    await rig.close();
  }
});

test('BE-506b retry 门禁：40904 / 42210 / 42230 原样上抛，任务不落进行中', async () => {
  const failures = new Map<string, DomainError>([
    ['budget', new DomainError(ApiStatusCode.BUDGET_PAUSED, '今日预算已暂停')],
    ['42210', new DomainError(ApiStatusCode.DISPATCH_PRECHECK_FAILED, '派发前校验失败')],
    ['42230', new DomainError(ApiStatusCode.CAPABILITY_GATE_FAILED, '能力门禁失败')],
  ]);
  const rig = await createRig({
    redispatchTask: async (taskId) => {
      throw failures.get(taskId)!;
    },
  });
  try {
    for (const [taskId, failure] of failures) {
      seedTask(rig.db, { id: taskId, title: taskId, status: '已阻塞', version: 2 });
      const res = await rig.api(`/api/v1/tasks/${taskId}/state`, {
        method: 'PATCH',
        json: { action: 'retry', expectedVersion: 2 },
      });
      assert.equal(res.body.code, failure.code, taskId);
      assert.equal(res.status, failure.code === ApiStatusCode.BUDGET_PAUSED ? 409 : 422, taskId);
      const row = rig.db
        .prepare('SELECT status, version FROM tasks WHERE id = ?')
        .get<{ status: string; version: number }>(taskId)!;
      assert.equal(row.status, '已阻塞', taskId);
      assert.equal(Number(row.version), 2, taskId);
      assert.equal(
        rig.db.prepare('SELECT COUNT(*) AS n FROM runs WHERE task_id = ?').get<{ n: number }>(taskId)?.n,
        0,
        taskId
      );
    }
  } finally {
    await rig.close();
  }
});

test('BE-506b retry 未注入：42230 fail-closed，任务与运行均不变', async () => {
  const rig = await createRig();
  try {
    seedTask(rig.db, { id: 'task-retry-unwired', title: 'retry-unwired', status: '已阻塞', version: 2 });
    const res = await rig.api('/api/v1/tasks/task-retry-unwired/state', {
      method: 'PATCH',
      json: { action: 'retry', expectedVersion: 2 },
    });
    assert.equal(res.status, 422);
    assert.equal(res.body.code, ApiStatusCode.CAPABILITY_GATE_FAILED);
    assert.equal(res.body.reason, 'domain-hook-not-wired');
    assert.equal(res.body.hook, 'redispatchTask');
    const row = rig.db
      .prepare("SELECT status, version FROM tasks WHERE id = 'task-retry-unwired'")
      .get<{ status: string; version: number }>()!;
    assert.equal(row.status, '已阻塞');
    assert.equal(Number(row.version), 2);
    assert.equal(
      rig.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE task_id = 'task-retry-unwired'").get<{ n: number }>()?.n,
      0
    );
  } finally {
    await rig.close();
  }
});

test('BE-506b cancel：运行中真正终止、排队中取消排队，再落已阻塞', async () => {
  const terminated: string[] = [];
  const cancelled: string[] = [];
  const rig = await createRig({
    terminateActiveRun: (runId) => {
      terminated.push(runId);
      rig.db
        .prepare("UPDATE runs SET status = '已终止', outcome = 'cancelled', ended_at = ?, updated_at = ? WHERE id = ?")
        .run(NOW, NOW, runId);
    },
    cancelQueuedRun: async (runId) => {
      cancelled.push(runId);
      rig.db
        .prepare("UPDATE runs SET status = '已终止', outcome = 'cancelled', ended_at = ?, updated_at = ? WHERE id = ?")
        .run(NOW, NOW, runId);
    },
  });
  try {
    seedTask(rig.db, { id: 'task-active', title: 'active', status: '进行中' });
    seedRun(rig.db, { id: 'run-active', taskId: 'task-active', status: '运行中' });
    seedTask(rig.db, { id: 'task-queued', title: 'queued', status: '待开始' });
    seedRun(rig.db, { id: 'run-queued', taskId: 'task-queued', status: '等待中' });

    const active = await rig.api('/api/v1/tasks/task-active/state', {
      method: 'PATCH',
      json: { action: 'cancel', note: '停止执行', expectedVersion: 1 },
    });
    assert.equal(active.status, 200, JSON.stringify(active.body));
    assert.equal(active.body.data.status, '已阻塞');
    assert.equal(active.body.data.version, 2);

    const queued = await rig.api('/api/v1/tasks/task-queued/state', {
      method: 'PATCH',
      json: { action: 'cancel', expectedVersion: 1 },
    });
    assert.equal(queued.status, 200, JSON.stringify(queued.body));
    assert.equal(queued.body.data.status, '已阻塞');
    assert.equal(queued.body.data.version, 2);

    assert.deepEqual(terminated, ['run-active']);
    assert.deepEqual(cancelled, ['run-queued']);
    const runs = rig.db
      .prepare("SELECT id, status, outcome FROM runs WHERE id IN ('run-active', 'run-queued') ORDER BY id")
      .all<{ id: string; status: string; outcome: string }>()
      .map((row) => ({ id: row.id, status: row.status, outcome: row.outcome }));
    assert.deepEqual(runs, [
      { id: 'run-active', status: '已终止', outcome: 'cancelled' },
      { id: 'run-queued', status: '已终止', outcome: 'cancelled' },
    ]);
  } finally {
    await rig.close();
  }
});

test('BE-506b cancel 未注入：有活跃/排队运行时 42230 fail-closed，不偷改任务状态', async () => {
  const rig = await createRig();
  try {
    seedTask(rig.db, { id: 'task-cancel-active-unwired', title: 'active', status: '进行中' });
    seedRun(rig.db, { id: 'run-cancel-active', taskId: 'task-cancel-active-unwired', status: '运行中' });
    seedTask(rig.db, { id: 'task-cancel-queued-unwired', title: 'queued', status: '待开始' });
    seedRun(rig.db, { id: 'run-cancel-queued', taskId: 'task-cancel-queued-unwired', status: '等待中' });

    const active = await rig.api('/api/v1/tasks/task-cancel-active-unwired/state', {
      method: 'PATCH',
      json: { action: 'cancel', expectedVersion: 1 },
    });
    assert.equal(active.status, 422);
    assert.equal(active.body.code, ApiStatusCode.CAPABILITY_GATE_FAILED);
    assert.equal(active.body.hook, 'terminateActiveRun');

    const queued = await rig.api('/api/v1/tasks/task-cancel-queued-unwired/state', {
      method: 'PATCH',
      json: { action: 'cancel', expectedVersion: 1 },
    });
    assert.equal(queued.status, 422);
    assert.equal(queued.body.code, ApiStatusCode.CAPABILITY_GATE_FAILED);
    assert.equal(queued.body.hook, 'cancelQueuedRun');

    const tasks = rig.db
      .prepare(
        "SELECT id, status, version FROM tasks WHERE id IN ('task-cancel-active-unwired', 'task-cancel-queued-unwired') ORDER BY id"
      )
      .all<{ id: string; status: string; version: number }>()
      .map((row) => ({ id: row.id, status: row.status, version: Number(row.version) }));
    assert.deepEqual(tasks, [
      { id: 'task-cancel-active-unwired', status: '进行中', version: 1 },
      { id: 'task-cancel-queued-unwired', status: '待开始', version: 1 },
    ]);
    const runs = rig.db
      .prepare("SELECT id, status FROM runs WHERE id IN ('run-cancel-active', 'run-cancel-queued') ORDER BY id")
      .all<{ id: string; status: string }>()
      .map((row) => ({ id: row.id, status: row.status }));
    assert.deepEqual(runs, [
      { id: 'run-cancel-active', status: '运行中' },
      { id: 'run-cancel-queued', status: '等待中' },
    ]);
  } finally {
    await rig.close();
  }
});
