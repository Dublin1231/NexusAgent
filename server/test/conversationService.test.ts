import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import express from 'express';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { SqliteDriverPreference } from '../config';
import { attachErrorHandler } from '../app';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { DomainError } from '../errors';
import { createConversationRouter } from '../routes/conversationRoutes';
import { createConversationService, type ConversationService } from '../services/conversationService';
import { removeTempDirWithRetry } from './helpers';

const PROJECT_ID = 'proj-conv-test';
const CREATED_AT = '2026-11-01T00:00:00.000Z';

interface Context {
  db: SqlDatabase;
  service: ConversationService;
  api: (pathname: string, init?: RequestInit & { json?: unknown }) => Promise<{ status: number; body: any }>;
}

interface SeedGoal {
  id: string;
  title: string;
  prompt: string;
  pinned?: boolean;
  archivedAt?: string | null;
  updatedAt?: string;
  version?: number;
}

function seedProject(db: SqlDatabase) {
  db.prepare(
    `INSERT INTO projects
       (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, status, version, created_at, updated_at)
     VALUES (?, ?, ?, 1, 'main', '5ab7981', 'work/integration', '5ab7981', '正常运行', 1, ?, ?)`
  ).run(PROJECT_ID, '会话测试项目', 'H:\\tmp\\conv-test', CREATED_AT, CREATED_AT);
}

function seedGoal(db: SqlDatabase, goal: SeedGoal) {
  const updatedAt = goal.updatedAt ?? CREATED_AT;
  db.prepare(
    `INSERT INTO goals
       (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status,
        goal_kind, goal_auto_classified, split_suggestion_dismissed, pinned, version, created_at, updated_at, archived_at)
     VALUES (?, ?, ?, ?, 'auto', 'codex', 'gpt-5.3-codex', 'single', 'codex', 'idle',
        'single', 1, 0, ?, ?, ?, ?, ?)`
  ).run(
    goal.id,
    PROJECT_ID,
    goal.title,
    goal.prompt,
    goal.pinned ? 1 : 0,
    goal.version ?? 1,
    CREATED_AT,
    updatedAt,
    goal.archivedAt ?? null
  );
}

async function withContext(fn: (ctx: Context) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-conv-'));
  const preference: SqliteDriverPreference = process.env.NEXUS_SQLITE_DRIVER === 'node:sqlite' ? 'node:sqlite' : 'auto';
  const db = openDatabase(path.join(dir, 'nexus.db'), preference);
  runMigrations(db);
  seedProject(db);

  const service = createConversationService(db);
  const app = express();
  app.use(express.json());
  app.use(createConversationRouter(service));
  attachErrorHandler(app);
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn({
      db,
      service,
      async api(pathname, init = {}) {
        const headers: Record<string, string> = { ...((init.headers as Record<string, string>) || {}) };
        let requestBody = init.body;
        if (init.json !== undefined) {
          headers['content-type'] = 'application/json';
          requestBody = JSON.stringify(init.json);
        }
        const res = await fetch(baseUrl + pathname, { ...init, headers, body: requestBody });
        const text = await res.text();
        let parsed: any = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          /* 非 JSON 响应保留原文 */
        }
        return { status: res.status, body: parsed };
      },
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    await removeTempDirWithRetry(dir, 'conversationService.test');
  }
}

const ids = (items: { id: string }[]) => items.map((item) => item.id);

