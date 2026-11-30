import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import { startTestServer, makeTempDir, removeTempDirWithRetry, type TestServer } from './helpers';
import { openDatabase } from '../db/driver';
import type { SqlDatabase } from '../db/driver';
import type { SqliteDriverPreference } from '../config';
import { runMigrations } from '../db/migrate';
import { createDomainService } from '../services/domainService';
import { LOCAL_USER, type Actor } from '../services/actor';
import { DomainError } from '../errors';
import { nextApprovalStatus } from '../services/stateMachines';

const REAL = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };
const SHA = 'a1b2c3d';

type TaskStatusName = '待开始' | '进行中' | '待审批' | '已阻塞' | '已完成';

const TASK_PATH: Record<TaskStatusName, TaskStatusName[]> = {
  待开始: [],
  进行中: ['进行中'],
  待审批: ['进行中', '待审批'],
  已阻塞: ['已阻塞'],
  已完成: ['进行中', '已完成'],
};

const LEGAL_TASK_EDGES: [TaskStatusName, TaskStatusName][] = [
  ['待开始', '进行中'],
  ['待开始', '已阻塞'],
  ['进行中', '待审批'],
  ['进行中', '已阻塞'],
  ['进行中', '已完成'],
  ['待审批', '已完成'],
  ['待审批', '进行中'],
  ['已阻塞', '进行中'],
  ['已完成', '进行中'],
];

async function withReal(fn: (srv: TestServer) => Promise<void>) {
  const dir = makeTempDir('nexus-proj-');
  const srv = await startTestServer(REAL);
  try {
    const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    await fn(srv);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(dir, 'stateMachinesApi.test');
  }
}

async function createTaskAt(srv: TestServer, status: TaskStatusName) {
  const t = (await srv.api('/api/v1/tasks', { method: 'POST', json: { title: `状态机任务 ${status}` } })).body.data;
  let version = t.version as number;
  for (const next of TASK_PATH[status]) {
    const r = await srv.api(`/api/v1/tasks/${t.id}/status`, {
      method: 'PATCH',
      json: { status: next, expectedVersion: version },
    });
    assert.equal(r.status, 200, `准备 ${status}: ${JSON.stringify(r.body)}`);
    version = r.body.data.version;
  }
  const detail = (await srv.api(`/api/v1/tasks/${t.id}`)).body.data;
  assert.equal(detail.status, status);
  return { id: t.id as string, version };
}

test('tasks：全部合法转换（9 条边）均成功且版本递增', async () => {
  await withReal(async (srv) => {
    for (const [from, to] of LEGAL_TASK_EDGES) {
      const t = await createTaskAt(srv, from);
      const r = await srv.api(`/api/v1/tasks/${t.id}/status`, {
        method: 'PATCH',
        json: { status: to, expectedVersion: t.version },
      });
      assert.equal(r.status, 200, `${from} → ${to}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.data.status, to);
      assert.equal(r.body.data.version, t.version + 1);
    }
  });
});

test('tasks：所有非法转换返回 409 + 40003', async () => {
  const statuses: TaskStatusName[] = ['待开始', '进行中', '待审批', '已阻塞', '已完成'];
  const legal = new Set(LEGAL_TASK_EDGES.map(([from, to]) => `${from}→${to}`));
  const illegal = statuses.flatMap((from) =>
    statuses
      .filter((to) => to !== from && !legal.has(`${from}→${to}`))
      .map((to) => [from, to] as [TaskStatusName, TaskStatusName])
  );
  assert.equal(illegal.length, 11);

  await withReal(async (srv) => {
    for (const [from, to] of illegal) {
      const t = await createTaskAt(srv, from);
      const r = await srv.api(`/api/v1/tasks/${t.id}/status`, {
        method: 'PATCH',
        json: { status: to, expectedVersion: t.version },
      });
      assert.equal(r.status, 409, `${from} → ${to}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.code, 40003, `${from} → ${to}`);
    }
  });
});

test('approvals：待审批 → 已拒绝；已拒绝终态再决策 / 再提交返回 40003', async () => {
  await withReal(async (srv) => {
    const a = (
      await srv.api('/api/v1/approvals', {
        method: 'POST',
        json: { title: '拒绝终态审批', type: '敏感发布', actionSummary: '合并到 main', commitHash: SHA },
      })
    ).body.data;
    const rejected = await srv.api(`/api/v1/approvals/${a.id}/decision`, {
      method: 'POST',
      json: { decision: '已拒绝', expectedVersion: 1 },
    });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
    assert.equal(rejected.body.data.status, '已拒绝');
    assert.equal(rejected.body.data.decidedBy, 'local-user');

    const again = await srv.api(`/api/v1/approvals/${a.id}/decision`, {
      method: 'POST',
      json: { decision: '已批准', expectedVersion: 2 },
    });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 40003);

    const resubmit = await srv.api(`/api/v1/approvals/${a.id}/resubmit`, {
      method: 'POST',
      json: { expectedVersion: 2 },
    });
    assert.equal(resubmit.status, 409);
    assert.equal(resubmit.body.code, 40003);

    const detail = (await srv.api(`/api/v1/approvals/${a.id}`)).body.data;
    assert.equal(detail.revision, 1);
    assert.deepEqual(detail.history.map((h: any) => h.revision), [1]);
  });
});

function assertForbidden(fn: () => unknown, label: string) {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof DomainError, label);
    assert.equal(err.code, 40300, label);
    return true;
  });
}

