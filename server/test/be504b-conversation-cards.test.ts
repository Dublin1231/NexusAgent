import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { attachErrorHandler } from '../app';
import {
  AgentAdapterError,
  type AgentAdapter,
  type AgentCapabilities,
  type AgentDetectResult,
  type AgentEvent,
  type AgentSession,
  type AgentStartOptions,
  type CapabilityVerificationEntry,
  type SessionHooks,
  type StopReason,
} from '../agents/types';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { EventHub, type StreamEvent } from '../events/eventHub';
import { createOutbox } from '../events/outbox';
import { appendStateEvent } from '../events/stateEvents';
import { DomainError } from '../errors';
import { createConversationRouter } from '../routes/conversationRoutes';
import { createBudgetService } from '../services/budgetService';
import { createConversationCards } from '../services/conversationCards';
import { createConversationService, type ConversationService } from '../services/conversationService';
import { createEvidenceService } from '../services/evidenceService';
import { createRunService } from '../services/runService';
import { createSettingsService } from '../services/settingsService';
import { SlotService } from '../services/slotService';

const ACTOR = { type: 'SYSTEM' as const, id: 'be504b-test', name: 'BE-504b 测试' };
const T0 = '2026-12-11T00:00:00.000Z';
const T1 = '2026-12-11T00:00:05.000Z';

interface CardRow {
  seq: number;
  id: string;
  kind: string;
  ref_type: string | null;
  ref_id: string | null;
  message_json: string;
  payload_json: string;
}

interface ConversationApi {
  (pathname: string, init?: RequestInit & { json?: unknown }): Promise<{ status: number; body: any }>;
}

let seedSeq = 0;

function seedProjectGoalTask(
  db: SqlDatabase,
  opts: { title?: string } = {}
): { projectId: string; goalId: string; taskId: string } {
  seedSeq += 1;
  const projectId = `p-be504b-${seedSeq}`;
  const goalId = `g-be504b-${seedSeq}`;
  const taskId = `t-be504b-${seedSeq}`;
  db.prepare(
    `INSERT INTO projects
       (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'BE-504b 项目', ?, 1, 'main', 'abc1234', 'main', 'abc1234', ?, ?)`
  ).run(projectId, `H:/tmp/be504b/${seedSeq}`, T0, T0);
  db.prepare(
    `INSERT INTO goals
       (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id,
        thread_status, goal_kind, approval_mode, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'single', 'codex-cli', 'm-be504b', 'single', 'codex-cli',
             'idle', 'single', 'on_request', ?, ?)`
  ).run(goalId, projectId, opts.title ?? 'BE-504b 目标', opts.title ?? 'BE-504b 目标', T0, T0);
  db.prepare(
    `INSERT INTO tasks
       (id, goal_id, project_id, number, title, description, status, branch, created_at, updated_at)
     VALUES (?, ?, ?, '1.', 'BE-504b 任务', 'desc', '进行中', 'nexus/be504b', ?, ?)`
  ).run(taskId, goalId, projectId, T0, T0);
  return { projectId, goalId, taskId };
}

function seedMoreTasks(db: SqlDatabase, goalId: string, projectId: string, count: number): void {
  for (let i = 0; i < count; i += 1) {
    db.prepare(
      `INSERT INTO tasks
         (id, goal_id, project_id, number, title, description, status, branch, created_at, updated_at)
       VALUES (?, ?, ?, ?, '附加任务', 'desc', '待开始', 'nexus/be504b', ?, ?)`
    ).run(`t-extra-${goalId}-${i}`, goalId, projectId, `${i + 2}.`, T0, T0);
  }
}

