import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import {
  DEFAULT_MAGPIE_EXECUTABLE,
  DEFAULT_MAGPIE_RESOURCE_DIR,
  GatewayDisposedError,
  GatewayHealthError,
  GatewayManager,
  GatewayStartError,
  checkMagpieHealth,
  selectFreePort,
  type GatewayHealthCheck,
  type GatewayManagerOptions,
  type GatewayManagedProcess,
} from '../gateway/magpieManager';
import { MagpieVerifyError, verifyMagpieResources } from '../gateway/magpieVerify';
import type { AgentExit, SpawnAgentOptions } from '../process/processManager';

const tempDirs: string[] = [];
const managers: GatewayManager[] = [];

after(async () => {
  for (const manager of managers) {
    await manager.dispose().catch(() => {});
  }
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix = 'nexus-be402-manager-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeChild(): ChildProcess {
  const child = new PassThrough() as unknown as ChildProcess;
  (child as unknown as { stderr: PassThrough }).stderr = new PassThrough();
  return child;
}

interface FakeProcessRecord {
  pid: number;
  startedAt: string;
  spawn: SpawnAgentOptions;
  live: boolean;
  stopCalls: number;
  disposeCalls: number;
  handle: GatewayManagedProcess;
  kill: (exit: AgentExit) => void;
}

class FakeProcessManager {
  readonly records: FakeProcessRecord[] = [];
  spawnError: unknown = null;
  private nextPid = 20_000;
  private nextPort = 60_000;
  private clock = 0;

  async spawnAgent(options: SpawnAgentOptions): Promise<GatewayManagedProcess> {
    if (this.spawnError) throw this.spawnError;
    const pid = this.nextPid++;
    const startedAt = new Date(Date.UTC(2026, 0, 1, 0, 0, this.clock++)).toISOString();
    const xdgConfig = options.env?.XDG_CONFIG_HOME;
    if (xdgConfig) {
      const infoPath = path.join(xdgConfig, 'magpie', 'gateway.json');
      fs.mkdirSync(path.dirname(infoPath), { recursive: true });
      fs.writeFileSync(
        infoPath,
        JSON.stringify({ addr: `127.0.0.1:${this.nextPort++}`, pid, role: 'serve' }),
        'utf8'
      );
    }
    let settleExit!: (exit: AgentExit) => void;
    const exited = new Promise<AgentExit>((resolve) => {
      settleExit = resolve;
    });
    let settled = false;

    const record: FakeProcessRecord = {
      pid,
      startedAt,
      spawn: options,
      live: true,
      stopCalls: 0,
      disposeCalls: 0,
      handle: null as unknown as GatewayManagedProcess,
      kill: () => {},
    };
    const finish = (exit: AgentExit): void => {
      if (settled) return;
      settled = true;
      record.live = false;
      settleExit(exit);
    };

    record.handle = {
      pid,
      startedAt,
      child: makeChild(),
      exited,
      async stop() {
        record.stopCalls += 1;
        finish({ code: 0, signal: null });
        return { forced: false, exitCode: 0, leftoverPids: [] };
      },
      async forceKill() {
        finish({ code: null, signal: 'SIGKILL' });
      },
      dispose() {
        record.disposeCalls += 1;
      },
    };
    record.kill = finish;
    this.records.push(record);
    return record.handle;
  }

  liveRecords(): FakeProcessRecord[] {
    return this.records.filter((record) => record.live);
  }
}

function makePortAllocator(start = 50_000): () => Promise<number> {
  let nextPort = start;
  return async () => nextPort++;
}

function makeVerifier() {
  return async (resourceDir: string) => ({
    resourceDir,
    verifiedFiles: [DEFAULT_MAGPIE_EXECUTABLE],
  });
}

function makeManager(
  dataDir: string,
  fake: FakeProcessManager,
  overrides: Partial<GatewayManagerOptions> = {}
): { manager: GatewayManager; aclTargets: string[] } {
  const aclTargets: string[] = [];
  const manager = new GatewayManager({
    dataDir,
    resourceDir: path.join(dataDir, 'resources'),
    processManager: fake,
    verifyFn: makeVerifier(),
    allocatePort: makePortAllocator(),
    healthCheck: async () => {},
    acl: async (targetPath) => {
      aclTargets.push(targetPath);
    },
    ...overrides,
  });
  managers.push(manager);
  return { manager, aclTargets };
}

function waitFor(
  predicate: () => boolean,
  timeoutMs = 2_000,
  intervalMs = 10
): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const check = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error('等待条件超时'));
        return;
      }
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function writeResourceFixture(dir: string, executableContent: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, DEFAULT_MAGPIE_EXECUTABLE), executableContent);
  const hash = crypto.createHash('sha256').update(executableContent).digest('hex');
  fs.writeFileSync(
    path.join(dir, 'SHA256SUMS'),
    `${hash}  ${DEFAULT_MAGPIE_EXECUTABLE}\n`,
    'utf8'
  );
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') resolve(address.port);
      else reject(new Error('无法读取测试 HTTP 端口'));
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

