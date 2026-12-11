import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { SqliteDriverPreference } from '../config';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { attachErrorHandler } from '../app';
import { createEvidenceExtraRouter } from '../routes/evidenceExtraRoutes';
import { createM3Router } from '../routes/m3Routes';
import { LOCAL_USER } from '../services/actor';
import { createEvidenceService, sha256Hex, type EvidenceService } from '../services/evidenceService';
import type { PageQuery } from '../validation';

const DRIVER: SqliteDriverPreference =
  process.env.NEXUS_SQLITE_DRIVER === 'node:sqlite' ? 'node:sqlite' : 'auto';
const NOW = '2026-12-11T00:00:00.000Z';
const GOAL_ID = 'goal-be503b';
const EMPTY_GOAL_ID = 'goal-be503b-empty';
const DONE_TASK_ID = 'task-be503b-done';
const DOING_TASK_ID = 'task-be503b-doing';
const NOEVENT_TASK_ID = 'task-be503b-noevent';
const RUN_ID = 'run-be503b-1';

interface Rig {
  db: SqlDatabase;
  evidence: EvidenceService;
  api: (pathname: string, init?: RequestInit & { json?: unknown }) => Promise<{ status: number; body: any }>;
  close: () => Promise<void>;
}

function seedBase(db: SqlDatabase): void {
  db.prepare(
    `INSERT INTO projects
       (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES ('proj-be503b', 'BE-503b', 'C:/repo-be503b', 1, 'main', 'base000', 'main', 'base000', ?, ?)`
  ).run(NOW, NOW);
  for (const [id, title] of [
    [GOAL_ID, 'BE-503b 存证补充'],
    [EMPTY_GOAL_ID, 'BE-503b 无事件目标'],
  ]) {
    db.prepare(
      `INSERT INTO goals
         (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id,
          thread_status, goal_kind, created_at, updated_at)
       VALUES (?, 'proj-be503b', ?, 'evidence', 'single', 'codex', 'fake-model', 'single', 'codex',
         'idle', 'single', ?, ?)`
    ).run(id, title, NOW, NOW);
  }
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
     VALUES (?, ?, 'proj-be503b', '503b.1', '已完成的任务', '已完成', 'nexus/be503b', ?, ?)`
  ).run(DONE_TASK_ID, GOAL_ID, NOW, NOW);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
     VALUES (?, ?, 'proj-be503b', '503b.2', '进行中的任务', '进行中', 'nexus/be503b', ?, ?)`
  ).run(DOING_TASK_ID, GOAL_ID, NOW, NOW);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
     VALUES (?, ?, 'proj-be503b', '503b.3', '无流程事件但已完成', '已完成', 'nexus/be503b', ?, ?)`
  ).run(NOEVENT_TASK_ID, EMPTY_GOAL_ID, NOW, NOW);
  db.prepare(
    `INSERT INTO runs
       (id, task_id, goal_id, adapter_id, status, outcome, commit_ref, priority, exit_code, model,
        total_tokens, duration_ms, queued_at, started_at, ended_at, version, created_at, updated_at)
     VALUES (?, ?, ?, 'fake', '已完成', 'succeeded', 'abc1234', 0, 0, 'fake-model',
       12, 1000, ?, ?, ?, 1, ?, ?)`
  ).run(RUN_ID, DONE_TASK_ID, GOAL_ID, NOW, NOW, NOW, NOW, NOW);
}

function createM3ForTest(db: SqlDatabase, evidence: EvidenceService) {
  return createM3Router({
    db,
    evidence,
    catalog: {} as never,
    budget: {} as never,
    settings: {} as never,
    usage: {} as never,
    runs: {} as never,
    dispatcher: { queuePositionOf: () => -1 } as never,
    dataMode: 'real',
  });
}

async function createRig(order: 'extra-first' | 'm3-first' = 'extra-first'): Promise<Rig> {
  const db = openDatabase(':memory:', DRIVER);
  runMigrations(db);
  seedBase(db);
  const evidence = createEvidenceService(db);
  const app = express();
  app.use(express.json());
  const extra = createEvidenceExtraRouter({ db, evidence });
  const m3 = createM3ForTest(db, evidence);
  if (order === 'extra-first') {
    app.use(extra);
    app.use(m3);
  } else {
    app.use(m3);
    app.use(extra);
  }
  attachErrorHandler(app);
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    db,
    evidence,
    async api(pathname, init = {}) {
      const headers: Record<string, string> = { ...((init.headers as Record<string, string>) || {}) };
      let body = init.body;
      if (init.json !== undefined) {
        headers['content-type'] = 'application/json';
        body = JSON.stringify(init.json);
      }
      const res = await fetch(baseUrl + pathname, { ...init, headers, body });
      const text = await res.text();
      let parsed: any = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* 非 JSON 响应保留原文，便于断言 */
      }
      return { status: res.status, body: parsed };
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

function pageQuery(overrides: Partial<PageQuery> = {}): PageQuery {
  return { page: 1, pageSize: 20, order: 'DESC', sortColumn: 'e.updated_at', ...overrides };
}

async function saveEvidence(
  rig: Rig,
  input: { name: string; type?: string; content: string; runId?: string; headers?: Record<string, string> }
): Promise<any> {
  const res = await rig.api(`/api/v1/runs/${input.runId ?? RUN_ID}/save-evidence`, {
    method: 'POST',
    json: { name: input.name, type: input.type ?? '测试日志', content: input.content },
    headers: input.headers,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.code, 0, JSON.stringify(res.body));
  return res.body.data;
}

function insertRawEvidence(
  db: SqlDatabase,
  input: { id: string; content: string | null; sha256: string; name?: string; type?: string }
): void {
  db.prepare(
    `INSERT INTO evidence
       (id, task_id, goal_id, run_id, name, type, status, branch, commit_ref, sha256, size_bytes, content,
        submitter_actor_type, submitter_id, submitter_name, chain_json, version, created_at, updated_at)
     VALUES (?, ?, ?, NULL, ?, ?, '存证中', 'nexus/be503b', 'abc1234', ?, ?, ?, 'USER', 'local-user', '本机用户',
       '[]', 1, ?, ?)`
  ).run(
    input.id,
    DONE_TASK_ID,
    GOAL_ID,
    input.name ?? input.id,
    input.type ?? '测试日志',
    input.sha256,
    input.content === null ? null : Buffer.byteLength(input.content, 'utf8'),
    input.content,
    NOW,
    NOW
  );
}

function insertApproval(db: SqlDatabase, id: string, status: string): void {
  db.prepare(
    `INSERT INTO approvals
       (id, goal_id, task_id, run_id, title, type, requester_actor_type, requester_id, requester_name,
        project_name, status, action_summary, impacts_json, evidence_summary_json, reason, validity_note,
        commit_hash, action_kind, command_text, revision, decision_comment, decided_by, decided_at, version,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, '合并审批', '敏感发布', 'USER', 'local-user', '本机用户', 'BE-503b',
       ?, 'git merge --no-ff nexus/be503b', '[]', '[]', '', '', 'abc1234', 'merge',
       'git merge --no-ff nexus/be503b', 1, '同意合并', 'local-user', ?, 1, ?, ?)`
  ).run(id, GOAL_ID, DONE_TASK_ID, RUN_ID, status, NOW, NOW, NOW);
}

function insertMerge(db: SqlDatabase, id: string, approvalId: string | null, status: string): void {
  db.prepare(
    `INSERT INTO merges
       (id, task_id, approval_id, target_branch, source_branch, strategy, status, merge_commit,
        expected_target_head, expected_source_head, pre_merge_ref, created_at, finished_at)
     VALUES (?, ?, ?, 'main', 'nexus/be503b', 'merge', ?, 'mergecommit', 'base000', 'source0',
       'refs/nexus/pre-merge/task-be503b', ?, ?)`
  ).run(id, DONE_TASK_ID, approvalId, status, NOW, NOW);
}

test('[BE-503b] POST /runs/:id/save-evidence：哈希由服务端计算，重复请求重放，内容冲突返回 40901', async () => {
  const rig = await createRig();
  try {
    const content = '第一段输出\n第二段输出';
    const ev = await saveEvidence(rig, { name: '运行输出片段', content });
    assert.equal(ev.taskId, DONE_TASK_ID);
    assert.equal(ev.runId, RUN_ID);
    assert.equal(ev.type, '测试日志');
    assert.equal(ev.hash, sha256Hex(content));
    assert.equal(ev.previewContent, content);
    assert.equal(ev.archivedAt, null);

    const replay = await rig.api(`/api/v1/runs/${RUN_ID}/save-evidence`, {
      method: 'POST',
      json: { name: '运行输出片段', type: '测试日志', content },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.data.id, ev.id);
    assert.match(replay.body.message, /replayed/);
    assert.equal(rig.db.prepare('SELECT COUNT(*) AS n FROM evidence').get<{ n: number }>()?.n, 1);

    const conflict = await rig.api(`/api/v1/runs/${RUN_ID}/save-evidence`, {
      method: 'POST',
      json: { name: '运行输出片段', type: '测试日志', content: '内容已变化' },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 40901);

    const first = await saveEvidence(rig, {
      name: '幂等键存证 A',
      content: 'A',
      headers: { 'idempotency-key': 'be503b-idem-0001' },
    });
    const idemConflict = await rig.api(`/api/v1/runs/${RUN_ID}/save-evidence`, {
      method: 'POST',
      headers: { 'idempotency-key': 'be503b-idem-0001' },
      json: { name: '幂等键存证 B', type: '测试日志', content: 'B' },
    });
    assert.equal(idemConflict.status, 409);
    assert.equal(idemConflict.body.code, 40901);
    assert.equal(rig.db.prepare('SELECT COUNT(*) AS n FROM evidence WHERE id = ?').get<{ n: number }>(first.id)?.n, 1);
  } finally {
    await rig.close();
  }
});

test('[BE-503b] POST /runs/:id/save-evidence：运行不存在、ID 非法、类型越界与客户端哈希不符均被拒绝', async () => {
  const rig = await createRig();
  try {
    const missingRun = await rig.api('/api/v1/runs/run-missing/save-evidence', {
      method: 'POST',
      json: { name: '输出', type: '测试日志', content: 'x' },
    });
    assert.equal(missingRun.status, 404);
    assert.equal(missingRun.body.code, 40400);
    assert.match(missingRun.body.message, /运行不存在/);

    const badId = await rig.api(`/api/v1/runs/${encodeURIComponent('bad id')}/save-evidence`, {
      method: 'POST',
      json: { name: '输出', type: '测试日志', content: 'x' },
    });
    assert.equal(badId.status, 422);
    assert.equal(badId.body.code, 40002);

    const noName = await rig.api(`/api/v1/runs/${RUN_ID}/save-evidence`, {
      method: 'POST',
      json: { type: '测试日志', content: 'x' },
    });
    assert.equal(noName.status, 422);
    assert.equal(noName.body.errors[0].field, 'name');

    const badType = await rig.api(`/api/v1/runs/${RUN_ID}/save-evidence`, {
      method: 'POST',
      json: { name: '输出', type: '设计稿', content: 'x' },
    });
    assert.equal(badType.status, 422);
    assert.equal(badType.body.errors[0].field, 'type');

    const badHash = await rig.api(`/api/v1/runs/${RUN_ID}/save-evidence`, {
      method: 'POST',
      json: { name: '输出', type: '测试日志', content: 'x', hash: '0'.repeat(64) },
    });
    assert.equal(badHash.status, 422);
    assert.equal(badHash.body.errors[0].field, 'hash');
    assert.equal(badHash.body.errors[0].rule, 'server_computed');

    const emptyContent = await rig.api(`/api/v1/runs/${RUN_ID}/save-evidence`, {
      method: 'POST',
      json: { name: '输出', type: '测试日志', content: '' },
    });
    assert.equal(emptyContent.status, 422);
    assert.equal(emptyContent.body.errors[0].field, 'content');
  } finally {
    await rig.close();
  }
});

test('[BE-503b] POST /evidence/:id/archive：只写 archived_at 且正文哈希保留，重复归档幂等', async () => {
  const rig = await createRig();
  try {
    const ev = await saveEvidence(rig, { name: '待归档存证', content: '归档前的正文' });
    const before = rig.db
      .prepare('SELECT content, sha256, status, version FROM evidence WHERE id = ?')
      .get<{ content: string; sha256: string; status: string; version: number }>(ev.id)!;

    const archived = await rig.api(`/api/v1/evidence/${ev.id}/archive`, {
      method: 'POST',
      json: { note: '归档说明' },
    });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.code, 0);
    assert.equal(archived.body.data.id, ev.id);
    assert.ok(archived.body.data.archivedAt);
    assert.equal(archived.body.data.status, before.status);
    assert.equal(archived.body.data.version, 2);

    const after = rig.db
      .prepare('SELECT content, sha256, status, archived_at, version FROM evidence WHERE id = ?')
      .get<{ content: string; sha256: string; status: string; archived_at: string; version: number }>(ev.id)!;
    assert.equal(after.content, before.content);
    assert.equal(after.sha256, before.sha256);
    assert.equal(after.status, before.status);
    assert.ok(after.archived_at);
    assert.equal(after.version, 2);
    assert.equal(rig.db.prepare('SELECT COUNT(*) AS n FROM evidence WHERE id = ?').get<{ n: number }>(ev.id)?.n, 1);
    assert.equal(
      rig.db.prepare('SELECT COUNT(*) AS n FROM evidence_state_events WHERE aggregate_id = ?').get<{ n: number }>(ev.id)?.n,
      2
    );

    const replay = await rig.api(`/api/v1/evidence/${ev.id}/archive`, {
      method: 'POST',
      json: { note: '再次归档' },
    });
    assert.equal(replay.status, 200);
    assert.match(replay.body.message, /replayed/);
    assert.equal(replay.body.data.archivedAt, archived.body.data.archivedAt);
    assert.equal(replay.body.data.version, 2);
    assert.equal(
      rig.db.prepare('SELECT COUNT(*) AS n FROM evidence_state_events WHERE aggregate_id = ?').get<{ n: number }>(ev.id)?.n,
      2
    );
    assert.equal(rig.evidence.list({ archived: true }, pageQuery()).total, 1);
    assert.equal(rig.evidence.list({ archived: false }, pageQuery()).total, 0);
    assert.equal((await rig.api(`/api/v1/evidence/${ev.id}/content`)).body.data.content, '归档前的正文');

    assert.throws(
      () => rig.evidence.archive(ev.id, {}, { type: 'AGENT', id: 'agent-1', name: 'Agent' }),
      (err: any) => err.code === 40300
    );
  } finally {
    await rig.close();
  }
});

test('[BE-503b] POST /evidence/:id/archive：不存在 ID、非法参数与物理删除均被拒绝', async () => {
  const rig = await createRig();
  try {
    const missing = await rig.api('/api/v1/evidence/ev-missing/archive', { method: 'POST', json: {} });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 40400);
    assert.match(missing.body.message, /存证不存在/);

    const badId = await rig.api(`/api/v1/evidence/${encodeURIComponent('bad id')}/archive`, {
      method: 'POST',
      json: {},
    });
    assert.equal(badId.status, 422);
    assert.equal(badId.body.code, 40002);

    const ev = await saveEvidence(rig, { name: '受保护存证', content: '不可删除' });
    const longNote = await rig.api(`/api/v1/evidence/${ev.id}/archive`, {
      method: 'POST',
      json: { note: 'x'.repeat(501) },
    });
    assert.equal(longNote.status, 422);
    assert.equal(longNote.body.errors[0].field, 'note');

    const badNote = await rig.api(`/api/v1/evidence/${ev.id}/archive`, {
      method: 'POST',
      json: { note: 123 },
    });
    assert.equal(badNote.status, 422);
    assert.equal(badNote.body.errors[0].field, 'note');

    assert.throws(
      () => rig.db.prepare('DELETE FROM evidence WHERE id = ?').run(ev.id),
      /evidence 永久保留，不能物理删除/
    );
    assert.throws(
      () => rig.db.prepare("UPDATE evidence SET content = 'tampered' WHERE id = ?").run(ev.id),
      /evidence 的内容、哈希与绑定关系不可修改/
    );
    assert.equal(rig.db.prepare('SELECT COUNT(*) AS n FROM evidence WHERE id = ?').get<{ n: number }>(ev.id)?.n, 1);
  } finally {
    await rig.close();
  }
});

test('[BE-503b] POST /evidence/batch-archive：混合已归档状态，重复请求幂等且失败整批回滚', async () => {
  const rig = await createRig();
  try {
    const e1 = await saveEvidence(rig, { name: '批量存证 1', content: '1' });
    const e2 = await saveEvidence(rig, { name: '批量存证 2', content: '2' });
    const e3 = await saveEvidence(rig, { name: '批量存证 3', content: '3' });
    const e4 = await saveEvidence(rig, { name: '批量存证 4', content: '4' });
    assert.equal((await rig.api(`/api/v1/evidence/${e1.id}/archive`, { method: 'POST', json: {} })).status, 200);

    const first = await rig.api('/api/v1/evidence/batch-archive', { method: 'POST', json: { ids: [e1.id, e2.id] } });
    assert.equal(first.status, 200);
    assert.equal(first.body.code, 0);
    assert.deepEqual(first.body.data.items.map((x: any) => x.id), [e1.id, e2.id]);
    assert.deepEqual(first.body.data.archivedIds, [e2.id]);
    assert.deepEqual(first.body.data.replayedIds, [e1.id]);
    for (const id of [e1.id, e2.id]) {
      assert.ok(rig.db.prepare('SELECT archived_at FROM evidence WHERE id = ?').get<{ archived_at: string }>(id)?.archived_at);
      assert.equal(
        rig.db.prepare('SELECT COUNT(*) AS n FROM evidence_state_events WHERE aggregate_id = ?').get<{ n: number }>(id)?.n,
        2
      );
    }

    const replay = await rig.api('/api/v1/evidence/batch-archive', { method: 'POST', json: { ids: [e1.id, e2.id] } });
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body.data.archivedIds, []);
    assert.deepEqual(replay.body.data.replayedIds, [e1.id, e2.id]);
    for (const id of [e1.id, e2.id]) {
      assert.equal(
        rig.db.prepare('SELECT COUNT(*) AS n FROM evidence_state_events WHERE aggregate_id = ?').get<{ n: number }>(id)?.n,
        2
      );
    }

    const duplicate = await rig.api('/api/v1/evidence/batch-archive', {
      method: 'POST',
      json: { ids: [e3.id, e3.id] },
    });
    assert.equal(duplicate.status, 200);
    assert.deepEqual(duplicate.body.data.items.map((x: any) => x.id), [e3.id, e3.id]);
    assert.deepEqual(duplicate.body.data.archivedIds, [e3.id]);
    assert.deepEqual(duplicate.body.data.replayedIds, [e3.id]);

    const rollback = await rig.api('/api/v1/evidence/batch-archive', {
      method: 'POST',
      json: { ids: [e4.id, 'ev-missing'] },
    });
    assert.equal(rollback.status, 404);
    assert.equal(rollback.body.code, 40400);
    assert.equal(
      rig.db.prepare('SELECT archived_at FROM evidence WHERE id = ?').get<{ archived_at: string | null }>(e4.id)?.archived_at,
      null
    );
    assert.equal(
      rig.db.prepare('SELECT COUNT(*) AS n FROM evidence_state_events WHERE aggregate_id = ?').get<{ n: number }>(e4.id)?.n,
      1
    );
  } finally {
    await rig.close();
  }
});

test('[BE-503b] POST /evidence/batch-archive：ids 空数组/超长/非法 ID/备注超长返回 40002', async () => {
  const rig = await createRig();
  try {
    const cases: { body: unknown; field: string }[] = [
      { body: { ids: [] }, field: 'ids' },
      { body: {}, field: 'ids' },
      { body: { ids: Array.from({ length: 101 }, (_, i) => `ev-${i}`) }, field: 'ids' },
      { body: { ids: ['bad id'] }, field: 'ids' },
      { body: { ids: [1, 2] }, field: 'ids' },
      { body: { ids: ['ev-1'], note: 'x'.repeat(501) }, field: 'note' },
    ];
    for (const item of cases) {
      const res = await rig.api('/api/v1/evidence/batch-archive', { method: 'POST', json: item.body });
      assert.equal(res.status, 422, JSON.stringify(item.body));
      assert.equal(res.body.code, 40002);
      assert.ok(
        res.body.errors.some((err: any) => err.field === item.field),
        JSON.stringify(res.body.errors)
      );
    }
  } finally {
    await rig.close();
  }
});

test('[BE-503b] GET /evidence/archived/list：归档后可按状态类型筛选和分页找回', async () => {
  const rig = await createRig();
  try {
    const e1 = await saveEvidence(rig, { name: '归档日志 1', content: '1' });
    const e2 = await saveEvidence(rig, { name: '归档日志 2', content: '2' });
    const e3 = await saveEvidence(rig, { name: '未归档报告', content: '3', type: '运行报告' });
    const archived = await rig.api('/api/v1/evidence/batch-archive', {
      method: 'POST',
      json: { ids: [e1.id, e2.id] },
    });
    assert.equal(archived.status, 200);

    const all = await rig.api('/api/v1/evidence/archived/list');
    assert.equal(all.status, 200);
    assert.equal(all.body.data.total, 2);
    assert.deepEqual(all.body.data.items.map((x: any) => x.id).sort(), [e1.id, e2.id].sort());
    for (const item of all.body.data.items) assert.ok(item.archivedAt);

    const byType = await rig.api('/api/v1/evidence/archived/list?type=%E8%BF%90%E8%A1%8C%E6%8A%A5%E5%91%8A');
    assert.equal(byType.body.data.total, 0);

    const byStatus = await rig.api('/api/v1/evidence/archived/list?status=%E5%AD%98%E8%AF%81%E4%B8%AD');
    assert.equal(byStatus.body.data.total, 2);

    const byTask = await rig.api(`/api/v1/evidence/archived/list?taskId=${DONE_TASK_ID}`);
    assert.equal(byTask.body.data.total, 2);

    const page1 = await rig.api('/api/v1/evidence/archived/list?page=1&pageSize=1&sort=createdAt&order=asc');
    assert.equal(page1.body.data.total, 2);
    assert.equal(page1.body.data.items.length, 1);
    assert.equal(page1.body.data.hasMore, true);
    const page2 = await rig.api('/api/v1/evidence/archived/list?page=2&pageSize=1&sort=createdAt&order=asc');
    assert.equal(page2.body.data.items.length, 1);
    assert.equal(page2.body.data.hasMore, false);
    assert.notEqual(page1.body.data.items[0].id, page2.body.data.items[0].id);

    assert.equal((await rig.api(`/api/v1/evidence/${e3.id}/archive`, { method: 'POST', json: {} })).status, 200);
    const report = await rig.api('/api/v1/evidence/archived/list?type=%E8%BF%90%E8%A1%8C%E6%8A%A5%E5%91%8A');
    assert.equal(report.body.data.total, 1);
    assert.equal(report.body.data.items[0].id, e3.id);

    const badStatus = await rig.api('/api/v1/evidence/archived/list?status=bad');
    assert.equal(badStatus.status, 422);
    assert.equal(badStatus.body.errors[0].field, 'status');
    const badPage = await rig.api('/api/v1/evidence/archived/list?pageSize=0');
    assert.equal(badPage.status, 422);
  } finally {
    await rig.close();
  }
});

test('[BE-503b] GET /evidence/:id/content：返回正文并重新计算哈希，缺失正文返回 404', async () => {
  const rig = await createRig();
  try {
    const ev = await saveEvidence(rig, { name: '可预览存证', content: '预览正文' });
    const content = await rig.api(`/api/v1/evidence/${ev.id}/content`);
    assert.equal(content.status, 200);
    assert.equal(content.body.data.content, '预览正文');
    assert.equal(content.body.data.hashMatches, true);
    assert.equal(content.body.data.evidence.hash, sha256Hex('预览正文'));

    assert.equal((await rig.api(`/api/v1/evidence/${ev.id}/archive`, { method: 'POST', json: {} })).status, 200);
    const archivedContent = await rig.api(`/api/v1/evidence/${ev.id}/content`);
    assert.equal(archivedContent.status, 200);
    assert.equal(archivedContent.body.data.content, '预览正文');
    assert.equal(archivedContent.body.data.hashMatches, true);

    const missing = await rig.api('/api/v1/evidence/ev-missing/content');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 40400);
    const badId = await rig.api(`/api/v1/evidence/${encodeURIComponent('bad id')}/content`);
    assert.equal(badId.status, 422);
    assert.equal(badId.body.code, 40002);

    insertRawEvidence(rig.db, { id: 'ev-no-content', content: null, sha256: 'a'.repeat(64) });
    const noContent = await rig.api('/api/v1/evidence/ev-no-content/content');
    assert.equal(noContent.status, 404);
    assert.match(noContent.body.message, /存证正文不存在/);

    insertRawEvidence(rig.db, { id: 'ev-tampered', content: '被篡改的正文', sha256: '0'.repeat(64) });
    const tampered = await rig.api('/api/v1/evidence/ev-tampered/content');
    assert.equal(tampered.status, 200);
    assert.equal(tampered.body.data.hashMatches, false);
    assert.equal(tampered.body.data.content, '被篡改的正文');
  } finally {
    await rig.close();
  }
});

test('[BE-503b] GET /goals/:id/evidence-chain：可追溯到运行、合并与审批来源', async () => {
  const rig = await createRig();
  try {
    insertApproval(rig.db, 'approval-be503b-1', '已批准');
    insertMerge(rig.db, 'merge-be503b-1', 'approval-be503b-1', 'succeeded');

    const report = await saveEvidence(rig, { name: '运行报告存证', type: '运行报告', content: '{"kind":"run-report"}' });
    const diff = rig.evidence.insertFromRun(
      { taskId: DONE_TASK_ID, runId: RUN_ID, name: '合并 Diff', type: '代码Diff', content: 'diff --git' },
      LOCAL_USER
    );
    const approvalEv = rig.evidence.insertFromRun(
      { taskId: DONE_TASK_ID, runId: RUN_ID, name: '审批记录', type: '审批记录', content: '{"kind":"approval"}' },
      LOCAL_USER
    );
    const manual = rig.evidence.insertFromRun(
      { taskId: DONE_TASK_ID, runId: RUN_ID, name: '手工补登日志', type: '测试日志', content: 'manual' },
      LOCAL_USER
    );
    const ledger = rig.db.prepare(
      `INSERT INTO evidence_auto_registrations
         (source_type, source_id, evidence_kind, evidence_id, task_id, run_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    ledger.run('run_terminal', RUN_ID, '运行报告', report.id, DONE_TASK_ID, RUN_ID, NOW);
    ledger.run('merge_succeeded', 'merge-be503b-1', '代码Diff', diff.dto.id, DONE_TASK_ID, RUN_ID, NOW);
    ledger.run(
      'approval_decided',
      'approval-be503b-1:r1',
      '审批记录',
      approvalEv.dto.id,
      DONE_TASK_ID,
      RUN_ID,
      NOW
    );

    const res = await rig.api(`/api/v1/goals/${GOAL_ID}/evidence-chain`);
    assert.equal(res.status, 200);
    assert.equal(res.body.code, 0);
    assert.equal(res.body.data.goalId, GOAL_ID);
    assert.equal(res.body.data.total, 4);
    const byId = new Map<string, any>(res.body.data.items.map((item: any) => [item.evidence.id, item]));

    const runSource = byId.get(report.id).sources[0];
    assert.equal(runSource.type, 'run_terminal');
    assert.equal(runSource.sourceId, RUN_ID);
    assert.equal(runSource.runId, RUN_ID);
    assert.equal(runSource.status, 'succeeded');
    assert.equal(runSource.details.outcome, 'succeeded');
    assert.equal(runSource.details.commit, 'abc1234');

    const mergeSource = byId.get(diff.dto.id).sources[0];
    assert.equal(mergeSource.type, 'merge_succeeded');
    assert.equal(mergeSource.mergeId, 'merge-be503b-1');
    assert.equal(mergeSource.approvalId, 'approval-be503b-1');
    assert.equal(mergeSource.status, 'succeeded');
    assert.equal(mergeSource.details.mergeCommit, 'mergecommit');
    assert.equal(mergeSource.details.targetBranch, 'main');

    const approvalSource = byId.get(approvalEv.dto.id).sources[0];
    assert.equal(approvalSource.type, 'approval_decided');
    assert.equal(approvalSource.approvalId, 'approval-be503b-1');
    assert.equal(approvalSource.runId, RUN_ID);
    assert.equal(approvalSource.mergeId, 'merge-be503b-1');
    assert.equal(approvalSource.details.revision, 1);
    assert.equal(approvalSource.details.decisionComment, '同意合并');

    assert.deepEqual(byId.get(manual.dto.id).sources, []);
    const kinds = new Set(res.body.data.events.map((event: any) => event.kind));
    for (const kind of ['run', 'merge', 'approval', 'evidence']) assert.ok(kinds.has(kind), String(kind));
    for (let i = 1; i < res.body.data.events.length; i++) {
      assert.ok(res.body.data.events[i - 1].timestamp <= res.body.data.events[i].timestamp);
    }
    for (const event of res.body.data.events) {
      assert.ok(event.evidenceId);
      assert.ok(event.evidenceName);
    }

    const emptyGoal = await rig.api(`/api/v1/goals/${EMPTY_GOAL_ID}/evidence-chain`);
    assert.equal(emptyGoal.status, 200);
    assert.equal(emptyGoal.body.data.total, 0);
    assert.deepEqual(emptyGoal.body.data.items, []);

    const missing = await rig.api('/api/v1/goals/goal-missing/evidence-chain');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 40400);
    assert.match(missing.body.message, /目标不存在/);
    const badId = await rig.api(`/api/v1/goals/${encodeURIComponent('bad id')}/evidence-chain`);
    assert.equal(badId.status, 422);
    assert.equal(badId.body.code, 40002);
  } finally {
    await rig.close();
  }
});

