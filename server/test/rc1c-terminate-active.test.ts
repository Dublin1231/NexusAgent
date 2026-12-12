import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import type { AdapterFactory } from '../agents/adapterFactory';
import { createAdapterRegistry } from '../agents/registry';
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
import { EventHub } from '../events/eventHub';
import { createOutbox } from '../events/outbox';
import { createDispatcher } from '../orchestrator/dispatcher';
import { createBudgetService } from '../services/budgetService';
import { createEvidenceService } from '../services/evidenceService';
import { createRunService } from '../services/runService';
import { createSettingsService } from '../services/settingsService';
import { SlotService } from '../services/slotService';
import { DomainError } from '../errors';
import { ApiStatusCode } from '../../src/shared/apiContracts';

const ACTOR = { type: 'USER' as const, id: 'rc1c-test', name: 'RC-1C' };
const CAPABILITIES: AgentCapabilities = {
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

class ControlledSession implements AgentSession {
  readonly pid = null;
  readonly sessionRef = null;
  readonly stopCalls: Array<{ reason: StopReason; graceMs: number }> = [];
  private naturalEnd = false;
  private releaseEvents!: () => void;
  private readonly released = new Promise<void>((resolve) => {
    this.releaseEvents = resolve;
  });

  async *events(): AsyncIterable<AgentEvent> {
    yield {
      sequence: 1,
      type: 'turn.status',
      at: '2026-12-12T00:00:00.000Z',
      payload: { status: 'started' },
    };
    await this.released;
    yield {
      sequence: 2,
      type: 'turn.status',
      at: '2026-12-12T00:00:01.000Z',
      payload: this.naturalEnd ? { status: 'completed', exitCode: 0 } : { status: 'running' },
    };
  }

  async steer(): Promise<void> {}

  async interrupt(): Promise<void> {}

  async stop(reason: StopReason, graceMs: number): Promise<{ leaked: number[] }> {
    this.stopCalls.push({ reason, graceMs });
    this.releaseEvents();
    return { leaked: [] };
  }

  completeNaturally(): void {
    this.naturalEnd = true;
    this.releaseEvents();
  }
}

class ControlledAdapter implements AgentAdapter {
  readonly id = 'fake' as const;
  readonly displayName = 'RC-1C Controlled Fake';
  readonly capabilities = CAPABILITIES;
  readonly sessions: ControlledSession[] = [];

  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const status = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.capabilities) as Array<keyof AgentCapabilities>) {
      status[key] = { status: 'verified', evidence: 'RC1C_TEST' };
    }
    return status;
  }

  async detect(): Promise<AgentDetectResult> {
    return { installed: true, loginState: 'detected' };
  }

  async createSession(_opts: AgentStartOptions & { hooks: SessionHooks }): Promise<AgentSession> {
    const session = new ControlledSession();
    this.sessions.push(session);
    return session;
  }
}

let seedSequence = 0;

