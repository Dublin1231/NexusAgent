import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { createInitialCustomModelVendors, INITIAL_EXECUTORS } from '../../src/data/agentCatalog';
import { INITIAL_NOTIFICATIONS, INITIAL_PROJECTS, INITIAL_RUNS } from '../../src/data/initialData';
import { seedDemoDatabase } from '../db/demoSeed';
import { isDriverAvailable, openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { createDemoStore } from '../services/demoStore';
import { createNotificationService } from '../services/notificationService';
import { createDemoProjectService } from '../services/projectService';
import { makeTempDir, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const REAL_ENV = {
  NEXUS_DATA_MODE: 'real',
  NEXUS_FS_MODE: 'real',
  NEXUS_ADAPTER: 'fake',
} as const;

const DRIVER = isDriverAvailable('better-sqlite3') ? 'better-sqlite3' : 'node:sqlite';

const BOOTSTRAP_KEYS = [
  'dataMode',
  'projects',
  'conversations',
  'tasks',
  'evidenceFiles',
  'runs',
  'workflows',
  'agents',
  'approvals',
  'notifications',
  'worktreeRetentionDays',
  'orphanedDiskWorktrees',
].sort();

const TERMINAL_RUNS = INITIAL_RUNS.filter((run) => run.status === '已完成' || run.status === '已终止');

function seedMemoryDb(): { db: SqlDatabase; projectService: ReturnType<typeof createDemoProjectService> } {
  const db = openDatabase(':memory:', DRIVER);
  runMigrations(db);
  const store = createDemoStore();
  seedDemoDatabase(db, store);
  return { db, projectService: createDemoProjectService(db, store.projects, 'demo') };
}

function initGitRepo(dir: string): void {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RF-2 Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'rf2@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
}

async function openRealGoal(srv: TestServer): Promise<string> {
  const projectDir = makeTempDir('rf2-real-project-');
  try {
    initGitRepo(projectDir);
    const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: projectDir } });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    const created = await srv.api('/api/v1/goals', {
      method: 'POST',
      json: {
        projectId: opened.body.data.id,
        prompt: 'RF-2 消息结构对照',
        divisionMode: 'single',
        providerId: 'codex',
        model: 'gpt-5.3-codex',
      },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    return created.body.data.goal.id;
  } finally {
    await removeTempDirWithRetry(projectDir, 'rf2-real-project');
  }
}

test('RF-2 demo/real bootstrap 顶层字段一致，种子表全部可读', async () => {
  const demo = await startTestServer({});
  let real: TestServer | undefined;
  try {
    real = await startTestServer(REAL_ENV);
    const demoBoot = await demo.api('/api/v1/bootstrap');
    const realBoot = await real.api('/api/v1/bootstrap');
    assert.equal(demoBoot.status, 200, JSON.stringify(demoBoot.body));
    assert.equal(realBoot.status, 200, JSON.stringify(realBoot.body));
    assert.deepEqual(Object.keys(demoBoot.body.data).sort(), BOOTSTRAP_KEYS);
    assert.deepEqual(Object.keys(realBoot.body.data).sort(), Object.keys(demoBoot.body.data).sort());
    assert.equal(demoBoot.body.data.dataMode, 'demo');
    assert.equal(realBoot.body.data.dataMode, 'real');
    assert.deepEqual(demoBoot.body.data.workflows, []);
    assert.deepEqual(demoBoot.body.data.agents, []);
    assert.equal(demoBoot.body.data.projects.length, INITIAL_PROJECTS.length);
    assert.equal(demoBoot.body.data.notifications.length, INITIAL_NOTIFICATIONS.length);

    const notifications = await demo.api('/api/v1/notifications');
    assert.equal(notifications.status, 200, JSON.stringify(notifications.body));
    assert.equal(notifications.body.data.items.length, INITIAL_NOTIFICATIONS.length);
    assert.equal(notifications.body.data.unreadCount, INITIAL_NOTIFICATIONS.filter((n) => n.unread).length);

    const executors = await demo.api('/api/v1/executors');
    assert.equal(executors.status, 200, JSON.stringify(executors.body));
    assert.equal(executors.body.data.items.length, INITIAL_EXECUTORS.length);
    assert.deepEqual(
      executors.body.data.items.map((e: { id: string }) => e.id).sort(),
      INITIAL_EXECUTORS.map((e) => e.id).sort()
    );

    const runs = await demo.api('/api/v1/runs?status=历史');
    assert.equal(runs.status, 200, JSON.stringify(runs.body));
    assert.equal(runs.body.data.total, TERMINAL_RUNS.length);
    assert.deepEqual(runs.body.data.items.map((r: { id: string }) => r.id).sort(), TERMINAL_RUNS.map((r) => r.id).sort());

    const providers = await demo.api('/api/v1/model-providers');
    assert.equal(providers.status, 200, JSON.stringify(providers.body));
    const custom = providers.body.data.items.find((p: { id: string }) => p.id === 'custom-api');
    assert.ok(custom, 'custom-api provider 必须存在');
    assert.equal(custom.gatewayVendors.length, createInitialCustomModelVendors().length);
    const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
    const normalized = (vendor: object) => JSON.parse(JSON.stringify(vendor));
    assert.deepEqual(
      custom.gatewayVendors.map(normalized).sort(byId),
      createInitialCustomModelVendors().map(normalized).sort(byId)
    );
  } finally {
    if (real) await real.close();
    await demo.close();
  }
});

test('RF-2 demo 会话消息走真实路由落库，响应结构与 real 一致', async () => {
  const demo = await startTestServer({});
  let real: TestServer | undefined;
  try {
    const before = await demo.api('/api/v1/conversations/conv-1/messages?pageSize=100');
    assert.equal(before.status, 200, JSON.stringify(before.body));
    const beforeCount = before.body.data.messages.length;

    const sent = await demo.api('/api/v1/conversations/conv-1/messages', {
      method: 'POST',
      json: { content: 'RF-2 demo 落库验证' },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.data.delivery, 'next_turn');
    assert.equal(sent.body.data.runId, null);
    assert.equal(sent.body.data.notice, null);

    const after = await demo.api('/api/v1/conversations/conv-1/messages?pageSize=100');
    assert.equal(after.body.data.messages.length, beforeCount + 1);
    assert.equal(after.body.data.messages.at(-1).content, 'RF-2 demo 落库验证');

    real = await startTestServer(REAL_ENV);
    const goalId = await openRealGoal(real);
    const realSent = await real.api(`/api/v1/conversations/${goalId}/messages`, {
      method: 'POST',
      json: { content: 'RF-2 real 结构对照' },
    });
    assert.equal(realSent.status, 200, JSON.stringify(realSent.body));
    assert.deepEqual(Object.keys(sent.body.data).sort(), Object.keys(realSent.body.data).sort());
  } finally {
    if (real) await real.close();
    await demo.close();
  }
});

test('RF-2 demo read-all 写入 read_at，响应与分类校验规则和 real 一致', async () => {
  const demo = await startTestServer({});
  let real: TestServer | undefined;
  try {
    const byCategory = await demo.api('/api/v1/notifications/read-all', {
      method: 'PATCH',
      json: { category: '审批通知' },
    });
    assert.equal(byCategory.status, 200, JSON.stringify(byCategory.body));
    assert.equal(byCategory.body.data.updated, 1);
    assert.equal(byCategory.body.data.unreadCount, 1);

    const patched = await demo.api('/api/v1/notifications/read-all', { method: 'PATCH' });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.data.updated, 1);
    assert.equal(patched.body.data.unreadCount, 0);

    const listed = await demo.api('/api/v1/notifications');
    assert.equal(listed.body.data.items.every((n: { unread: boolean }) => n.unread === false), true);

    const invalid = await demo.api('/api/v1/notifications/read-all', {
      method: 'PATCH',
      json: { category: '不存在' },
    });
    assert.equal(invalid.status, 422, JSON.stringify(invalid.body));
    assert.equal(invalid.body.code, ApiStatusCode.VALIDATION_FAILED);

    real = await startTestServer(REAL_ENV);
    const realInvalid = await real.api('/api/v1/notifications/read-all', {
      method: 'PATCH',
      json: { category: '不存在' },
    });
    assert.equal(realInvalid.status, invalid.status);
    assert.equal(realInvalid.body.code, invalid.body.code);
    assert.deepEqual(Object.keys(invalid.body).sort(), Object.keys(realInvalid.body).sort());
  } finally {
    if (real) await real.close();
    await demo.close();
  }
});

test('RF-2 demo 未命中 /api/v1 返回与 real 相同的 404 包络', async () => {
  const demo = await startTestServer({});
  let real: TestServer | undefined;
  try {
    const path = '/api/v1/rf2-not-implemented';
    const demoMissing = await demo.api(path);
    const realMissing = await (real = await startTestServer(REAL_ENV)).api(path);
    assert.equal(demoMissing.status, 404);
    assert.equal(realMissing.status, demoMissing.status);
    assert.equal(typeof demoMissing.body, 'object');
    assert.equal(demoMissing.body.code, ApiStatusCode.NOT_FOUND);
    assert.equal(realMissing.body.code, demoMissing.body.code);
    assert.match(String(demoMissing.body.message), /^demo 模式尚未实现该接口/);
    assert.match(String(realMissing.body.message), /^real 模式尚未实现该接口/);
  } finally {
    if (real) await real.close();
    await demo.close();
  }
});

test('RF-2 demo 项目 archive/refresh 同步 DB，bootstrap 与 GET /projects 一致', async () => {
  const demo = await startTestServer({});
  try {
    const beforeBoot = await demo.api('/api/v1/bootstrap');
    const beforeList = await demo.api('/api/v1/projects');
    assert.equal(beforeBoot.body.data.projects.some((p: { id: string }) => p.id === 'proj-cs'), true);
    assert.equal(beforeList.body.data.some((p: { id: string }) => p.id === 'proj-cs'), true);

    const archived = await demo.api('/api/v1/projects/proj-cs/archive', { method: 'POST' });
    assert.equal(archived.status, 200, JSON.stringify(archived.body));
    assert.equal(archived.body.data.id, 'proj-cs');
    assert.equal(typeof archived.body.data.archivedAt, 'string');

    const afterBoot = await demo.api('/api/v1/bootstrap');
    const afterList = await demo.api('/api/v1/projects');
    assert.equal(afterBoot.body.data.projects.some((p: { id: string }) => p.id === 'proj-cs'), false);
    assert.equal(afterList.body.data.some((p: { id: string }) => p.id === 'proj-cs'), false);
    assert.equal(afterBoot.body.data.projects.length, beforeBoot.body.data.projects.length - 1);
    assert.equal(afterList.body.data.length, beforeList.body.data.length - 1);
  } finally {
    await demo.close();
  }
});

test('RF-2 demo 种子：非终态运行不写入，通知 read_at 与项目 archive/refresh 的 DB 同步可验证', async () => {
  const { db, projectService } = seedMemoryDb();
  try {
    const runs = db.prepare('SELECT id, status FROM runs ORDER BY id').all<{ id: string; status: string }>();
    assert.deepEqual(runs, TERMINAL_RUNS.map((run) => ({ id: run.id, status: run.status })).sort((a, b) => a.id.localeCompare(b.id)));
    const nonTerminalIds = INITIAL_RUNS.filter((run) => !TERMINAL_RUNS.includes(run)).map((run) => run.id);
    for (const id of nonTerminalIds) {
      assert.equal(db.prepare('SELECT 1 FROM runs WHERE id = ?').get(id), undefined, `${id} 不应写入种子`);
    }

    const notifications = createNotificationService(db);
    assert.equal(notifications.unreadCount(), INITIAL_NOTIFICATIONS.filter((n) => n.unread).length);
    notifications.markAllRead('审批通知');
    const rows = db
      .prepare('SELECT id, read_at FROM notifications WHERE kind = ?')
      .all<{ id: string; read_at: string | null }>('审批通知');
    assert.equal(rows.every((row) => row.read_at !== null), true);

    const before = db.prepare('SELECT version, archived_at FROM projects WHERE id = ?').get<{ version: number; archived_at: string | null }>('proj-cs')!;
    const refreshed = await projectService.refresh('proj-cs');
    const afterRefresh = db.prepare('SELECT version, updated_at FROM projects WHERE id = ?').get<{ version: number; updated_at: string }>('proj-cs')!;
    assert.equal(afterRefresh.version, before.version + 1);
    assert.equal(refreshed.updatedAt, afterRefresh.updated_at);

    const archived = projectService.archive('proj-cs');
    const afterArchive = db
      .prepare('SELECT archived_at, version FROM projects WHERE id = ?')
      .get<{ archived_at: string | null; version: number }>('proj-cs')!;
    assert.equal(afterArchive.archived_at, archived.archivedAt);
    assert.equal(afterArchive.version, afterRefresh.version + 1);
    assert.equal(db.prepare('SELECT 1 FROM projects WHERE id = ? AND archived_at IS NULL').get('proj-cs'), undefined);
  } finally {
    db.close();
  }
});
