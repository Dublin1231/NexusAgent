import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { SqliteDriverPreference } from '../config';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { EventHub, type StreamEvent } from '../events/eventHub';
import { createOutbox } from '../events/outbox';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { DomainError } from '../errors';
import { createAdapterRegistry, type AdapterRegistry } from '../agents/registry';
import { createDomainService, type DomainService } from '../services/domainService';
import { createNotificationService, type NotificationService } from '../services/notificationService';
import { createInboxRouter, type InboxRouter } from '../routes/inboxRoutes';
import { attachErrorHandler } from '../app';

const DRIVER = (process.env.NEXUS_SQLITE_DRIVER as SqliteDriverPreference | undefined) ?? 'auto';
const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const SHA = 'abc1234';
const SHA256 = 'a'.repeat(64);

const CAPABILITIES_OK = {
  'codex-cli': {
    capabilities: {
      processTreeKill: { status: 'verified' },
      resume: { status: 'verified' },
      supportsNativeResume: true,
    },
  },
  'claude-code': {
    capabilities: {
      processTreeKill: { status: 'verified' },
      resume: { status: 'verified' },
      supportsNativeResume: true,
    },
  },
};

const CAPABILITIES_CODEX_UNVERIFIED = {
  'codex-cli': {
    capabilities: {
      processTreeKill: { status: 'unverified' },
      resume: { status: 'verified' },
      supportsNativeResume: true,
    },
  },
  'claude-code': CAPABILITIES_OK['claude-code'],
};

interface Harness {
  db: SqlDatabase;
  hub: EventHub;
  domain: DomainService;
  notifications: NotificationService;
  router: InboxRouter;
  app: express.Express;
}

function createHarness(registry: AdapterRegistry, db = openDatabase(':memory:', DRIVER)): Harness {
  runMigrations(db);
  const hub = new EventHub(db);
  const outbox = createOutbox(db, hub);
  const domain = createDomainService(db);
  const notifications = createNotificationService(db);
  const router = createInboxRouter({
    db,
    registry,
    domain,
    notifications,
    hub,
    outbox,
    now: () => NOW,
    debounceMs: 40,
  });
  const app = express();
  app.use(express.json());
  app.use(router);
  attachErrorHandler(app);
  return { db, hub, domain, notifications, router, app };
}

async function startApi(app: express.Express): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function api(baseUrl: string, path: string, init: RequestInit & { json?: unknown } = {}) {
  const headers: Record<string, string> = { ...((init.headers as Record<string, string>) || {}) };
  let body = init.body;
  if (init.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(init.json);
  }
  const res = await fetch(baseUrl + path, { ...init, headers, body });
  return { status: res.status, body: (await res.json()) as any };
}

async function withHarness(
  registry: AdapterRegistry,
  fn: (harness: Harness, baseUrl: string) => Promise<void>
): Promise<void> {
  const harness = createHarness(registry);
  const server = await startApi(harness.app);
  try {
    await fn(harness, server.baseUrl);
  } finally {
    harness.router.stop();
    await server.close();
    harness.db.close();
  }
}

function iso(minutesBeforeNow: number): string {
  return new Date(NOW - minutesBeforeNow * 60_000).toISOString();
}

function seedProjectAndGoal(db: SqlDatabase): void {
  db.prepare(
    `INSERT INTO projects (
       id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at
     ) VALUES ('proj-be507', 'BE-507 项目', 'C:\\temp\\be507-project', 1, 'main', ?, 'main', ?, ?, ?)`
  ).run(SHA, SHA, iso(0), iso(0));
  db.prepare(
    `INSERT INTO goals (
       id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id,
       thread_status, goal_kind, created_at, updated_at
     ) VALUES ('goal-be507', 'proj-be507', 'BE-507 目标', '测试收件箱', 'single', 'codex-cli', 'gpt-5',
       'single', 'codex-cli', 'idle', 'single', ?, ?)`
  ).run(iso(0), iso(0));
}

