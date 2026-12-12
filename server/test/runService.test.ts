import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'child_process';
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
  PermissionDecision,
  PermissionRequest,
  SessionHooks,
  StopReason,
} from '../agents/types';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { EventHub } from '../events/eventHub';
import { createOutbox } from '../events/outbox';
import { ProcessTreeUnverifiedError } from '../process/errors';
import { DEFAULT_RUN_TIMEOUTS_MS, MINUTE_MS, RunTimeoutTracker, type RunTimeoutOptions } from '../process/timeouts';
import { createBudgetService } from '../services/budgetService';
import { createDomainService } from '../services/domainService';
import { createEvidenceService } from '../services/evidenceService';
import { createRunService } from '../services/runService';
import { createSettingsService } from '../services/settingsService';
import { SlotService } from '../services/slotService';
import type { EnsureWorktreeResult, WorktreeService } from '../worktree';
import { makeTempDir, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const ACTOR = { type: 'SYSTEM' as const, id: 'run-service-test', name: 'runService.test' };
const USER = { type: 'USER' as const, id: 'u-approver', name: '审批人' };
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

class HookDrivenAdapter implements AgentAdapter {
  readonly id = 'codex-cli' as const;
  readonly displayName = 'Hook Driven Codex';
  readonly capabilities = ALL_CAPABILITIES;
  readonly decisions: PermissionDecision[] = [];
  lastOpts: (AgentStartOptions & { hooks: SessionHooks }) | null = null;

  constructor(private readonly permission: PermissionRequest) {}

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
    this.lastOpts = opts;
    const decisions = this.decisions;
    const permission = this.permission;
    return {
      pid: null,
      sessionRef: 'sess-hook',
      async *events(): AsyncIterable<AgentEvent> {
        yield { sequence: 1, type: 'turn.status', at: '2026-11-28T00:00:00.000Z', payload: { status: 'started' } };
        const decision = await opts.hooks.onPermissionRequest(permission);
        decisions.push(decision);
        yield {
          sequence: 2,
          type: 'permission.resolved',
          at: '2026-11-28T00:00:01.000Z',
          payload: { callId: permission.callId, decision },
        };
        yield {
          sequence: 3,
          type: 'turn.status',
          at: '2026-11-28T00:00:02.000Z',
          payload: { status: 'completed', exitCode: 0 },
        };
      },
      async steer(): Promise<void> {},
      async interrupt(): Promise<void> {},
      async stop(): Promise<{ leaked: number[] }> {
        return { leaked: [] };
      },
    };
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

async function createPublicGoalTask(srv: TestServer, dir: string) {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Run Service Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'run-service@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  const goal = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: {
      projectId: opened.body.data.id,
      prompt: '只读日志文档',
      divisionMode: 'single',
      providerId: 'codex',
      model: 'gpt-5.3-codex',
    },
  });
  assert.equal(goal.status, 200, JSON.stringify(goal.body));
  const commit = execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
  return { taskId: goal.body.data.goal.goalTaskIds[0], commit };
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

function createWiredRig(
  adapterFactory: AdapterFactory,
  timeoutTrackerFactory?: (options: RunTimeoutOptions) => RunTimeoutTracker
) {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const hub = new EventHub(db);
  createOutbox(db, hub);
  const settings = createSettingsService(db);
  const budget = createBudgetService(db, settings);
  const domain = createDomainService(db, { assertBudget: (a) => budget.assertNotPaused(a) });
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => 2);
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    adapterFactory,
    queueTimeoutMs: 0,
    worktrees: null,
    timeoutTrackerFactory,
  });
  return {
    db,
    domain,
    runs,
    slots,
    close: async () => {
      await runs.drain();
      db.close();
    },
  };
}

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`等待超时：${label}`);
}

async function waitForRun(runs: ReturnType<typeof createRunService>, runId: string, timeoutMs = 3000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      runs.waitFor(runId),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`运行 ${runId} 未在 ${timeoutMs}ms 内结束`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function stateEventTypes(db: SqlDatabase, runId: string): string[] {
  return db
    .prepare('SELECT event_type FROM run_state_events WHERE aggregate_id = ? ORDER BY id')
    .all<{ event_type: string }>(runId)
    .map((r) => r.event_type);
}

function stateEventPayloads(db: SqlDatabase, runId: string, eventType: string): Array<Record<string, any>> {
  return db
    .prepare('SELECT payload_json FROM run_state_events WHERE aggregate_id = ? AND event_type = ? ORDER BY id')
    .all<{ payload_json: string }>(runId, eventType)
    .map((r) => JSON.parse(r.payload_json));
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
    const { taskId, commit } = await createPublicGoalTask(srv, workdir);
    const created = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId, commit } });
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

