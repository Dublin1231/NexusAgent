import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdapterFactory } from '../agents/adapterFactory';
import { FakeAgentAdapter } from '../agents/fakeAgentAdapter';
import { CodexCliAdapter } from '../agents/codex/codexAdapter';
import { AdapterRegistry, createAdapterRegistry } from '../agents/registry';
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
import { ApiStatusCode } from '../../src/shared/apiContracts';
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
import { startTestServer } from './helpers';

const ACTOR = { type: 'USER' as const, id: 'dispatcher-test', name: 'dispatcher.test' };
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

class BlockingSession implements AgentSession {
  readonly pid = null;
  readonly sessionRef = null;
  private resolveDone!: () => void;
  private readonly done = new Promise<void>((resolve) => {
    this.resolveDone = resolve;
  });

  async *events(): AsyncIterable<AgentEvent> {
    await this.done;
    yield { sequence: 1, type: 'turn.status', at: 'T', payload: { status: 'completed', exitCode: 0 } };
  }

  async steer(): Promise<void> {}
  async interrupt(): Promise<void> {}

  async stop(_reason: StopReason, _graceMs: number): Promise<{ leaked: number[] }> {
    this.complete();
    return { leaked: [] };
  }

  complete(): void {
    this.resolveDone();
  }
}

class BlockingAdapter implements AgentAdapter {
  readonly displayName: string;
  readonly capabilities = ALL_CAPABILITIES;
  readonly sessions: BlockingSession[] = [];
  createSessionCalls = 0;
  lastOpts: (AgentStartOptions & { hooks: SessionHooks }) | null = null;

  constructor(readonly id: AgentAdapter['id']) {
    this.displayName = `Blocking ${id}`;
  }

  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const out = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.capabilities) as Array<keyof AgentCapabilities>) {
      out[key] = { status: 'verified', evidence: 'DISPATCHER_TEST' };
    }
    return out;
  }

  async detect(): Promise<AgentDetectResult> {
    return { installed: true, loginState: 'detected' };
  }

  async createSession(opts: AgentStartOptions & { hooks: SessionHooks }): Promise<AgentSession> {
    this.createSessionCalls += 1;
    this.lastOpts = opts;
    const session = new BlockingSession();
    this.sessions.push(session);
    return session;
  }
}

let seq = 0;
const nextDir = () => path.join(os.tmpdir(), 'nexus-dispatcher-test', String(++seq));

function seedGoal(
  db: SqlDatabase,
  opts: {
    providerId?: string;
    model?: string;
    isGit?: boolean;
    ownerId?: string;
    taskTitles?: string[];
  } = {}
): { projectId: string; goalId: string; taskIds: string[] } {
  const n = ++seq;
  const projectId = `p-dispatch-${n}`;
  const goalId = `g-dispatch-${n}`;
  const now = '2026-11-29T00:00:00.000Z';
  const providerId = opts.providerId ?? 'fake';
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'Dispatch Proj', ?, ?, 'main', 'abc1234', 'main', 'abc1234', ?, ?)`
  ).run(projectId, nextDir(), opts.isGit === false ? 0 : 1, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id,
       thread_status, goal_kind, created_at, updated_at)
     VALUES (?, ?, 'Dispatch Goal', 'Do work', 'single', ?, ?, 'single', ?, 'idle', 'single', ?, ?)`
  ).run(goalId, projectId, providerId, opts.model ?? 'm-stub', providerId, now, now);

  const titles = opts.taskTitles ?? ['Task'];
  const taskIds: string[] = [];
  for (const [index, title] of titles.entries()) {
    const taskId = `t-dispatch-${n}-${index}`;
    db.prepare(
      `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, owner_id, owner_name,
         branch, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'desc', '待开始', ?, ?, 'main', ?, ?)`
    ).run(taskId, goalId, projectId, `${index + 1}.`, title, opts.ownerId ?? providerId, opts.ownerId ?? providerId, now, now);
    taskIds.push(taskId);
  }
  return { projectId, goalId, taskIds };
}