test('启动停止 10 次后无残留，spawn 参数与隔离环境符合契约', async () => {
  const dataDir = makeTempDir();
  const resourceDir = path.join(dataDir, 'resources');
  const fake = new FakeProcessManager();
  const { manager, aclTargets } = makeManager(dataDir, fake);
  const identities: string[] = [];

  for (let round = 0; round < 10; round += 1) {
    const state = await manager.start();
    assert.equal(state.status, 'running');
    assert.equal(state.port, 'dynamic');
    assert.ok(state.actualPort);
    assert.ok(state.pid);
    assert.ok(state.processStartedAt);
    assert.equal(fake.liveRecords().length, 1);

    const status = manager.getStatus();
    assert.equal(status.status, 'running');
    assert.equal(status.actualPort, state.actualPort);
    identities.push(`${state.pid}:${state.processStartedAt}`);

    const stopped = await manager.stop();
    assert.equal(stopped.status, 'stopped');
    assert.equal(stopped.pid, null);
    assert.equal(stopped.processStartedAt, null);
    assert.equal(fake.liveRecords().length, 0);
    assert.equal(manager.getStatus().status, 'stopped');
  }

  assert.equal(new Set(identities).size, 10);
  assert.equal(fake.records.length, 10);
  for (const record of fake.records) {
    assert.equal(record.live, false);
    assert.equal(record.stopCalls, 1);
    assert.equal(record.disposeCalls, 1);
  }

  const first = fake.records[0].spawn;
  assert.equal(first.runId, 'gateway-magpie');
  assert.equal(first.command, path.join(resourceDir, DEFAULT_MAGPIE_EXECUTABLE));
  assert.deepEqual(first.args, ['serve']);
  assert.equal(first.cwd, path.join(dataDir, 'magpie'));
  assert.match(first.env?.MAGPIE_ADDR ?? '', /^127\.0\.0\.1:\d+$/);
  assert.equal(first.env?.MAGPIE_NO_ACCOUNTS, '1');
  assert.equal(first.env?.MAGPIE_NO_STATS, '1');
  assert.equal(first.env?.DO_NOT_TRACK, '1');
  assert.equal(first.env?.MAGPIE_PARTNERS, 'off');
  assert.equal(first.env?.HOME, path.join(dataDir, 'magpie', 'home'));
  assert.equal(
    first.env?.APPDATA,
    path.join(dataDir, 'magpie', 'home', 'AppData', 'Roaming')
  );
  assert.equal(
    first.env?.LOCALAPPDATA,
    path.join(dataDir, 'magpie', 'home', 'AppData', 'Local')
  );
  assert.equal(first.env?.CODEX_HOME, path.join(dataDir, 'magpie', 'home', '.codex'));
  assert.equal(first.env?.CLAUDE_CONFIG_DIR, path.join(dataDir, 'magpie', 'home', '.claude'));
  assert.equal(first.env?.NO_PROXY, '127.0.0.1,localhost');
  assert.equal(aclTargets.length, 10);
  assert.ok(aclTargets.every((targetPath) => targetPath === path.join(dataDir, 'magpie')));
});

