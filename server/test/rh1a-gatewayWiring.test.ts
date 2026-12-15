import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MAGPIE_EXECUTABLE,
  GatewayHealthError,
  GatewayInfoError,
  GatewayManager,
  type GatewayManagedProcess,
  type GatewayManagerOptions,
} from '../gateway/magpieManager';
import { MagpieAdminClient } from '../gateway/magpieAdmin';
import { ProcessManager, type AgentExit, type SpawnAgentOptions } from '../process/processManager';
import { createProcessIdentityApi } from '../process/processIdentity';
import { readPidRecords } from '../process/pidFile';
import { startTestServer } from './helpers';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(MODULE_DIR, '../..');
const FAKE_GATEWAY_SOURCE = path.join(MODULE_DIR, 'fixtures', 'fakeGateway.mjs');
const PROCGUARD_PATH = path.join(REPO_ROOT, 'tools', 'procguard', 'bin', 'nexus-procguard.exe');

const REAL = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };
const ADMIN_KEY_PATTERN = /^[0-9a-f]{64}$/;

const tempDirs: string[] = [];
const managers: GatewayManager[] = [];

after(async () => {
  for (const manager of managers.reverse()) {
    await manager.dispose().catch(() => {});
  }
  for (const dir of tempDirs.reverse()) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function gatewayInfoPathFor(dataDir: string): string {
  return path.join(dataDir, 'magpie', 'config', 'magpie', 'gateway.json');
}

function writeGatewayInfo(options: SpawnAgentOptions, body: unknown): void {
  const configHome = options.env?.XDG_CONFIG_HOME;
  assert.ok(configHome, 'spawn 环境必须包含 XDG_CONFIG_HOME');
  const file = path.join(configHome, 'magpie', 'gateway.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
}

function makeChild(): ChildProcess {
  const child = new PassThrough() as unknown as ChildProcess;
  (child as unknown as { stderr: PassThrough }).stderr = new PassThrough();
  return child;
}

class ScriptedSpawner {
  readonly records: SpawnAgentOptions[] = [];
  readonly stopCalls: number[] = [];
  private nextPid = 31_000;

  constructor(private readonly onSpawn?: (options: SpawnAgentOptions, pid: number) => void) {}

  async spawnAgent(options: SpawnAgentOptions): Promise<GatewayManagedProcess> {
    const pid = this.nextPid++;
    this.records.push(options);
    let settleExit!: (exit: AgentExit) => void;
    const exited = new Promise<AgentExit>((resolve) => {
      settleExit = resolve;
    });
    this.onSpawn?.(options, pid);
    return {
      pid,
      startedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, pid - 31_000)).toISOString(),
      child: makeChild(),
      exited,
      async stop() {
        settleExit({ code: 0, signal: null });
        return { forced: false, exitCode: 0, leftoverPids: [] };
      },
      async forceKill() {
        settleExit({ code: null, signal: 'SIGKILL' });
      },
      dispose() {},
    };
  }
}

function makeUnitManager(
  dataDir: string,
  spawner: ScriptedSpawner,
  overrides: Partial<GatewayManagerOptions> = {}
): GatewayManager {
  const manager = new GatewayManager({
    dataDir,
    resourceDir: path.join(dataDir, 'resources'),
    processManager: spawner,
    verifyFn: async (resourceDir) => ({
      resourceDir,
      verifiedFiles: [DEFAULT_MAGPIE_EXECUTABLE],
    }),
    healthCheck: async () => {},
    acl: async () => {},
    gatewayInfoTimeoutMs: 150,
    gatewayInfoPollIntervalMs: 20,
    ...overrides,
  });
  managers.push(manager);
  return manager;
}

function prepareResourceDir(baseDir: string): { resourceDir: string; scriptPath: string } {
  if (!fs.existsSync(PROCGUARD_PATH)) {
    throw new Error(`缺少 nexus-procguard.exe，请先 npm run build:procguard：${PROCGUARD_PATH}`);
  }
  const resourceDir = path.join(baseDir, 'resources');
  fs.mkdirSync(resourceDir, { recursive: true });
  const scriptPath = path.join(resourceDir, 'fakeGateway.mjs');
  const content = fs.readFileSync(FAKE_GATEWAY_SOURCE);
  fs.writeFileSync(scriptPath, content);
  const hash = crypto.createHash('sha256').update(content).digest('hex');
  fs.writeFileSync(
    path.join(resourceDir, 'SHA256SUMS'),
    `${hash}  fakeGateway.mjs\n`,
    'utf8'
  );
  return { resourceDir, scriptPath };
}

function makeRealManager(
  baseDir: string,
  overrides: Partial<GatewayManagerOptions> = {}
): { manager: GatewayManager; dataDir: string } {
  const { resourceDir, scriptPath } = prepareResourceDir(baseDir);
  const dataDir = path.join(baseDir, 'data');
  const processManager = new ProcessManager({ dataDir, procguardPath: PROCGUARD_PATH });
  const manager = new GatewayManager({
    dataDir,
    resourceDir,
    executableName: 'fakeGateway.mjs',
    command: process.execPath,
    args: [scriptPath],
    processManager,
    acl: async () => {},
    gatewayInfoTimeoutMs: 5_000,
    gatewayInfoPollIntervalMs: 25,
    healthTimeoutMs: 5_000,
    healthPollIntervalMs: 25,
    stopConfirmMs: 5_000,
    restartBaseDelayMs: 20,
    restartMaxDelayMs: 60,
    ...overrides,
  });
  managers.push(manager);
  return { manager, dataDir };
}

function waitFor(predicate: () => boolean, timeoutMs = 5_000, intervalMs = 20): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() >= deadline) return reject(new Error('等待条件超时'));
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