test('runService：willExecuteCommand=true 落库为 1，并原样传给 createSession', async () => {
  const session = new StubSession('sess-cmd', { kind: 'events', events: completedEvents() });
  const adapter = new StubAdapter({ kind: 'session', session });
  const rig = createRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d', willExecuteCommand: true }, ACTOR);
    await rig.runs.waitFor(run.id);

    assert.equal(adapter.lastOpts?.task.willExecuteCommand, true);
    assert.equal(rig.runs.get(run.id).willExecuteCommand, true);
    const row = rig.db
      .prepare('SELECT will_execute_command FROM runs WHERE id = ?')
      .get<{ will_execute_command: number }>(run.id);
    assert.equal(Number(row?.will_execute_command), 1);
  } finally {
    await rig.close();
  }
});

test('runService：未传 willExecuteCommand 时落库为 NULL，createSession 收到 undefined', async () => {
  const session = new StubSession('sess-cmd-unset', { kind: 'events', events: completedEvents() });
  const adapter = new StubAdapter({ kind: 'session', session });
  const rig = createRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await rig.runs.waitFor(run.id);

    assert.equal(adapter.lastOpts?.task.willExecuteCommand, undefined);
    assert.equal(rig.runs.get(run.id).willExecuteCommand, null);
    const row = rig.db
      .prepare('SELECT will_execute_command FROM runs WHERE id = ?')
      .get<{ will_execute_command: number | null }>(run.id);
    assert.equal(row?.will_execute_command, null);
  } finally {
    await rig.close();
  }
});

test('runService：requeue 模拟重启后从数据库恢复 willExecuteCommand=true，不丢失', async () => {
  const session = new StubSession('sess-requeue', { kind: 'events', events: completedEvents() });
  const adapter = new StubAdapter({ kind: 'session', session });
  const rig = createRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const now = '2026-11-28T00:00:00.000Z';
    // 直接落库模拟上一次进程留下的排队运行：内存 Map 为空，只有 runs 行
    rig.db
      .prepare(
        `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, queued_at, will_execute_command, version, created_at, updated_at)
         SELECT 'run-requeue', id, goal_id, 'codex-cli', '等待中', 'a1b2c3d', ?, 1, 1, ?, ? FROM tasks WHERE id = ?`
      )
      .run(now, now, now, taskId);

    assert.equal(rig.runs.get('run-requeue').willExecuteCommand, true);
    assert.equal(rig.runs.requeue('run-requeue'), true);
    assert.deepEqual(stateEventPayloads(rig.db, 'run-requeue', 'run.queued').at(-1), { priority: 0, queuePosition: 0 });
    await rig.runs.waitFor('run-requeue');
    assert.equal(rig.runs.requeue('run-requeue'), false);
    assert.equal(stateEventPayloads(rig.db, 'run-requeue', 'run.queued').length, 1);

    assert.equal(adapter.lastOpts?.task.willExecuteCommand, true);
    assert.equal(rig.runs.get('run-requeue').status, '已完成');
    assert.equal(rig.runs.get('run-requeue').willExecuteCommand, true);
  } finally {
    await rig.close();
  }
});

test('runService：RunDto.queuePosition 反映排队/运行/结束三态', async () => {
  const session = new StubSession('sess-qpos', { kind: 'events', events: completedEvents() });
  const adapter = new StubAdapter({ kind: 'session', session });
  const rig = createRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const now = '2026-12-09T00:00:00.000Z';
    for (const id of ['run-q1', 'run-q2']) {
      rig.db
        .prepare(
          `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, queued_at, version, created_at, updated_at)
           SELECT ?, id, goal_id, 'codex-cli', '等待中', 'a1b2c3d', ?, 1, ?, ? FROM tasks WHERE id = ?`
        )
        .run(id, now, now, now, taskId);
    }
    const f1 = await rig.slots.acquire('f1');
    const f2 = await rig.slots.acquire('f2');
    const q1 = rig.slots.acquire('run-q1');
    const q2 = rig.slots.acquire('run-q2');
    assert.equal(rig.runs.get('run-q1').queuePosition, 1);
    assert.equal(rig.runs.get('run-q2').queuePosition, 2);
    f1.release();
    const lease1 = await q1;
    assert.equal(rig.runs.get('run-q1').queuePosition, null);
    assert.equal(rig.runs.get('run-q2').queuePosition, 1);
    lease1.release();
    const lease2 = await q2;
    assert.equal(rig.runs.get('run-q2').queuePosition, null);
    lease2.release();
    f2.release();
  } finally {
    await rig.close();
  }
});