test('并发 start 复用同一启动过程，不重复拉起进程', async () => {
  const dataDir = makeTempDir();
  const fake = new FakeProcessManager();
  const { manager } = makeManager(dataDir, fake);

  const states = await Promise.all([manager.start(), manager.start()]);

  assert.equal(fake.records.length, 1);
  assert.equal(states[0].pid, states[1].pid);
  assert.equal(manager.getState().status, 'running');
  await manager.stop();
  assert.equal(fake.liveRecords().length, 0);
});

test('临时副本资源校验通过后可启动；篡改副本后拒绝启动且不 spawn', async () => {
  const baseDir = makeTempDir();
  const sourceDir = path.join(baseDir, 'source');
  writeResourceFixture(sourceDir, 'dummy-magpie-binary');
  const goodCopy = path.join(baseDir, 'good-copy');
  const tamperedCopy = path.join(baseDir, 'tampered-copy');
  fs.cpSync(sourceDir, goodCopy, { recursive: true });
  fs.cpSync(sourceDir, tamperedCopy, { recursive: true });

  await verifyMagpieResources(sourceDir);

  const goodFake = new FakeProcessManager();
  const goodManager = new GatewayManager({
    dataDir: path.join(baseDir, 'good-data'),
    resourceDir: goodCopy,
    processManager: goodFake,
    allocatePort: makePortAllocator(51_000),
    healthCheck: async () => {},
    acl: async () => {},
  });
  managers.push(goodManager);
  const goodState = await goodManager.start();
  assert.equal(goodState.status, 'running');
  assert.equal(goodFake.records.length, 1);
  await goodManager.stop();

  const sourceManifestBefore = fs.readFileSync(path.join(sourceDir, 'SHA256SUMS'));
  fs.writeFileSync(path.join(tamperedCopy, DEFAULT_MAGPIE_EXECUTABLE), 'tampered');

  const badFake = new FakeProcessManager();
  const badManager = new GatewayManager({
    dataDir: path.join(baseDir, 'bad-data'),
    resourceDir: tamperedCopy,
    processManager: badFake,
    allocatePort: makePortAllocator(52_000),
    healthCheck: async () => {},
    acl: async () => {},
  });
  managers.push(badManager);
  await assert.rejects(
    () => badManager.start(),
    (error) => {
      assert.ok(error instanceof MagpieVerifyError);
      assert.ok(error.issues.some((issue) => issue.code === 'CHECKSUM_MISMATCH'));
      return true;
    }
  );

  assert.equal(badFake.records.length, 0);
  assert.equal(badManager.getState().status, 'failed');
  assert.match(badManager.getState().lastError ?? '', /校验失败/);
  assert.deepEqual(fs.readFileSync(path.join(sourceDir, 'SHA256SUMS')), sourceManifestBefore);
});

test('默认资源目录为空清单，拒绝启动并保持原件不变', async () => {
  const manifestPath = path.join(DEFAULT_MAGPIE_RESOURCE_DIR, 'SHA256SUMS');
  const manifestBefore = fs.readFileSync(manifestPath);
  const fake = new FakeProcessManager();
  const { manager } = makeManager(makeTempDir(), fake, {
    resourceDir: DEFAULT_MAGPIE_RESOURCE_DIR,
    verifyFn: undefined,
  });

  await assert.rejects(
    () => manager.start(),
    (error) => {
      assert.ok(error instanceof MagpieVerifyError);
      assert.ok(error.issues.some((issue) => issue.code === 'MANIFEST_EMPTY'));
      return true;
    }
  );

  assert.equal(fake.records.length, 0);
  assert.equal(manager.getState().status, 'failed');
  assert.deepEqual(fs.readFileSync(manifestPath), manifestBefore);
});