function insertTask(
  db: SqlDatabase,
  input: {
    id: string;
    title: string;
    status: string;
    ownerId?: string;
    blockKind?: string | null;
    blockDetail?: string | null;
    updatedAt?: string;
    description?: string;
  }
): void {
  db.prepare(
    `INSERT INTO tasks (
       id, goal_id, project_id, number, title, description, status, owner_id, owner_name, branch, progress,
       dependencies_json, next_step, notes, block_kind, block_detail, version, created_at, updated_at
     ) VALUES (?, 'goal-be507', 'proj-be507', ?, ?, ?, ?, ?, ?, 'nexus/be507', 0, '[]', '', '', ?, ?, 1, ?, ?)`
  ).run(
    input.id,
    `${input.id}.`,
    input.title,
    input.description ?? '任务描述',
    input.status,
    input.ownerId ?? '',
    input.ownerId ?? '',
    input.blockKind ?? null,
    input.blockDetail ?? null,
    iso(180),
    input.updatedAt ?? iso(30)
  );
}

function insertApproval(
  db: SqlDatabase,
  input: {
    id: string;
    title: string;
    type: string;
    actionKind: string | null;
    createdAt: string;
    taskId?: string | null;
  }
): void {
  db.prepare(
    `INSERT INTO approvals (
       id, goal_id, task_id, title, type, requester_actor_type, requester_id, requester_name, project_name,
       status, action_summary, impacts_json, evidence_summary_json, reason, validity_note, commit_hash,
       revision, version, action_kind, created_at, updated_at
     ) VALUES (?, 'goal-be507', ?, ?, ?, 'AGENT', 'agent-1', '测试执行者', 'BE-507 项目',
       '待审批', '执行高危动作', '[]', '[]', '需要审批', '有效', ?, 1, 1, ?, ?, ?)`
  ).run(
    input.id,
    input.taskId ?? null,
    input.title,
    input.type,
    SHA,
    input.actionKind,
    input.createdAt,
    input.createdAt
  );
}

function insertWorktree(
  db: SqlDatabase,
  input: { id: string; taskId: string; path: string; status?: string }
): void {
  db.prepare(
    `INSERT INTO worktrees (
       id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, status, created_at, updated_at
     ) VALUES (?, ?, 'goal-be507', 'proj-be507', ?, ?, 'main', ?, ?, ?, ?)`
  ).run(
    input.id,
    input.taskId,
    input.path,
    `nexus/${input.id}`,
    SHA,
    input.status ?? 'ready',
    iso(180),
    iso(30)
  );
}