test('runService：branch 绑定前为 null、绑定后按 run 返回，list 与 get 一致', async () => {
  const rig = createRig(() => new StubAdapter({ kind: 'throw', error: new Error('本用例不执行运行') }));
  try {
    const first = seedGoalTask(rig.db);
    const second = seedGoalTask(rig.db);
    const now = '2026-12-09T00:00:00.000Z';
    const insertWorktree = (id: string, taskId: string, branch: string, wtPath: string) =>
      rig.db
        .prepare(
          `INSERT INTO worktrees (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, status, created_at, updated_at)
           SELECT ?, id, goal_id, project_id, ?, ?, 'main', 'abc1234', 'ready', ?, ? FROM tasks WHERE id = ?`
        )
        .run(id, wtPath, branch, now, now, taskId);
    insertWorktree('wt-a', first.taskId, 'nexus/branch-a', 'C:/rs-wt/a');
    insertWorktree('wt-b', second.taskId, 'nexus/branch-b', 'C:/rs-wt/b');
    const insertRun = (id: string, taskId: string, worktreeId: string | null) =>
      rig.db
        .prepare(
          `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, queued_at, worktree_id, version, created_at, updated_at)
           SELECT ?, id, goal_id, 'codex-cli', '等待中', 'a1b2c3d', ?, ?, 1, ?, ? FROM tasks WHERE id = ?`
        )
        .run(id, now, worktreeId, now, now, taskId);
    insertRun('run-unbound', first.taskId, null);
    insertRun('run-bound', second.taskId, 'wt-b');

    assert.equal(rig.runs.get('run-unbound').branch, null);
    assert.equal(rig.runs.get('run-bound').branch, 'nexus/branch-b');
    const listed = rig.runs.list({});
    assert.equal(listed.find((r) => r.id === 'run-unbound')?.branch, null);
    assert.equal(listed.find((r) => r.id === 'run-bound')?.branch, 'nexus/branch-b');

    rig.db.prepare("UPDATE runs SET worktree_id = 'wt-a' WHERE id = 'run-unbound'").run();
    assert.equal(rig.runs.get('run-unbound').branch, 'nexus/branch-a');

    rig.db.prepare("UPDATE worktrees SET status = 'removed' WHERE id = 'wt-b'").run();
    assert.equal(rig.runs.get('run-bound').branch, null);
  } finally {
    await rig.close();
  }
});