test('[BE-503b] GET /goals/:id/evidence-missing：只按真实运行/合并/审批事件报缺失，不伪造数据', async () => {
  const rig = await createRig();
  try {
    const initial = await rig.api(`/api/v1/goals/${GOAL_ID}/evidence-missing`);
    assert.equal(initial.status, 200);
    assert.equal(initial.body.data.total, 1);
    assert.equal(initial.body.data.checkedTaskCount, 1);
    assert.deepEqual(initial.body.data.items[0], {
      taskId: DONE_TASK_ID,
      taskNumber: '503b.1',
      taskTitle: '已完成的任务',
      taskStatus: '已完成',
      ownerName: '',
      branch: 'nexus/be503b',
      expectedTypes: ['运行报告'],
      presentTypes: [],
      missingTypes: ['运行报告'],
    });

    const noEvents = await rig.api(`/api/v1/goals/${EMPTY_GOAL_ID}/evidence-missing`);
    assert.equal(noEvents.status, 200);
    assert.equal(noEvents.body.data.total, 0);
    assert.equal(noEvents.body.data.checkedTaskCount, 1);
    assert.deepEqual(noEvents.body.data.items, []);

    await saveEvidence(rig, { name: '运行报告补齐', type: '运行报告', content: '{"kind":"run-report"}' });
    const filled = await rig.api(`/api/v1/goals/${GOAL_ID}/evidence-missing`);
    assert.equal(filled.body.data.total, 0);
    assert.equal(filled.body.data.checkedTaskCount, 1);

    insertMerge(rig.db, 'merge-missing-diff', null, 'succeeded');
    const needDiff = await rig.api(`/api/v1/goals/${GOAL_ID}/evidence-missing`);
    assert.equal(needDiff.body.data.total, 1);
    assert.deepEqual(needDiff.body.data.items[0].expectedTypes, ['运行报告', '代码Diff']);
    assert.deepEqual(needDiff.body.data.items[0].presentTypes, ['运行报告']);
    assert.deepEqual(needDiff.body.data.items[0].missingTypes, ['代码Diff']);

    rig.db.prepare(
      `INSERT INTO merges
         (id, task_id, approval_id, target_branch, source_branch, strategy, status, merge_commit, created_at, finished_at)
       VALUES ('merge-doing-conflict', ?, NULL, 'main', 'nexus/be503b', 'merge', 'conflict', NULL, ?, ?)`
    ).run(DOING_TASK_ID, NOW, NOW);
    insertApproval(rig.db, 'approval-pending', '待审批');
    const stillDiff = await rig.api(`/api/v1/goals/${GOAL_ID}/evidence-missing`);
    assert.deepEqual(stillDiff.body.data.items[0].expectedTypes, ['运行报告', '代码Diff']);
    assert.equal(stillDiff.body.data.total, 1);

    rig.db.prepare("UPDATE approvals SET status = '已批准' WHERE id = 'approval-pending'").run();
    const needApproval = await rig.api(`/api/v1/goals/${GOAL_ID}/evidence-missing`);
    assert.deepEqual(needApproval.body.data.items[0].expectedTypes, ['运行报告', '代码Diff', '审批记录']);
    assert.deepEqual(needApproval.body.data.items[0].missingTypes, ['代码Diff', '审批记录']);

    rig.evidence.insertFromRun(
      { taskId: DONE_TASK_ID, runId: RUN_ID, name: '缺失补齐 Diff', type: '代码Diff', content: 'diff' },
      LOCAL_USER
    );
    rig.evidence.insertFromRun(
      { taskId: DONE_TASK_ID, runId: RUN_ID, name: '缺失补齐审批', type: '审批记录', content: 'approval' },
      LOCAL_USER
    );
    const complete = await rig.api(`/api/v1/goals/${GOAL_ID}/evidence-missing`);
    assert.equal(complete.body.data.total, 0);
    assert.equal(complete.body.data.checkedTaskCount, 1);

    const missing = await rig.api('/api/v1/goals/goal-missing/evidence-missing');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 40400);
    const badId = await rig.api(`/api/v1/goals/${encodeURIComponent('bad id')}/evidence-missing`);
    assert.equal(badId.status, 422);
    assert.equal(badId.body.code, 40002);
  } finally {
    await rig.close();
  }
});