function seedGoal(db: SqlDatabase): { goalId: string; taskIds: string[] } {
  const suffix = ++seedSequence;
  const projectId = `p-rc1c-${suffix}`;
  const goalId = `g-rc1c-${suffix}`;
  const taskId = `t-rc1c-${suffix}`;
  const now = '2026-12-12T00:00:00.000Z';
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'RC-1C Project', ?, 1, 'main', '3f99517', 'main', '3f99517', ?, ?)`
  ).run(projectId, path.join(os.tmpdir(), 'nexus-rc1c', String(suffix)), now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id,
       thread_status, goal_kind, created_at, updated_at)
     VALUES (?, ?, 'RC-1C Goal', '终结活动会话', 'single', 'fake', 'm-stub', 'single', 'fake', 'idle', 'single', ?, ?)`
  ).run(goalId, projectId, now, now);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, owner_id, owner_name,
       branch, created_at, updated_at)
     VALUES (?, ?, ?, '1.', 'RC-1C Task', 'desc', '待开始', 'fake', 'fake', 'main', ?, ?)`
  ).run(taskId, goalId, projectId, now, now);
  return { goalId, taskIds: [taskId] };
}

function createRig(adapter: ControlledAdapter, limit = 2) {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const hub = new EventHub(db);
  createOutbox(db, hub);
  const settings = createSettingsService(db);
  const budget = createBudgetService(db, settings);
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => limit);
  const adapterFactory: AdapterFactory = () => adapter;
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    adapterFactory,
    worktrees: null,
    queueTimeoutMs: 0,
  });
  const registry = createAdapterRegistry();
  registry.registerAdapter(adapter);
  const dispatcher = createDispatcher({
    db,
    runs,
    slots,
    budget,
    registry,
    adapterFactory,
    hub,
    detect: async () => ({ installed: true, loginState: 'detected' }),
  });
  return {
    db,
    runs,
    slots,
    dispatcher,
    close: async () => {
      for (const session of adapter.sessions) session.completeNaturally();
      await runs.drain();
      dispatcher.dispose();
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

function stateEventTypes(db: SqlDatabase, runId: string): string[] {
  return db
    .prepare('SELECT event_type FROM run_state_events WHERE aggregate_id = ? ORDER BY id')
    .all<{ event_type: string }>(runId)
    .map((row) => row.event_type);
}

function terminalEventTypes(db: SqlDatabase, runId: string): string[] {
  const types = new Set([
    'run.succeeded',
    'run.failed',
    'run.cancelled',
    'run.timeout',
    'run.interrupted',
    'run.start_failed',
  ]);
  return stateEventTypes(db, runId).filter((type) => types.has(type));
}

test('RC-1C：运行中终止会 stop 活动会话一次，且只落一个 cancelled 终态', async () => {
  const adapter = new ControlledAdapter();
  const rig = createRig(adapter);
  try {
    const seeded = seedGoal(rig.db);
    assert.equal(
      rig.db.prepare('SELECT status FROM tasks WHERE id = ?').get<{ status: string }>(seeded.taskIds[0])?.status,
      '待开始'
    );
    const dispatched = await rig.dispatcher.dispatchGoal(seeded.goalId, ACTOR, {
      willExecuteCommand: false,
    });
    const runId = dispatched.runId!;
    await waitUntil(
      () => adapter.sessions.length === 1 && rig.runs.get(runId).status === '运行中',
      '经公开派发进入运行中'
    );

    const terminated = rig.runs.terminate(runId, ACTOR);
    assert.equal(terminated.status, '已终止');
    assert.equal(terminated.outcome, 'cancelled');
    await waitUntil(() => adapter.sessions[0].stopCalls.length === 1, '活动会话收到 stop');
    await rig.runs.waitFor(runId);

    assert.deepEqual(adapter.sessions[0].stopCalls, [{ reason: 'user', graceMs: 5000 }]);
    assert.equal(rig.slots.activeCount, 0);
    assert.deepEqual(terminalEventTypes(rig.db, runId), ['run.cancelled']);
    assert.equal(stateEventTypes(rig.db, runId).filter((type) => type === 'run.cancelled').length, 1);
  } finally {
    await rig.close();
  }
});

test('RC-1C：排队中终止保持原行为，不创建会话也不写重复终态', async () => {
  const adapter = new ControlledAdapter();
  const rig = createRig(adapter, 1);
  try {
    const first = seedGoal(rig.db);
    const second = seedGoal(rig.db);
    const firstDispatch = await rig.dispatcher.dispatchGoal(first.goalId, ACTOR, {
      willExecuteCommand: false,
    });
    await waitUntil(
      () => adapter.sessions.length === 1 && rig.runs.get(firstDispatch.runId!).status === '运行中',
      '首个运行占满槽位'
    );
    const secondDispatch = await rig.dispatcher.dispatchGoal(second.goalId, ACTOR, {
      willExecuteCommand: false,
    });
    assert.equal(rig.runs.get(secondDispatch.runId!).status, '等待中');

    rig.runs.terminate(secondDispatch.runId!, ACTOR);
    await rig.runs.waitFor(secondDispatch.runId!);

    assert.equal(adapter.sessions.length, 1);
    assert.deepEqual(adapter.sessions[0].stopCalls, []);
    assert.deepEqual(terminalEventTypes(rig.db, secondDispatch.runId!), ['run.cancelled']);
    assert.equal(rig.runs.get(secondDispatch.runId!).outcome, 'cancelled');

    adapter.sessions[0].completeNaturally();
    await rig.runs.waitFor(firstDispatch.runId!);
  } finally {
    await rig.close();
  }
});

test('RC-1C：已完成后再终止仍返回原 INVALID_STATE_TRANSITION', async () => {
  const adapter = new ControlledAdapter();
  const rig = createRig(adapter);
  try {
    const seeded = seedGoal(rig.db);
    const dispatched = await rig.dispatcher.dispatchGoal(seeded.goalId, ACTOR, {
      willExecuteCommand: false,
    });
    const runId = dispatched.runId!;
    await waitUntil(() => adapter.sessions.length === 1, '会话创建');
    adapter.sessions[0].completeNaturally();
    await rig.runs.waitFor(runId);
    assert.equal(rig.runs.get(runId).status, '已完成');

    assert.throws(
      () => rig.runs.terminate(runId, ACTOR),
      (err: unknown) => err instanceof DomainError && err.code === ApiStatusCode.INVALID_STATE_TRANSITION
    );
    assert.deepEqual(terminalEventTypes(rig.db, runId), ['run.succeeded']);
  } finally {
    await rig.close();
  }
});

test('RC-1C：终止与自然结束并发时只落一个终态', async () => {
  const adapter = new ControlledAdapter();
  const rig = createRig(adapter);
  try {
    const seeded = seedGoal(rig.db);
    const dispatched = await rig.dispatcher.dispatchGoal(seeded.goalId, ACTOR, {
      willExecuteCommand: false,
    });
    const runId = dispatched.runId!;
    await waitUntil(
      () => adapter.sessions.length === 1 && rig.runs.get(runId).status === '运行中',
      '运行中'
    );

    adapter.sessions[0].completeNaturally();
    const terminated = rig.runs.terminate(runId, ACTOR);
    assert.equal(terminated.status, '已终止');
    await rig.runs.waitFor(runId);

    assert.deepEqual(adapter.sessions[0].stopCalls, [{ reason: 'user', graceMs: 5000 }]);
    assert.deepEqual(terminalEventTypes(rig.db, runId), ['run.cancelled']);
    assert.equal(rig.runs.get(runId).outcome, 'cancelled');
  } finally {
    await rig.close();
  }
});