test('runService：bootstrap 只返回活跃运行（等待中/运行中/待人工干预）', async () => {
  const srv = await startTestServer({ NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' });
  const workdir = makeTempDir('nexus-rs-bootstrap-');
  try {
    const { taskId } = seedGoalTask(srv.db!, { projectDir: workdir });
    const now = '2026-12-09T00:00:00.000Z';
    const rows: Array<[string, string]> = [
      ['run-waiting', '等待中'],
      ['run-running', '运行中'],
      ['run-manual', '待人工干预'],
      ['run-done', '已完成'],
      ['run-stopped', '已终止'],
    ];
    for (const [id, status] of rows) {
      srv.db!
        .prepare(
          `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, queued_at, version, created_at, updated_at)
           SELECT ?, id, goal_id, 'fake', ?, 'a1b2c3d', ?, 1, ?, ? FROM tasks WHERE id = ?`
        )
        .run(id, status, now, now, now, taskId);
    }
    const boot = (await srv.api('/api/v1/bootstrap')).body.data;
    assert.deepEqual(boot.runs.map((r: any) => r.id).sort(), ['run-manual', 'run-running', 'run-waiting']);
    assert.ok(boot.runs.every((r: any) => 'queuePosition' in r && 'branch' in r));
  } finally {
    await srv.close();
    await removeTempDirWithRetry(workdir, 'runService.test');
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
    assert.deepEqual(stateEventPayloads(rig.db, run.id, 'run.started').at(-1), {
      adapterId: 'codex-cli',
      branch: 'nexus/1',
    });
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
    const { taskId, commit } = await createPublicGoalTask(srv, workdir);
    const created = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId, commit } });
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

test('runService 审批：SENSITIVE 建单并转待人工干预，已批准后恢复运行并 allow', async () => {
  const permission: PermissionRequest = {
    callId: 'call-sensitive-approve',
    tool: 'Bash',
    command: 'npm install lodash',
    raw: { source: 'test' },
  };
  const adapter = new HookDrivenAdapter(permission);
  const rig = createWiredRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await waitUntil(() => {
      const approval = rig.db.prepare('SELECT status FROM approvals WHERE run_id = ?').get<{ status: string }>(run.id);
      return approval?.status === '待审批' && rig.runs.get(run.id).status === '待人工干预';
    }, 'SENSITIVE 建单并挂起');

    const approval = rig.db.prepare('SELECT * FROM approvals WHERE run_id = ?').get<any>(run.id);
    assert.ok(approval);
    assert.equal(approval.run_id, run.id);
    assert.equal(approval.task_id, taskId);
    assert.ok(approval.goal_id);
    assert.equal(approval.pending_call_id, permission.callId);
    assert.equal(approval.action_kind, 'command');
    assert.equal(approval.command_text, 'npm install lodash');
    assert.equal(approval.type, '高危脚本');
    assert.equal(approval.status, '待审批');
    assert.equal(approval.requester_actor_type, 'AGENT');
    assert.equal(approval.commit_hash, 'a1b2c3d');
    assert.ok(stateEventTypes(rig.db, run.id).includes('run.awaiting_approval'));

    rig.domain.decideApproval(approval.id, { decision: '已批准', expectedVersion: Number(approval.version) }, USER);
    await waitForRun(rig.runs, run.id);

    assert.equal(adapter.decisions.length, 1);
    assert.equal(adapter.decisions[0]?.behavior, 'allow');
    assert.equal(rig.runs.get(run.id).status, '已完成');
    assert.equal(
      rig.db.prepare('SELECT status FROM approvals WHERE id = ?').get<{ status: string }>(approval.id)?.status,
      '已批准'
    );
    assert.ok(stateEventTypes(rig.db, run.id).includes('run.resumed'));
    const resolved = rig.runs
      .events(run.id)
      .diagnostics.find((d) => d.kind === 'permission.resolved' && d.detail.callId === permission.callId);
    assert.ok(resolved);
    assert.equal(resolved.detail.decision, 'allow');
    assert.equal(resolved.detail.approvalId, approval.id);
  } finally {
    await rig.close();
  }
});

test('runService 审批：已拒绝回传 deny，运行恢复后结束', async () => {
  const permission: PermissionRequest = {
    callId: 'call-sensitive-reject',
    tool: 'Bash',
    command: 'npm install lodash',
    raw: { source: 'test' },
  };
  const adapter = new HookDrivenAdapter(permission);
  const rig = createWiredRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await waitUntil(() => {
      const approval = rig.db.prepare('SELECT status FROM approvals WHERE run_id = ?').get<{ status: string }>(run.id);
      return approval?.status === '待审批' && rig.runs.get(run.id).status === '待人工干预';
    }, 'SENSITIVE 建单并挂起');

    const approval = rig.db.prepare('SELECT * FROM approvals WHERE run_id = ?').get<any>(run.id);
    rig.domain.decideApproval(
      approval.id,
      { decision: '已拒绝', comment: '不允许新增依赖', expectedVersion: Number(approval.version) },
      USER
    );
    await waitForRun(rig.runs, run.id);

    const decision = adapter.decisions[0];
    assert.equal(decision?.behavior, 'deny');
    assert.equal(decision?.behavior === 'deny' ? decision.message : '', '不允许新增依赖');
    assert.equal(decision?.behavior === 'deny' ? decision.interrupt : undefined, true);
    assert.equal(rig.runs.get(run.id).status, '已完成');
    assert.equal(
      rig.db.prepare('SELECT status FROM approvals WHERE id = ?').get<{ status: string }>(approval.id)?.status,
      '已拒绝'
    );
  } finally {
    await rig.close();
  }
});