function seedRun(
  db: SqlDatabase,
  input: {
    id: string;
    taskId: string;
    goalId: string;
    status: '运行中' | '等待中' | '待人工干预' | '已完成' | '已终止';
    outcome: 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'interrupted' | 'start_failed' | null;
    failureReason?: string | null;
    exitCode?: number | null;
    durationMs?: number | null;
  }
): void {
  db.prepare(
    `INSERT INTO runs
       (id, task_id, goal_id, adapter_id, status, outcome, failure_reason, commit_ref,
        exit_code, duration_ms, queued_at, started_at, ended_at, created_at, updated_at)
     VALUES (?, ?, ?, 'fake', ?, ?, ?, 'abc1234', ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.id,
    input.taskId,
    input.goalId,
    input.status,
    input.outcome,
    input.failureReason ?? null,
    input.exitCode ?? null,
    input.durationMs ?? null,
    T0,
    input.status === '等待中' ? null : T0,
    input.status === '已完成' || input.status === '已终止' ? T1 : null,
    T0,
    T1
  );
}

function seedStep(db: SqlDatabase, runId: string, seq: number, status: 'running' | 'completed' | 'failed'): void {
  db.prepare(
    `INSERT INTO run_steps (run_id, seq, kind, title, status, detail_json, started_at, ended_at)
     VALUES (?, ?, 'command', ?, ?, '{}', ?, ?)`
  ).run(runId, seq, `步骤 ${seq}`, status, T0, status === 'running' ? null : T1);
}

function seedApproval(db: SqlDatabase, id: string, goalId: string, taskId: string): void {
  db.prepare(
    `INSERT INTO approvals
       (id, goal_id, task_id, title, type, requester_actor_type, requester_id, requester_name,
        project_name, status, action_summary, reason, commit_hash, created_at, updated_at)
     VALUES (?, ?, ?, '运行审批：powershell', '高危脚本', 'SYSTEM', 'be504b', '测试执行者',
             'BE-504b 项目', '待审批', '执行 powershell', '测试审批', 'abc1234', ?, ?)`
  ).run(id, goalId, taskId, T0, T0);
}

function seedSplitSuggestion(db: SqlDatabase, id: string, goalId: string): void {
  const plan = {
    id: 'plan-be504b',
    intentSummary: '拆成两个任务',
    totalEstimatedTokens: 0,
    totalEstimatedCostRmb: 0,
    dispatched: false,
    steps: [],
  };
  db.prepare(
    `INSERT INTO split_suggestions
       (id, goal_id, plan_id, plan_json, reason, task_count, executor_count, usage_multiplier,
        status, created_at, decided_at)
     VALUES (?, ?, 'plan-be504b', ?, '规则判定：包含两个步骤', 2, 2, 1.5, 'accepted', ?, ?)`
  ).run(id, goalId, JSON.stringify(plan), T0, T1);
}

function emit(db: SqlDatabase, table: string, aggregateId: string, eventType: string, payload: Record<string, unknown> = {}): void {
  db.transaction(() => {
    appendStateEvent(db, table, {
      aggregateId,
      eventType,
      actorType: 'SYSTEM',
      actorId: 'be504b-test',
      payload,
    });
  });
}

function listCards(db: SqlDatabase, goalId: string): CardRow[] {
  return db
    .prepare(
      `SELECT seq, id, kind, ref_type, ref_id, message_json, payload_json
         FROM goal_messages WHERE goal_id = ? ORDER BY seq`
    )
    .all<CardRow>(goalId)
    .map((row) => ({ ...row, seq: Number(row.seq) }));
}

function cardsOfKind(db: SqlDatabase, goalId: string, kind: string): CardRow[] {
  return listCards(db, goalId).filter((row) => row.kind === kind);
}

function parsePayload(row: CardRow): Record<string, any> {
  return JSON.parse(row.payload_json);
}

function streamEvent(
  aggregateType: string,
  aggregateId: string,
  eventType: string,
  sequence: number
): StreamEvent {
  return {
    revision: sequence,
    aggregateType,
    aggregateId,
    goalId: null,
    eventType,
    sequence,
    actorType: 'SYSTEM',
    createdAt: new Date().toISOString(),
  };
}

function countingDatabase(inner: SqlDatabase): { db: SqlDatabase; sqls: string[] } {
  const sqls: string[] = [];
  return {
    sqls,
    db: {
      driver: inner.driver,
      exec: (sql) => inner.exec(sql),
      prepare(sql) {
        sqls.push(sql);
        return inner.prepare(sql);
      },
      transaction: (fn) => inner.transaction(fn),
      afterCommit: (fn) => inner.afterCommit(fn),
      close: () => inner.close(),
    },
  };
}

async function withConversationApi(service: ConversationService, fn: (api: ConversationApi) => Promise<void>): Promise<void> {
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
    await fn(async (pathname, init = {}) => {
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
        /* 非 JSON 响应保留原文 */
      }
      return { status: res.status, body: parsed };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('卡片：拆分/派发/步骤摘要/审批/完成/错误六类落库，重复事件与重启后仍幂等', () => {
  const db = openDatabase(':memory:');
  try {
    runMigrations(db);
    const hub = new EventHub(db);
    createOutbox(db, hub);
    const cards = createConversationCards({ db, hub });
    cards.start();

    const { goalId, taskId } = seedProjectGoalTask(db);
    seedSplitSuggestion(db, 'split-be504b', goalId);
    seedRun(db, {
      id: 'run-ok-be504b',
      taskId,
      goalId,
      status: '已完成',
      outcome: 'succeeded',
      exitCode: 0,
      durationMs: 5000,
    });
    seedStep(db, 'run-ok-be504b', 1, 'completed');
    seedStep(db, 'run-ok-be504b', 2, 'completed');
    seedRun(db, {
      id: 'run-err-be504b',
      taskId,
      goalId,
      status: '已终止',
      outcome: 'failed',
      failureReason: '编译失败',
      exitCode: 1,
      durationMs: 2000,
    });
    seedStep(db, 'run-err-be504b', 1, 'failed');
    seedApproval(db, 'app-be504b', goalId, taskId);

    emit(db, 'goal_state_events', goalId, 'goal.split_accepted', {
      suggestionId: 'split-be504b',
      createdTaskIds: [taskId],
    });
    emit(db, 'run_state_events', 'run-ok-be504b', 'run.queued', { priority: 0, queuePosition: 1 });
    emit(db, 'run_state_events', 'run-ok-be504b', 'run.started', { adapterId: 'fake', branch: 'nexus/be504b' });
    emit(db, 'run_state_events', 'run-ok-be504b', 'run.succeeded', { reason: null, exitCode: 0 });
    emit(db, 'run_state_events', 'run-err-be504b', 'run.queued', { priority: 0, queuePosition: 1 });
    emit(db, 'run_state_events', 'run-err-be504b', 'run.failed', { reason: '编译失败', exitCode: 1 });
    emit(db, 'approval_state_events', 'app-be504b', 'approval.created', { revision: 1 });
    db.prepare(
      `UPDATE approvals SET status = '已批准', decision_comment = '同意', decided_at = ?, updated_at = ? WHERE id = ?`
    ).run(T1, T1, 'app-be504b');
    emit(db, 'approval_state_events', 'app-be504b', 'approval.decided', { decision: '已批准' });

    const split = cardsOfKind(db, goalId, 'split');
    assert.equal(split.length, 1);
    assert.equal(parsePayload(split[0]).status, 'accepted');
    assert.equal(parsePayload(split[0]).suggestionId, 'split-be504b');

    const dispatch = cardsOfKind(db, goalId, 'dispatch');
    assert.equal(dispatch.length, 2);
    const okDispatch = dispatch.find((row) => row.ref_id === 'run-ok-be504b')!;
    assert.equal(parsePayload(okDispatch).status, '已完成');
    assert.equal(parsePayload(okDispatch).queuePosition, 1);
    assert.equal(okDispatch.ref_type, 'run');

    const summaries = cardsOfKind(db, goalId, 'step_summary');
    assert.equal(summaries.length, 2);
    const okSummary = summaries.find((row) => row.ref_id === 'run-ok-be504b')!;
    assert.equal(parsePayload(okSummary).total, 2);
    assert.equal(parsePayload(okSummary).completed, 2);

    const approvals = cardsOfKind(db, goalId, 'approval');
    assert.equal(approvals.length, 1);
    assert.equal(parsePayload(approvals[0]).status, '已批准');

    const completions = cardsOfKind(db, goalId, 'completion');
    assert.equal(completions.length, 1);
    assert.equal(parsePayload(completions[0]).outcome, 'succeeded');
    assert.equal(parsePayload(completions[0]).durationMs, 5000);

    const errors = cardsOfKind(db, goalId, 'error');
    assert.equal(errors.length, 1);
    assert.equal(parsePayload(errors[0]).failureReason, '编译失败');

    const before = listCards(db, goalId);
    assert.equal(before.length, 8);
    const beforeIds = before.map((row) => row.id).sort();

    emit(db, 'goal_state_events', goalId, 'goal.split_accepted', {
      suggestionId: 'split-be504b',
      createdTaskIds: [taskId],
    });
    emit(db, 'run_state_events', 'run-ok-be504b', 'run.succeeded', { reason: null, exitCode: 0 });
    emit(db, 'approval_state_events', 'app-be504b', 'approval.decided', { decision: '已批准' });
    assert.deepEqual(
      listCards(db, goalId)
        .map((row) => row.id)
        .sort(),
      beforeIds,
      '同一来源重复投影不得新增卡片'
    );

    cards.stop();
    const restarted = createConversationCards({ db, hub });
    restarted.start();
    emit(db, 'run_state_events', 'run-err-be504b', 'run.failed', { reason: '编译失败', exitCode: 1 });
    assert.equal(listCards(db, goalId).length, 8, '重启后重放仍按业务键落回同一行');
    restarted.stop();
  } finally {
    db.close();
  }
});

test('卡片：stop 后事件不再触发数据库访问，也不新增消息', () => {
  const raw = openDatabase(':memory:');
  try {
    runMigrations(raw);
    const hub = new EventHub(raw);
    createOutbox(raw, hub);
    const { goalId, taskId } = seedProjectGoalTask(raw);
    seedRun(raw, {
      id: 'run-stop-be504b',
      taskId,
      goalId,
      status: '等待中',
      outcome: null,
    });

    const counted = countingDatabase(raw);
    const cards = createConversationCards({ db: counted.db, hub });
    cards.start();
    hub.publish(streamEvent('run', 'run-stop-be504b', 'run.queued', 1));
    assert.ok(counted.sqls.length > 0, 'start 后事件应回读数据库');
    assert.equal(listCards(raw, goalId).length, 1);

    cards.stop();
    const preparesAfterStop = counted.sqls.length;
    hub.publish(streamEvent('run', 'run-stop-be504b', 'run.started', 2));
    assert.equal(counted.sqls.length, preparesAfterStop, 'stop 后不得再访问数据库');
    assert.equal(listCards(raw, goalId).length, 1, 'stop 后不得再新增卡片');
  } finally {
    raw.close();
  }
});

class ControlledSession implements AgentSession {
  readonly pid = null;
  readonly sessionRef = 'sess-be504b';
  readonly steered: string[] = [];
  private release!: () => void;
  private readonly gate = new Promise<void>((resolve) => {
    this.release = resolve;
  });

  constructor(private readonly supportsSteer: boolean) {}

  async *events(): AsyncIterable<AgentEvent> {
    yield { sequence: 1, type: 'turn.status', at: T0, payload: { status: 'started' } };
    await this.gate;
    yield { sequence: 2, type: 'turn.status', at: T1, payload: { status: 'completed', exitCode: 0 } };
  }

  async steer(text: string): Promise<void> {
    if (!this.supportsSteer) {
      throw new AgentAdapterError('AGENT_UNSUPPORTED', 'ControlledSession 不支持 steer');
    }
    this.steered.push(text);
  }

  async interrupt(): Promise<void> {}

  async stop(_reason: StopReason): Promise<{ leaked: number[] }> {
    this.finish();
    return { leaked: [] };
  }

  finish(): void {
    this.release();
  }
}

function capabilities(steer: boolean): AgentCapabilities {
  return {
    headless: true,
    customGateway: true,
    structuredEvents: true,
    approvalControl: true,
    loginDetection: true,
    worktreeCompatible: true,
    processTreeKill: true,
    steer,
    usage: true,
    resume: true,
  };
}

class ControlledAdapter implements AgentAdapter {
  readonly id = 'codex-cli' as const;
  readonly displayName = 'Controlled Codex';
  readonly capabilities: AgentCapabilities;

  constructor(private readonly session: ControlledSession, steer: boolean) {
    this.capabilities = capabilities(steer);
  }

  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const out = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.capabilities) as Array<keyof AgentCapabilities>) {
      out[key] = { status: 'verified', evidence: 'BE-504b test' };
    }
    return out;
  }

  async detect(): Promise<AgentDetectResult> {
    return { installed: true, loginState: 'unknown' };
  }

  async createSession(_opts: AgentStartOptions & { hooks: SessionHooks }): Promise<AgentSession> {
    return this.session;
  }
}

function createRunRig(session: ControlledSession, steer: boolean) {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const settings = createSettingsService(db);
  const budget = createBudgetService(db, settings);
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => 2);
  const adapter = new ControlledAdapter(session, steer);
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    worktrees: null,
    adapterFactory: () => adapter,
    queueTimeoutMs: 0,
  });
  return {
    db,
    runs,
    async close() {
      await runs.drain();
      db.close();
    },
  };
}

async function waitForRunStatus(
  db: SqlDatabase,
  runId: string,
  status: string,
  timeoutMs = 3000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = db.prepare('SELECT status FROM runs WHERE id = ?').get<{ status: string }>(runId);
    if (row?.status === status) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`运行 ${runId} 未在 ${timeoutMs}ms 内进入 ${status}`);
}

test('POST messages：运行中 steer、能力不支持降级下一轮、不存在 run 明确 404', async () => {
  const okSession = new ControlledSession(true);
  const okRig = createRunRig(okSession, true);
  try {
    const { goalId, taskId } = seedProjectGoalTask(okRig.db);
    const run = okRig.runs.start({ taskId, commit: 'abc1234' }, ACTOR);
    await waitForRunStatus(okRig.db, run.id, '运行中');

    const service = createConversationService(okRig.db, {
      steerRun: (runId, text) => okRig.runs.steer(runId, text),
    });
    await withConversationApi(service, async (api) => {
      const res = await api(`/api/v1/conversations/${goalId}/messages`, {
        method: 'POST',
        json: { content: '请先补单元测试' },
      });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.delivery, 'steer');
      assert.equal(res.body.data.runId, run.id);
      assert.deepEqual(okSession.steered, ['请先补单元测试']);

      const beforeMissing = okRig.db
        .prepare('SELECT COUNT(*) AS n FROM goal_messages WHERE goal_id = ?')
        .get<{ n: number }>(goalId)!.n;
      const missing = await api(`/api/v1/conversations/${goalId}/messages`, {
        method: 'POST',
        json: { content: '目标运行不存在', runId: 'run-missing' },
      });
      assert.equal(missing.status, 404);
      assert.equal(missing.body.code, 40400);
      assert.match(missing.body.message, /运行不存在：run-missing/);
      assert.equal(
        okRig.db.prepare('SELECT COUNT(*) AS n FROM goal_messages WHERE goal_id = ?').get<{ n: number }>(goalId)!.n,
        beforeMissing,
        '不存在的 run 不得落消息'
      );
    });
    await assert.rejects(
      () => okRig.runs.steer('run-missing', 'hello'),
      (err: unknown) => err instanceof DomainError && err.code === ApiStatusCode.NOT_FOUND && /运行不存在/.test(err.message)
    );

    okSession.finish();
    await okRig.runs.waitFor(run.id);
  } finally {
    await okRig.close();
  }

  const noSteerSession = new ControlledSession(false);
  const noSteerRig = createRunRig(noSteerSession, false);
  try {
    const { goalId, taskId } = seedProjectGoalTask(noSteerRig.db);
    const run = noSteerRig.runs.start({ taskId, commit: 'abc1234' }, ACTOR);
    await waitForRunStatus(noSteerRig.db, run.id, '运行中');

    const service = createConversationService(noSteerRig.db, {
      steerRun: (runId, text) => noSteerRig.runs.steer(runId, text),
    });
    await withConversationApi(service, async (api) => {
      const res = await api(`/api/v1/conversations/${goalId}/messages`, {
        method: 'POST',
        json: { content: '能力不支持时排入下一轮' },
      });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.delivery, 'next_turn');
      assert.equal(res.body.data.runId, run.id);
      assert.match(res.body.data.notice, /暂不支持运行中追加指令/);
      assert.deepEqual(noSteerSession.steered, []);
      assert.equal(
        noSteerRig.db.prepare('SELECT COUNT(*) AS n FROM goal_messages WHERE goal_id = ?').get<{ n: number }>(goalId)!.n,
        1,
        '降级下一轮时消息仍需落库'
      );
    });

    noSteerSession.finish();
    await noSteerRig.runs.waitFor(run.id);
  } finally {
    await noSteerRig.close();
  }
});

test('listGoals：任务查询改为一次 IN，查询次数不随目标数增长', () => {
  const db = openDatabase(':memory:');
  try {
    runMigrations(db);
    const first = seedProjectGoalTask(db, { title: '单目标' });
    seedMoreTasks(db, first.goalId, first.projectId, 3);

    const counted = countingDatabase(db);
    const service = createConversationService(counted.db);
    counted.sqls.length = 0;
    const onePage = service.listGoals({}, { page: 1, pageSize: 100 });
    assert.equal(onePage.items.length, 1);
    assert.equal(onePage.items[0]?.goalTaskIds?.length, 4);
    const oneGoalTaskQueries = counted.sqls.filter((sql) => /FROM tasks/i.test(sql)).length;

    for (let i = 0; i < 24; i += 1) {
      const seeded = seedProjectGoalTask(db, { title: `目标 ${i}` });
      seedMoreTasks(db, seeded.goalId, seeded.projectId, 1);
    }

    counted.sqls.length = 0;
    const manyPage = service.listGoals({}, { page: 1, pageSize: 100 });
    assert.equal(manyPage.items.length, 25);
    const manyGoalTaskQueries = counted.sqls.filter((sql) => /FROM tasks/i.test(sql)).length;
    assert.equal(oneGoalTaskQueries, 1, '单目标页只允许一次任务查询');
    assert.equal(manyGoalTaskQueries, 1, '25 个目标仍只允许一次任务查询');
    assert.equal(manyGoalTaskQueries, oneGoalTaskQueries);
    assert.equal(
      counted.sqls.filter((sql) => /FROM tasks\s+WHERE goal_id = \?/i.test(sql)).length,
      0,
      '不得回退到逐目标查询'
    );
  } finally {
    db.close();
  }
});
