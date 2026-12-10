import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { openDatabase, isDriverAvailable, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import type { Dispatcher } from '../orchestrator/dispatcher';
import { createDomainRouter } from '../routes/domainRoutes';
import { createDomainService } from '../services/domainService';

const DRIVER = isDriverAvailable('better-sqlite3') ? 'better-sqlite3' : 'node:sqlite';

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

function seedTask(db: SqlDatabase): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO tasks (id, number, title, status, branch, created_at, updated_at)
     VALUES ('task-be509-exec', '1.', 'Executor delete', '进行中', 'nexus/exec', ?, ?)`
  ).run(now, now);
}

test('执行者删除：运行中拒绝、软删除 archive、重复删除幂等、40400', async () => {
  const db: SqlDatabase = openDatabase(':memory:', DRIVER);
  runMigrations(db);
  const domain = createDomainService(db);
  const { server, api } = await mount(createDomainRouter(db, domain, {} as Dispatcher));
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO executors (id, name, provider_id, model, role_tag, permission, created_at, updated_at)
     VALUES ('exec-be509', 'BE509 Executor', 'codex', 'gpt-5', '', '只读', ?, ?)`
  ).run(now, now);
  seedTask(db);
  db.prepare(
    `INSERT INTO runs (id, task_id, executor_id, adapter_id, status, commit_ref, queued_at, created_at, updated_at)
     VALUES ('run-be509', 'task-be509-exec', 'exec-be509', 'codex-cli', '运行中', 'HEAD', ?, ?, ?)`
  ).run(now, now, now);

  try {
    const active = await api('/api/v1/executors/exec-be509', { method: 'DELETE' });
    assert.equal(active.status, 409);
    assert.equal(active.body.code, ApiStatusCode.CONFLICT);
    assert.equal(active.body.reason, 'executor-in-use');
    assert.equal(
      db.prepare('SELECT archived_at FROM executors WHERE id = ?').get<{ archived_at: string | null }>('exec-be509')!
        .archived_at,
      null
    );

    db.prepare("UPDATE runs SET status = '已完成', outcome = 'succeeded', ended_at = ?, updated_at = ? WHERE id = 'run-be509'").run(
      now,
      now
    );
    const deleted = await api('/api/v1/executors/exec-be509', { method: 'DELETE' });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(deleted.body.code, ApiStatusCode.OK);
    assert.equal(deleted.body.data.deleted, true);
    assert.equal(typeof deleted.body.data.archivedAt, 'string');

    const row = db
      .prepare('SELECT archived_at, version FROM executors WHERE id = ?')
      .get<{ archived_at: string; version: number }>('exec-be509')!;
    assert.equal(row.archived_at, deleted.body.data.archivedAt);
    assert.equal(Number(row.version), 2);

    const again = await api('/api/v1/executors/exec-be509', { method: 'DELETE' });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.archivedAt, deleted.body.data.archivedAt);

    const missing = await api('/api/v1/executors/not-found', { method: 'DELETE' });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, ApiStatusCode.NOT_FOUND);
  } finally {
    await closeServer(server);
    db.close();
  }
});