test('runService 审批：ALLOW 直接放行且不建审批单', async () => {
  const permission: PermissionRequest = { callId: 'call-allow', tool: 'Bash', command: 'npm test', raw: { source: 'test' } };
  const adapter = new HookDrivenAdapter(permission);
  const rig = createWiredRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await waitForRun(rig.runs, run.id);

    assert.equal(adapter.decisions[0]?.behavior, 'allow');
    assert.equal(rig.runs.get(run.id).status, '已完成');
    assert.equal(rig.db.prepare('SELECT COUNT(*) AS n FROM approvals').get<{ n: number }>()?.n, 0);
    const resolved = rig.runs
      .events(run.id)
      .diagnostics.find((d) => d.kind === 'permission.resolved' && d.detail.callId === permission.callId);
    assert.ok(resolved);
    assert.equal(resolved.detail.decision, 'allow');
    assert.equal(resolved.detail.source, 'policy');
  } finally {
    await rig.close();
  }
});

test('runService 审批：DENY 直接拒绝且不建审批单', async () => {
  const permission: PermissionRequest = { callId: 'call-deny', tool: 'Bash', command: 'git push', raw: { source: 'test' } };
  const adapter = new HookDrivenAdapter(permission);
  const rig = createWiredRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await waitForRun(rig.runs, run.id);

    const decision = adapter.decisions[0];
    assert.equal(decision?.behavior, 'deny');
    assert.match(decision?.behavior === 'deny' ? decision.message : '', /策略拒绝/);
    assert.equal(rig.runs.get(run.id).status, '已完成');
    assert.equal(rig.db.prepare('SELECT COUNT(*) AS n FROM approvals').get<{ n: number }>()?.n, 0);
    const resolved = rig.runs
      .events(run.id)
      .diagnostics.find((d) => d.kind === 'permission.resolved' && d.detail.callId === permission.callId);
    assert.ok(resolved);
    assert.equal(resolved.detail.decision, 'deny');
  } finally {
    await rig.close();
  }
});

test('RA-4a runService：Remove-Item 建删除审批，决策前不自动 accept，批准后 allow', async () => {
  const permission: PermissionRequest = {
    callId: 'call-ra4a-delete-approve',
    tool: 'commandExecution',
    command: 'powershell.exe -Command \'Remove-Item -LiteralPath "fixture-delete.txt"\'',
    raw: { source: 'ra4a' },
  };
  const adapter = new HookDrivenAdapter(permission);
  const rig = createWiredRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await waitUntil(() => {
      const approval = rig.db
        .prepare('SELECT status FROM approvals WHERE run_id = ?')
        .get<{ status: string }>(run.id);
      return approval?.status === '待审批' && rig.runs.get(run.id).status === '待人工干预';
    }, 'Remove-Item 建单并挂起');

    assert.equal(adapter.decisions.length, 0, '审批决策写入前不得自动 accept');
    const approvals = rig.db.prepare('SELECT * FROM approvals WHERE run_id = ?').all<any>(run.id);
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].action_kind, 'delete');
    assert.equal(approvals[0].type, '批量删除');
    assert.equal(approvals[0].pending_call_id, permission.callId);
    const pending = rig.runs
      .events(run.id)
      .diagnostics.find((d) => d.kind === 'permission.pending' && d.detail.callId === permission.callId);
    assert.ok(pending);
    assert.equal(pending.detail.ruleId, 'approval.delete');

    rig.domain.decideApproval(
      approvals[0].id,
      { decision: '已批准', expectedVersion: Number(approvals[0].version) },
      USER
    );
    await waitForRun(rig.runs, run.id);

    assert.equal(adapter.decisions.length, 1);
    assert.equal(adapter.decisions[0]?.behavior, 'allow');
    assert.equal(rig.runs.get(run.id).status, '已完成');
  } finally {
    await rig.close();
  }
});

test('RA-4a runService：Remove-Item 审批拒绝后回 deny', async () => {
  const permission: PermissionRequest = {
    callId: 'call-ra4a-delete-reject',
    tool: 'commandExecution',
    command: 'rm fixture-delete.txt',
    raw: { source: 'ra4a' },
  };
  const adapter = new HookDrivenAdapter(permission);
  const rig = createWiredRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await waitUntil(() => {
      const approval = rig.db
        .prepare('SELECT status FROM approvals WHERE run_id = ?')
        .get<{ status: string }>(run.id);
      return approval?.status === '待审批' && rig.runs.get(run.id).status === '待人工干预';
    }, 'rm 建单并挂起');

    assert.equal(adapter.decisions.length, 0, '审批决策写入前不得自动 accept');
    const approval = rig.db.prepare('SELECT * FROM approvals WHERE run_id = ?').get<any>(run.id);
    assert.equal(approval.action_kind, 'delete');
    assert.equal(approval.type, '批量删除');

    rig.domain.decideApproval(
      approval.id,
      { decision: '已拒绝', comment: '不允许删除夹具', expectedVersion: Number(approval.version) },
      USER
    );
    await waitForRun(rig.runs, run.id);

    const decision = adapter.decisions[0];
    assert.equal(decision?.behavior, 'deny');
    assert.equal(decision?.behavior === 'deny' ? decision.message : '', '不允许删除夹具');
    assert.equal(decision?.behavior === 'deny' ? decision.interrupt : undefined, true);
    assert.equal(
      rig.db.prepare('SELECT status FROM approvals WHERE id = ?').get<{ status: string }>(approval.id)
        ?.status,
      '已拒绝'
    );
  } finally {
    await rig.close();
  }
});

