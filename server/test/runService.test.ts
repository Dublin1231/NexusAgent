import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import type { AdapterFactory } from '../agents/adapterFactory';
import { FakeAgentAdapter } from '../agents/fakeAgentAdapter';
import { AgentAdapterError } from '../agents/types';
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentDetectResult,
  AgentEvent,
  AgentSession,
  AgentStartOptions,
  CapabilityVerificationEntry,
  SessionHooks,
  StopReason,
} from '../agents/types';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { ProcessTreeUnverifiedError } from '../process/errors';
import { createBudgetService } from '../services/budgetService';
import { createEvidenceService } from '../services/evidenceService';
import { createRunService } from '../services/runService';
import { createSettingsService } from '../services/settingsService';
import { SlotService } from '../services/slotService';
import type { EnsureWorktreeResult, WorktreeService } from '../worktree';
import { makeTempDir, removeTempDirWithRetry, startTestServer } from './helpers';

const ACTOR = { type: 'SYSTEM' as const, id: 'run-service-test', name: 'runService.test' };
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
  readonly pid = null;
  readonly stopReasons: StopReason[] = [];

  constructor(
    readonly sessionRef: string | null,
    private readonly mode: { kind: 'events'; events: AgentEvent[] } | { kind: 'throw'; message: string }
  ) {}

  async *events(): AsyncIterable<AgentEvent> {
    if (this.mode.kind === 'throw') throw new Error(this.mode.message);
    for (const ev of this.mode.events) yield ev;
  }

  async steer(): Promise<void> {}

  async interrupt(): Promise<void> {}

  async stop(reason: StopReason): Promise<{ leaked: number[] }> {
    this.stopReasons.push(reason);
    return { leaked: [] };
  }
}

class StubAdapter implements AgentAdapter {
  readonly id = 'codex-cli' as const;
  readonly displayName = 'Stub Codex';
  readonly capabilities = ALL_CAPABILITIES;
  calls = 0;
  lastOpts: (AgentStartOptions & { hooks: SessionHooks }) | null = null;