test('健康检查失败时拒绝启动并清理已拉起进程', async () => {
  const fake = new FakeProcessManager();
  const healthCheck: GatewayHealthCheck = async () => {
    throw new Error('health boom');
  };
  const { manager } = makeManager(makeTempDir(), fake, { healthCheck });

  await assert.rejects(() => manager.start(), /health boom/);

  assert.equal(fake.records.length, 1);
  assert.equal(fake.records[0].stopCalls, 1);
  assert.equal(fake.records[0].disposeCalls, 1);
  assert.equal(fake.liveRecords().length, 0);
  assert.equal(manager.getState().status, 'failed');
  assert.match(manager.getState().lastError ?? '', /health boom/);
  assert.equal(manager.getState().actualPort, null);
  assert.equal(manager.getState().pid, null);
});

test('健康检查期间进程退出时按 exited 失败并清理', async () => {
  const fake = new FakeProcessManager();
  const healthCheck: GatewayHealthCheck = async () => {
    await delay(80);
  };
  const { manager } = makeManager(makeTempDir(), fake, { healthCheck });

  const starting = manager.start();
  await waitFor(() => fake.records.length === 1);
  fake.records[0].kill({ code: 1, signal: null });

  await assert.rejects(
    () => starting,
    (error) => {
      assert.ok(error instanceof GatewayHealthError);
      assert.equal(error.kind, 'exited');
      return true;
    }
  );
  assert.equal(fake.liveRecords().length, 0);
  assert.equal(manager.getState().status, 'failed');
});

test('模拟强杀后自动重启，达到上限后 failed 且不再拉起', async () => {
  const fake = new FakeProcessManager();
  const { manager } = makeManager(makeTempDir(), fake, {
    maxRestarts: 2,
    restartWindowMs: 60_000,
    restartBaseDelayMs: 5,
    restartMaxDelayMs: 10,
  });

  await manager.start();
  assert.equal(fake.records.length, 1);

  fake.records[0].kill({ code: null, signal: 'SIGKILL' });
  await waitFor(() => fake.records.length === 2 && manager.getState().status === 'running');
  assert.equal(manager.getState().restartCount, 1);
  assert.notEqual(fake.records[1].pid, fake.records[0].pid);
  assert.notEqual(fake.records[1].startedAt, fake.records[0].startedAt);

  fake.records[1].kill({ code: null, signal: 'SIGKILL' });
  await waitFor(() => fake.records.length === 3 && manager.getState().status === 'running');
  assert.equal(manager.getState().restartCount, 2);

  fake.records[2].kill({ code: null, signal: 'SIGKILL' });
  await waitFor(() => manager.getState().status === 'failed');
  assert.equal(fake.records.length, 3);
  assert.equal(fake.liveRecords().length, 0);
  assert.match(manager.getState().lastError ?? '', /重启上限/);
  assert.equal(manager.getState().restartCount, 2);

  await delay(100);
  assert.equal(fake.records.length, 3);
  assert.equal(manager.getState().status, 'failed');
});

test('重启时健康检查失败计入重启次数，达到上限后 failed', async () => {
  const fake = new FakeProcessManager();
  let healthCalls = 0;
  const healthCheck: GatewayHealthCheck = async () => {
    healthCalls += 1;
    if (healthCalls > 1) throw new Error('restart health failed');
  };
  const { manager } = makeManager(makeTempDir(), fake, {
    healthCheck,
    maxRestarts: 1,
    restartWindowMs: 60_000,
    restartBaseDelayMs: 5,
    restartMaxDelayMs: 10,
  });

  await manager.start();
  fake.records[0].kill({ code: 1, signal: null });
  await waitFor(() => manager.getState().status === 'failed');

  assert.equal(fake.records.length, 2);
  assert.equal(fake.records[1].stopCalls, 1);
  assert.equal(fake.liveRecords().length, 0);
  assert.match(manager.getState().lastError ?? '', /重启失败/);
  assert.match(manager.getState().lastError ?? '', /重启上限/);
  assert.equal(manager.getState().restartCount, 1);
});