test('RA-4a runService：fail_closed 复合只读命令同样建审批，不自动放行', async () => {
  const compositeRead =
    "\"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe\" -Command 'Get-Content -LiteralPath \"fixture-read.txt\" -Raw; \"---\"; (Get-Item -LiteralPath \"fixture-read.txt\").Length'";
  const permission: PermissionRequest = {
    callId: 'call-ra4a-fail-closed',
    tool: 'commandExecution',
    command: compositeRead,
    raw: { source: 'ra4a' },
  };
  const adapter = new HookDrivenAdapter(permission);
  const rig = createWiredRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await waitUntil(() => {
      const approval = rig.db
        .prepare('SELECT status FROM approvals WHERE run_id = ?')
        .get<{ status: string }>(run.id);
      return approval?.status === '待审批' && rig.runs.get(run.id).status === '待人工干预';
    }, 'fail_closed 建单并挂起');

    assert.equal(adapter.decisions.length, 0, '审批决策写入前不得自动放行');
    const approvals = rig.db.prepare('SELECT * FROM approvals WHERE run_id = ?').all<any>(run.id);
    assert.equal(approvals.length, 1);
    const pending = rig.runs
      .events(run.id)
      .diagnostics.find((d) => d.kind === 'permission.pending' && d.detail.callId === permission.callId);
    assert.ok(pending);
    assert.equal(pending.detail.ruleId, 'approval.fail_closed');
    assert.equal(pending.detail.decision, 'APPROVAL');

    rig.domain.decideApproval(
      approvals[0].id,
      { decision: '已批准', expectedVersion: Number(approvals[0].version) },
      USER
    );
    await waitForRun(rig.runs, run.id);
    assert.equal(adapter.decisions[0]?.behavior, 'allow');
  } finally {
    await rig.close();
  }
});

test('RA-4a runService：PermissionRequest 携带的 APPROVAL 不被本地 ALLOW 降级', async () => {
  const permission: PermissionRequest = {
    callId: 'call-ra4a-carried',
    tool: 'commandExecution',
    command: 'npm test',
    policy: {
      decision: 'APPROVAL',
      ruleId: 'approval.fail_closed',
      reason: '适配器携带的 APPROVAL',
      actionKind: 'command',
    },
    raw: { source: 'ra4a' },
  };
  const adapter = new HookDrivenAdapter(permission);
  const rig = createWiredRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await waitUntil(() => {
      const approval = rig.db
        .prepare('SELECT status FROM approvals WHERE run_id = ?')
        .get<{ status: string }>(run.id);
      return approval?.status === '待审批' && rig.runs.get(run.id).status === '待人工干预';
    }, '携带 APPROVAL 建单并挂起');

    assert.equal(adapter.decisions.length, 0, '本地 ALLOW 不得把携带的 APPROVAL 自动放行');
    const approval = rig.db.prepare('SELECT * FROM approvals WHERE run_id = ?').get<any>(run.id);
    assert.equal(approval.action_kind, 'command');
    const pending = rig.runs
      .events(run.id)
      .diagnostics.find((d) => d.kind === 'permission.pending' && d.detail.callId === permission.callId);
    assert.ok(pending);
    assert.equal(pending.detail.ruleId, 'approval.fail_closed');

    rig.domain.decideApproval(
      approval.id,
      { decision: '已批准', expectedVersion: Number(approval.version) },
      USER
    );
    await waitForRun(rig.runs, run.id);
    assert.equal(adapter.decisions[0]?.behavior, 'allow');
  } finally {
    await rig.close();
  }
});