function insertRun(
  db: SqlDatabase,
  input: {
    id: string;
    taskId: string;
    adapterId: string;
    status: string;
    outcome: string | null;
    updatedAt?: string;
    startedAt?: string | null;
    endedAt?: string | null;
    sessionRef?: string | null;
    cwd?: string | null;
    worktreeId?: string | null;
    willExecuteCommand?: number | null;
  }
): void {
  db.prepare(
    `INSERT INTO runs (
       id, task_id, goal_id, adapter_id, status, outcome, commit_ref, priority, queued_at, started_at, ended_at,
       version, created_at, updated_at, session_ref, worktree_id, will_execute_command, cwd
     ) VALUES (?, ?, 'goal-be507', ?, ?, ?, ?, 0, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.id,
    input.taskId,
    input.adapterId,
    input.status,
    input.outcome,
    SHA,
    iso(180),
    input.startedAt ?? iso(120),
    input.endedAt ?? null,
    iso(180),
    input.updatedAt ?? iso(30),
    input.sessionRef ?? null,
    input.worktreeId ?? null,
    input.willExecuteCommand ?? null,
    input.cwd ?? null
  );
}

function insertEvidence(db: SqlDatabase, id: string, updatedAt: string): void {
  db.prepare(
    `INSERT INTO evidence (
       id, task_id, goal_id, name, type, status, branch, commit_ref, sha256, content,
       submitter_actor_type, submitter_id, submitter_name, created_at, updated_at
     ) VALUES (?, 'task-blocked', 'goal-be507', '运行报告', '运行报告', '待归档', 'nexus/be507', ?, ?, '内容',
       'AGENT', 'agent-1', '测试执行者', ?, ?)`
  ).run(id, SHA, SHA256, updatedAt, updatedAt);
}

test('inbox：四类聚合、等待时长与固定排序（高风险审批 > 审批 > 干预 > 续接 > 阻塞 > 存证）', async () => {
  await withHarness(createAdapterRegistry({ rawCapabilities: CAPABILITIES_OK }), async (h, baseUrl) => {
    seedProjectAndGoal(h.db);
    insertApproval(h.db, {
      id: 'app-high',
      title: '凭据审批',
      type: '高危脚本',
      actionKind: 'credential',
      createdAt: iso(60),
    });
    insertApproval(h.db, {
      id: 'app-low',
      title: '外部通知审批',
      type: '外部通知',
      actionKind: null,
      createdAt: iso(120),
    });

    insertTask(h.db, { id: 'task-run', title: '等待人工干预的任务', status: '进行中', updatedAt: iso(30) });
    insertRun(h.db, {
      id: 'run-int',
      taskId: 'task-run',
      adapterId: 'codex-cli',
      status: '待人工干预',
      outcome: null,
      updatedAt: iso(30),
    });

    insertTask(h.db, { id: 'task-resume', title: '中断后可续接的任务', status: '进行中', updatedAt: iso(20) });
    insertWorktree(h.db, { id: 'wt-resume', taskId: 'task-resume', path: 'C:\\temp\\be507-resume' });
    insertRun(h.db, {
      id: 'run-resume',
      taskId: 'task-resume',
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      endedAt: iso(10),
      sessionRef: 'sess-be507',
      cwd: 'C:\\temp\\be507-resume',
      worktreeId: 'wt-resume',
      willExecuteCommand: 1,
    });

    insertTask(h.db, {
      id: 'task-blocked',
      title: '依赖未完成',
      status: '已阻塞',
      blockKind: 'dependency',
      blockDetail: '等待依赖任务完成',
      updatedAt: iso(90),
    });
    insertEvidence(h.db, 'ev-pending', iso(5));

    const res = await api(baseUrl, '/api/v1/inbox');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.code, 0);
    const data = res.body.data;
    assert.equal(data.count, 6);
    assert.deepEqual(data.counts, {
      approvals: 2,
      runs: 1,
      blockedTasks: 1,
      evidence: 1,
      resumableRuns: 1,
    });
    assert.deepEqual(
      data.items.map((item: any) => item.key),
      ['approval:app-high', 'approval:app-low', 'run:run-int', 'run_resume:run-resume', 'task:task-blocked', 'evidence:ev-pending']
    );
    assert.equal(data.items[0].riskLevel, 'high');
    assert.equal(data.items[0].canQuickDecide, false);
    assert.equal(data.items[1].riskLevel, 'normal');
    assert.equal(data.items[1].canQuickDecide, true);
    assert.equal(data.items[2].waitingMinutes, 30);
    assert.equal(data.items[2].waitText, '已等待 30 分钟');
    assert.equal(data.items[3].resumeCwd, 'C:\\temp\\be507-resume');
    assert.equal(data.items[3].canResume, true);
    assert.equal(data.items[4].canUnblock, true);
    assert.equal(data.items[5].targetModule, 'files');
  });
});

test('notifications：落库、查询、分类批量已读同时支持 POST 与 PATCH', async () => {
  await withHarness(createAdapterRegistry({ rawCapabilities: CAPABILITIES_OK }), async (h, baseUrl) => {
    seedProjectAndGoal(h.db);
    const approval = h.notifications.create({
      category: '审批通知',
      title: '待审批 A',
      description: '审批 A 描述',
      targetModule: 'inbox',
      targetSubId: 'app-a',
      goalId: 'goal-be507',
    });
    h.notifications.create({
      category: '告警异常',
      title: '告警 B',
      description: '告警 B 描述',
      targetModule: 'tasks',
      targetSubId: 'task-b',
    });

    const all = await api(baseUrl, '/api/v1/notifications');
    assert.equal(all.status, 200);
    assert.equal(all.body.data.total, 2);
    assert.equal(all.body.data.unreadCount, 2);
    const approvalItem = all.body.data.items.find((item: any) => item.id === approval.id);
    assert.ok(approvalItem, '审批通知应出现在通知列表');
    assert.equal(approvalItem.unread, true);
    assert.equal(approvalItem.category, '审批通知');

    const filtered = await api(baseUrl, '/api/v1/notifications?unread=true&category=' + encodeURIComponent('审批通知'));
    assert.equal(filtered.body.data.total, 1);
    assert.equal(filtered.body.data.items[0].id, approval.id);

    const badLimit = await api(baseUrl, '/api/v1/notifications?limit=0');
    assert.equal(badLimit.status, 422);
    assert.equal(badLimit.body.code, 40002);

    const posted = await api(baseUrl, '/api/v1/notifications/read-all', {
      method: 'POST',
      json: { category: '审批通知' },
    });
    assert.equal(posted.status, 200);
    assert.equal(posted.body.data.updated, 1);
    assert.equal(posted.body.data.unreadCount, 1);

    const patched = await api(baseUrl, '/api/v1/notifications/read-all', { method: 'PATCH' });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.data.updated, 1);
    assert.equal(patched.body.data.unreadCount, 0);

    const rows = h.db.prepare('SELECT read_at FROM notifications ORDER BY id').all<{ read_at: string | null }>();
    assert.equal(rows.every((row) => row.read_at !== null), true);
  });
});

test('S-02：dependency 一键解除；credential/network/delete/other/空值生成审批单并拒绝一键解除', async () => {
  await withHarness(createAdapterRegistry({ rawCapabilities: CAPABILITIES_OK }), async (h, baseUrl) => {
    seedProjectAndGoal(h.db);
    insertTask(h.db, {
      id: 'task-dep',
      title: '依赖已完成',
      status: '已阻塞',
      ownerId: 'claude',
      blockKind: 'dependency',
    });

    const unblocked = await api(baseUrl, '/api/v1/tasks/task-dep/unblock', {
      method: 'POST',
      json: { note: '依赖任务已完成' },
    });
    assert.equal(unblocked.status, 200, JSON.stringify(unblocked.body));
    assert.equal(unblocked.body.data.unblocked, true);
    assert.equal(unblocked.body.data.task.status, '进行中');
    const depRow = h.db
      .prepare('SELECT status, block_kind, block_detail FROM tasks WHERE id = ?')
      .get<{ status: string; block_kind: string | null; block_detail: string | null }>('task-dep');
    assert.equal(depRow?.status, '进行中');
    assert.equal(depRow?.block_kind, null);
    assert.equal(depRow?.block_detail, null);
    assert.equal(
      h.db
        .prepare("SELECT COUNT(*) AS n FROM task_state_events WHERE aggregate_id = 'task-dep' AND event_type = 'task.unblocked'")
        .get<{ n: number }>()!.n,
      1
    );

    const cases = [
      { id: 'task-cred', kind: 'credential', actionKind: 'credential' },
      { id: 'task-net', kind: 'network', actionKind: 'network_write' },
      { id: 'task-del', kind: 'delete', actionKind: 'delete' },
      { id: 'task-other', kind: 'other', actionKind: 'command' },
      { id: 'task-null', kind: null, actionKind: 'command' },
    ];
    for (const item of cases) {
      insertTask(h.db, {
        id: item.id,
        title: `高风险阻塞 ${item.kind ?? '未分类'}`,
        status: '已阻塞',
        blockKind: item.kind,
      });
      const rejected = await api(baseUrl, `/api/v1/tasks/${item.id}/unblock`, { method: 'POST' });
      assert.equal(rejected.status, 409, JSON.stringify(rejected.body));
      assert.equal(rejected.body.code, 40900);
      assert.equal(rejected.body.requiresApproval, true);
      assert.equal(rejected.body.actionKind, item.actionKind);
      const approval = h.db
        .prepare('SELECT status, action_kind FROM approvals WHERE id = ?')
        .get<{ status: string; action_kind: string }>(rejected.body.approvalId);
      assert.equal(approval?.status, '待审批');
      assert.equal(approval?.action_kind, item.actionKind);
      const task = h.db.prepare('SELECT status FROM tasks WHERE id = ?').get<{ status: string }>(item.id);
      assert.equal(task?.status, '已阻塞');
    }

    const notificationCount = h.db
      .prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = '审批通知'")
      .get<{ n: number }>()!.n;
    assert.equal(notificationCount, cases.length);

    const first = await api(baseUrl, '/api/v1/tasks/task-cred/unblock', { method: 'POST' });
    const second = await api(baseUrl, '/api/v1/tasks/task-cred/unblock', { method: 'POST' });
    assert.equal(second.body.approvalId, first.body.approvalId);
    assert.equal(
      h.db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE task_id = 'task-cred'").get<{ n: number }>()!.n,
      1
    );
  });
});

test('42230：VR-212 未验证夹具下 Codex 命令类任务拒绝解除/续接，Claude 不受影响', async () => {
  const registry = createAdapterRegistry({ rawCapabilities: CAPABILITIES_CODEX_UNVERIFIED });
  await withHarness(registry, async (h, baseUrl) => {
    seedProjectAndGoal(h.db);
    insertTask(h.db, {
      id: 'task-codex',
      title: '运行 npm test 修复构建',
      status: '已阻塞',
      ownerId: 'codex',
      blockKind: 'dependency',
    });
    insertTask(h.db, {
      id: 'task-claude',
      title: '运行 npm test 修复构建',
      status: '已阻塞',
      ownerId: 'claude',
      blockKind: 'dependency',
    });

    const codex = await api(baseUrl, '/api/v1/tasks/task-codex/unblock', { method: 'POST' });
    assert.equal(codex.status, 422, JSON.stringify(codex.body));
    assert.equal(codex.body.code, 42230);
    assert.match(codex.body.message, /42230/);
    assert.equal(
      h.db.prepare('SELECT status FROM tasks WHERE id = ?').get<{ status: string }>('task-codex')?.status,
      '已阻塞'
    );

    const claude = await api(baseUrl, '/api/v1/tasks/task-claude/unblock', { method: 'POST' });
    assert.equal(claude.status, 200, JSON.stringify(claude.body));
    assert.equal(claude.body.data.task.status, '进行中');

    insertTask(h.db, { id: 'task-run-codex', title: 'Codex 中断任务', status: '进行中' });
    insertWorktree(h.db, { id: 'wt-codex', taskId: 'task-run-codex', path: 'C:\\temp\\be507-codex' });
    insertRun(h.db, {
      id: 'run-codex',
      taskId: 'task-run-codex',
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      endedAt: iso(10),
      sessionRef: 'sess-codex',
      cwd: 'C:\\temp\\be507-codex',
      worktreeId: 'wt-codex',
      willExecuteCommand: 1,
    });

    insertTask(h.db, { id: 'task-run-claude', title: 'Claude 中断任务', status: '进行中' });
    insertWorktree(h.db, { id: 'wt-claude', taskId: 'task-run-claude', path: 'C:\\temp\\be507-claude' });
    insertRun(h.db, {
      id: 'run-claude',
      taskId: 'task-run-claude',
      adapterId: 'claude-code',
      status: '已终止',
      outcome: 'interrupted',
      endedAt: iso(8),
      sessionRef: 'sess-claude',
      cwd: 'C:\\temp\\be507-claude',
      worktreeId: 'wt-claude',
      willExecuteCommand: 1,
    });

    const inbox = await api(baseUrl, '/api/v1/inbox');
    const resumeItems = inbox.body.data.items.filter((item: any) => item.kind === 'run_resume');
    assert.equal(resumeItems.length, 2);
    const codexItem = resumeItems.find((item: any) => item.runId === 'run-codex');
    const claudeItem = resumeItems.find((item: any) => item.runId === 'run-claude');
    assert.equal(codexItem.gateCode, 42230);
    assert.equal(codexItem.canResume, false);
    assert.equal(claudeItem.gateCode, null);
    assert.equal(claudeItem.canResume, true);

    assert.throws(
      () => h.router.service.assertRunResumeAllowed('run-codex'),
      (err: unknown) => err instanceof DomainError && err.code === ApiStatusCode.CAPABILITY_GATE_FAILED
    );
    const allowed = h.router.service.assertRunResumeAllowed('run-claude');
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.cwd, 'C:\\temp\\be507-claude');
  });
});

test('VR-212 已验证夹具：Codex 命令类阻塞任务可以正常解除', async () => {
  await withHarness(createAdapterRegistry({ rawCapabilities: CAPABILITIES_OK }), async (h, baseUrl) => {
    seedProjectAndGoal(h.db);
    insertTask(h.db, {
      id: 'task-codex-verified',
      title: '运行 npm test 修复构建',
      status: '已阻塞',
      ownerId: 'codex',
      blockKind: 'dependency',
    });

    const res = await api(baseUrl, '/api/v1/tasks/task-codex-verified/unblock', { method: 'POST' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.task.status, '进行中');
  });
});

test('S-13：缺 session_ref、worktree 已删、非独占、resume 未验证都不列入待我决策', async () => {
  await withHarness(createAdapterRegistry({ rawCapabilities: CAPABILITIES_OK }), async (h, baseUrl) => {
    seedProjectAndGoal(h.db);

    insertTask(h.db, { id: 'task-no-session', title: '缺 session', status: '进行中' });
    insertWorktree(h.db, { id: 'wt-no-session', taskId: 'task-no-session', path: 'C:\\temp\\no-session' });
    insertRun(h.db, {
      id: 'run-no-session',
      taskId: 'task-no-session',
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      sessionRef: null,
      cwd: 'C:\\temp\\no-session',
      worktreeId: 'wt-no-session',
      willExecuteCommand: 1,
    });

    insertTask(h.db, { id: 'task-removed', title: 'worktree 已删', status: '进行中' });
    insertWorktree(h.db, {
      id: 'wt-removed',
      taskId: 'task-removed',
      path: 'C:\\temp\\removed',
      status: 'removed',
    });
    insertRun(h.db, {
      id: 'run-removed',
      taskId: 'task-removed',
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      sessionRef: 'sess-removed',
      cwd: 'C:\\temp\\removed',
      worktreeId: 'wt-removed',
      willExecuteCommand: 1,
    });

    insertTask(h.db, { id: 'task-shared', title: '共享 worktree', status: '进行中' });
    insertWorktree(h.db, { id: 'wt-shared', taskId: 'task-shared', path: 'C:\\temp\\shared' });
    insertRun(h.db, {
      id: 'run-shared-a',
      taskId: 'task-shared',
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      sessionRef: 'sess-a',
      cwd: 'C:\\temp\\shared',
      worktreeId: 'wt-shared',
      willExecuteCommand: 1,
    });
    insertRun(h.db, {
      id: 'run-shared-b',
      taskId: 'task-shared',
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      sessionRef: 'sess-b',
      cwd: 'C:\\temp\\shared',
      worktreeId: 'wt-shared',
      willExecuteCommand: 1,
    });

    insertTask(h.db, { id: 'task-no-resume', title: 'resume 未验证', status: '进行中' });
    insertWorktree(h.db, { id: 'wt-no-resume', taskId: 'task-no-resume', path: 'C:\\temp\\no-resume' });
    insertRun(h.db, {
      id: 'run-no-resume',
      taskId: 'task-no-resume',
      adapterId: 'fake',
      status: '已终止',
      outcome: 'interrupted',
      sessionRef: 'sess-fake',
      cwd: 'C:\\temp\\no-resume',
      worktreeId: 'wt-no-resume',
      willExecuteCommand: 1,
    });

    const res = await api(baseUrl, '/api/v1/inbox');
    assert.equal(res.body.data.counts.resumableRuns, 0);
    assert.equal(res.body.data.items.some((item: any) => item.kind === 'run_resume'), false);
  });
});

test('inbox.updated：300ms 窗口内多次状态事件合并为一条，并可在事件流中收到', async () => {
  await withHarness(createAdapterRegistry({ rawCapabilities: CAPABILITIES_OK }), async (h) => {
    seedProjectAndGoal(h.db);
    const seen: StreamEvent[] = [];
    const unsubscribe = h.hub.subscribe((event) => seen.push(event));

    const publish = (aggregateType: string, aggregateId: string, eventType: string, sequence: number) =>
      h.hub.publish({
        revision: 0,
        aggregateType,
        aggregateId,
        goalId: 'goal-be507',
        eventType,
        sequence,
        actorType: 'SYSTEM',
        createdAt: new Date(NOW).toISOString(),
      });

    publish('task', 'task-be507', 'task.status_changed', 1);
    publish('task', 'task-be507', 'task.status_changed', 2);
    publish('task', 'task-be507', 'task.status_changed', 3);
    await new Promise((resolve) => setTimeout(resolve, 120));

    let rows = h.db
      .prepare("SELECT id, event_type, published FROM sse_log WHERE event_type = 'inbox.updated'")
      .all<{ id: number; event_type: string; published: number }>();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].published, 1);
    assert.equal(seen.filter((event) => event.eventType === 'inbox.updated').length, 1);

    publish('run', 'run-be507', 'run.awaiting_approval', 4);
    publish('worktree', 'wt-be507', 'worktree.removed', 5);
    await new Promise((resolve) => setTimeout(resolve, 120));
    rows = h.db
      .prepare("SELECT id, event_type, published FROM sse_log WHERE event_type = 'inbox.updated'")
      .all<{ id: number; event_type: string; published: number }>();
    assert.equal(rows.length, 2);
    assert.equal(seen.filter((event) => event.eventType === 'inbox.updated').length, 2);
    unsubscribe();
  });
});
