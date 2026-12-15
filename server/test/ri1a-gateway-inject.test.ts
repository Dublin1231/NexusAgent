import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { AdapterFactory } from '../agents/adapterFactory';
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentEvent,
  AgentSession,
  AgentStartOptions,
  CapabilityVerificationEntry,
  SessionHooks,
  StopReason,
} from '../agents/types';
import { createAdapterRegistry } from '../agents/registry';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { EventHub } from '../events/eventHub';
import { createOutbox } from '../events/outbox';
import { createLiveEnvInjector } from '../gateway/envInjector';
import { createDispatcher } from '../orchestrator/dispatcher';
import { createBudgetService } from '../services/budgetService';
import { createEvidenceService } from '../services/evidenceService';
import { createRunService } from '../services/runService';
import { createSettingsService } from '../services/settingsService';
import { SlotService } from '../services/slotService';
import { DomainError } from '../errors';
import { makeTempDir, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const FAKE_GATEWAY_SOURCE = path.join(MODULE_DIR, 'fixtures', 'fakeGateway.mjs');
const ADMIN_KEY = 'ab'.repeat(32);
const REAL_FAKE = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' } as const;
const ACTOR = { type: 'USER' as const, id: 'ri1a-test', name: 'ri1a.test' };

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

class QuickSession implements AgentSession {
  readonly pid = null;
  readonly sessionRef = null;
  async *events(): AsyncIterable<AgentEvent> {
    yield { sequence: 1, type: 'turn.status', at: new Date().toISOString(), payload: { status: 'completed', exitCode: 0 } };
  }
  async steer(): Promise<void> {}
  async interrupt(): Promise<void> {}
  async stop(_reason: StopReason, _graceMs: number): Promise<{ leaked: number[] }> {
    return { leaked: [] };
  }
}

class QuickAdapter implements AgentAdapter {
  readonly displayName = 'Quick claude';
  readonly capabilities = ALL_CAPABILITIES;
  constructor(readonly id: AgentAdapter['id']) {}
  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const out = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.capabilities) as Array<keyof AgentCapabilities>) {
      out[key] = { status: 'verified', evidence: 'RI1A_TEST' };
    }
    return out;
  }
  async detect(): Promise<{ installed: boolean; loginState: 'detected' }> {
    return { installed: true, loginState: 'detected' };
  }
  async createSession(_opts: AgentStartOptions & { hooks: SessionHooks }): Promise<AgentSession> {
    return new QuickSession();
  }
}

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RI-1A Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'ri1a@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

async function openProject(srv: TestServer, dir: string): Promise<{ id: string; commit: string }> {
  const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return { id: opened.body.data.id, commit: opened.body.data.commit || '0000000' };
}

async function createGoalTask(srv: TestServer, projectId: string, prompt: string): Promise<string> {
  const created = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: { projectId, prompt, divisionMode: 'single', providerId: 'codex', model: 'gpt-5.3-codex' },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const taskId = created.body.data.goal.goalTaskIds[0];
  assert.ok(taskId);
  return taskId;
}

async function gatewayState(srv: TestServer): Promise<{ status: string; actualPort: number | null }> {
  const res = await srv.api('/api/v1/gateway');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
}

async function waitFor(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`等待超时：${label}`);
}