  constructor(
    private readonly behavior:
      | { kind: 'throw'; error: Error }
      | { kind: 'session'; session: AgentSession }
  ) {}

  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const out = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.capabilities) as Array<keyof AgentCapabilities>) {
      out[key] = { status: 'verified', evidence: 'STUB' };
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

class RecordingFakeAdapter extends FakeAgentAdapter {
  lastWorkdir: string | null = null;

  override async createSession(opts: AgentStartOptions & { hooks: SessionHooks }) {
    this.lastWorkdir = opts.task.workdir;
    return super.createSession(opts);
  }
}

function completedEvents(): AgentEvent[] {
  return [
    { sequence: 1, type: 'turn.status', at: '2026-11-28T00:00:00.000Z', payload: { status: 'started' } },
    { sequence: 2, type: 'turn.status', at: '2026-11-28T00:00:01.000Z', payload: { status: 'completed', exitCode: 0 } },
  ];
}

interface SeedOptions {
  projectDir?: string;
  approvalMode?: 'on_request' | 'full_access';
  model?: string;
  isGit?: boolean;
}

let seedSeq = 0;

function seedGoalTask(db: SqlDatabase, options: SeedOptions = {}): { taskId: string; projectDir: string } {
  seedSeq += 1;
  const projectId = `p-rs-${seedSeq}`;
  const goalId = `g-rs-${seedSeq}`;
  const taskId = `t-rs-${seedSeq}`;
  const projectDir = options.projectDir ?? path.join(os.tmpdir(), 'nexus-rs-workdir', String(seedSeq));
  const now = '2026-11-28T00:00:00.000Z';
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'RS Proj', ?, ?, 'main', 'abc1234', 'main', 'abc1234', ?, ?)`
  ).run(projectId, projectDir, options.isGit ? 1 : 0, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, approval_mode, created_at, updated_at)
     VALUES (?, ?, 'RS Goal', 'Do work', 'single', 'codex-cli', ?, 'single', 'codex-cli', 'idle', 'single', ?, ?, ?)`
  ).run(goalId, projectId, options.model ?? 'm-stub', options.approvalMode ?? 'on_request', now, now);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, branch, created_at, updated_at)
     VALUES (?, ?, ?, '1.', 'RS Task', 'desc', '进行中', 'nexus/rs', ?, ?)`
  ).run(taskId, goalId, projectId, now, now);
  return { taskId, projectDir };
}

type WorktreesDep = Pick<WorktreeService, 'ensureForTask'>;

function createRig(adapterFactory: AdapterFactory | null, worktrees?: WorktreesDep) {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const settings = createSettingsService(db);
  const budget = createBudgetService(db, settings);
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => 2);
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    worktrees: worktrees ?? {
      ensureForTask: async () => {
        throw new Error('本用例不应调用 worktree 服务');
      },
    },
    adapterFactory,
    queueTimeoutMs: 0,
  });
  return {
    db,
    runs,
    slots,
    close: async () => {
      await runs.drain();
      db.close();
    },
  };
}

function stateEventTypes(db: SqlDatabase, runId: string): string[] {
  return db
    .prepare('SELECT event_type FROM run_state_events WHERE aggregate_id = ? ORDER BY id')
    .all<{ event_type: string }>(runId)
    .map((r) => r.event_type);
}

test('runService：adapterFactory=null 时 start 抛 42201（AGENT_UNAVAILABLE）', async () => {
  const rig = createRig(null);
  try {
    const { taskId } = seedGoalTask(rig.db);
    assert.throws(
      () => rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR),
      (err: unknown) => err instanceof Error && (err as { code?: number }).code === 42201
    );
  } finally {
    await rig.close();
  }
});

test('runService：NEXUS_ADAPTER=fake 时 adapter_id 落库为 fake，且写 run.started', async () => {
  const srv = await startTestServer({ NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' });
  const workdir = makeTempDir('nexus-rs-http-workdir-');
  try {
    const { taskId } = seedGoalTask(srv.db!, { projectDir: workdir });
    const created = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId, commit: 'a1b2c3d' } });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    await srv.runs.waitFor(created.body.data.id);
    const run = (await srv.api(`/api/v1/runs/${created.body.data.id}`)).body.data;
    assert.equal(run.status, '已完成');
    assert.equal(run.adapterId, 'fake');
    assert.ok(stateEventTypes(srv.db!, run.id).includes('run.started'));
  } finally {
    await srv.close();
    await removeTempDirWithRetry(workdir, 'runService.test');
  }
});

test('runService：createSession 抛 AGENT_NOT_INSTALLED → start_failed，不写 run.started，槽位释放', async () => {
  const adapter = new StubAdapter({
    kind: 'throw',
    error: new AgentAdapterError('AGENT_NOT_INSTALLED', 'codex 未安装'),
  });
  const rig = createRig(() => adapter);
  try {
    const { taskId, projectDir } = seedGoalTask(rig.db, { model: 'm-goal' });
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(run.id);
    const stored = rig.runs.get(run.id);
    assert.equal(stored.status, '已终止');
    assert.equal(stored.outcome, 'start_failed');
    assert.match(stored.failureReason ?? '', /codex 未安装/);
    assert.deepEqual(stateEventTypes(rig.db, run.id), ['run.queued', 'run.start_failed']);
    assert.equal(rig.slots.activeCount, 0);
    const probe = await rig.slots.acquire('slot-probe');
    probe.release();
    assert.equal(adapter.calls, 1);
    assert.equal(adapter.lastOpts?.task.workdir, projectDir);
    assert.equal(adapter.lastOpts?.task.model, 'm-goal');
  } finally {
    await rig.close();
  }
});

test('runService：createSession 抛 AGENT_START_FAILED → start_failed', async () => {
  const adapter = new StubAdapter({
    kind: 'throw',
    error: new AgentAdapterError('AGENT_START_FAILED', '子进程启动失败'),
  });
  const rig = createRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(run.id);
    const stored = rig.runs.get(run.id);
    assert.equal(stored.outcome, 'start_failed');
    assert.match(stored.failureReason ?? '', /子进程启动失败/);
    assert.deepEqual(stateEventTypes(rig.db, run.id), ['run.queued', 'run.start_failed']);
  } finally {
    await rig.close();
  }
});

test('runService：createSession 抛 ProcessTreeUnverifiedError → start_failed', async () => {
  const adapter = new StubAdapter({
    kind: 'throw',
    error: new ProcessTreeUnverifiedError('procguard 缺失，进程树不可验证'),
  });
  const rig = createRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(run.id);
    const stored = rig.runs.get(run.id);
    assert.equal(stored.outcome, 'start_failed');
    assert.match(stored.failureReason ?? '', /procguard 缺失/);
    assert.deepEqual(stateEventTypes(rig.db, run.id), ['run.queued', 'run.start_failed']);
  } finally {
    await rig.close();
  }
});

test('runService：session 建立后事件流抛错 → failed（非 start_failed）', async () => {
  const session = new StubSession('sess-fail', { kind: 'throw', message: '事件流解析失败' });
  const adapter = new StubAdapter({ kind: 'session', session });
  const rig = createRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(run.id);
    const stored = rig.runs.get(run.id);
    assert.equal(stored.outcome, 'failed');
    assert.match(stored.failureReason ?? '', /适配器异常/);
    assert.ok(stateEventTypes(rig.db, run.id).includes('run.started'));
  } finally {
    await rig.close();
  }
});

test('runService：sessionRef 落库到 runs.session_ref', async () => {
  const session = new StubSession('sess-abc', { kind: 'events', events: completedEvents() });
  const adapter = new StubAdapter({ kind: 'session', session });
  const rig = createRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(run.id);
    const row = rig.db.prepare('SELECT session_ref, approval_mode FROM runs WHERE id = ?').get<{
      session_ref: string | null;
      approval_mode: string | null;
    }>(run.id);
    assert.equal(row?.session_ref, 'sess-abc');
    assert.equal(row?.approval_mode, 'on_request');
  } finally {
    await rig.close();
  }
});

test('runService：approval_mode 继承 goal（full_access），默认 on_request', async () => {
  const session = new StubSession('sess-mode', { kind: 'events', events: completedEvents() });
  const adapter = new StubAdapter({ kind: 'session', session });
  const rig = createRig(() => adapter);
  try {
    const full = seedGoalTask(rig.db, { approvalMode: 'full_access' });
    const fullRun = rig.runs.start({ taskId: full.taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(fullRun.id);
    assert.equal(adapter.lastOpts?.approvalMode, 'full_access');
    assert.equal(
      rig.db.prepare('SELECT approval_mode FROM runs WHERE id = ?').get<{ approval_mode: string }>(fullRun.id)
        ?.approval_mode,
      'full_access'
    );

    const normal = seedGoalTask(rig.db);
    const normalRun = rig.runs.start({ taskId: normal.taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(normalRun.id);
    assert.equal(adapter.lastOpts?.approvalMode, 'on_request');
    assert.equal(
      rig.db.prepare('SELECT approval_mode FROM runs WHERE id = ?').get<{ approval_mode: string }>(normalRun.id)
        ?.approval_mode,
      'on_request'
    );
  } finally {
    await rig.close();
  }
});

test('runService：goal 关联项目目录为空 → start_failed 且不调用 createSession', async () => {
  const session = new StubSession('sess-unused', { kind: 'events', events: completedEvents() });
  const adapter = new StubAdapter({ kind: 'session', session });
  const rig = createRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db, { projectDir: '' });
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(run.id);
    const stored = rig.runs.get(run.id);
    assert.equal(stored.outcome, 'start_failed');
    assert.match(stored.failureReason ?? '', /任务未绑定工作目录/);
    assert.equal(adapter.calls, 0);
  } finally {
    await rig.close();
  }
});

test('runService：Git 项目经 WorktreeService.ensureForTask 绑定 workdir 并落 worktree_id', async () => {
  const session = new StubSession('sess-wt', { kind: 'events', events: completedEvents() });
  const adapter = new StubAdapter({ kind: 'session', session });
  const calls: Array<Record<string, unknown>> = [];
  const worktree = {
    id: 'wt-1',
    taskId: 'unused',
    goalId: 'unused',
    projectId: 'unused',
    path: path.join(os.tmpdir(), 'nexus-rs-bound-worktree'),
    branch: 'nexus/1',
    baseRef: 'origin/main',
    baseCommit: 'abc1234',
    headCommit: 'abc1234',
    status: 'ready' as const,
    dirty: false,
    removalAttempts: 0,
    lastError: null,
    version: 1,
    createdAt: '2026-11-28T00:00:00.000Z',
    updatedAt: '2026-11-28T00:00:00.000Z',
  };
  const worktrees: WorktreesDep = {
    async ensureForTask(input): Promise<EnsureWorktreeResult> {
      calls.push(input as unknown as Record<string, unknown>);
      return { worktree, reused: false };
    },
  };
  const rig = createRig(() => adapter, worktrees);
  try {
    const { taskId, projectDir } = seedGoalTask(rig.db, { isGit: true });
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(run.id);
    assert.equal(rig.runs.get(run.id).outcome, 'succeeded');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].repoPath, projectDir);
    assert.equal(calls[0].projectSlug, 'RS Proj');
    assert.equal(calls[0].taskShort, '1.');
    assert.equal(adapter.lastOpts?.task.workdir, worktree.path);
    assert.match(adapter.lastOpts?.task.prompt ?? '', /RS Task/);
    assert.match(adapter.lastOpts?.task.prompt ?? '', new RegExp(worktree.path.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')));
    const row = rig.db.prepare('SELECT worktree_id, timeout_class FROM runs WHERE id = ?').get<{
      worktree_id: string | null;
      timeout_class: string | null;
    }>(run.id);
    assert.equal(row?.worktree_id, 'wt-1');
    assert.equal(row?.timeout_class, 'coding');
  } finally {
    await rig.close();
  }
});

test('runService：ensureForTask 失败 → start_failed 且不调用 createSession', async () => {
  const session = new StubSession('sess-unused', { kind: 'events', events: completedEvents() });
  const adapter = new StubAdapter({ kind: 'session', session });
  const worktrees: WorktreesDep = {
    async ensureForTask() {
      throw new Error('create worktree 失败');
    },
  };
  const rig = createRig(() => adapter, worktrees);
  try {
    const { taskId } = seedGoalTask(rig.db, { isGit: true });
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(run.id);
    const stored = rig.runs.get(run.id);
    assert.equal(stored.outcome, 'start_failed');
    assert.match(stored.failureReason ?? '', /worktree 绑定失败/);
    assert.equal(adapter.calls, 0);
    assert.deepEqual(stateEventTypes(rig.db, run.id), ['run.queued', 'run.start_failed']);
  } finally {
    await rig.close();
  }
});

test("runService：任务 goal_id 为 NULL 时 createSession 收到 workdir=''，fake 正常跑完", async () => {
  const adapter = new RecordingFakeAdapter();
  const rig = createRig(() => adapter);
  try {
    const now = '2026-11-28T00:00:00.000Z';
    const taskId = 't-rs-goalless';
    rig.db.prepare(
      `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, branch, created_at, updated_at)
       VALUES (?, NULL, NULL, '1.', 'Goal-less Task', 'desc', '进行中', 'nexus/goalless', ?, ?)`
    ).run(taskId, now, now);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(run.id);
    assert.equal(rig.runs.get(run.id).outcome, 'succeeded');
    assert.equal(adapter.lastWorkdir, '');
  } finally {
    await rig.close();
  }
});

test('runService：事件流校验失败时 session.stop 的 reason 为 protocol_error', async () => {
  const session = new StubSession('sess-bad-seq', {
    kind: 'events',
    events: [
      { sequence: 1, type: 'turn.status', at: '2026-11-28T00:00:00.000Z', payload: { status: 'started' } },
      { sequence: 2, type: 'turn.status', at: '2026-11-28T00:00:01.000Z', payload: { status: 'bogus' } },
    ],
  });
  const adapter = new StubAdapter({ kind: 'session', session });
  const rig = createRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(run.id);
    assert.deepEqual(session.stopReasons, ['protocol_error']);
    assert.equal(rig.runs.get(run.id).outcome, 'failed');
  } finally {
    await rig.close();
  }
});

test('runService：GET /runs/:id/logs 返回日志数组，afterSeq 非法返回 422', async () => {
  const srv = await startTestServer({ NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' });
  const workdir = makeTempDir('nexus-rs-logs-');
  try {
    const { taskId } = seedGoalTask(srv.db!, { projectDir: workdir });
    const created = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId, commit: 'a1b2c3d' } });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    await srv.runs.waitFor(created.body.data.id);

    const logs = await srv.api(`/api/v1/runs/${created.body.data.id}/logs?afterSeq=0`);
    assert.equal(logs.status, 200, JSON.stringify(logs.body));
    assert.ok(Array.isArray(logs.body.data));

    const bad = await srv.api(`/api/v1/runs/${created.body.data.id}/logs?afterSeq=x`);
    assert.equal(bad.status, 422);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(workdir, 'runService.test');
  }
});

test('runService：item 事件经 RunEventSink 投影并落 run_steps', async () => {
  const session = new StubSession('sess-steps', {
    kind: 'events',
    events: [
      { sequence: 1, type: 'turn.status', at: '2026-11-28T00:00:00.000Z', payload: { status: 'started' } },
      {
        sequence: 2,
        type: 'item.started',
        at: '2026-11-28T00:00:01.000Z',
        payload: { itemId: 'cmd-1', kind: 'command', title: '执行测试' },
      },
      {
        sequence: 3,
        type: 'item.completed',
        at: '2026-11-28T00:00:02.000Z',
        payload: { itemId: 'cmd-1', kind: 'command', status: 'completed' },
      },
      { sequence: 4, type: 'turn.status', at: '2026-11-28T00:00:03.000Z', payload: { status: 'completed', exitCode: 0 } },
    ],
  });
  const adapter = new StubAdapter({ kind: 'session', session });
  const rig = createRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(run.id);
    const steps = rig.db
      .prepare('SELECT seq, kind, title, status FROM run_steps WHERE run_id = ? ORDER BY seq')
      .all<{ seq: number; kind: string; title: string; status: string }>(run.id);
    assert.equal(steps.length, 1);
    assert.equal(steps[0].seq, 1);
    assert.equal(steps[0].kind, 'command');
    assert.equal(steps[0].title, '执行测试');
    assert.equal(steps[0].status, 'completed');
    assert.deepEqual(rig.runs.logs(run.id), []);
  } finally {
    await rig.close();
  }
});
