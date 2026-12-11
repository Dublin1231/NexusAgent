import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { SqliteDriverPreference } from '../config';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { EventHub } from '../events/eventHub';
import { createOutbox } from '../events/outbox';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { DomainError } from '../errors';
import { createAdapterRegistry } from '../agents/registry';
import type {
  AgentAdapter,
  AgentAdapterId,
  AgentCapabilities,
  AgentDetectResult,
  AgentEvent,
  AgentSession,
  AgentStartOptions,
  CapabilityVerificationEntry,
  PermissionDecision,
  PermissionRequest,
  SessionHooks,
  StopReason,
} from '../agents/types';
import { AgentAdapterError } from '../agents/types';
import { createBudgetService } from '../services/budgetService';
import { createDomainService } from '../services/domainService';
import { createEvidenceService } from '../services/evidenceService';
import { createInboxService, CODEX_COMMAND_GATE_MESSAGE } from '../services/inboxService';
import { createNotificationService } from '../services/notificationService';
import { createRunQueryService } from '../services/runQueryService';
import { createRunService } from '../services/runService';
import { createSettingsService } from '../services/settingsService';
import { SlotService } from '../services/slotService';
import { createM3Router } from '../routes/m3Routes';
import { attachErrorHandler } from '../app';

const DRIVER = (process.env.NEXUS_SQLITE_DRIVER as SqliteDriverPreference | undefined) ?? 'auto';
const USER = { type: 'USER' as const, id: 'u-be508b', name: 'BE-508b 测试用户' };
const AT = '2026-12-11T08:00:00.000Z';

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

const CAPABILITIES_CODEX_NO_PTK = {
  'codex-cli': {
    capabilities: {
      processTreeKill: { status: 'unverified' },
      resume: { status: 'verified' },
      supportsNativeResume: true,
    },
  },
  'claude-code': CAPABILITIES_OK['claude-code'],
};

const CAPABILITIES_NO_NATIVE_RESUME = {
  'codex-cli': {
    capabilities: {
      processTreeKill: { status: 'verified' },
      resume: { status: 'verified' },
      supportsNativeResume: false,
    },
  },
  'claude-code': CAPABILITIES_OK['claude-code'],
};

const ALL_CAPABILITIES: AgentCapabilities = {
  headless: true,
  customGateway: true,
  structuredEvents: true,
  approvalControl: true,
  loginDetection: true,
  worktreeCompatible: true,
  processTreeKill: true,
  steer: true,
  usage: true,
  resume: true,
};

class StubSession implements AgentSession {
  readonly stopReasons: StopReason[] = [];

  constructor(
    readonly pid: number | null,
    readonly sessionRef: string | null,
    private readonly eventsList: AgentEvent[]
  ) {}

  async *events(): AsyncIterable<AgentEvent> {
    for (const ev of this.eventsList) yield ev;
  }

  async steer(): Promise<void> {}

  async interrupt(): Promise<void> {}

  async stop(reason: StopReason): Promise<{ leaked: number[] }> {
    this.stopReasons.push(reason);
    return { leaked: [] };
  }
}

class StubAdapter implements AgentAdapter {
  readonly displayName = 'BE-508b Stub';
  readonly capabilities = ALL_CAPABILITIES;
  calls = 0;
  lastOpts: (AgentStartOptions & { hooks: SessionHooks }) | null = null;

  constructor(
    readonly id: AgentAdapterId,
    private readonly behavior:
      | { kind: 'session'; session: AgentSession }
      | { kind: 'throw'; error: Error }
  ) {}

  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const out = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.capabilities) as Array<keyof AgentCapabilities>) {
      out[key] = { status: 'verified', evidence: 'BE508B' };
    }
    return out;
  }

  async detect(): Promise<AgentDetectResult> {
    return { installed: true, loginState: 'unknown' };
  }

  async createSession(opts: AgentStartOptions & { hooks: SessionHooks }): Promise<AgentSession> {
    this.calls += 1;
    this.lastOpts = opts;
    if (this.behavior.kind === 'throw') throw this.behavior.error;
    return this.behavior.session;
  }
}

class ApprovalAdapter implements AgentAdapter {
  readonly id = 'codex-cli' as const;
  readonly displayName = 'BE-508b Approval';
  readonly capabilities = ALL_CAPABILITIES;
  readonly decisions: PermissionDecision[] = [];