test('gateway.json 缺失或字段非法时 fail-closed，不进入健康检查', async () => {
  const missingData = makeTempDir('rh1a-info-missing-');
  const missingSpawner = new ScriptedSpawner();
  let healthCalled = false;
  const missing = makeUnitManager(missingData, missingSpawner, {
    healthCheck: async () => {
      healthCalled = true;
    },
  });

  await assert.rejects(
    () => missing.start(),
    (error) => {
      assert.ok(error instanceof GatewayInfoError);
      assert.equal(error.code, 'GATEWAY_INFO_UNAVAILABLE');
      return true;
    }
  );
  assert.equal(healthCalled, false);
  assert.equal(missing.getState().status, 'failed');
  assert.equal(missing.getAdminEndpoint(), null);

  const invalidData = makeTempDir('rh1a-info-invalid-');
  const invalidSpawner = new ScriptedSpawner((options, pid) => {
    writeGatewayInfo(options, { addr: '0.0.0.0:8080', pid });
  });
  await assert.rejects(
    () => makeUnitManager(invalidData, invalidSpawner).start(),
    (error) => {
      assert.ok(error instanceof GatewayInfoError);
      assert.match(error.message, /addr/);
      return true;
    }
  );

  const mismatchData = makeTempDir('rh1a-info-mismatch-');
  const mismatchSpawner = new ScriptedSpawner((options, pid) => {
    writeGatewayInfo(options, { addr: '127.0.0.1:43210', pid: pid + 1 });
  });
  await assert.rejects(
    () => makeUnitManager(mismatchData, mismatchSpawner).start(),
    (error) => {
      assert.ok(error instanceof GatewayInfoError);
      assert.match(error.message, /pid/);
      return true;
    }
  );
});

test('真实 procguard Job 树下启停 10 次，按 pid+createdAt 核对无残留', async () => {
  const { manager, dataDir } = makeRealManager(makeTempDir('rh1a-real-10x-'));
  const identityApi = createProcessIdentityApi();
  const identities: string[] = [];

  for (let round = 0; round < 10; round += 1) {
    const state = await manager.start();
    assert.equal(state.status, 'running');
    assert.ok(state.actualPort !== null && state.actualPort > 0);
    assert.ok(state.pid);
    assert.ok(state.processStartedAt);

    const endpoint = manager.getAdminEndpoint();
    assert.ok(endpoint);
    assert.equal(endpoint.baseUrl, `http://127.0.0.1:${state.actualPort}`);
    assert.match(endpoint.adminKey, ADMIN_KEY_PATTERN);

    const info = JSON.parse(fs.readFileSync(gatewayInfoPathFor(dataDir), 'utf8'));
    assert.equal(info.addr, `127.0.0.1:${state.actualPort}`);
    assert.equal(info.pid, state.pid);

    identities.push(`${state.pid}:${state.processStartedAt}`);

    await manager.stop();
    assert.equal(manager.getState().status, 'stopped');
    assert.equal(manager.getAdminEndpoint(), null);
    await waitFor(() => readPidRecords(dataDir).length === 0, 3_000);
    assert.equal(
      identityApi.isAlive({ pid: state.pid, createdAt: state.processStartedAt }),
      false
    );
  }

  assert.equal(new Set(identities).size, 10);
});

test('崩溃后自动重启，换新进程身份并保持可服务', async () => {
  const baseDir = makeTempDir('rh1a-crash-');
  const crashCounter = path.join(baseDir, 'crash-count.txt');
  const { manager, dataDir } = makeRealManager(baseDir, {
    maxRestarts: 2,
    restartWindowMs: 60_000,
    extraEnv: {
      FAKE_GATEWAY_CRASH_AFTER_MS: '1200',
      FAKE_GATEWAY_CRASH_COUNTER: crashCounter,
    },
  });

  const first = await manager.start();
  assert.ok(first.pid);
  await waitFor(
    () =>
      manager.getState().restartCount === 1 &&
      manager.getState().status === 'running' &&
      manager.getState().pid !== first.pid,
    10_000
  );

  const second = manager.getState();
  assert.notEqual(second.pid, first.pid);
  assert.notEqual(second.processStartedAt, first.processStartedAt);
  assert.ok(second.actualPort !== null && second.actualPort > 0);
  assert.equal(fs.readFileSync(crashCounter, 'utf8'), '1');

  await manager.stop();
  await waitFor(() => readPidRecords(dataDir).length === 0, 3_000);
});