test('审批 actor：AGENT / SYSTEM 不能创建、决策或重新提交', () => {
  const pref = (process.env.NEXUS_SQLITE_DRIVER || 'auto') as SqliteDriverPreference;
  const db = openDatabase(':memory:', pref);
  try {
    runMigrations(db);
    const svc = createDomainService(db);
    const input = {
      title: 'actor 权限测试',
      type: '敏感发布' as const,
      actionSummary: '合并到 main',
      commitHash: SHA,
    };
    const actors: Actor[] = [
      { type: 'AGENT', id: 'agent-x', name: 'Agent X' },
      { type: 'SYSTEM', id: 'system-x', name: 'System X' },
    ];

    for (const actor of actors) {
      assertForbidden(() => svc.createApproval(input, actor), `${actor.type} 不能创建审批`);
    }

    const pending = svc.createApproval(input, LOCAL_USER);
    for (const actor of actors) {
      assertForbidden(
        () => svc.decideApproval(pending.id, { decision: '已批准', expectedVersion: 1 }, actor),
        `${actor.type} 不能决策审批`
      );
    }

    const rejected = svc.createApproval({ ...input, title: 'actor 重新提交测试' }, LOCAL_USER);
    svc.decideApproval(rejected.id, { decision: '驳回', comment: '补测试', expectedVersion: 1 }, LOCAL_USER);
    for (const actor of actors) {
      assertForbidden(
        () => svc.resubmitApproval(rejected.id, { expectedVersion: 2 }, actor),
        `${actor.type} 不能重新提交审批`
      );
    }
  } finally {
    db.close();
  }
});

function assertCode(fn: () => unknown, code: number, label: string) {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof DomainError, label);
    assert.equal(err.code, code, label);
    return true;
  });
}

function withMemoryDomain(fn: (db: SqlDatabase) => void) {
  const pref = (process.env.NEXUS_SQLITE_DRIVER || 'auto') as SqliteDriverPreference;
  const db = openDatabase(':memory:', pref);
  try {
    runMigrations(db);
    fn(db);
  } finally {
    db.close();
  }
}

function seedRunBoundApproval(db: SqlDatabase, status: '待审批' | '已驳回' = '待审批', version = 1) {
  const now = '2026-11-30T00:00:00.000Z';
  db.prepare(
    `INSERT INTO tasks (id, number, title, status, branch, created_at, updated_at)
     VALUES ('t-run', '1.', '运行任务', '进行中', 'nexus/t-run', ?, ?)`
  ).run(now, now);
  db.prepare(
    `INSERT INTO runs (id, task_id, adapter_id, status, commit_ref, queued_at, started_at, created_at, updated_at)
     VALUES ('r-run', 't-run', 'codex-cli', '运行中', ?, ?, ?, ?, ?)`
  ).run(SHA, now, now, now, now);
  db.prepare(
    `INSERT INTO approvals (id, task_id, run_id, title, type, requester_actor_type, requester_id, requester_name,
       status, action_summary, commit_hash, version, created_at, updated_at)
     VALUES ('ap-run', 't-run', 'r-run', '运行权限请求', '高危脚本', 'AGENT', 'agent-run', 'Agent Run', ?, '执行 rm -rf', ?, ?, ?, ?)`
  ).run(status, SHA, version, now, now);
  return createDomainService(db);
}

test('审批运行类单：驳回被拒、状态与版本不变、DTO 暴露 runId', () => {
  withMemoryDomain((db) => {
    const svc = seedRunBoundApproval(db);
    const before = svc.getApproval('ap-run');
    assert.equal(before.status, '待审批');
    assert.equal(before.runId, 'r-run');

    assertCode(
      () => svc.decideApproval('ap-run', { decision: '驳回', comment: '退回', expectedVersion: 1 }, LOCAL_USER),
      40003,
      '运行类审批单不能驳回'
    );

    const after = svc.getApproval('ap-run');
    assert.equal(after.status, '待审批');
    assert.equal(after.version, 1);
    assert.equal(after.decisionComment, null);
  });
});

test('审批用户单：驳回 → 重新提交完整往返，runId 为 null', () => {
  withMemoryDomain((db) => {
    const svc = createDomainService(db);
    const created = svc.createApproval(
      { title: '用户审批往返', type: '敏感发布', actionSummary: '合并到 main', commitHash: SHA },
      LOCAL_USER
    );
    assert.equal(created.runId, null);

    const rejected = svc.decideApproval(created.id, { decision: '驳回', comment: '补测试', expectedVersion: 1 }, LOCAL_USER);
    assert.equal(rejected.status, '已驳回');
    assert.equal(rejected.version, 2);
    assert.equal(rejected.revision, 1);

    const resubmitted = svc.resubmitApproval(created.id, { expectedVersion: 2 }, LOCAL_USER);
    assert.equal(resubmitted.status, '待审批');
    assert.equal(resubmitted.version, 3);
    assert.equal(resubmitted.revision, 2);
    assert.equal(resubmitted.decisionComment, null);
    assert.equal(resubmitted.decidedBy, null);
  });
});

test('审批历史脏数据：运行类单已是已驳回时重新提交被拒且状态不变', () => {
  withMemoryDomain((db) => {
    const svc = seedRunBoundApproval(db, '已驳回', 2);
    assert.equal(svc.getApproval('ap-run').runId, 'r-run');

    assertCode(
      () => svc.resubmitApproval('ap-run', { expectedVersion: 2 }, LOCAL_USER),
      40003,
      '运行类审批单不能重新提交'
    );

    const after = svc.getApproval('ap-run');
    assert.equal(after.status, '已驳回');
    assert.equal(after.version, 2);
  });
});

test('状态机：runBound 时待审批不能驳回，非 runBound 保持原行为', () => {
  assert.equal(nextApprovalStatus('待审批', '驳回', { runBound: true }), undefined);
  assert.equal(nextApprovalStatus('待审批', '驳回', { runBound: false }), '已驳回');
});
