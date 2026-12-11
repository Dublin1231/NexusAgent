import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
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

const PROJECT_ID = 'proj-be505';
const GOAL_A = 'goal-be505-a';
const GOAL_B = 'goal-be505-b';
const GOAL_EMPTY = 'goal-be505-empty';
const GOAL_ARCHIVED = 'goal-be505-archived';
const TASK_A = 'task-be505-a';
const TASK_B = 'task-be505-b';
const EXECUTOR_ID = 'exec-be505';
const RUN_A = 'run-be505-a';
const RUN_B = 'run-be505-b';
const WORKTREE_A = 'wt-be505-a';
const CREATED_AT = '2026-12-10T00:00:00.000Z';
const UPDATED_AT = '2026-12-11T02:30:00.000Z';

interface Context {
  db: SqlDatabase;
  service: ConversationService;
  api: (pathname: string, init?: RequestInit & { json?: unknown }) => Promise<{ status: number; body: any }>;
}

interface GoalSeed {
  id: string;
  title: string;
  threadStatus: 'idle' | 'running' | 'pending_approval' | 'done';
  archivedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

function seedProject(db: SqlDatabase): void {
  db.prepare(
    `INSERT INTO projects
       (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, status, version, created_at, updated_at)
     VALUES (?, 'BE505 项目', 'H:\\tmp\\be505', 1, 'main', 'base505', 'work/integration', 'base505', '正常运行', 1, ?, ?)`
  ).run(PROJECT_ID, CREATED_AT, CREATED_AT);
}

function seedExecutor(db: SqlDatabase): void {
  db.prepare(
    `INSERT INTO executors (id, name, provider_id, model, role_tag, permission, version, created_at, updated_at)
     VALUES (?, 'Codex 执行者', 'codex', 'gpt-5.6-codex', '实现', '可写', 1, ?, ?)`
  ).run(EXECUTOR_ID, CREATED_AT, CREATED_AT);
}

function seedGoal(db: SqlDatabase, goal: GoalSeed): void {
  db.prepare(
    `INSERT INTO goals
       (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id,
        thread_status, goal_kind, created_at, updated_at, archived_at)
     VALUES (?, ?, ?, ?, 'auto', 'codex', 'gpt-5.6-codex', 'single', 'codex', ?, 'single', ?, ?, ?)`
  ).run(
    goal.id,
    PROJECT_ID,
    goal.title,
    `prompt for ${goal.title}`,
    goal.threadStatus,
    goal.createdAt ?? CREATED_AT,
    goal.updatedAt ?? UPDATED_AT,
    goal.archivedAt ?? null
  );
}

function seedTask(
  db: SqlDatabase,
  input: {
    id: string;
    goalId: string;
    title: string;
    description?: string;
    status?: string;
    ownerId?: string;
    ownerName?: string;
    branch?: string;
    startedAt?: string | null;
    createdAt?: string;
  }
): void {
  db.prepare(
    `INSERT INTO tasks
       (id, goal_id, project_id, number, title, description, status, owner_id, owner_name, branch,
        progress, dependencies_json, next_step, notes, version, started_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '[]', '', '', 1, ?, ?, ?)`
  ).run(
    input.id,
    input.goalId,
    PROJECT_ID,
    input.id === TASK_A ? '1.' : '2.',
    input.title,
    input.description ?? '',
    input.status ?? '待开始',
    input.ownerId ?? 'codex',
    input.ownerName ?? 'Codex 执行者',
    input.branch ?? 'work/be505',
    input.startedAt ?? null,
    input.createdAt ?? CREATED_AT,
    input.createdAt ?? CREATED_AT
  );
}

function seedWorktree(
  db: SqlDatabase,
  input: { id: string; taskId: string; goalId: string; branch: string; path: string }
): void {
  db.prepare(
    `INSERT INTO worktrees
       (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, head_commit,
        status, dirty, removal_attempts, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'refs/heads/main', 'base505', 'head505', 'ready', 0, 0, 1, ?, ?)`
  ).run(input.id, input.taskId, input.goalId, PROJECT_ID, input.path, input.branch, CREATED_AT, CREATED_AT);
}

function seedRun(
  db: SqlDatabase,
  input: {
    id: string;
    taskId: string;
    goalId: string;
    status: '运行中' | '等待中' | '待人工干预' | '已完成' | '已终止';
    outcome?: 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'interrupted' | 'start_failed' | null;
    model?: string | null;
    totalTokens?: number | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
    costRmb?: number | null;
    durationMs?: number | null;
    queuedAt?: string;
    startedAt?: string | null;
    endedAt?: string | null;
    worktreeId?: string | null;
  }
): void {
  db.prepare(
    `INSERT INTO runs
       (id, task_id, goal_id, executor_id, adapter_id, status, outcome, commit_ref, priority, model,
        total_tokens, input_tokens, output_tokens, cost_rmb, duration_ms, queued_at, started_at, ended_at,
        version, created_at, updated_at, worktree_id)
     VALUES (?, ?, ?, ?, 'codex', ?, ?, 'abc505', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
  ).run(
    input.id,
    input.taskId,
    input.goalId,
    EXECUTOR_ID,
    input.status,
    input.outcome ?? null,
    input.model ?? null,
    input.totalTokens ?? null,
    input.inputTokens ?? null,
    input.outputTokens ?? null,
    input.costRmb ?? null,
    input.durationMs ?? null,
    input.queuedAt ?? CREATED_AT,
    input.startedAt ?? null,
    input.endedAt ?? null,
    input.queuedAt ?? CREATED_AT,
    input.queuedAt ?? CREATED_AT,
    input.worktreeId ?? null
  );
}

function seedUsage(
  db: SqlDatabase,
  input: {
    id: string;
    runId: string;
    goalId: string;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costRmb: number;
    recordedAt?: string;
  }
): void {
  db.prepare(
    `INSERT INTO usage_records
       (id, run_id, goal_id, project_id, executor_id, provider_id, vendor_id, model,
        input_tokens, cached_input_tokens, output_tokens, total_tokens, cost_rmb, source, price_known,
        local_date, recorded_at)
     VALUES (?, ?, ?, ?, ?, 'codex', NULL, 'gpt-5.6-codex', ?, 0, ?, ?, ?, 'gateway', 1, '2026-12-11', ?)`
  ).run(
    input.id,
    input.runId,
    input.goalId,
    PROJECT_ID,
    EXECUTOR_ID,
    input.inputTokens,
    input.outputTokens,
    input.totalTokens,
    input.costRmb,
    input.recordedAt ?? UPDATED_AT
  );
}

function seedMessage(
  db: SqlDatabase,
  input: {
    id: string;
    goalId: string;
    seq: number;
    content: string;
    senderType?: 'user' | 'agent' | 'system';
    kind?: string;
    payload?: unknown;
    createdAt?: string;
    agentName?: string;
  }
): void {
  const senderType = input.senderType ?? 'agent';
  const message = {
    id: input.id,
    senderType,
    timestamp: input.createdAt ?? CREATED_AT,
    content: input.content,
    ...(input.agentName ? { agentName: input.agentName } : {}),
  };
  db.prepare(
    `INSERT INTO goal_messages
       (id, goal_id, seq, sender_type, message_json, created_at, kind, ref_type, ref_id, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`
  ).run(
    input.id,
    input.goalId,
    input.seq,
    senderType,
    JSON.stringify(message),
    input.createdAt ?? CREATED_AT,
    input.kind ?? 'text',
    JSON.stringify(input.payload ?? {})
  );
}

function seedEvidence(
  db: SqlDatabase,
  input: {
    id: string;
    goalId: string;
    taskId: string;
    name: string;
    type?: string;
    content: string;
    filePath?: string | null;
    createdAt?: string;
  }
): void {
  db.prepare(
    `INSERT INTO evidence
       (id, task_id, goal_id, run_id, name, type, status, branch, commit_ref, sha256, size_bytes, content,
        submitter_actor_type, submitter_id, submitter_name, display_json, chain_json, version,
        created_at, updated_at, archived_at, file_path)
     VALUES (?, ?, ?, NULL, ?, ?, '已核验', 'feat/be-505', 'abc505', ?, ?, ?,
        'AGENT', ?, 'Codex 执行者', '{}', '[]', 1, ?, ?, NULL, ?)`
  ).run(
    input.id,
    input.taskId,
    input.goalId,
    input.name,
    input.type ?? '运行报告',
    'a'.repeat(64),
    Buffer.byteLength(input.content, 'utf8'),
    input.content,
    EXECUTOR_ID,
    input.createdAt ?? CREATED_AT,
    input.createdAt ?? CREATED_AT,
    input.filePath ?? null
  );
}

function seedCredentialSource(db: SqlDatabase): void {
  db.prepare(
    `INSERT INTO model_vendors
       (id, name, protocol, base_url, models_json, requires_key, api_key_last4, preset, created_at, updated_at)
     VALUES ('vendor-be505', '测试厂商', 'openai', 'https://example.invalid', '[]', 1, '1234', 0, ?, ?)`
  ).run(CREATED_AT, CREATED_AT);
  db.prepare(
    'INSERT INTO provider_secrets (vendor_id, ciphertext, created_at) VALUES (?, ?, ?)'
  ).run('vendor-be505', 'sk-test-be505-not-a-real-credential', CREATED_AT);
}

function seedBase(db: SqlDatabase): void {
  seedProject(db);
  seedExecutor(db);
  seedGoal(db, { id: GOAL_A, title: '目标 A', threadStatus: 'running' });
  seedGoal(db, { id: GOAL_B, title: '目标 B', threadStatus: 'idle', updatedAt: '2026-12-11T01:00:00.000Z' });
  seedGoal(db, { id: GOAL_EMPTY, title: '空目标', threadStatus: 'idle', createdAt: '2026-12-09T00:00:00.000Z' });
  seedGoal(db, {
    id: GOAL_ARCHIVED,
    title: '已归档目标',
    threadStatus: 'done',
    archivedAt: '2026-12-11T03:00:00.000Z',
  });
  seedTask(db, {
    id: TASK_A,
    goalId: GOAL_A,
    title: '实现目标上下文',
    description: 'shared-token task A；实现 context / subagents / search',
    status: '进行中',
    branch: 'feat/be-505-fallback',
    startedAt: '2026-12-11T01:00:00.000Z',
    createdAt: '2026-12-11T00:30:00.000Z',
  });
  seedTask(db, {
    id: TASK_B,
    goalId: GOAL_B,
    title: '目标 B 的任务',
    description: 'BETA-505 shared-token task B',
    status: '待开始',
    branch: 'feat/be-505-b',
    startedAt: '2026-12-11T04:00:00.000Z',
    createdAt: '2026-12-11T03:00:00.000Z',
  });
}

async function withContext(fn: (ctx: Context) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-be505-'));
  const preference: SqliteDriverPreference =
    process.env.NEXUS_SQLITE_DRIVER === 'node:sqlite' ? 'node:sqlite' : 'auto';
  const db = openDatabase(path.join(dir, 'nexus.db'), preference);
  runMigrations(db);
  seedBase(db);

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
    await removeTempDirWithRetry(dir, 'be505-goal-context.test');
  }
}

test('context：返回真实项目、执行者、分支、状态、累计用量与开始时间', async () => {
  await withContext(async ({ db, api }) => {
    seedWorktree(db, {
      id: WORKTREE_A,
      taskId: TASK_A,
      goalId: GOAL_A,
      branch: 'feat/be-505-real',
      path: 'H:/tmp/wt-be505-a',
    });
    seedRun(db, {
      id: RUN_A,
      taskId: TASK_A,
      goalId: GOAL_A,
      status: '运行中',
      model: 'gpt-5.6-codex-run',
      totalTokens: 999,
      inputTokens: 999,
      outputTokens: 999,
      costRmb: 9.99,
      durationMs: 60_000,
      queuedAt: '2026-12-11T01:30:00.000Z',
      startedAt: '2026-12-11T02:00:00.000Z',
      worktreeId: WORKTREE_A,
    });
    seedUsage(db, {
      id: 'usage-be505-a1',
      runId: RUN_A,
      goalId: GOAL_A,
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      costRmb: 0.1,
    });
    seedUsage(db, {
      id: 'usage-be505-a2',
      runId: RUN_A,
      goalId: GOAL_A,
      inputTokens: 20,
      outputTokens: 5,
      totalTokens: 25,
      costRmb: 0.04,
    });

    const res = await api(`/api/v1/goals/${GOAL_A}/context`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const context = res.body.data;
    assert.deepEqual(Object.keys(context).sort(), [
      'branch',
      'executor',
      'goalId',
      'project',
      'startedAt',
      'status',
      'title',
      'updatedAt',
      'usage',
    ]);
    assert.equal(context.goalId, GOAL_A);
    assert.equal(context.title, '目标 A');
    assert.deepEqual(context.project, {
      id: PROJECT_ID,
      name: 'BE505 项目',
      directory: 'H:\\tmp\\be505',
      branch: 'main',
      isGit: true,
    });
    assert.deepEqual(context.executor, {
      id: EXECUTOR_ID,
      name: 'Codex 执行者',
      providerId: 'codex',
      model: 'gpt-5.6-codex-run',
    });
    assert.equal(context.branch, 'feat/be-505-real');
    assert.equal(context.status, 'running');
    assert.equal(context.usage.inputTokens, 120);
    assert.equal(context.usage.outputTokens, 55);
    assert.equal(context.usage.totalTokens, 175);
    assert.ok(Math.abs(context.usage.costRmb - 0.14) < 1e-9);
    assert.equal(context.startedAt, '2026-12-11T01:00:00.000Z');
    assert.equal(context.updatedAt, UPDATED_AT);

    const recorded = db
      .prepare('SELECT SUM(total_tokens) AS n FROM usage_records WHERE goal_id = ?')
      .get<{ n: number }>(GOAL_A);
    assert.equal(context.usage.totalTokens, Number(recorded?.n), '累计用量来自 usage_records，不是运行行上的单次值');
    assert.equal('progress' in context, false);
    assert.equal('outputs' in context, false);
  });
});

test('context：无 usage_records 时回退运行累计；空目标只返回可证实的字段', async () => {
  await withContext(async ({ db, api }) => {
    seedRun(db, {
      id: RUN_B,
      taskId: TASK_B,
      goalId: GOAL_B,
      status: '已完成',
      outcome: 'succeeded',
      model: 'gpt-5.6-codex-run-b',
      totalTokens: 77,
      inputTokens: 40,
      outputTokens: 37,
      costRmb: 0.5,
      durationMs: 120_000,
      queuedAt: '2026-12-11T04:30:00.000Z',
      startedAt: '2026-12-11T05:00:00.000Z',
      endedAt: '2026-12-11T05:02:00.000Z',
    });

    const goalB = await api(`/api/v1/goals/${GOAL_B}/context`);
    assert.equal(goalB.status, 200, JSON.stringify(goalB.body));
    assert.deepEqual(goalB.body.data.usage, {
      inputTokens: 40,
      outputTokens: 37,
      totalTokens: 77,
      costRmb: 0.5,
    });
    assert.equal(goalB.body.data.branch, 'feat/be-505-b');
    assert.equal(goalB.body.data.startedAt, '2026-12-11T04:00:00.000Z');

    const empty = await api(`/api/v1/goals/${GOAL_EMPTY}/context`);
    assert.equal(empty.status, 200, JSON.stringify(empty.body));
    assert.equal(empty.body.data.usage, null);
    assert.equal(empty.body.data.branch, 'main');
    assert.equal(empty.body.data.startedAt, '2026-12-09T00:00:00.000Z');
    assert.deepEqual(empty.body.data.executor, {
      id: EXECUTOR_ID,
      name: 'Codex 执行者',
      providerId: 'codex',
      model: 'gpt-5.6-codex',
    });

    const missing = await api('/api/v1/goals/goal-does-not-exist/context');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, ApiStatusCode.NOT_FOUND);

    const archived = await api(`/api/v1/goals/${GOAL_ARCHIVED}/context`);
    assert.equal(archived.status, 409);
    assert.equal(archived.body.code, ApiStatusCode.INVALID_STATE_TRANSITION);
    assert.throws(
      () => createConversationService(db).getGoalContext(GOAL_ARCHIVED),
      (err) => err instanceof DomainError && err.code === ApiStatusCode.INVALID_STATE_TRANSITION
    );
  });
});

test('subagents：MVP 只返回当前执行者 1 条，用量与停止能力来自真实运行', async () => {
  await withContext(async ({ db, api }) => {
    seedWorktree(db, {
      id: WORKTREE_A,
      taskId: TASK_A,
      goalId: GOAL_A,
      branch: 'feat/be-505-real',
      path: 'H:/tmp/wt-be505-a',
    });
    seedRun(db, {
      id: RUN_A,
      taskId: TASK_A,
      goalId: GOAL_A,
      status: '运行中',
      model: 'gpt-5.6-codex-run',
      totalTokens: 20,
      inputTokens: 12,
      outputTokens: 8,
      costRmb: 0.02,
      durationMs: 60_000,
      queuedAt: '2026-12-11T01:30:00.000Z',
      startedAt: '2026-12-11T02:00:00.000Z',
      worktreeId: WORKTREE_A,
    });
    seedUsage(db, {
      id: 'usage-be505-subagent',
      runId: RUN_A,
      goalId: GOAL_A,
      inputTokens: 1000,
      outputTokens: 1000,
      totalTokens: 2000,
      costRmb: 2,
    });

    const res = await api(`/api/v1/goals/${GOAL_A}/subagents`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(Array.isArray(res.body.data), true);
    assert.equal(res.body.data.length, 1, 'MVP 只返回当前执行者 1 条');
    const item = res.body.data[0];
    assert.deepEqual(Object.keys(item).sort(), [
      'canStop',
      'durationMs',
      'executorName',
      'id',
      'model',
      'name',
      'providerId',
      'runId',
      'startedAt',
      'status',
      'taskId',
      'taskNumber',
      'taskTitle',
      'usage',
    ]);
    assert.equal(item.id, EXECUTOR_ID);
    assert.equal(item.name, 'Codex 执行者');
    assert.equal(item.executorName, 'Codex 执行者');
    assert.equal(item.providerId, 'codex');
    assert.equal(item.model, 'gpt-5.6-codex-run');
    assert.equal(item.status, 'running');
    assert.deepEqual(item.usage, {
      inputTokens: 12,
      outputTokens: 8,
      totalTokens: 20,
      costRmb: 0.02,
    });
    assert.equal(item.durationMs, 60_000);
    assert.equal(item.canStop, true);
    assert.equal(item.runId, RUN_A);
    assert.equal(item.taskId, TASK_A);
    assert.equal(item.taskNumber, '1.');
    assert.equal(item.taskTitle, '实现目标上下文');
    assert.equal(item.startedAt, '2026-12-11T02:00:00.000Z');
    assert.equal(item.id.startsWith('sa-'), false, '不得回退演示子智能体');
    assert.equal(
      res.body.data.some((row: any) => String(row.id).startsWith('sa-') || String(row.name).includes('SubAgent')),
      false
    );

    seedRun(db, {
      id: 'run-be505-b-failed',
      taskId: TASK_B,
      goalId: GOAL_B,
      status: '已完成',
      outcome: 'failed',
      model: 'gpt-5.6-codex-run-b',
      durationMs: 10_000,
      queuedAt: '2026-12-11T05:00:00.000Z',
      startedAt: '2026-12-11T05:01:00.000Z',
      endedAt: '2026-12-11T05:01:10.000Z',
    });
    seedUsage(db, {
      id: 'usage-be505-b-failed',
      runId: 'run-be505-b-failed',
      goalId: GOAL_B,
      inputTokens: 10,
      outputTokens: 20,
      totalTokens: 30,
      costRmb: 0.03,
    });
    const failed = await api(`/api/v1/goals/${GOAL_B}/subagents`);
    assert.equal(failed.status, 200, JSON.stringify(failed.body));
    assert.equal(failed.body.data.length, 1);
    assert.equal(failed.body.data[0].status, 'failed');
    assert.equal(failed.body.data[0].canStop, false);
    assert.deepEqual(failed.body.data[0].usage, {
      inputTokens: 10,
      outputTokens: 20,
      totalTokens: 30,
      costRmb: 0.03,
    });
  });
});

test('subagents：无运行的任务只按任务真实状态返回；无任务为空数组', async () => {
  await withContext(async ({ api }) => {
    const taskOnly = await api(`/api/v1/goals/${GOAL_B}/subagents`);
    assert.equal(taskOnly.status, 200, JSON.stringify(taskOnly.body));
    assert.equal(taskOnly.body.data.length, 1);
    assert.deepEqual(taskOnly.body.data[0], {
      id: EXECUTOR_ID,
      name: 'Codex 执行者',
      providerId: 'codex',
      executorName: 'Codex 执行者',
      model: 'gpt-5.6-codex',
      status: 'stopped',
      usage: null,
      durationMs: null,
      canStop: false,
      runId: null,
      taskId: TASK_B,
      taskNumber: '2.',
      taskTitle: '目标 B 的任务',
      startedAt: '2026-12-11T04:00:00.000Z',
    });

    const empty = await api(`/api/v1/goals/${GOAL_EMPTY}/subagents`);
    assert.equal(empty.status, 200, JSON.stringify(empty.body));
    assert.deepEqual(empty.body.data, []);

    const missing = await api('/api/v1/goals/goal-does-not-exist/subagents');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, ApiStatusCode.NOT_FOUND);

    const archived = await api(`/api/v1/goals/${GOAL_ARCHIVED}/subagents`);
    assert.equal(archived.status, 409);
    assert.equal(archived.body.code, ApiStatusCode.INVALID_STATE_TRANSITION);
  });
});

test('search：只查当前目标的消息/存证/任务，支持 kinds 过滤与分页', async () => {
  await withContext(async ({ db, api }) => {
    seedMessage(db, { id: 'msg-be505-a1', goalId: GOAL_A, seq: 1, content: 'shared-token message A' });
    seedMessage(db, { id: 'msg-be505-b1', goalId: GOAL_B, seq: 1, content: 'BETA-505 shared-token message B' });
    seedEvidence(db, {
      id: 'ev-be505-a1',
      goalId: GOAL_A,
      taskId: TASK_A,
      name: 'alpha-evidence.log',
      content: 'shared-token evidence A',
      createdAt: '2026-12-11T00:10:00.000Z',
    });
    seedEvidence(db, {
      id: 'ev-be505-b1',
      goalId: GOAL_B,
      taskId: TASK_B,
      name: 'beta-evidence.log',
      content: 'BETA-505 shared-token evidence B',
      createdAt: '2026-12-11T00:10:00.000Z',
    });

    const all = await api(`/api/v1/goals/${GOAL_A}/search?q=${encodeURIComponent('shared-token')}`);
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.equal(all.body.data.total, 3);
    assert.deepEqual([...all.body.data.kinds].sort(), ['file', 'output', 'task']);
    assert.deepEqual(
      all.body.data.items.map((item: any) => item.kind).sort(),
      ['file', 'output', 'task']
    );
    assert.equal(
      all.body.data.items.some((item: any) => ['msg-be505-b1', 'ev-be505-b1'].includes(item.id)),
      false,
      '不得跨目标'
    );
    assert.equal(
      all.body.data.items.some((item: any) => item.title === '目标 B 的任务'),
      false
    );

    const onlyTasks = await api(`/api/v1/goals/${GOAL_A}/search?q=shared-token&kinds=task`);
    assert.equal(onlyTasks.status, 200, JSON.stringify(onlyTasks.body));
    assert.equal(onlyTasks.body.data.total, 1);
    assert.equal(onlyTasks.body.data.items[0].kind, 'task');
    assert.equal(onlyTasks.body.data.items[0].title, '实现目标上下文');
    assert.equal(onlyTasks.body.data.items[0].taskId, TASK_A);

    const onlyFiles = await api(`/api/v1/goals/${GOAL_A}/search?q=shared-token&kinds=file`);
    assert.equal(onlyFiles.status, 200, JSON.stringify(onlyFiles.body));
    assert.equal(onlyFiles.body.data.total, 1);
    assert.equal(onlyFiles.body.data.items[0].title, 'alpha-evidence.log');
    assert.equal(onlyFiles.body.data.items[0].kind, 'file');

    const onlyOutput = await api(`/api/v1/goals/${GOAL_B}/search?q=BETA-505&kinds=output`);
    assert.equal(onlyOutput.status, 200, JSON.stringify(onlyOutput.body));
    assert.equal(onlyOutput.body.data.total, 1);
    assert.equal(onlyOutput.body.data.items[0].id, 'msg-be505-b1');
    assert.equal(onlyOutput.body.data.items[0].title, '执行者消息');

    const crossGoal = await api(`/api/v1/goals/${GOAL_A}/search?q=BETA-505`);
    assert.equal(crossGoal.status, 200, JSON.stringify(crossGoal.body));
    assert.deepEqual(crossGoal.body.data.items, []);
    assert.equal(crossGoal.body.data.total, 0);

    for (let i = 1; i <= 25; i += 1) {
      const suffix = String(i).padStart(2, '0');
      seedMessage(db, {
        id: `msg-be505-page-${suffix}`,
        goalId: GOAL_A,
        seq: 100 + i,
        content: `page-token-${suffix}`,
        createdAt: new Date(Date.parse('2026-12-11T00:00:00.000Z') + i * 60_000).toISOString(),
      });
    }
    const collected: string[] = [];
    for (const page of [1, 2, 3]) {
      const res = await api(
        `/api/v1/goals/${GOAL_A}/search?q=page-token&kinds=output&page=${page}&pageSize=10`
      );
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.total, 25);
      assert.equal(res.body.data.page, page);
      assert.equal(res.body.data.pageSize, 10);
      const expectedLength = page === 3 ? 5 : 10;
      assert.equal(res.body.data.items.length, expectedLength);
      assert.equal(res.body.data.hasMore, page < 3);
      collected.push(...res.body.data.items.map((item: any) => item.id));
    }
    assert.equal(new Set(collected).size, 25);
    assert.equal(collected.length, 25);
    const page1 = await api(`/api/v1/goals/${GOAL_A}/search?q=page-token&kinds=output&page=1&pageSize=10`);
    assert.equal(page1.body.data.items[0].id, 'msg-be505-page-25', '按 created_at 倒序');

    seedMessage(db, {
      id: 'msg-be505-percent',
      goalId: GOAL_A,
      seq: 200,
      content: '进度 100% 完成',
      createdAt: '2026-12-11T00:30:00.000Z',
    });
    const literalPercent = await api(`/api/v1/goals/${GOAL_A}/search?q=${encodeURIComponent('%')}&kinds=output`);
    assert.equal(literalPercent.status, 200, JSON.stringify(literalPercent.body));
    assert.equal(literalPercent.body.data.total, 1);
    assert.match(literalPercent.body.data.items[0].snippet, /100% 完成/);
  });
});

test('search：不读取凭据表、存证 file_path 或文件系统', async () => {
  await withContext(async ({ db, api }) => {
    seedCredentialSource(db);
    seedEvidence(db, {
      id: 'ev-be505-secret-path',
      goalId: GOAL_A,
      taskId: TASK_A,
      name: '凭据旁路证据',
      content: '正常证据正文 505',
      filePath: 'C:\\Users\\35647\\.codex\\auth.json',
      createdAt: '2026-12-11T00:20:00.000Z',
    });
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-be505-outside-'));
    const outsideFile = path.join(outsideDir, 'outside-secret.txt');
    fs.writeFileSync(outsideFile, 'FILESYSTEM-SENTINEL-505', 'utf8');
    try {
      const credential = await api(
        `/api/v1/goals/${GOAL_A}/search?q=${encodeURIComponent('CREDENTIAL-SENTINEL-505')}`
      );
      assert.equal(credential.status, 200, JSON.stringify(credential.body));
      assert.equal(credential.body.data.total, 0, '不得搜索 provider_secrets');

      const filePath = await api(`/api/v1/goals/${GOAL_A}/search?q=${encodeURIComponent('auth.json')}`);
      assert.equal(filePath.status, 200, JSON.stringify(filePath.body));
      assert.equal(filePath.body.data.total, 0, '不得搜索 evidence.file_path');

      const filesystem = await api(
        `/api/v1/goals/${GOAL_A}/search?q=${encodeURIComponent('FILESYSTEM-SENTINEL-505')}`
      );
      assert.equal(filesystem.status, 200, JSON.stringify(filesystem.body));
      assert.equal(filesystem.body.data.total, 0, '不得扫描项目外文件');

      const content = await api(
        `/api/v1/goals/${GOAL_A}/search?q=${encodeURIComponent('正常证据正文')}&kinds=file`
      );
      assert.equal(content.status, 200, JSON.stringify(content.body));
      assert.equal(content.body.data.total, 1);
      const item = content.body.data.items[0];
      assert.equal(item.title, '凭据旁路证据');
      assert.equal(item.kind, 'file');
      assert.match(item.snippet, /正常证据正文 505/);
      assert.equal('filePath' in item, false);
      assert.equal(JSON.stringify(item).includes('auth.json'), false);
    } finally {
      await removeTempDirWithRetry(outsideDir, 'be505-outside');
    }
  });
});

test('三端点：目标不存在/已归档与搜索参数校验', async () => {
  await withContext(async ({ api }) => {
    for (const pathname of ['context', 'subagents', 'search?q=test']) {
      const missing = await api(`/api/v1/goals/goal-does-not-exist/${pathname}`);
      assert.equal(missing.status, 404, pathname);
      assert.equal(missing.body.code, ApiStatusCode.NOT_FOUND, pathname);
      const archived = await api(`/api/v1/goals/${GOAL_ARCHIVED}/${pathname}`);
      assert.equal(archived.status, 409, pathname);
      assert.equal(archived.body.code, ApiStatusCode.INVALID_STATE_TRANSITION, pathname);
    }

    const noQ = await api(`/api/v1/goals/${GOAL_A}/search`);
    assert.equal(noQ.status, 422);
    assert.equal(noQ.body.code, ApiStatusCode.VALIDATION_FAILED);
    assert.deepEqual(noQ.body.errors.map((err: any) => err.field), ['q']);

    const blankQ = await api(`/api/v1/goals/${GOAL_A}/search?q=${encodeURIComponent('   ')}`);
    assert.equal(blankQ.status, 422);
    assert.equal(blankQ.body.code, ApiStatusCode.VALIDATION_FAILED);
    assert.deepEqual(blankQ.body.errors.map((err: any) => err.field), ['q']);

    const longQ = await api(`/api/v1/goals/${GOAL_A}/search?q=${'x'.repeat(201)}`);
    assert.equal(longQ.status, 422);
    assert.equal(longQ.body.code, ApiStatusCode.VALIDATION_FAILED);
    assert.deepEqual(longQ.body.errors.map((err: any) => err.field), ['q']);

    const badKinds = await api(`/api/v1/goals/${GOAL_A}/search?q=test&kinds=output,bogus`);
    assert.equal(badKinds.status, 422);
    assert.equal(badKinds.body.code, ApiStatusCode.VALIDATION_FAILED);
    assert.deepEqual(badKinds.body.errors.map((err: any) => err.field), ['kinds']);

    const emptyKinds = await api(`/api/v1/goals/${GOAL_A}/search?q=test&kinds=`);
    assert.equal(emptyKinds.status, 422);
    assert.equal(emptyKinds.body.code, ApiStatusCode.VALIDATION_FAILED);
    assert.deepEqual(emptyKinds.body.errors.map((err: any) => err.field), ['kinds']);

    const repeatedKinds = await api(`/api/v1/goals/${GOAL_A}/search?q=test&kinds=output&kinds=file`);
    assert.equal(repeatedKinds.status, 422);
    assert.equal(repeatedKinds.body.code, ApiStatusCode.VALIDATION_FAILED);
    assert.deepEqual(repeatedKinds.body.errors.map((err: any) => err.field), ['kinds']);

    for (const query of ['page=0', 'page=abc', 'pageSize=0', 'pageSize=101', 'pageSize=abc']) {
      const res = await api(`/api/v1/goals/${GOAL_A}/search?q=test&${query}`);
      assert.equal(res.status, 422, query);
      assert.equal(res.body.code, ApiStatusCode.VALIDATION_FAILED, query);
      assert.deepEqual(res.body.errors.map((err: any) => err.field), [query.split('=')[0]], query);
    }

    const patch = await api(`/api/v1/goals/${GOAL_A}`, {
      method: 'PATCH',
      json: { title: '目标 A 改名', expectedVersion: 1 },
    });
    assert.equal(patch.status, 200, JSON.stringify(patch.body));
    assert.equal(patch.body.data.title, '目标 A 改名');
  });
});