  constructor(private readonly permission: PermissionRequest) {}

  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const out = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.capabilities) as Array<keyof AgentCapabilities>) {
      out[key] = { status: 'verified', evidence: 'BE508B' };
    }
    return out;
  }

  async detect(): Promise<AgentDetectResult> {
    return { installed: true, loginState: 'unknown' };
  }

  async createSession(opts: AgentStartOptions & { hooks: SessionHooks }): Promise<AgentSession> {
    const decisions = this.decisions;
    const permission = this.permission;
    return {
      pid: 23001,
      sessionRef: 'sess-approval',
      async *events(): AsyncIterable<AgentEvent> {
        yield { sequence: 1, type: 'turn.status', at: AT, payload: { status: 'started' } };
        const decision = await opts.hooks.onPermissionRequest(permission);
        decisions.push(decision);
        yield {
          sequence: 2,
          type: 'permission.resolved',
          at: AT,
          payload: { callId: permission.callId, decision },
        };
        yield { sequence: 3, type: 'turn.status', at: AT, payload: { status: 'completed', exitCode: 0 } };
      },
      async steer(): Promise<void> {},
      async interrupt(): Promise<void> {},
      async stop(): Promise<{ leaked: number[] }> {
        return { leaked: [] };
      },
    };
  }
}

interface Rig {
  db: SqlDatabase;
  runs: ReturnType<typeof createRunService>;
  slots: SlotService;
  domain: ReturnType<typeof createDomainService>;
  runQueries: ReturnType<typeof createRunQueryService>;
  close: () => Promise<void>;
}

function createRig(options: {
  adapter: AgentAdapter | null;
  rawCapabilities?: Record<string, unknown>;
  limit?: number;
  injectGate?: boolean;
}): Rig {
  const db = openDatabase(':memory:', DRIVER);
  runMigrations(db);
  const hub = new EventHub(db);
  createOutbox(db, hub);
  const settings = createSettingsService(db);
  const budget = createBudgetService(db, settings);
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => options.limit ?? 2);
  const domain = createDomainService(db);
  const notifications = createNotificationService(db);
  const registry = createAdapterRegistry({ rawCapabilities: options.rawCapabilities ?? CAPABILITIES_OK });
  const inbox = createInboxService({ db, registry, domain, notifications });
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    adapterFactory: options.adapter ? () => options.adapter! : null,
    worktrees: null,
    queueTimeoutMs: 0,
    ...(options.injectGate === false ? {} : { assertRunResumeAllowed: inbox.assertRunResumeAllowed }),
  });
  const runQueries = createRunQueryService({ db, dispatcher: { queuePositionOf: () => 0 } });
  return {
    db,
    runs,
    slots,
    domain,
    runQueries,
    close: async () => {
      await runs.drain();
      db.close();
    },
  };
}

let seedSeq = 0;

