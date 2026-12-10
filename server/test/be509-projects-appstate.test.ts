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
import { createProjectRouter } from '../routes/projectRoutes';
import { createAppStateRouter } from '../routes/appStateRoutes';
import { createSqliteProjectService } from '../services/projectService';
import { removeTempDirWithRetry } from './helpers';

const DRIVER = isDriverAvailable('better-sqlite3') ? 'better-sqlite3' : 'node:sqlite';

function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-be509-'));
  return Promise.resolve(fn(dir)).finally(() => removeTempDirWithRetry(dir, 'be509-projects-appstate'));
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
  rawGit(dir, ['config', 'user.email', 'be509-tester@nexus.local']);
  rawGit(dir, ['config', 'user.name', 'Nexus BE509 Tester']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'be509\n', 'utf8');
  rawGit(dir, ['add', '.']);
  rawGit(dir, ['commit', '-m', 'init']);
  return rawGit(dir, ['rev-parse', 'HEAD']).trim();
}

async function mount(router: express.Router): Promise<{
  server: Server;
  baseUrl: string;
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
    baseUrl,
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

test('项目：last_opened_at 排序、refresh 同步 Git 状态、archive 软归档且幂等', async () => {
  await withTempDir(async (tmp) => {
    const repoA = path.join(tmp, 'repo-a');
    const repoB = path.join(tmp, 'repo-b');
    initRepo(repoA);
    initRepo(repoB);

    const db: SqlDatabase = openDatabase(':memory:', DRIVER);
    runMigrations(db);
    const projects = createSqliteProjectService(db);
    const router = createProjectRouter(projects, (_req, _res, next) => next());
    const { server, api } = await mount(router);

    try {
      const openedA = await projects.open(repoA);
      const openedB = await projects.open(repoB);
      db.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?').run('2026-12-10T11:00:00.000Z', openedA.id);
      db.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?').run('2026-12-10T10:00:00.000Z', openedB.id);

      const ordered = await api('/api/v1/projects');
      assert.equal(ordered.status, 200);
      assert.deepEqual(ordered.body.data.map((item: any) => item.id), [openedA.id, openedB.id]);
      assert.equal(ordered.body.data[0].lastOpenedAt, '2026-12-10T11:00:00.000Z');

      fs.writeFileSync(path.join(repoA, 'untracked.txt'), 'dirty\n', 'utf8');
      const refreshed = await api(`/api/v1/projects/${openedA.id}/refresh`, { method: 'POST' });
      assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
      assert.equal(refreshed.body.data.branch, 'main');
      assert.equal(refreshed.body.data.isGit, true);
      assert.equal(refreshed.body.data.dirty, true);
      assert.match(refreshed.body.data.commit, /^[0-9a-f]{40}$/);

      const archived = await api(`/api/v1/projects/${openedB.id}/archive`, { method: 'POST' });
      assert.equal(archived.status, 200, JSON.stringify(archived.body));
      assert.equal(archived.body.data.id, openedB.id);
      assert.equal(projects.list().some((item) => item.id === openedB.id), false);

      const archivedAgain = await api(`/api/v1/projects/${openedB.id}/archive`, { method: 'POST' });
      assert.equal(archivedAgain.status, 200);
      assert.equal(archivedAgain.body.data.archivedAt, archived.body.data.archivedAt);

      const archivedRefresh = await api(`/api/v1/projects/${openedB.id}/refresh`, { method: 'POST' });
      assert.equal(archivedRefresh.status, 404);
      assert.equal(archivedRefresh.body.code, ApiStatusCode.NOT_FOUND);
    } finally {
      await closeServer(server);
      db.close();
    }
  });
});

test('app-state：缺省 GET、PUT/GET 往返与非法值校验', async () => {
  const db: SqlDatabase = openDatabase(':memory:', DRIVER);
  runMigrations(db);
  const { server, api } = await mount(createAppStateRouter({ db }));

  try {
    const missing = await api('/api/v1/app-state/onboarding');
    assert.equal(missing.status, 200);
    assert.deepEqual(missing.body.data, { key: 'onboarding', value: null, updatedAt: null });

    const value = { step: 2, completed: false, labels: ['项目', '预算'] };
    const put = await api('/api/v1/app-state/onboarding', { method: 'PUT', json: { value } });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal(put.body.data.key, 'onboarding');
    assert.deepEqual(put.body.data.value, value);
    assert.equal(typeof put.body.data.updatedAt, 'string');

    const readBack = await api('/api/v1/app-state/onboarding');
    assert.deepEqual(readBack.body.data.value, value);

    const invalid = await api('/api/v1/app-state/onboarding', { method: 'PUT', json: {} });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.body.code, ApiStatusCode.VALIDATION_FAILED);

    const badKey = await api('/api/v1/app-state/bad%20key');
    assert.equal(badKey.status, 422);
    assert.equal(badKey.body.code, ApiStatusCode.VALIDATION_FAILED);
  } finally {
    await closeServer(server);
    db.close();
  }
});