test('RA-4a runService full_access：APPROVAL（删除）仍建审批', async () => {
  const permission: PermissionRequest = {
    callId: 'call-ra4a-full-delete',
    tool: 'commandExecution',
    command: 'powershell.exe -Command \'Remove-Item -LiteralPath "fixture-delete.txt"\'',
    raw: { source: 'ra4a' },
  };
  const adapter = new HookDrivenAdapter(permission);
  const rig = createWiredRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db, { approvalMode: 'full_access' });
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await waitUntil(() => {
      const approval = rig.db
        .prepare('SELECT status FROM approvals WHERE run_id = ?')
        .get<{ status: string }>(run.id);
      return approval?.status === '待审批' && rig.runs.get(run.id).status === '待人工干预';
    }, 'full_access 下 APPROVAL 建单并挂起');
    const approval = rig.db.prepare('SELECT * FROM approvals WHERE run_id = ?').get<any>(run.id);
    assert.equal(approval.action_kind, 'delete');
    assert.equal(approval.type, '批量删除');
    assert.equal(adapter.decisions.length, 0);
    rig.domain.decideApproval(
      approval.id,
      { decision: '已批准', expectedVersion: Number(approval.version) },
      USER
    );
    await waitForRun(rig.runs, run.id);
    assert.equal(adapter.decisions[0]?.behavior, 'allow');
  } finally {
    await rig.close();
  }
});

test('RA-4a runService full_access：SENSITIVE 自动放行并留痕，不建审批', async () => {
  const permission: PermissionRequest = {
    callId: 'call-ra4a-full-sensitive',
    tool: 'commandExecution',
    command: 'npm install lodash',
    raw: { source: 'ra4a' },
  };
  const adapter = new HookDrivenAdapter(permission);
  const rig = createWiredRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db, { approvalMode: 'full_access' });
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await waitForRun(rig.runs, run.id);

    assert.equal(
      rig.db
        .prepare('SELECT COUNT(*) AS n FROM approvals WHERE run_id = ?')
        .get<{ n: number }>(run.id)?.n,
      0,
      'full_access 下 SENSITIVE 不建审批'
    );
    assert.equal(adapter.decisions[0]?.behavior, 'allow');
    const resolved = rig.runs
      .events(run.id)
      .diagnostics.find(
        (d) => d.kind === 'permission.resolved' && d.detail.callId === permission.callId
      );
    assert.ok(resolved);
    assert.equal(resolved.detail.decision, 'allow');
    assert.equal(resolved.detail.autoApproved, true);
  } finally {
    await rig.close();
  }
});

test('runService 审批：terminate 时挂起审批自动作废为已拒绝，不悬挂', async () => {
  const permission: PermissionRequest = {
    callId: 'call-sensitive-terminate',
    tool: 'Bash',
    command: 'npm install lodash',
    raw: { source: 'test' },
  };
  const adapter = new HookDrivenAdapter(permission);
  const rig = createWiredRig(() => adapter);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await waitUntil(() => {
      const approval = rig.db.prepare('SELECT status FROM approvals WHERE run_id = ?').get<{ status: string }>(run.id);
      return approval?.status === '待审批' && rig.runs.get(run.id).status === '待人工干预';
    }, 'SENSITIVE 建单并挂起');

    const approval = rig.db.prepare('SELECT * FROM approvals WHERE run_id = ?').get<any>(run.id);
    rig.runs.terminate(run.id, USER);
    await waitForRun(rig.runs, run.id);

    assert.equal(adapter.decisions.length, 1);
    assert.equal(adapter.decisions[0]?.behavior, 'deny');
    assert.match(adapter.decisions[0]?.behavior === 'deny' ? adapter.decisions[0].message : '', /运行已终止/);
    assert.equal(rig.runs.get(run.id).status, '已终止');
    const invalidated = rig.db
      .prepare('SELECT status, decision_comment FROM approvals WHERE id = ?')
      .get<{ status: string; decision_comment: string | null }>(approval.id);
    assert.equal(invalidated?.status, '已拒绝');
    assert.match(invalidated?.decision_comment ?? '', /运行已终止/);
    assert.equal(rig.runs.resolvePendingApproval(run.id, permission.callId, { behavior: 'allow' }), false);
  } finally {
    await rig.close();
  }
});