function seedExecutor(
  db: SqlDatabase,
  id: string,
  permission: '只读' | '可写' | '需审批',
  archived = false
): void {
  const now = '2026-11-30T00:00:00.000Z';
  db.prepare(
    `INSERT INTO executors (id, name, provider_id, model, role_tag, permission, version, created_at, updated_at, archived_at)
     VALUES (?, ?, 'claude-code', 'm-stub', '', ?, 1, ?, ?, ?)`
  ).run(id, id, permission, now, now, archived ? now : null);
}

function createRig(opts: {
  adapter: AgentAdapter;
  registry?: AdapterRegistry;
  limit?: number;
  detect?: () => Promise<{ installed: boolean; loginState: 'detected' | 'not_detected' | 'unknown'; detail?: string }>;
  fetchFn?: typeof fetch;
  gatewayBaseUrl?: string;
  env?: NodeJS.ProcessEnv;
}) {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const hub = new EventHub(db);
  createOutbox(db, hub);
  const settings = createSettingsService(db);
  const budget = createBudgetService(db, settings);
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => opts.limit ?? 4);
  const adapterFactory: AdapterFactory = () => opts.adapter;
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    adapterFactory,
    worktrees: null,
    queueTimeoutMs: 0,
  });
  const registry = opts.registry ?? createAdapterRegistry();
  if (!registry.has(opts.adapter.id)) registry.registerAdapter(opts.adapter);
  const dispatcher = createDispatcher({
    db,
    runs,
    slots,
    budget,
    registry,
    adapterFactory,
    hub,
    detect: opts.detect,
    fetchFn: opts.fetchFn,
    gatewayBaseUrl: opts.gatewayBaseUrl,
    env: opts.env ?? {},
  });
  return {
    db,
    runs,
    slots,
    dispatcher,
    close: async () => {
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

function stateEventPayloads(db: SqlDatabase, runId: string, eventType: string): Array<Record<string, any>> {
  return db
    .prepare('SELECT payload_json FROM run_state_events WHERE aggregate_id = ? AND event_type = ? ORDER BY id')
    .all<{ payload_json: string }>(runId, eventType)
    .map((r) => JSON.parse(r.payload_json));
}

const modelsFetch = (ids: string[]): typeof fetch =>
  (async () =>
    new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;

const CAPABILITIES_JSON = fileURLToPath(new URL('../agents/capabilities.json', import.meta.url));

function codexRegistryWithProcessTreeKill(
  status: 'verified' | 'unverified'
): AdapterRegistry {
  const raw = JSON.parse(fs.readFileSync(CAPABILITIES_JSON, 'utf8')) as Record<string, any>;
  raw['codex-cli'].capabilities.processTreeKill = {
    status,
    evidence: 'DISPATCHER_TEST_INJECTED',
  };
  return new AdapterRegistry({ rawCapabilities: raw });
}

function codexRegistryWithHistoricalWorktree(): AdapterRegistry {
  const raw = JSON.parse(fs.readFileSync(CAPABILITIES_JSON, 'utf8')) as Record<string, any>;
  const worktree = raw['codex-cli'].capabilities.worktreeCompatible;
  raw['codex-cli'].capabilities.worktreeCompatible = {
    ...worktree,
    status: 'verified (elevated, ~/.codex)',
    variants: {
      ...worktree.variants,
      managed_unelevated: {
        status: 'unverified',
        evidence: 'DISPATCHER_TEST_INJECTED',
      },
    },
  };
  return new AdapterRegistry({ rawCapabilities: raw });
}

function historicalCodexCapabilitiesPath(): string {
  const raw = JSON.parse(fs.readFileSync(CAPABILITIES_JSON, 'utf8')) as Record<string, any>;
  const worktree = raw['codex-cli'].capabilities.worktreeCompatible;
  raw['codex-cli'].capabilities.worktreeCompatible = {
    ...worktree,
    status: 'verified (elevated, ~/.codex)',
    variants: {
      ...worktree.variants,
      managed_unelevated: {
        status: 'unverified',
        evidence: 'DISPATCHER_TEST_INJECTED',
      },
    },
  };
  const capabilitiesPath = path.join(os.tmpdir(), 'nexus-ra3-historical-capabilities.json');
  fs.writeFileSync(capabilitiesPath, JSON.stringify(raw, null, 2), 'utf8');
  return capabilitiesPath;
}

test('Dispatcher：第 5 个运行排队并显示排位；promote/cancel-queue 生效', async () => {
  const adapter = new BlockingAdapter('fake');
  const rig = createRig({ adapter, limit: 4 });
  try {
    const runs: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const { goalId } = seedGoal(rig.db);
      const out = await rig.dispatcher.dispatchGoal(goalId, ACTOR, { willExecuteCommand: false });
      runs.push(out.runId!);
    }
    await waitUntil(() => rig.slots.activeCount === 4, '前 4 个运行占满槽位');
    assert.deepEqual(rig.slots.queuedIds, [runs[4]]);
    assert.equal(rig.dispatcher.queuePositionOf(runs[4]), 1);
    assert.equal(stateEventPayloads(rig.db, runs[4], 'run.queued').at(-1)?.queuePosition, 1);
    assert.equal(rig.runs.get(runs[4]).status, '等待中');

    const { goalId: sixthGoal } = seedGoal(rig.db);
    const sixth = await rig.dispatcher.dispatchGoal(sixthGoal, ACTOR, { willExecuteCommand: false });
    assert.deepEqual(rig.slots.queuedIds, [runs[4], sixth.runId]);
    assert.equal(rig.dispatcher.queuePositionOf(sixth.runId!), 2);
    assert.equal(stateEventPayloads(rig.db, sixth.runId!, 'run.queued').at(-1)?.queuePosition, 2);

    const promoted = rig.dispatcher.promoteQueued(sixth.runId!);
    assert.equal(promoted.queuePosition, 1);
    assert.deepEqual(rig.slots.queuedIds, [sixth.runId, runs[4]]);
    assert.deepEqual(stateEventPayloads(rig.db, sixth.runId!, 'run.updated').at(-1), {
      status: '等待中',
      queuePosition: 1,
    });
    assert.deepEqual(stateEventPayloads(rig.db, runs[4], 'run.updated').at(-1), {
      status: '等待中',
      queuePosition: 2,
    });

    const cancelled = await rig.dispatcher.cancelQueued(sixth.runId!, ACTOR);
    assert.equal(cancelled.run.status, '已终止');
    assert.equal(cancelled.run.outcome, 'cancelled');
    assert.deepEqual(rig.slots.queuedIds, [runs[4]]);
    assert.deepEqual(stateEventPayloads(rig.db, runs[4], 'run.updated').at(-1), {
      status: '等待中',
      queuePosition: 1,
    });
    await rig.dispatcher.cancelQueued(runs[4], ACTOR);
  } finally {
    adapter.sessions.forEach((s) => s.complete());
    await rig.close();
  }
});

test('Dispatcher：排位变化事件——队首放行后其余排队依次减 1', async () => {
  const adapter = new BlockingAdapter('fake');
  const rig = createRig({ adapter, limit: 4 });
  try {
    const runs: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const { goalId } = seedGoal(rig.db);
      const out = await rig.dispatcher.dispatchGoal(goalId, ACTOR, { willExecuteCommand: false });
      runs.push(out.runId!);
    }
    await waitUntil(() => rig.slots.activeCount === 4 && adapter.sessions.length === 4, '前 4 个运行占满槽位');
    assert.deepEqual(rig.slots.queuedIds, [runs[4], runs[5]]);

    adapter.sessions[0].complete();
    await waitUntil(() => rig.slots.activeCount === 4 && rig.slots.queuedIds.length === 1, '队首放行');
    assert.deepEqual(rig.slots.queuedIds, [runs[5]]);
    assert.equal(rig.runs.get(runs[4]).status, '运行中');
    assert.deepEqual(stateEventPayloads(rig.db, runs[5], 'run.updated').at(-1), {
      status: '等待中',
      queuePosition: 1,
    });
  } finally {
    for (const id of [...rig.slots.queuedIds]) {
      if (rig.runs.get(id).status === '等待中') await rig.dispatcher.cancelQueued(id, ACTOR);
    }
    for (let i = 0; i < adapter.sessions.length; i += 1) adapter.sessions[i].complete();
    await rig.close();
  }
});

test('Dispatcher：派发响应 branch——未绑定 worktree 为 null，已绑定返回分支名', async () => {
  const adapter = new BlockingAdapter('fake');
  const rig = createRig({ adapter, limit: 4 });
  try {
    const unbound = await rig.dispatcher.dispatchGoal(seedGoal(rig.db).goalId, ACTOR, { willExecuteCommand: false });
    assert.equal(unbound.branch, null);
    assert.equal(unbound.dispatched[0].branch, null);

    const bound = seedGoal(rig.db);
    const now = '2026-11-30T00:00:00.000Z';
    rig.db
      .prepare(
        `INSERT INTO worktrees (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, status, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'origin/main', 'abc1234', 'ready', 1, ?, ?)`
      )
      .run(
        `wt-dispatch-${bound.taskIds[0]}`,
        bound.taskIds[0],
        bound.goalId,
        bound.projectId,
        nextDir(),
        'nexus/1.',
        now,
        now
      );
    const dispatched = await rig.dispatcher.dispatchGoal(bound.goalId, ACTOR, { willExecuteCommand: false });
    assert.equal(dispatched.branch, 'nexus/1.');
    assert.equal(dispatched.dispatched[0].branch, 'nexus/1.');
  } finally {
    adapter.sessions.forEach((s) => s.complete());
    await rig.close();
  }
});

test('Dispatcher：前一个任务完成后自动派发下一个', async () => {
  const adapter = new FakeAgentAdapter({ stepDelayMs: 0 });
  const rig = createRig({ adapter });
  try {
    const { goalId, taskIds } = seedGoal(rig.db, { taskTitles: ['方案梳理与评审', '编码实现', '测试与验证'] });
    const first = await rig.dispatcher.dispatchGoal(goalId, ACTOR, { willExecuteCommand: false });
    assert.equal(first.taskId, taskIds[0]);
    await waitUntil(() => rig.dispatcher.getGoalState(goalId)?.status === 'done', '顺序派发完成');

    const allRuns = taskIds.map((taskId) => rig.runs.list({ taskId }));
    allRuns.forEach((list, i) => {
      assert.equal(list.length, 1, `任务 ${taskIds[i]} 应只有一个运行`);
      assert.equal(list[0].status, '已完成');
    });
    assert.ok(
      Date.parse(allRuns[1][0].queuedAt) >= Date.parse(allRuns[0][0].endedAt!),
      '第二个任务必须在前一个完成后才入队'
    );
    assert.ok(
      Date.parse(allRuns[2][0].queuedAt) >= Date.parse(allRuns[1][0].endedAt!),
      '第三个任务必须在前一个完成后才入队'
    );
  } finally {
    await rig.close();
  }
});

test('Dispatcher：注入 processTreeKill=unverified 时 Codex 命令执行任务被 42230 拦截，Claude 正常派发', async () => {
  const codex = new BlockingAdapter('codex-cli');
  const codexRig = createRig({
    adapter: codex,
    registry: codexRegistryWithProcessTreeKill('unverified'),
    detect: async () => ({ installed: true, loginState: 'detected' }),
    fetchFn: modelsFetch(['m-stub']),
  });
  try {
    const { goalId } = seedGoal(codexRig.db, { providerId: 'codex-cli' });
    await assert.rejects(
      codexRig.dispatcher.dispatchGoal(goalId, ACTOR, { willExecuteCommand: true }),
      (err: unknown) =>
        err instanceof DomainError &&
        err.code === ApiStatusCode.CAPABILITY_GATE_FAILED &&
        JSON.stringify(err.extra).includes('processTreeKill')
    );
    assert.equal(codex.createSessionCalls, 0);
    assert.equal(codexRig.runs.list({}).length, 0);
  } finally {
    await codexRig.close();
  }

  const claude = new BlockingAdapter('claude-code');
  const claudeRig = createRig({
    adapter: claude,
    detect: async () => ({ installed: true, loginState: 'detected' }),
  });
  try {
    const { goalId } = seedGoal(claudeRig.db, { providerId: 'claude-code' });
    const out = await claudeRig.dispatcher.dispatchGoal(goalId, ACTOR, { willExecuteCommand: true });
    assert.ok(out.runId);
    await waitUntil(() => claude.createSessionCalls === 1, 'Claude 会话创建');
    assert.equal(claude.lastOpts?.task.willExecuteCommand, true);
    assert.equal(claudeRig.runs.get(out.runId!).willExecuteCommand, true);
    claude.sessions.forEach((s) => s.complete());
    await claudeRig.runs.waitFor(out.runId!);
    assert.equal(claudeRig.runs.get(out.runId!).status, '已完成');
  } finally {
    await claudeRig.close();
  }
});

test('Dispatcher：注入历史 codex 能力快照时只读命令任务放行，可写任务仍被 42230 拦截', async () => {
  const codex = new BlockingAdapter('codex-cli');
  const rig = createRig({
    adapter: codex,
    registry: codexRegistryWithHistoricalWorktree(),
    detect: async () => ({ installed: true, loginState: 'detected' }),
    fetchFn: modelsFetch(['m-stub']),
  });
  try {
    const readable = seedGoal(rig.db, { providerId: 'codex-cli' });
    const out = await rig.dispatcher.dispatchGoal(readable.goalId, ACTOR, {
      willExecuteCommand: true,
    });
    assert.ok(out.runId);
    await waitUntil(() => codex.createSessionCalls === 1, 'Codex 只读命令会话创建');
    assert.equal(codex.lastOpts?.task.willExecuteCommand, true);
    codex.sessions.forEach((s) => s.complete());
    await rig.runs.waitFor(out.runId!);
    assert.equal(rig.runs.get(out.runId!).status, '已完成');

    const writable = seedGoal(rig.db, {
      providerId: 'codex-cli',
      ownerId: 'exec-codex-writable',
    });
    seedExecutor(rig.db, 'exec-codex-writable', '可写');
    await assert.rejects(
      rig.dispatcher.dispatchGoal(writable.goalId, ACTOR, { willExecuteCommand: false }),
      (err: unknown) =>
        err instanceof DomainError &&
        err.code === ApiStatusCode.CAPABILITY_GATE_FAILED &&
        JSON.stringify(err.extra).includes('worktreeCompatible')
    );
    assert.equal(codex.createSessionCalls, 1);
    assert.equal(rig.runs.list({}).length, 1);
  } finally {
    codex.sessions.forEach((s) => s.complete());
    await rig.close();
  }
});

test('Dispatcher：willExecuteCommand 与推断值原样贯通到 createSession（显式 false 不被二次改写）', async () => {
  const adapter = new BlockingAdapter('claude-code');
  const rig = createRig({
    adapter,
    detect: async () => ({ installed: true, loginState: 'detected' }),
  });
  try {
    const { goalId } = seedGoal(rig.db, {
      providerId: 'claude-code',
      taskTitles: ['执行 npm test 与构建脚本'],
    });
    const out = await rig.dispatcher.dispatchGoal(goalId, ACTOR, { willExecuteCommand: false });
    await waitUntil(() => adapter.createSessionCalls === 1, 'Claude 会话创建');

    // 任务文本明显是命令类，但显式 false 是 Dispatcher 的最终结论：会话侧必须收到同一个值
    assert.equal(adapter.lastOpts?.task.willExecuteCommand, false);
    assert.equal(rig.runs.get(out.runId!).willExecuteCommand, false);
    const row = rig.db
      .prepare('SELECT will_execute_command FROM runs WHERE id = ?')
      .get<{ will_execute_command: number }>(out.runId!);
    assert.equal(Number(row?.will_execute_command), 0);

    adapter.sessions.forEach((s) => s.complete());
    await rig.runs.waitFor(out.runId!);
  } finally {
    await rig.close();
  }
});

test('Dispatcher：模型不在 /v1/models 时零消耗拦截，不创建运行也不拉起会话', async () => {
  const adapter = new BlockingAdapter('codex-cli');
  let fetchedUrl = '';
  const rig = createRig({
    adapter,
    detect: async () => ({ installed: true, loginState: 'detected' }),
    gatewayBaseUrl: 'http://127.0.0.1:3999',
    fetchFn: (async (input: string | URL | Request) => {
      fetchedUrl = String(input);
      return new Response(JSON.stringify({ data: [{ id: 'other-model' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch,
  });
  try {
    const { goalId } = seedGoal(rig.db, { providerId: 'codex-cli', model: 'missing-model' });
    await assert.rejects(
      rig.dispatcher.dispatchGoal(goalId, ACTOR, { willExecuteCommand: false }),
      (err: unknown) =>
        err instanceof DomainError &&
        err.code === ApiStatusCode.DISPATCH_PRECHECK_FAILED &&
        JSON.stringify(err.extra).includes('model_unavailable')
    );
    assert.equal(fetchedUrl, 'http://127.0.0.1:3999/v1/models');
    assert.equal(adapter.createSessionCalls, 0);
    assert.equal(rig.runs.list({}).length, 0);
  } finally {
    await rig.close();
  }
});

test('Dispatcher：进程环境中的 ANTHROPIC_BASE_URL 与 Claude 会话创建读到同一网关地址', async () => {
  const previous = process.env.ANTHROPIC_BASE_URL;
  const baseUrl = 'http://127.0.0.1:3919';
  process.env.ANTHROPIC_BASE_URL = baseUrl;
  const adapter = new BlockingAdapter('claude-code');
  let fetchedUrl = '';
  const rig = createRig({
    adapter,
    detect: async () => ({ installed: true, loginState: 'detected' }),
    env: process.env,
    fetchFn: (async (input: string | URL | Request) => {
      fetchedUrl = String(input);
      return new Response(JSON.stringify({ data: [{ id: 'm-stub' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch,
  });
  try {
    const { goalId } = seedGoal(rig.db, { providerId: 'claude-code' });
    const out = await rig.dispatcher.dispatchGoal(goalId, ACTOR, { willExecuteCommand: true });
    await waitUntil(() => adapter.createSessionCalls === 1, 'Claude 会话创建');
    assert.equal(fetchedUrl, `${baseUrl}/v1/models`);
    assert.equal(adapter.lastOpts?.env.ANTHROPIC_BASE_URL, baseUrl);
    adapter.sessions.forEach((s) => s.complete());
    await rig.runs.waitFor(out.runId!);
  } finally {
    if (previous === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = previous;
    await rig.close();
  }
});

test('Dispatcher RA-1A：NEXUS_CODEX_AUTH_MODE=cli 跳过网关模型校验且仍可派发', async () => {
  const localAppData = fs.mkdtempSync(path.join(os.homedir(), 'nexus-ra1a-dispatch-'));
  const adapter = new BlockingAdapter('codex-cli');
  let fetchCount = 0;
  const rig = createRig({
    adapter,
    env: {
      NEXUS_CODEX_AUTH_MODE: 'cli',
      LOCALAPPDATA: localAppData,
      USERPROFILE: path.join(localAppData, 'user'),
    },
    detect: async () => ({ installed: true, loginState: 'detected' }),
    fetchFn: (async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({ data: [{ id: 'm-stub' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch,
  });
  try {
    const { goalId } = seedGoal(rig.db, { providerId: 'codex-cli' });
    const out = await rig.dispatcher.dispatchGoal(goalId, ACTOR, {
      willExecuteCommand: false,
    });
    assert.ok(out.runId);
    await waitUntil(() => adapter.createSessionCalls === 1, 'Codex cli 会话创建');
    assert.equal(fetchCount, 0, 'cli 模式不得请求 /v1/models');
    adapter.sessions.forEach((s) => s.complete());
    await rig.runs.waitFor(out.runId!);
    assert.equal(rig.runs.get(out.runId!).status, '已完成');
  } finally {
    adapter.sessions.forEach((s) => s.complete());
    await rig.close();
    fs.rmSync(localAppData, { recursive: true, force: true });
  }
});

test('Dispatcher：非 Git 项目与未登录执行者在队列前被 42210 拦截', async () => {
  const adapter = new BlockingAdapter('claude-code');
  const rig = createRig({
    adapter,
    detect: async () => ({ installed: true, loginState: 'not_detected' }),
  });
  try {
    const { goalId } = seedGoal(rig.db, { providerId: 'claude-code', isGit: false });
    await assert.rejects(
      rig.dispatcher.dispatchGoal(goalId, ACTOR, { willExecuteCommand: false }),
      (err: unknown) => {
        if (!(err instanceof DomainError) || err.code !== ApiStatusCode.DISPATCH_PRECHECK_FAILED) return false;
        const text = JSON.stringify(err.extra);
        return text.includes('not_git') && text.includes('not_logged_in');
      }
    );
    assert.equal(rig.slots.queuedIds.length, 0);
    assert.equal(rig.runs.list({}).length, 0);
  } finally {
    await rig.close();
  }
});

test('POST /goals/:id/dispatch：42210 信封与 reasons 经 HTTP 路由返回', async () => {
  const srv = await startTestServer({ NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' });
  try {
    const { goalId } = seedGoal(srv.db!, { isGit: false });
    const res = await srv.api(`/api/v1/goals/${goalId}/dispatch`, { method: 'POST', json: {} });
    assert.equal(res.status, 422, JSON.stringify(res.body));
    assert.equal(res.body.code, ApiStatusCode.DISPATCH_PRECHECK_FAILED);
    assert.equal(res.body.data.reasons[0].reason, 'not_git');
  } finally {
    await srv.close();
  }
});

test('RunService：会话权限取自 executors.permission（可写/需审批）', async () => {
  for (const permission of ['可写', '需审批'] as const) {
    const adapter = new BlockingAdapter('claude-code');
    const rig = createRig({
      adapter,
      detect: async () => ({ installed: true, loginState: 'detected' }),
    });
    try {
      const executorId = permission === '可写' ? 'exec-writable' : 'exec-approval';
      const { goalId } = seedGoal(rig.db, { providerId: 'claude-code', ownerId: executorId });
      seedExecutor(rig.db, executorId, permission);

      const out = await rig.dispatcher.dispatchGoal(goalId, ACTOR, { willExecuteCommand: false });
      await waitUntil(() => adapter.createSessionCalls === 1, 'Claude 会话创建');
      assert.equal(adapter.lastOpts?.task.permission, permission);

      adapter.sessions.forEach((s) => s.complete());
      await rig.runs.waitFor(out.runId!);
    } finally {
      await rig.close();
    }
  }
});

test('RunService：owner_id 为空/不存在/已归档时权限回退只读', async () => {
  const cases = [
    { label: 'owner_id 为空', ownerId: '' },
    { label: '执行者不存在', ownerId: 'exec-missing' },
    { label: '执行者已归档', ownerId: 'exec-archived', archived: true },
  ] as const;

  for (const item of cases) {
    const adapter = new BlockingAdapter('claude-code');
    const rig = createRig({
      adapter,
      detect: async () => ({ installed: true, loginState: 'detected' }),
    });
    try {
      const { taskIds } = seedGoal(rig.db, { providerId: 'claude-code', ownerId: item.ownerId });
      if ('archived' in item) seedExecutor(rig.db, item.ownerId, '可写', true);

      const run = rig.runs.start({ taskId: taskIds[0], commit: 'abc1234' }, ACTOR);
      await waitUntil(() => adapter.createSessionCalls === 1, `${item.label} 会话创建`);
      assert.equal(adapter.lastOpts?.task.permission, '只读', item.label);

      adapter.sessions.forEach((s) => s.complete());
      await rig.runs.waitFor(run.id);
    } finally {
      await rig.close();
    }
  }
});

test('RunService：可写执行者交给 Codex 时门禁拦截，运行落为 failed 而非裸崩溃', async () => {
  const adapter = new CodexCliAdapter({
    platform: 'win32',
    baseEnv: process.env,
    capabilitiesPath: historicalCodexCapabilitiesPath(),
  });
  const rig = createRig({ adapter, registry: codexRegistryWithHistoricalWorktree() });
  try {
    const { taskIds } = seedGoal(rig.db, { providerId: 'codex-cli', ownerId: 'exec-codex-writable' });
    seedExecutor(rig.db, 'exec-codex-writable', '可写');

    const run = rig.runs.start({ taskId: taskIds[0], commit: 'abc1234' }, ACTOR);
    await waitUntil(() => rig.runs.get(run.id).outcome !== null, 'Codex 门禁运行结束', 5000);

    const done = rig.runs.get(run.id);
    assert.equal(done.status, '已终止');
    assert.equal(done.outcome, 'failed');
    assert.match(done.failureReason ?? '', /42230/);
  } finally {
    await rig.close();
  }
});