function seedTask(
  db: SqlDatabase,
  options: { isGit?: boolean; approvalMode?: 'on_request' | 'full_access' } = {}
): { projectId: string; goalId: string; taskId: string; directory: string } {
  seedSeq += 1;
  const projectId = `p508b-${seedSeq}`;
  const goalId = `g508b-${seedSeq}`;
  const taskId = `t508b-${seedSeq}`;
  const directory = path.join(os.tmpdir(), 'nexus-be508b', String(seedSeq));
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'BE-508b 项目', ?, ?, 'main', 'abc1234', 'main', 'abc1234', ?, ?)`
  ).run(projectId, directory, options.isGit ? 1 : 0, AT, AT);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, approval_mode, created_at, updated_at)
     VALUES (?, ?, 'BE-508b 目标', 'Do work', 'single', 'codex-cli', 'gpt-5', 'single', 'codex-cli', 'idle', 'single', ?, ?, ?)`
  ).run(goalId, projectId, options.approvalMode ?? 'on_request', AT, AT);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, branch, created_at, updated_at)
     VALUES (?, ?, ?, '1.', 'BE-508b 任务', '续接与投影测试', '进行中', 'nexus/be508b', ?, ?)`
  ).run(taskId, goalId, projectId, AT, AT);
  return { projectId, goalId, taskId, directory };
}

function insertWorktree(
  db: SqlDatabase,
  input: { id: string; taskId: string; goalId: string; projectId: string; path: string; status?: string }
): void {
  db.prepare(
    `INSERT INTO worktrees (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'main', 'abc1234', ?, ?, ?)`
  ).run(
    input.id,
    input.taskId,
    input.goalId,
    input.projectId,
    input.path,
    `nexus/${input.id}`,
    input.status ?? 'ready',
    AT,
    AT
  );
}

function insertRun(
  db: SqlDatabase,
  input: {
    id: string;
    taskId: string;
    goalId: string;
    adapterId: string;
    status: string;
    outcome: string | null;
    sessionRef?: string | null;
    cwd?: string | null;
    worktreeId?: string | null;
    pid?: number | null;
    willExecuteCommand?: number | null;
    startedAt?: string | null;
    endedAt?: string | null;
  }
): void {
  db.prepare(
    `INSERT INTO runs (
       id, task_id, goal_id, adapter_id, status, outcome, failure_reason, commit_ref, priority, pid,
       queued_at, started_at, ended_at, version, created_at, updated_at,
       approval_mode, session_ref, worktree_id, cwd, will_execute_command
     ) VALUES (?, ?, ?, ?, ?, ?, NULL, 'abc1234', 0, ?, ?, ?, ?, 1, ?, ?, 'on_request', ?, ?, ?, ?)`
  ).run(
    input.id,
    input.taskId,
    input.goalId,
    input.adapterId,
    input.status,
    input.outcome,
    input.pid ?? null,
    input.startedAt ?? '2026-12-11T07:00:00.000Z',
    input.startedAt ?? '2026-12-11T07:00:00.000Z',
    input.endedAt ?? '2026-12-11T07:10:00.000Z',
    AT,
    AT,
    input.sessionRef ?? null,
    input.worktreeId ?? null,
    input.cwd ?? null,
    input.willExecuteCommand ?? 0
  );
}

function stateEvents(db: SqlDatabase, runId: string): Array<{ event_type: string; actor_type: string }> {
  return db
    .prepare('SELECT event_type, actor_type FROM run_state_events WHERE aggregate_id = ? ORDER BY id')
    .all<{ event_type: string; actor_type: string }>(runId);
}

function completedEvents(): AgentEvent[] {
  return [
    { sequence: 1, type: 'turn.status', at: AT, payload: { status: 'started' } },
    {
      sequence: 2,
      type: 'item.started',
      at: AT,
      payload: { itemId: 'post-resume-1', kind: 'command', title: '续接后执行' },
    },
    {
      sequence: 3,
      type: 'item.completed',
      at: AT,
      payload: { itemId: 'post-resume-1', kind: 'command', status: 'completed' },
    },
    { sequence: 4, type: 'turn.status', at: AT, payload: { status: 'completed', exitCode: 0 } },
  ];
}

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`等待超时：${label}`);
}

test('BE-508b 续接：复用原 run/cwd/sessionRef，写 run.resumed 且不重复 run.started', async () => {
  const session = new StubSession(424242, 'sess-new', completedEvents());
  const adapter = new StubAdapter('codex-cli', { kind: 'session', session });
  const rig = createRig({ adapter });
  try {
    const seed = seedTask(rig.db);
    insertWorktree(rig.db, {
      id: 'wt-ok',
      taskId: seed.taskId,
      goalId: seed.goalId,
      projectId: seed.projectId,
      path: seed.directory,
    });
    insertRun(rig.db, {
      id: 'run-ok',
      taskId: seed.taskId,
      goalId: seed.goalId,
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      sessionRef: 'sess-old',
      cwd: seed.directory,
      worktreeId: 'wt-ok',
      pid: process.pid,
    });
    const before = rig.db
      .prepare('SELECT started_at, cwd FROM runs WHERE id = ?')
      .get<{ started_at: string; cwd: string }>('run-ok')!;
    rig.db
      .prepare(
        `INSERT INTO run_steps (run_id, seq, kind, title, status, detail_json, started_at, ended_at)
         VALUES ('run-ok', 7, 'message', '中断前步骤', 'completed', '{}', ?, ?)`
      )
      .run(AT, AT);

    const dto = rig.runs.resume('run-ok', USER);
    assert.equal(dto.status, '运行中');
    await rig.runs.waitFor('run-ok');

    const after = rig.db
      .prepare('SELECT started_at, cwd, pid, session_ref FROM runs WHERE id = ?')
      .get<{ started_at: string; cwd: string; pid: number; session_ref: string }>('run-ok')!;
    assert.equal(after.started_at, before.started_at);
    assert.equal(after.cwd, before.cwd);
    assert.equal(after.pid, 424242);
    assert.equal(after.session_ref, 'sess-new');
    assert.equal(adapter.lastOpts?.task.workdir, seed.directory);
    assert.equal(adapter.lastOpts?.resumeSessionRef, 'sess-old');
    assert.equal(adapter.lastOpts?.approvalMode, 'on_request');
    assert.equal(rig.runs.get('run-ok').status, '已完成');
    assert.equal(
      rig.db.prepare('SELECT COUNT(*) AS n FROM runs').get<{ n: number }>()!.n,
      1,
      '续接不得新建 run'
    );
    const steps = rig.db
      .prepare('SELECT seq, title FROM run_steps WHERE run_id = ? ORDER BY seq')
      .all<{ seq: number; title: string }>('run-ok');
    assert.equal(steps[0].seq, 7);
    assert.equal(steps[0].title, '中断前步骤');
    assert.equal(steps[1].seq, 8);
    assert.equal(steps[1].title, '续接后执行');

    const events = stateEvents(rig.db, 'run-ok');
    assert.equal(events.filter((ev) => ev.event_type === 'run.started').length, 0);
    const resumed = events.filter((ev) => ev.event_type === 'run.resumed');
    assert.equal(resumed.length, 1);
    assert.equal(resumed[0].actor_type, 'USER');
  } finally {
    await rig.close();
  }
});

test('BE-508b 续接：failed/cancelled/succeeded 与非 interrupted 均拒绝，不调用适配器', async () => {
  const adapter = new StubAdapter('codex-cli', {
    kind: 'session',
    session: new StubSession(1, 'sess', completedEvents()),
  });
  const rig = createRig({ adapter });
  try {
    const seed = seedTask(rig.db);
    insertWorktree(rig.db, {
      id: 'wt-states',
      taskId: seed.taskId,
      goalId: seed.goalId,
      projectId: seed.projectId,
      path: seed.directory,
    });
    const cases: Array<{ id: string; status: string; outcome: string | null }> = [
      { id: 'run-failed', status: '已终止', outcome: 'failed' },
      { id: 'run-cancelled', status: '已终止', outcome: 'cancelled' },
      { id: 'run-succeeded', status: '已完成', outcome: 'succeeded' },
      { id: 'run-running', status: '运行中', outcome: null },
    ];
    for (const c of cases) {
      insertRun(rig.db, {
        id: c.id,
        taskId: seed.taskId,
        goalId: seed.goalId,
        adapterId: 'codex-cli',
        status: c.status,
        outcome: c.outcome,
        sessionRef: 'sess',
        cwd: seed.directory,
        worktreeId: 'wt-states',
        pid: process.pid,
      });
      assert.throws(
        () => rig.runs.resume(c.id, USER),
        (err: unknown) =>
          err instanceof DomainError &&
          err.code === ApiStatusCode.CONFLICT &&
          /运行不是「已终止 · 应用关闭时中断」状态/.test(err.message),
        `${c.id} 应被状态门禁拒绝`
      );
    }
    assert.equal(adapter.calls, 0);
  } finally {
    await rig.close();
  }
});

test('BE-508b 续接：运行不存在返回 40400', async () => {
  const adapter = new StubAdapter('codex-cli', {
    kind: 'session',
    session: new StubSession(1, 'sess', completedEvents()),
  });
  const rig = createRig({ adapter });
  try {
    assert.throws(
      () => rig.runs.resume('run-missing', USER),
      (err: unknown) => err instanceof DomainError && err.code === ApiStatusCode.NOT_FOUND
    );
    assert.equal(adapter.calls, 0);
  } finally {
    await rig.close();
  }
});

test('BE-508b 门禁：唯一 pid 仍存活不足以续接，缺 session_ref 仍返回 40900', async () => {
  const adapter = new StubAdapter('codex-cli', {
    kind: 'session',
    session: new StubSession(1, 'sess', completedEvents()),
  });
  const rig = createRig({ adapter });
  try {
    const seed = seedTask(rig.db);
    insertWorktree(rig.db, {
      id: 'wt-no-session',
      taskId: seed.taskId,
      goalId: seed.goalId,
      projectId: seed.projectId,
      path: seed.directory,
    });
    insertRun(rig.db, {
      id: 'run-no-session',
      taskId: seed.taskId,
      goalId: seed.goalId,
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      sessionRef: null,
      cwd: seed.directory,
      worktreeId: 'wt-no-session',
      pid: process.pid,
    });
    assert.throws(
      () => rig.runs.resume('run-no-session', USER),
      (err: unknown) =>
        err instanceof DomainError &&
        err.code === ApiStatusCode.CONFLICT &&
        /session_ref/.test(err.message)
    );
    assert.equal(adapter.calls, 0);
  } finally {
    await rig.close();
  }
});

test('BE-508b 42230：Codex 命令类任务原样返回后端 message，Claude 不受影响', async () => {
  const codexAdapter = new StubAdapter('codex-cli', {
    kind: 'session',
    session: new StubSession(1, 'sess', completedEvents()),
  });
  const codexRig = createRig({ adapter: codexAdapter, rawCapabilities: CAPABILITIES_CODEX_NO_PTK });
  try {
    const seed = seedTask(codexRig.db);
    insertWorktree(codexRig.db, {
      id: 'wt-codex-gate',
      taskId: seed.taskId,
      goalId: seed.goalId,
      projectId: seed.projectId,
      path: seed.directory,
    });
    insertRun(codexRig.db, {
      id: 'run-codex-gate',
      taskId: seed.taskId,
      goalId: seed.goalId,
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      sessionRef: 'sess-codex',
      cwd: seed.directory,
      worktreeId: 'wt-codex-gate',
      pid: process.pid,
      willExecuteCommand: 1,
    });
    assert.throws(
      () => codexRig.runs.resume('run-codex-gate', USER),
      (err: unknown) =>
        err instanceof DomainError &&
        err.code === ApiStatusCode.CAPABILITY_GATE_FAILED &&
        err.message === CODEX_COMMAND_GATE_MESSAGE
    );
    assert.equal(codexAdapter.calls, 0);
    assert.equal(codexRig.runs.get('run-codex-gate').outcome, 'interrupted');
  } finally {
    await codexRig.close();
  }

  const claudeAdapter = new StubAdapter('claude-code', {
    kind: 'session',
    session: new StubSession(2, 'sess-claude-new', completedEvents()),
  });
  const claudeRig = createRig({ adapter: claudeAdapter, rawCapabilities: CAPABILITIES_CODEX_NO_PTK });
  try {
    const seed = seedTask(claudeRig.db);
    insertWorktree(claudeRig.db, {
      id: 'wt-claude-gate',
      taskId: seed.taskId,
      goalId: seed.goalId,
      projectId: seed.projectId,
      path: seed.directory,
    });
    insertRun(claudeRig.db, {
      id: 'run-claude-gate',
      taskId: seed.taskId,
      goalId: seed.goalId,
      adapterId: 'claude-code',
      status: '已终止',
      outcome: 'interrupted',
      sessionRef: 'sess-claude',
      cwd: seed.directory,
      worktreeId: 'wt-claude-gate',
      pid: process.pid,
      willExecuteCommand: 1,
    });
    claudeRig.runs.resume('run-claude-gate', USER);
    await claudeRig.runs.waitFor('run-claude-gate');
    assert.equal(claudeAdapter.calls, 1);
    assert.equal(claudeRig.runs.get('run-claude-gate').status, '已完成');
  } finally {
    await claudeRig.close();
  }
});

test('BE-508b 42230：supportsNativeResume=false 与未注入门禁均 fail-closed', async () => {
  const nativeAdapter = new StubAdapter('codex-cli', {
    kind: 'session',
    session: new StubSession(1, 'sess', completedEvents()),
  });
  const nativeRig = createRig({ adapter: nativeAdapter, rawCapabilities: CAPABILITIES_NO_NATIVE_RESUME });
  try {
    const seed = seedTask(nativeRig.db);
    insertWorktree(nativeRig.db, {
      id: 'wt-no-native',
      taskId: seed.taskId,
      goalId: seed.goalId,
      projectId: seed.projectId,
      path: seed.directory,
    });
    insertRun(nativeRig.db, {
      id: 'run-no-native',
      taskId: seed.taskId,
      goalId: seed.goalId,
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      sessionRef: 'sess',
      cwd: seed.directory,
      worktreeId: 'wt-no-native',
    });
    assert.throws(
      () => nativeRig.runs.resume('run-no-native', USER),
      (err: unknown) =>
        err instanceof DomainError &&
        err.code === ApiStatusCode.CAPABILITY_GATE_FAILED &&
        /supportsNativeResume=true/.test(err.message)
    );
  } finally {
    await nativeRig.close();
  }

  const aloneAdapter = new StubAdapter('codex-cli', {
    kind: 'session',
    session: new StubSession(1, 'sess', completedEvents()),
  });
  const aloneRig = createRig({ adapter: aloneAdapter, injectGate: false });
  try {
    const seed = seedTask(aloneRig.db);
    insertWorktree(aloneRig.db, {
      id: 'wt-alone',
      taskId: seed.taskId,
      goalId: seed.goalId,
      projectId: seed.projectId,
      path: seed.directory,
    });
    insertRun(aloneRig.db, {
      id: 'run-alone',
      taskId: seed.taskId,
      goalId: seed.goalId,
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      sessionRef: 'sess',
      cwd: seed.directory,
      worktreeId: 'wt-alone',
    });
    assert.throws(
      () => aloneRig.runs.resume('run-alone', USER),
      (err: unknown) =>
        err instanceof DomainError &&
        err.code === ApiStatusCode.CAPABILITY_GATE_FAILED &&
        /门禁未接入/.test(err.message)
    );
    assert.equal(aloneAdapter.calls, 0);
  } finally {
    await aloneRig.close();
  }
});

test('BE-508b 槽位：续接先排队，取得槽位后才创建会话，完成后释放', async () => {
  const adapter = new StubAdapter('codex-cli', {
    kind: 'session',
    session: new StubSession(7, 'sess-slot', completedEvents()),
  });
  const rig = createRig({ adapter, limit: 1 });
  try {
    const seed = seedTask(rig.db);
    insertWorktree(rig.db, {
      id: 'wt-slot',
      taskId: seed.taskId,
      goalId: seed.goalId,
      projectId: seed.projectId,
      path: seed.directory,
    });
    insertRun(rig.db, {
      id: 'run-slot',
      taskId: seed.taskId,
      goalId: seed.goalId,
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      sessionRef: 'sess-old',
      cwd: seed.directory,
      worktreeId: 'wt-slot',
    });
    const holder = await rig.slots.acquire('slot-holder');
    rig.runs.resume('run-slot', USER);
    assert.deepEqual(rig.slots.queuedIds, ['run-slot']);
    assert.equal(rig.slots.activeCount, 1);
    assert.equal(adapter.calls, 0);
    assert.throws(
      () => rig.runs.resume('run-slot', USER),
      (err: unknown) => err instanceof DomainError && err.code === ApiStatusCode.CONFLICT
    );
    holder.release();
    await rig.runs.waitFor('run-slot');
    assert.equal(adapter.calls, 1);
    assert.equal(rig.slots.activeCount, 0);
    assert.equal(rig.runs.get('run-slot').status, '已完成');
  } finally {
    await rig.close();
  }
});

test('BE-508b 续接失败：会话建立前失败恢复 interrupted，并写 run_steps 错误投影', async () => {
  const adapter = new StubAdapter('codex-cli', {
    kind: 'throw',
    error: new AgentAdapterError('AGENT_START_FAILED', '模拟续接启动失败'),
  });
  const rig = createRig({ adapter });
  try {
    const seed = seedTask(rig.db);
    insertWorktree(rig.db, {
      id: 'wt-fail',
      taskId: seed.taskId,
      goalId: seed.goalId,
      projectId: seed.projectId,
      path: seed.directory,
    });
    insertRun(rig.db, {
      id: 'run-fail-resume',
      taskId: seed.taskId,
      goalId: seed.goalId,
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      sessionRef: 'sess-old',
      cwd: seed.directory,
      worktreeId: 'wt-fail',
    });
    rig.runs.resume('run-fail-resume', USER);
    await rig.runs.waitFor('run-fail-resume');

    const run = rig.runs.get('run-fail-resume');
    assert.equal(run.status, '已终止');
    assert.equal(run.outcome, 'interrupted');
    assert.match(run.failureReason ?? '', /续接失败：模拟续接启动失败/);
    const steps = rig.runQueries.steps('run-fail-resume', { afterSeq: 0, limit: 100, kind: 'message', status: 'failed' });
    const errorStep = steps.items.find((step) => step.title === '运行错误');
    assert.ok(errorStep);
    assert.equal(errorStep.detail.stage, 'resume_failed');
    assert.match(String(errorStep.detail.reason), /模拟续接启动失败/);
  } finally {
    await rig.close();
  }
});

test('BE-508b run_steps：审批请求、批准结果与拒绝结果均可按 kind/status 查询', async () => {
  const permission: PermissionRequest = {
    callId: 'call-be508b-approve',
    tool: 'Bash',
    command: 'npm install lodash',
    raw: { source: 'be508b' },
  };
  const adapter = new ApprovalAdapter(permission);
  const rig = createRig({ adapter });
  try {
    const seed = seedTask(rig.db);
    const run = rig.runs.start({ taskId: seed.taskId, commit: 'abc1234' }, USER);
    await waitUntil(() => {
      const approval = rig.db.prepare('SELECT status FROM approvals WHERE run_id = ?').get<{ status: string }>(run.id);
      return approval?.status === '待审批' && rig.runs.get(run.id).status === '待人工干预';
    }, '审批单建单');

    const approval = rig.db.prepare('SELECT * FROM approvals WHERE run_id = ?').get<any>(run.id);
    const pendingSteps = rig.runQueries.steps(run.id, { afterSeq: 0, limit: 100, kind: 'tool', status: 'running' });
    const requestStep = pendingSteps.items.find((step) => step.detail.phase === 'approval_request');
    assert.ok(requestStep, '审批请求应写入 run_steps');
    assert.match(requestStep.title, /^审批请求：npm install lodash/);
    assert.equal(requestStep.detail.approvalId, approval.id);
    assert.equal(requestStep.detail.callId, permission.callId);
    assert.equal(requestStep.detail.actionKind, 'command');

    rig.domain.decideApproval(approval.id, { decision: '已批准', expectedVersion: Number(approval.version) }, USER);
    await rig.runs.waitFor(run.id);

    const approvedSteps = rig.runQueries.steps(run.id, { afterSeq: 0, limit: 100, kind: 'tool', status: 'completed' });
    const approved = approvedSteps.items.find((step) => step.detail.phase === 'approval_result');
    assert.ok(approved, '审批结果应写入 run_steps');
    assert.equal(approved.title, '审批结果：已批准');
    assert.equal(approved.detail.approvalId, approval.id);
    assert.equal(approved.detail.decision, 'allow');
    assert.equal(adapter.decisions[0]?.behavior, 'allow');
  } finally {
    await rig.close();
  }
});

test('BE-508b run_steps：permission.requested 自动放行与自动拒绝同样可查询', async () => {
  const allowAdapter = new ApprovalAdapter({
    callId: 'call-auto-allow',
    tool: 'Bash',
    command: 'npm test',
    raw: { source: 'be508b' },
  });
  const allowRig = createRig({ adapter: allowAdapter });
  try {
    const seed = seedTask(allowRig.db);
    const run = allowRig.runs.start({ taskId: seed.taskId, commit: 'abc1234' }, USER);
    await allowRig.runs.waitFor(run.id);
    const steps = allowRig.runQueries.steps(run.id, { afterSeq: 0, limit: 100, kind: 'tool' });
    const request = steps.items.find((step) => step.detail.phase === 'permission_request');
    assert.ok(request, '自动放行也要有 permission.requested 投影');
    assert.equal(request.status, 'completed');
    assert.equal(request.detail.decision, 'allow');
    assert.equal(request.detail.source, 'policy');
    assert.equal(typeof request.detail.ruleId, 'string');
    assert.notEqual(request.detail.ruleId, '');
  } finally {
    await allowRig.close();
  }

  const denyAdapter = new ApprovalAdapter({
    callId: 'call-auto-deny',
    tool: 'Bash',
    command: 'git push',
    raw: { source: 'be508b' },
  });
  const denyRig = createRig({ adapter: denyAdapter });
  try {
    const seed = seedTask(denyRig.db);
    const run = denyRig.runs.start({ taskId: seed.taskId, commit: 'abc1234' }, USER);
    await denyRig.runs.waitFor(run.id);
    const steps = denyRig.runQueries.steps(run.id, { afterSeq: 0, limit: 100, kind: 'tool', status: 'failed' });
    const request = steps.items.find((step) => step.detail.phase === 'permission_request');
    assert.ok(request, '自动拒绝也要有 permission.requested 投影');
    assert.equal(request.detail.decision, 'deny');
    assert.match(String(request.detail.message), /策略拒绝/);
  } finally {
    await denyRig.close();
  }
});

test('BE-508b run_steps：拒绝结果保留 message，运行级失败写错误步骤', async () => {
  const permission: PermissionRequest = {
    callId: 'call-be508b-deny',
    tool: 'Bash',
    command: 'npm install lodash',
    raw: { source: 'be508b' },
  };
  const adapter = new ApprovalAdapter(permission);
  const rig = createRig({ adapter });
  try {
    const seed = seedTask(rig.db);
    const run = rig.runs.start({ taskId: seed.taskId, commit: 'abc1234' }, USER);
    await waitUntil(() => {
      const approval = rig.db.prepare('SELECT status FROM approvals WHERE run_id = ?').get<{ status: string }>(run.id);
      return approval?.status === '待审批' && rig.runs.get(run.id).status === '待人工干预';
    }, '审批单建单（拒绝）');
    const approval = rig.db.prepare('SELECT * FROM approvals WHERE run_id = ?').get<any>(run.id);
    rig.domain.decideApproval(
      approval.id,
      { decision: '已拒绝', comment: '不允许新增依赖', expectedVersion: Number(approval.version) },
      USER
    );
    await rig.runs.waitFor(run.id);

    const deniedSteps = rig.runQueries.steps(run.id, { afterSeq: 0, limit: 100, kind: 'tool', status: 'failed' });
    const denied = deniedSteps.items.find((step) => step.detail.phase === 'approval_result');
    assert.ok(denied);
    assert.equal(denied.title, '审批结果：已拒绝');
    assert.equal(denied.detail.decision, 'deny');
    assert.equal(denied.detail.message, '不允许新增依赖');
    assert.equal(adapter.decisions[0]?.behavior, 'deny');
  } finally {
    await rig.close();
  }

  const failingAdapter = new StubAdapter('codex-cli', {
    kind: 'throw',
    error: new AgentAdapterError('AGENT_NOT_INSTALLED', '模拟未安装'),
  });
  const failRig = createRig({ adapter: failingAdapter });
  try {
    const seed = seedTask(failRig.db);
    const run = failRig.runs.start({ taskId: seed.taskId, commit: 'abc1234' }, USER);
    await failRig.runs.waitFor(run.id);
    const failedSteps = failRig.runQueries.steps(run.id, { afterSeq: 0, limit: 100, kind: 'message', status: 'failed' });
    const errorStep = failedSteps.items.find((step) => step.title === '运行错误');
    assert.ok(errorStep);
    assert.equal(errorStep.detail.phase, 'run_error');
    assert.equal(errorStep.detail.outcome, 'start_failed');
    assert.match(String(errorStep.detail.reason), /模拟未安装/);
  } finally {
    await failRig.close();
  }
});

async function withM3Router(
  runs: { resume: (id: string, actor: { type: string; id: string; name: string }) => unknown },
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const router = createM3Router({
    db: {} as SqlDatabase,
    evidence: {} as never,
    catalog: {} as never,
    budget: {} as never,
    settings: {} as never,
    usage: {} as never,
    runs: runs as never,
    dispatcher: {} as never,
    dataMode: 'real',
  });
  const app = express();
  app.use(express.json());
  app.use(router);
  attachErrorHandler(app);
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn(baseUrl);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function postJson(baseUrl: string, pathName: string): Promise<{ status: number; body: any }> {
  const res = await fetch(baseUrl + pathName, { method: 'POST' });
  return { status: res.status, body: await res.json() };
}

test('BE-508b 路由：POST /runs/:id/resume 透传本机用户并映射 42230 原文', async () => {
  const calls: Array<{ id: string; actor: { type: string; id: string } }> = [];
  await withM3Router(
    {
      resume: (id, actor) => {
        calls.push({ id, actor });
        return { id, status: '运行中' };
      },
    },
    async (baseUrl) => {
      const ok = await postJson(baseUrl, '/api/v1/runs/run-route/resume');
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal(ok.body.data.id, 'run-route');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].id, 'run-route');
      assert.equal(calls[0].actor.type, 'USER');
      assert.equal(calls[0].actor.id, 'local-user');
    }
  );

  await withM3Router(
    {
      resume: () => {
        throw new DomainError(ApiStatusCode.CAPABILITY_GATE_FAILED, CODEX_COMMAND_GATE_MESSAGE);
      },
    },
    async (baseUrl) => {
      const denied = await postJson(baseUrl, '/api/v1/runs/run-route/resume');
      assert.equal(denied.status, 422);
      assert.equal(denied.body.code, 42230);
      assert.equal(denied.body.message, CODEX_COMMAND_GATE_MESSAGE);
    }
  );
});