async function startGateway(srv: TestServer): Promise<number> {
  const res = await srv.api('/api/v1/gateway/start', { method: 'POST' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  await waitFor(async () => (await gatewayState(srv)).status === 'running', 'gateway running');
  const state = await gatewayState(srv);
  assert.ok(state.actualPort, '网关运行中必须有 actualPort');
  return state.actualPort!;
}

function makeGatewayOptions(root: string) {
  const resourceDir = path.join(root, 'resources');
  fs.mkdirSync(resourceDir, { recursive: true });
  const scriptPath = path.join(resourceDir, 'fakeGateway.mjs');
  fs.copyFileSync(FAKE_GATEWAY_SOURCE, scriptPath);
  return {
    resourceDir,
    executableName: 'fakeGateway.mjs',
    command: process.execPath,
    args: [scriptPath],
    verifyFn: async (dir: string) => ({ resourceDir: dir, verifiedFiles: ['fakeGateway.mjs'] }),
    acl: async () => {},
    adminKeyFactory: () => ADMIN_KEY,
    gatewayInfoTimeoutMs: 5_000,
    gatewayInfoPollIntervalMs: 25,
    healthTimeoutMs: 5_000,
    healthPollIntervalMs: 25,
    stopConfirmMs: 5_000,
    restartBaseDelayMs: 20,
    restartMaxDelayMs: 60,
  };
}

test('RI-1A createLiveEnvInjector：实时端点变化后新调用拿新值，端点缺失 fail closed', () => {
  let endpoint: { gatewayBaseUrl: string } | null = { gatewayBaseUrl: 'http://127.0.0.1:4501' };
  const injector = createLiveEnvInjector(() => endpoint);
  const request = {
    adapterId: 'codex-cli' as const,
    baseEnv: process.env,
    callerEnv: {},
    model: 'gpt-5.3-codex',
    taskId: 'ri1a-task',
    platform: process.platform,
  };

  const first = injector.forRun(request) as { env: Record<string, string>; codexConfigToml: string };
  assert.equal(first.env.MAGPIE_API_KEY, 'magpie');
  assert.match(first.codexConfigToml, /base_url = "http:\/\/127\.0\.0\.1:4501\/v1"/);
  assert.equal(Object.keys(first.env).some((key) => /ADMIN/i.test(key)), false);

  endpoint = { gatewayBaseUrl: 'http://127.0.0.1:4502' };
  const second = injector.forRun(request) as { codexConfigToml: string };
  assert.match(second.codexConfigToml, /base_url = "http:\/\/127\.0\.0\.1:4502\/v1"/);

  const claude = injector.forRun({ ...request, adapterId: 'claude-code' }) as { env: Record<string, string> };
  assert.equal(claude.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:4502');
  assert.equal(claude.env.ANTHROPIC_API_KEY, 'magpie');
  assert.equal('ANTHROPIC_AUTH_TOKEN' in claude.env, false);

  endpoint = null;
  assert.throws(() => injector.forRun(request), /网关未运行/);
});

test('RI-1A real 派发注入运行中网关动态地址；重启后新运行拿新端口；Key 不泄露', async () => {
  const gwRoot = makeTempDir('ri1a-gw-');
  const projectDir = makeTempDir('ri1a-git-');
  const captured: Array<Record<string, string>> = [];
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: { onSessionEnv: (env) => captured.push({ ...env }) },
    gatewayOptions: makeGatewayOptions(gwRoot),
  });

  try {
    const port1 = await startGateway(srv);
    const commit = initGitRepo(projectDir);
    const project = await openProject(srv, projectDir);

    const task1 = await createGoalTask(srv, project.id, '只读分析任务');
    const run1 = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId: task1, commit } });
    assert.equal(run1.status, 200, JSON.stringify(run1.body));
    await srv.runs.waitFor(run1.body.data.id);
    assert.equal(captured.length, 1, '第一次派发必须只启动一次会话');
    assert.equal(captured[0].NEXUS_GATEWAY_URL, `http://127.0.0.1:${port1}`);
    assert.equal(Object.keys(captured[0]).some((key) => /ADMIN/i.test(key)), false);

    for (const url of [
      `/api/v1/runs/${run1.body.data.id}`,
      `/api/v1/runs/${run1.body.data.id}/steps`,
      `/api/v1/runs/${run1.body.data.id}/logs`,
    ]) {
      const res = await srv.api(url);
      assert.notEqual(res.status, 404, url);
      assert.equal(JSON.stringify(res.body).includes(ADMIN_KEY), false, `${url} 不得出现 Admin Key`);
    }

    await srv.api('/api/v1/gateway/stop', { method: 'POST' });
    await waitFor(async () => (await gatewayState(srv)).status !== 'running', 'gateway stopped');
    const port2 = await startGateway(srv);
    assert.notEqual(port2, port1, '重启后必须换新端口');

    const task2 = await createGoalTask(srv, project.id, '只读分析任务二');
    const run2 = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId: task2, commit } });
    assert.equal(run2.status, 200, JSON.stringify(run2.body));
    await srv.runs.waitFor(run2.body.data.id);
    assert.equal(captured.length, 2);
    assert.equal(captured[1].NEXUS_GATEWAY_URL, `http://127.0.0.1:${port2}`);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(projectDir, 'ri1a git');
    await removeTempDirWithRetry(gwRoot, 'ri1a gateway');
  }
});