test('列表：搜索标题/prompt、置顶排前、置顶内部按 updated_at、归档过滤与分页', async () => {
  await withContext(async ({ db, service, api }) => {
    seedGoal(db, {
      id: 'conv-pinned-old',
      title: '修复登录',
      prompt: '修复登录页的会话过期问题',
      pinned: true,
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    seedGoal(db, {
      id: 'conv-pinned-new',
      title: '修复支付',
      prompt: '修复支付回调签名校验',
      pinned: true,
      updatedAt: '2026-12-03T00:00:00.000Z',
    });
    seedGoal(db, {
      id: 'conv-recent',
      title: '重构搜索',
      prompt: '把全文搜索改成分页游标',
      updatedAt: '2026-12-05T00:00:00.000Z',
    });
    seedGoal(db, {
      id: 'conv-archived',
      title: '归档目标',
      prompt: '已经结束的目标',
      archivedAt: '2026-12-04T00:00:00.000Z',
      updatedAt: '2026-12-04T00:00:00.000Z',
    });

    assert.deepEqual(
      ids(service.listGoals({}, { page: 1, pageSize: 20 }).items),
      ['conv-pinned-new', 'conv-pinned-old', 'conv-recent'],
      '置顶整体在前，置顶内部与普通区都按 updated_at 倒序'
    );
    assert.deepEqual(ids(service.listGoals({ q: '支付' }, { page: 1, pageSize: 20 }).items), ['conv-pinned-new']);
    assert.deepEqual(ids(service.listGoals({ q: '全文' }, { page: 1, pageSize: 20 }).items), ['conv-recent'], 'prompt 命中');
    assert.equal(service.listGoals({ q: '不存在' }, { page: 1, pageSize: 20 }).total, 0);
    assert.deepEqual(ids(service.listGoals({ q: '%' }, { page: 1, pageSize: 20 }).items), [], 'LIKE 通配符按字面量搜索');
    assert.deepEqual(ids(service.listGoals({ pinned: true }, { page: 1, pageSize: 20 }).items), [
      'conv-pinned-new',
      'conv-pinned-old',
    ]);
    assert.deepEqual(ids(service.listGoals({ archived: true }, { page: 1, pageSize: 20 }).items), ['conv-archived']);

    const firstPage = await api('/api/v1/conversations?page=1&pageSize=2');
    assert.equal(firstPage.status, 200, JSON.stringify(firstPage.body));
    assert.deepEqual(ids(firstPage.body.data.items), ['conv-pinned-new', 'conv-pinned-old']);
    assert.equal(firstPage.body.data.hasMore, true);
    const secondPage = await api('/api/v1/conversations?page=2&pageSize=2');
    assert.deepEqual(ids(secondPage.body.data.items), ['conv-recent']);
    assert.equal(secondPage.body.data.hasMore, false);

    const archived = await api('/api/v1/conversations?archived=true');
    assert.deepEqual(ids(archived.body.data.items), ['conv-archived']);
    const pinnedRow = db.prepare('SELECT pinned FROM goals WHERE id = ?').get<{ pinned: number }>('conv-pinned-new');
    assert.equal(pinnedRow?.pinned, 1, '置顶状态来自真实表');
  });
});

test('消息：seq 游标分页不重不漏，并与真实表全量一致', async () => {
  await withContext(async ({ db, service, api }) => {
    seedGoal(db, { id: 'conv-messages', title: '长会话', prompt: '准备分页消息' });
    for (let i = 1; i <= 23; i += 1) {
      const out = service.appendUserMessage('conv-messages', `第 ${i} 条消息`);
      assert.equal(out.seq, i);
    }

    const collected: { seq: number; content: string }[] = [];
    let cursor = 0;
    let pageCount = 0;
    for (;;) {
      const page = service.listMessages('conv-messages', { cursor, pageSize: 5 });
      pageCount += 1;
      assert.ok(page.messages.length <= 5);
      collected.push(...page.messages.map((m) => ({ seq: m.seq, content: m.content })));
      if (!page.hasMore) {
        assert.equal(page.nextCursor, null);
        break;
      }
      assert.equal(typeof page.nextCursor, 'number');
      cursor = page.nextCursor!;
    }

    assert.equal(pageCount, 5, '23 条按 5 条一页应为 5 页');
    assert.deepEqual(
      collected.map((m) => m.seq),
      Array.from({ length: 23 }, (_, i) => i + 1),
      '游标分页没有重复或遗漏'
    );
    assert.equal(new Set(collected.map((m) => m.seq)).size, 23);

    const full = db
      .prepare('SELECT seq, message_json FROM goal_messages WHERE goal_id = ? ORDER BY seq')
      .all<{ seq: number; message_json: string }>('conv-messages')
      .map((row) => ({ seq: Number(row.seq), content: JSON.parse(row.message_json).content }));
    assert.deepEqual(collected, full, '分页结果与全量集合完全一致');

    const tail = await api('/api/v1/conversations/conv-messages/messages?cursor=20&pageSize=10');
    assert.equal(tail.status, 200, JSON.stringify(tail.body));
    assert.deepEqual(
      tail.body.data.messages.map((m: any) => m.seq),
      [21, 22, 23]
    );
    assert.equal(tail.body.data.hasMore, false);
  });
});

test('写入边界：归档目标拒绝追加；PATCH 拒绝白名单外字段并真实落库', async () => {
  await withContext(async ({ db, service, api }) => {
    seedGoal(db, {
      id: 'conv-archived-write',
      title: '已归档',
      prompt: '不能继续写',
      archivedAt: '2026-12-01T00:00:00.000Z',
    });
    seedGoal(db, { id: 'conv-patch', title: '可修改目标', prompt: '修改元数据' });

    assert.throws(
      () => service.appendUserMessage('conv-archived-write', '不该写入'),
      (err) => err instanceof DomainError && err.code === ApiStatusCode.INVALID_STATE_TRANSITION
    );
    const appendArchived = await api('/api/v1/conversations/conv-archived-write/messages', {
      method: 'POST',
      json: { content: '不该写入' },
    });
    assert.equal(appendArchived.status, 409);
    assert.equal(appendArchived.body.code, 40003);
    assert.equal(
      db.prepare('SELECT COUNT(*) AS n FROM goal_messages WHERE goal_id = ?').get<{ n: number }>('conv-archived-write')?.n,
      0
    );

    const provider = await api('/api/v1/goals/conv-patch', {
      method: 'PATCH',
      json: { provider_id: 'claude-code', expectedVersion: 1 },
    });
    assert.equal(provider.status, 422);
    assert.equal(provider.body.code, 40002);
    assert.deepEqual(provider.body.errors.map((e: any) => e.field), ['provider_id']);

    const mode = await api('/api/v1/goals/conv-patch', {
      method: 'PATCH',
      json: { mode: 'router', expectedVersion: 1 },
    });
    assert.equal(mode.status, 422);
    assert.equal(mode.body.code, 40002);
    assert.deepEqual(mode.body.errors.map((e: any) => e.field), ['mode']);

    assert.throws(
      () =>
        service.patchGoal('conv-patch', {
          provider_id: 'claude-code',
          expectedVersion: 1,
        } as unknown as Parameters<ConversationService['patchGoal']>[1]),
      (err) =>
        err instanceof DomainError &&
        err.code === ApiStatusCode.VALIDATION_FAILED &&
        err.errors?.[0]?.field === 'provider_id'
    );

    const renamed = await api('/api/v1/goals/conv-patch', {
      method: 'PATCH',
      json: { title: '修改后的标题', expectedVersion: 1 },
    });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.data.title, '修改后的标题');
    assert.equal(renamed.body.data.version, 2);
    assert.equal(
      db.prepare('SELECT title FROM goals WHERE id = ?').get<{ title: string }>('conv-patch')?.title,
      '修改后的标题'
    );

    const archived = await api('/api/v1/goals/conv-patch', {
      method: 'PATCH',
      json: { pinned: true, archived_at: '2026-12-06T10:00:00+08:00', expectedVersion: 2 },
    });
    assert.equal(archived.status, 200, JSON.stringify(archived.body));
    assert.equal(archived.body.data.pinned, true);
    assert.equal(archived.body.data.archivedAt, '2026-12-06T02:00:00.000Z');
    const archivedRow = db.prepare('SELECT pinned, archived_at FROM goals WHERE id = ?').get<{
      pinned: number;
      archived_at: string;
    }>('conv-patch');
    assert.equal(archivedRow?.pinned, 1);
    assert.equal(archivedRow?.archived_at, '2026-12-06T02:00:00.000Z');
    assert.equal(service.listGoals({}, { page: 1, pageSize: 20 }).items.some((g) => g.id === 'conv-patch'), false);
    assert.equal(service.listGoals({ archived: true }, { page: 1, pageSize: 20 }).items.some((g) => g.id === 'conv-patch'), true);

    const restored = await api('/api/v1/goals/conv-patch', {
      method: 'PATCH',
      json: { archived_at: null, expectedVersion: 3 },
    });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.equal(restored.body.data.archivedAt, null);
    assert.equal(service.listGoals({}, { page: 1, pageSize: 20 }).items.some((g) => g.id === 'conv-patch'), true);

    const stale = await api('/api/v1/goals/conv-patch', {
      method: 'PATCH',
      json: { title: '过期版本', expectedVersion: 1 },
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 40900);
  });
});