test('dispose 幂等、清理整条运行记录并拒绝再次启动', async () => {
  const exitListenerBaseline = process.listenerCount('exit');
  const fake = new FakeProcessManager();
  const { manager } = makeManager(makeTempDir(), fake);

  await manager.start();
  const record = fake.records[0];
  await manager.dispose();

  assert.equal(manager.getState().status, 'disposed');
  assert.equal(fake.liveRecords().length, 0);
  assert.equal(record.stopCalls, 1);
  assert.equal(record.disposeCalls, 1);
  assert.equal(manager.getState().pid, null);
  assert.equal(process.listenerCount('exit'), exitListenerBaseline);

  await manager.dispose();
  assert.equal(record.stopCalls, 1);
  assert.equal(record.disposeCalls, 1);

  await assert.rejects(
    () => manager.start(),
    (error) => error instanceof GatewayDisposedError
  );
  const stopped = await manager.stop();
  assert.equal(stopped.status, 'disposed');
});

test('重启等待期间 dispose 会取消定时器且不拉起新进程', async () => {
  const fake = new FakeProcessManager();
  const { manager } = makeManager(makeTempDir(), fake, {
    maxRestarts: 3,
    restartBaseDelayMs: 200,
    restartMaxDelayMs: 200,
  });

  await manager.start();
  fake.records[0].kill({ code: null, signal: 'SIGKILL' });
  await waitFor(() => manager.getState().status === 'restarting');

  await manager.dispose();
  await delay(80);

  assert.equal(manager.getState().status, 'disposed');
  assert.equal(fake.records.length, 1);
  assert.equal(fake.liveRecords().length, 0);
});

test('selectFreePort 显式跳过 4317/4318/4319', async () => {
  const attempts: number[] = [];
  const queue = [4317, 4318, 4319, 51_234];
  const port = await selectFreePort(async () => {
    const next = queue.shift();
    assert.notEqual(next, undefined);
    attempts.push(next as number);
    return next as number;
  });

  assert.equal(port, 51_234);
  assert.deepEqual(attempts, [4317, 4318, 4319, 51_234]);
});

test('连续 20 次命中保留端口时拒绝启动', async () => {
  await assert.rejects(
    () => selectFreePort(async () => 4317),
    (error) => error instanceof GatewayStartError
  );
});

test('checkMagpieHealth 在超时内轮询 /api/hello 并识别 Magpie', async () => {
  const server = http.createServer((request, response) => {
    if (request.url === '/api/hello') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ name: 'magpie', version: '0.1.4651' }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  const port = await listen(server);
  try {
    await checkMagpieHealth(port, { timeoutMs: 1_000, pollIntervalMs: 10 });
  } finally {
    await closeServer(server);
  }
});

test('checkMagpieHealth 超时返回 GatewayHealthError 并区分端口冲突响应', async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(503);
    response.end('not ready');
  });
  const port = await listen(server);
  try {
    const startedAt = Date.now();
    await assert.rejects(
      () => checkMagpieHealth(port, { timeoutMs: 120, pollIntervalMs: 20 }),
      (error) => {
        assert.ok(error instanceof GatewayHealthError);
        assert.equal(error.kind, 'port_conflict');
        return true;
      }
    );
    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs >= 100, `实际耗时 ${elapsedMs}ms 短于预期`);
    assert.ok(elapsedMs < 1_500, `实际耗时 ${elapsedMs}ms 超出上限`);
  } finally {
    await closeServer(server);
  }
});

test('checkMagpieHealth 对持续输出但永不结束的响应仍按超时终止', async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    const timer = setInterval(() => {
      if (!response.destroyed) response.write(' ');
    }, 10);
    response.once('close', () => clearInterval(timer));
    response.once('error', () => clearInterval(timer));
  });
  const port = await listen(server);
  try {
    const startedAt = Date.now();
    await assert.rejects(
      () => checkMagpieHealth(port, { timeoutMs: 120, pollIntervalMs: 20 }),
      (error) => {
        assert.ok(error instanceof GatewayHealthError);
        assert.equal(error.kind, 'timeout');
        return true;
      }
    );
    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs < 1_500, `实际耗时 ${elapsedMs}ms 超出上限`);
  } finally {
    server.closeAllConnections?.();
    await closeServer(server);
  }
});