test('[BE-503b] 新路由与 m3Routes 的 GET /evidence/:id、PATCH /:fileId/verify 共存不冲突（两种挂载顺序）', async () => {
  for (const order of ['extra-first', 'm3-first'] as const) {
    const rig = await createRig(order);
    try {
      const ev = await saveEvidence(rig, { name: `共存存证-${order}`, content: `共存正文-${order}` });

      const detail = await rig.api(`/api/v1/evidence/${ev.id}`);
      assert.equal(detail.status, 200, order);
      assert.equal(detail.body.data.id, ev.id);
      assert.ok(Array.isArray(detail.body.data.verifications), 'GET /evidence/:id 仍由 m3 处理');

      const verify = await rig.api(`/api/v1/evidence/${ev.id}/verify`, {
        method: 'PATCH',
        json: { status: '待归档', note: '共存核验', confirm: true, expectedVersion: 1 },
      });
      assert.equal(verify.status, 200, JSON.stringify(verify.body));
      assert.equal(verify.body.data.status, '待归档');
      assert.equal(verify.body.data.integrityChecked, true);

      const content = await rig.api(`/api/v1/evidence/${ev.id}/content`);
      assert.equal(content.status, 200);
      assert.equal(content.body.data.content, `共存正文-${order}`);
      assert.equal(content.body.data.hashMatches, true);

      const archive = await rig.api(`/api/v1/evidence/${ev.id}/archive`, { method: 'POST', json: {} });
      assert.equal(archive.status, 200);
      assert.ok(archive.body.data.archivedAt);

      const archived = await rig.api('/api/v1/evidence/archived/list');
      assert.equal(archived.status, 200);
      assert.equal(archived.body.data.total, 1);
    } finally {
      await rig.close();
    }
  }
});