test('runService 审批：两个并发运行使用相同 callId 时互不唤醒', async () => {
  const permission: PermissionRequest = {
    callId: 'call-shared',
    tool: 'Bash',
    command: 'npm install lodash',
    raw: { source: 'test' },
  };
  const rig = createWiredRig(() => new HookDrivenAdapter(permission));
  try {
    const first = seedGoalTask(rig.db);
    const second = seedGoalTask(rig.db);
    const runA = rig.runs.start({ taskId: first.taskId, commit: 'a1b2c3d' }, ACTOR);
    const runB = rig.runs.start({ taskId: second.taskId, commit: 'a1b2c3d' }, ACTOR);
    await waitUntil(() => {
      const rows = rig.db
        .prepare('SELECT status FROM approvals WHERE run_id IN (?, ?)')
        .all<{ status: string }>(runA.id, runB.id);
      return rows.length === 2 && rows.every((r) => r.status === '待审批');
    }, '两个运行各自建审批单并挂起');
    assert.equal(rig.runs.get(runA.id).status, '待人工干预');
    assert.equal(rig.runs.get(runB.id).status, '待人工干预');

    const approvalA = rig.db.prepare('SELECT * FROM approvals WHERE run_id = ?').get<any>(runA.id);
    const approvalB = rig.db.prepare('SELECT * FROM approvals WHERE run_id = ?').get<any>(runB.id);
    assert.equal(approvalA.pending_call_id, permission.callId);
    assert.equal(approvalB.pending_call_id, permission.callId);

    rig.domain.decideApproval(
      approvalA.id,
      { decision: '已批准', expectedVersion: Number(approvalA.version) },
      USER
    );
    await waitForRun(rig.runs, runA.id);

    assert.equal(rig.runs.get(runA.id).status, '已完成');
    assert.equal(rig.runs.get(runB.id).status, '待人工干预');
    assert.equal(
      rig.db.prepare('SELECT status FROM approvals WHERE id = ?').get<{ status: string }>(approvalB.id)?.status,
      '待审批'
    );
    assert.equal(
      rig.runs.events(runB.id).diagnostics.some((d) => d.kind === 'permission.resolved'),
      false
    );

    rig.runs.terminate(runB.id, USER);
    await waitForRun(rig.runs, runB.id);
  } finally {
    await rig.close();
  }
});

test('runService 审批：待人工干预期间暂停超时计时，恢复运行后计入 paused_ms 且不扣减剩余时长', async () => {
  const permission: PermissionRequest = {
    callId: 'call-pause-resume',
    tool: 'Bash',
    command: 'npm install lodash',
    raw: { source: 'test' },
  };
  const adapter = new HookDrivenAdapter(permission);
  let clock = Date.parse('2026-11-28T00:00:00.000Z');
  const trackerRef: { current: RunTimeoutTracker | null } = { current: null };
  const rig = createWiredRig(() => adapter, (options) => {
    const tracker = new RunTimeoutTracker({ ...options, now: () => clock });
    trackerRef.current = tracker;
    return tracker;
  });
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'a1b2c3d' }, ACTOR);
    await waitUntil(() => {
      const approval = rig.db.prepare('SELECT status FROM approvals WHERE run_id = ?').get<{ status: string }>(run.id);
      return approval?.status === '待审批' && rig.runs.get(run.id).status === '待人工干预';
    }, 'SENSITIVE 建单并挂起');

    const tracker = trackerRef.current;
    assert.ok(tracker);
    const paused = tracker.getSnapshot();
    assert.equal(paused.paused, true);
    assert.equal(paused.pausedMs, 0);
    assert.equal(paused.remainingMs, DEFAULT_RUN_TIMEOUTS_MS.coding);

    clock += 5 * MINUTE_MS;
    const stillPaused = tracker.getSnapshot();
    assert.equal(stillPaused.paused, true);
    assert.equal(stillPaused.pausedMs, 5 * MINUTE_MS);
    assert.equal(stillPaused.remainingMs, DEFAULT_RUN_TIMEOUTS_MS.coding);

    const approval = rig.db.prepare('SELECT * FROM approvals WHERE run_id = ?').get<any>(run.id);
    rig.domain.decideApproval(approval.id, { decision: '已批准', expectedVersion: Number(approval.version) }, USER);
    await waitForRun(rig.runs, run.id);

    const resumed = tracker.getSnapshot();
    assert.equal(resumed.paused, false);
    assert.equal(resumed.pausedMs, 5 * MINUTE_MS);
    assert.equal(resumed.remainingMs, DEFAULT_RUN_TIMEOUTS_MS.coding);
    assert.equal(resumed.timedOut, false);
  } finally {
    await rig.close();
  }
});