test('健康检查超时按 timeout 失败并清理进程', async () => {
  const { manager, dataDir } = makeRealManager(makeTempDir('rh1a-health-'), {
    extraEnv: { FAKE_GATEWAY_NO_HELLO: '1' },
    healthTimeoutMs: 300,
    healthPollIntervalMs: 25,
  });

  await assert.rejects(
    () => manager.start(),
    (error) => {
      assert.ok(error instanceof GatewayHealthError);
      assert.equal(error.kind, 'timeout');
      return true;
    }
  );

  assert.equal(manager.getState().status, 'failed');
  assert.equal(manager.getAdminEndpoint(), null);
  await waitFor(() => readPidRecords(dataDir).length === 0, 3_000);
});

test('运行期 Admin 端点注册、待同步重试与 Key 脱敏', async () => {
  const { manager } = makeRealManager(makeTempDir('rh1a-admin-'));
  const vendorKey = 'rh1a-vendor-key-0123456789abcdef';
  const client = new MagpieAdminClient({
    baseUrl: () => manager.getAdminEndpoint()?.baseUrl ?? null,
    adminKey: () => manager.getAdminEndpoint()?.adminKey ?? null,
    timeoutMs: 2_000,
  });

  await manager.start();
  const firstEndpoint = manager.getAdminEndpoint();
  assert.ok(firstEndpoint);

  const saved = await client.saveProvider({
    id: 'vendor-rh1a-1',
    name: 'RH-1a Vendor',
    protocol: 'openai',
    baseUrl: 'https://api.example.invalid/v1',
    models: ['model-a'],
    key: vendorKey,
    create: true,
  });
  await client.whenIdle();
  assert.equal(saved.ok, true);

  const firstRequests = (await (
    await fetch(`${firstEndpoint.baseUrl}/api/test/requests`)
  ).json()) as Array<{ authorization: string | null; body: { key?: string } }>;
  assert.equal(firstRequests.length, 1);
  assert.equal(firstRequests[0].authorization, `Bearer ${firstEndpoint.adminKey}`);
  assert.equal(firstRequests[0].body.key, vendorKey);

  await manager.stop();
  const failed = await client.saveProvider({
    id: 'vendor-rh1a-2',
    name: 'RH-1a Pending',
    protocol: 'openai',
    baseUrl: 'https://api.example.invalid/v1',
    models: ['model-b'],
    key: vendorKey,
    create: true,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.pending, true);

  const pendingText = JSON.stringify(client.getPending());
  assert.match(pendingText, /vendor-rh1a-2/);
  assert.ok(!pendingText.includes(vendorKey));
  assert.ok(!pendingText.includes(firstEndpoint.adminKey));

  await manager.start();
  const secondEndpoint = manager.getAdminEndpoint();
  assert.ok(secondEndpoint);
  const retried = await client.retryPending();
  assert.deepEqual(retried, { attempted: 1, succeeded: 1, failed: 0 });
  assert.deepEqual(client.getPending(), []);

  const secondRequests = (await (
    await fetch(`${secondEndpoint.baseUrl}/api/test/requests`)
  ).json()) as Array<{ authorization: string | null }>;
  assert.equal(secondRequests.length, 1);
  assert.equal(secondRequests[0].authorization, `Bearer ${secondEndpoint.adminKey}`);

  const publicText =
    JSON.stringify(manager.getState()) +
    JSON.stringify(manager.getStatus()) +
    JSON.stringify(client.getPending());
  assert.ok(!publicText.includes(firstEndpoint.adminKey));
  assert.ok(!publicText.includes(secondEndpoint.adminKey));
  assert.ok(!publicText.includes(vendorKey));

  await manager.stop();
});

test('real 段注册真实 GatewayManager，资源校验失败如实报错；demo 保持未注册', async () => {
  const logs: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map((arg) => String(arg)).join(' '));
  };
  try {
    const real = await startTestServer(REAL);
    try {
      await waitFor(
        () => logs.some((line) => line.includes('gateway=unavailable:MANIFEST_EMPTY')),
        3_000
      );
      const status = await real.api('/api/v1/gateway');
      assert.equal(status.status, 200);
      assert.equal(status.body.code, 0);
      assert.equal(status.body.data.installation, 'missing');
      assert.equal(status.body.data.installed, false);
      assert.equal(status.body.data.reasonCode, 'MANIFEST_EMPTY');
      assert.notEqual(status.body.data.availability, 'running');

      const start = await real.api('/api/v1/gateway/start', { method: 'POST' });
      assert.equal(start.status, 422);
      assert.equal(start.body.code, 42201);
      assert.equal(start.body.reasonCode, 'MANIFEST_EMPTY');
      assert.equal(start.body.action, 'start');
    } finally {
      await real.close();
    }

    const demo = await startTestServer();
    try {
      const res = await demo.api('/api/v1/gateway');
      assert.equal(res.status, 404);
    } finally {
      await demo.close();
    }
  } finally {
    console.log = originalLog;
  }
});