test('RI-1A demo 模式不注入网关地址（保持现状）', async () => {
  const captured: Array<Record<string, string>> = [];
  const srv = await startTestServer(
    { NEXUS_DATA_MODE: 'demo', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' },
    { fakeAdapter: { onSessionEnv: (env) => captured.push({ ...env }) } }
  );
  try {
    const goals = await srv.api('/api/v1/goals');
    assert.equal(goals.status, 200, JSON.stringify(goals.body));
    assert.equal(captured.length, 0, 'demo 不应在启动阶段注入');
  } finally {
    await srv.close();
  }
});

function createGatewayRig(getRuntime: () => { running: boolean; baseUrl: string | null }) {
  const db: SqlDatabase = openDatabase(':memory:');
  runMigrations(db);
  const hub = new EventHub(db);
  createOutbox(db, hub);
  const settings = createSettingsService(db);
  const budget = createBudgetService(db, settings);
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => 4);
  const adapter = new QuickAdapter('claude-code');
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
    gatewayRuntime: getRuntime,
    fetchFn: async () =>
      new Response(JSON.stringify({ data: [{ id: 'm-stub' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  });

  const now = '2026-12-15T00:00:00.000Z';
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES ('p-ri1a', 'RI1A', ?, 1, 'main', 'abc1234', 'main', 'abc1234', ?, ?)`
  ).run(path.join(os.tmpdir(), 'ri1a-rig'), now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id,
       thread_status, goal_kind, created_at, updated_at)
     VALUES ('g-ri1a', 'p-ri1a', 'RI1A Goal', 'Do work', 'single', 'claude-code', 'm-stub', 'single', 'claude-code', 'idle', 'single', ?, ?)`
  ).run(now, now);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, owner_id, owner_name,
       branch, created_at, updated_at)
     VALUES ('t-ri1a', 'g-ri1a', 'p-ri1a', '1.', 'Task', 'desc', '待开始', 'claude-code', 'claude-code', 'main', ?, ?)`
  ).run(now, now);

  return {
    db,
    runs,
    dispatcher,
    close: async () => {
      await runs.drain();
      dispatcher.dispose();
      db.close();
    },
  };
}

test('RI-1A 网关未运行时派发被拒（42210/gateway_down），启动后可重试', async () => {
  let running = false;
  const rig = createGatewayRig(() =>
    running
      ? { running: true, baseUrl: 'http://127.0.0.1:4599' }
      : { running: false, baseUrl: null }
  );
  try {
    await assert.rejects(
      () => rig.dispatcher.dispatchGoal('g-ri1a', ACTOR, {}),
      (error) => {
        assert.ok(error instanceof DomainError);
        assert.equal(error.code, ApiStatusCode.DISPATCH_PRECHECK_FAILED);
        const extra = (error as DomainError).extra as
          | { data?: { reasons?: Array<{ reason: string }> } }
          | undefined;
        const reasons = extra?.data?.reasons ?? [];
        assert.equal(reasons[0]?.reason, 'gateway_down');
        return true;
      }
    );
    const runCount = rig.db.prepare('SELECT COUNT(*) AS n FROM runs').get<{ n: number }>()?.n;
    assert.equal(Number(runCount), 0, '被拒后不得创建运行');

    running = true;
    const retried = await rig.dispatcher.dispatchGoal('g-ri1a', ACTOR, {});
    assert.ok(retried.runId, '网关就绪后重试应成功创建运行');
  } finally {
    await rig.close();
  }
});
