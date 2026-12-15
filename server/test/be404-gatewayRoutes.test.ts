import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { createRealModelProviders } from '../../src/data/agentCatalog';
import type { CustomModelVendor, ModelProviderConfig } from '../../src/types/platform';
import {
  DEFAULT_MAGPIE_EXECUTABLE,
  GatewayManager,
  type GatewayManagedProcess,
  type GatewayManagerOptions,
} from '../gateway/magpieManager';
import { MagpieVerifyError } from '../gateway/magpieVerify';
import type { AgentExit, SpawnAgentOptions } from '../process/processManager';
import {
  createGatewayRouter,
  type GatewayCatalogDeps,
  type GatewayRoutesDeps,
} from '../routes/gatewayRoutes';

const tempDirs: string[] = [];
const managers: GatewayManager[] = [];
const closers: Array<() => Promise<void>> = [];

after(async () => {
  for (const manager of managers.reverse()) {
    await manager.dispose().catch(() => {});
  }
  for (const close of closers.reverse()) {
    await close().catch(() => {});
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

function testKey(label: string): string {
  return ['be404', label, Math.random().toString(36).slice(2)].join('-');
}

interface FakeProcessRecord {
  spawn: SpawnAgentOptions;
  live: boolean;
  stopCalls: number;
  disposeCalls: number;
  handle: GatewayManagedProcess;
}

class FakeProcessManager {
  readonly records: FakeProcessRecord[] = [];
  portOverride: number | null = null;
  private nextPid = 21_000;
  private nextPort = 61_000;

  async spawnAgent(options: SpawnAgentOptions): Promise<GatewayManagedProcess> {
    const pid = this.nextPid++;
    const startedAt = new Date(Date.UTC(2026, 0, 1, 0, 0, this.records.length)).toISOString();
    const xdgConfig = options.env?.XDG_CONFIG_HOME;
    if (xdgConfig) {
      const infoPath = path.join(xdgConfig, 'magpie', 'gateway.json');
      fs.mkdirSync(path.dirname(infoPath), { recursive: true });
      const port = this.portOverride ?? this.nextPort++;
      fs.writeFileSync(
        infoPath,
        JSON.stringify({ addr: `127.0.0.1:${port}`, pid, role: 'serve' }),
        'utf8'
      );
    }
    let settleExit!: (exit: AgentExit) => void;
    const exited = new Promise<AgentExit>((resolve) => {
      settleExit = resolve;
    });
    let settled = false;
    const child = new PassThrough() as unknown as ChildProcess;
    (child as unknown as { stderr: PassThrough }).stderr = new PassThrough();

    const record: FakeProcessRecord = {
      spawn: options,
      live: true,
      stopCalls: 0,
      disposeCalls: 0,
      handle: null as unknown as GatewayManagedProcess,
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
      child,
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
    this.records.push(record);
    return record.handle;
  }
}

function createManager(
  dataDir: string,
  fake: FakeProcessManager,
  overrides: Partial<GatewayManagerOptions> = {}
): GatewayManager {
  const manager = new GatewayManager({
    dataDir,
    resourceDir: path.join(dataDir, 'resources'),
    processManager: fake,
    verifyFn: async (resourceDir) => ({
      resourceDir,
      verifiedFiles: [DEFAULT_MAGPIE_EXECUTABLE],
    }),
    allocatePort: async () => 45_000,
    healthCheck: async () => {},
    acl: async () => {},
    ...overrides,
  });
  managers.push(manager);
  return manager;
}

interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
}

interface TestServer {
  url: string;
  port: number;
  close: () => Promise<void>;
}

interface FakeHttpServer extends TestServer {
  requests: RecordedRequest[];
}

async function startFakeHttpServer(handler: http.RequestListener): Promise<FakeHttpServer> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    requests.push({
      method: req.method ?? '',
      url: req.url ?? '',
      headers: req.headers,
    });
    handler(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const close = async (): Promise<void> => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  };
  closers.push(close);
  return { url: `http://127.0.0.1:${port}`, port, requests, close };
}

async function startRouterServer(deps: GatewayRoutesDeps): Promise<TestServer> {
  const app = express();
  app.use(express.json());
  app.use(createGatewayRouter(deps));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', reject);
  });
  const { port } = server.address() as AddressInfo;
  const close = async (): Promise<void> => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  };
  closers.push(close);
  return { url: `http://127.0.0.1:${port}`, port, close };
}

async function api(
  baseUrl: string,
  pathname: string,
  init: RequestInit = {}
): Promise<{ status: number; body: any }> {
  const response = await fetch(baseUrl + pathname, init);
  const text = await response.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    // 非 JSON 响应原样返回，便于断言
  }
  return { status: response.status, body };
}

const emptyCatalog: GatewayCatalogDeps = {
  listProviders: (base) => base,
  readSecretForInternalUse: () => null,
};

function catalogWithVendor(
  vendor: CustomModelVendor,
  apiKey: string | null
): GatewayCatalogDeps {
  return {
    listProviders(base: ModelProviderConfig[]) {
      return base.map((provider) =>
        provider.kind === 'custom-api'
          ? {
              ...provider,
              gatewayVendors: [vendor],
              models: vendor.models.map((model) => `${vendor.name}/${model}`),
              configured: true,
            }
          : provider
      );
    },
    readSecretForInternalUse(id) {
      return id === vendor.id ? apiKey : null;
    },
  };
}

function makeVendor(
  input: Pick<CustomModelVendor, 'id' | 'name' | 'protocol' | 'baseUrl' | 'models'> &
    Partial<Pick<CustomModelVendor, 'requiresKey' | 'hasKey'>>
): CustomModelVendor {
  return {
    requiresKey: true,
    hasKey: true,
    ...input,
  };
}

function modelsHandler(models: string[]): http.RequestListener {
  return (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
      return;
    }
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('unexpected request');
  };
}

test('GET /api/v1/gateway：gateway=null 返回未接入，不伪造运行态', async () => {
  const srv = await startRouterServer({ gateway: null, catalog: emptyCatalog });
  const res = await api(srv.url, '/api/v1/gateway');

  assert.equal(res.status, 200);
  assert.equal(res.body.code, 0);
  assert.equal(res.body.data.status, 'stopped');
  assert.equal(res.body.data.lifecycle, null);
  assert.equal(res.body.data.availability, 'unavailable');
  assert.equal(res.body.data.installed, false);
  assert.equal(res.body.data.reasonCode, 'GATEWAY_NOT_CONFIGURED');
  assert.equal(res.body.data.port, null);
  assert.equal(res.body.data.actualPort, null);
  assert.match(res.body.data.reason, /GatewayManager 未配置/);
});

test('GET /api/v1/gateway：MANIFEST_EMPTY 返回 not_installed 与原因', async () => {
  const dataDir = makeTempDir('be404-empty-');
  let inspectCalls = 0;
  const manager = createManager(dataDir, new FakeProcessManager(), {
    verifyFn: async (resourceDir) => {
      inspectCalls += 1;
      throw new MagpieVerifyError(resourceDir, [
        {
          code: 'MANIFEST_EMPTY',
          file: 'SHA256SUMS',
          detail: 'SHA256SUMS 未登记任何文件，不能视为校验通过',
        },
      ]);
    },
  });
  const srv = await startRouterServer({ gateway: manager, catalog: emptyCatalog });
  const res = await api(srv.url, '/api/v1/gateway');

  assert.equal(res.status, 200);
  assert.equal(res.body.data.status, 'stopped');
  assert.equal(res.body.data.availability, 'not_installed');
  assert.equal(res.body.data.installed, false);
  assert.equal(res.body.data.installation, 'missing');
  assert.equal(res.body.data.reasonCode, 'MANIFEST_EMPTY');
  assert.match(res.body.data.reason, /SHA256SUMS/);
  assert.match(res.body.data.error, /SHA256SUMS/);
  assert.equal(inspectCalls, 1);
});

test('POST /gateway/start|stop：fake ProcessManager + 回环假 HTTP /api/hello', async () => {
  const magpie = await startFakeHttpServer((req, res) => {
    if (req.url === '/api/hello') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ name: 'magpie' }));
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gateway-model' }] }));
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  const dataDir = makeTempDir('be404-start-');
  const fake = new FakeProcessManager();
  fake.portOverride = magpie.port;
  let verifyCalls = 0;
  const manager = createManager(dataDir, fake, {
    verifyFn: async (resourceDir) => {
      verifyCalls += 1;
      return { resourceDir, verifiedFiles: [DEFAULT_MAGPIE_EXECUTABLE] };
    },
    healthTimeoutMs: 2_000,
    healthPollIntervalMs: 20,
    healthCheck: undefined,
  });
  const srv = await startRouterServer({ gateway: manager, catalog: emptyCatalog });

  const started = await api(srv.url, '/api/v1/gateway/start', { method: 'POST' });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.data.status, 'running');
  assert.equal(started.body.data.lifecycle, 'running');
  assert.equal(started.body.data.availability, 'running');
  assert.equal(started.body.data.installed, true);
  assert.equal(started.body.data.port, 'dynamic');
  assert.equal(started.body.data.actualPort, magpie.port);
  assert.equal(fake.records.length, 1);
  assert.deepEqual(fake.records[0].spawn.args, ['serve']);
  assert.equal(fake.records[0].spawn.env?.MAGPIE_ADDR, '127.0.0.1:0');
  assert.ok(magpie.requests.some((request) => request.url === '/api/hello'));
  assert.equal(verifyCalls, 1);

  const customApi = await api(srv.url, '/api/v1/model-providers/custom-api/test', {
    method: 'POST',
  });
  assert.equal(customApi.status, 200, JSON.stringify(customApi.body));
  assert.equal(customApi.body.data.ok, true);
  assert.equal(customApi.body.data.modelCount, 1);
  const modelsRequest = magpie.requests.find((request) => request.url === '/v1/models');
  assert.equal(modelsRequest?.method, 'GET');
  assert.equal(modelsRequest?.headers.authorization, undefined);

  const status = await api(srv.url, '/api/v1/gateway');
  assert.equal(status.body.data.status, 'running');
  assert.equal(verifyCalls, 1, '运行中不应重复做资源校验');

  const stopped = await api(srv.url, '/api/v1/gateway/stop', { method: 'POST' });
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
  assert.equal(stopped.body.data.status, 'stopped');
  assert.equal(stopped.body.data.availability, 'stopped');
  assert.equal(stopped.body.data.actualPort, null);
  assert.equal(fake.records[0].stopCalls, 1);
  assert.equal(fake.records[0].disposeCalls, 1);

  const customApiStopped = await api(srv.url, '/api/v1/model-providers/custom-api/test', {
    method: 'POST',
  });
  assert.equal(customApiStopped.status, 422);
  assert.equal(customApiStopped.body.code, 42201);
  assert.equal(customApiStopped.body.reasonCode, 'GATEWAY_NOT_RUNNING');
  assert.equal(customApiStopped.body.action, 'test');
});

test('POST /gateway/start：MANIFEST_EMPTY 返回 42201 + 原因，不拉起进程', async () => {
  const dataDir = makeTempDir('be404-start-empty-');
  const fake = new FakeProcessManager();
  const manager = createManager(dataDir, fake, {
    verifyFn: async (resourceDir) => {
      throw new MagpieVerifyError(resourceDir, [
        {
          code: 'MANIFEST_EMPTY',
          file: 'SHA256SUMS',
          detail: 'SHA256SUMS 未登记任何文件，不能视为校验通过',
        },
      ]);
    },
  });
  const srv = await startRouterServer({ gateway: manager, catalog: emptyCatalog });

  const res = await api(srv.url, '/api/v1/gateway/start', { method: 'POST' });
  assert.equal(res.status, 422);
  assert.equal(res.body.code, 42201);
  assert.equal(res.body.reasonCode, 'MANIFEST_EMPTY');
  assert.equal(res.body.action, 'start');
  assert.match(res.body.message, /SHA256SUMS/);
  assert.equal(fake.records.length, 0);
  assert.equal(manager.getState().status, 'failed');
});

test('POST /gateway/start|stop：gateway=null 返回 42201 GATEWAY_NOT_CONFIGURED', async () => {
  const srv = await startRouterServer({ gateway: null, catalog: emptyCatalog });

  for (const action of ['start', 'stop'] as const) {
    const res = await api(srv.url, `/api/v1/gateway/${action}`, { method: 'POST' });
    assert.equal(res.status, 422);
    assert.equal(res.body.code, 42201);
    assert.equal(res.body.reasonCode, 'GATEWAY_NOT_CONFIGURED');
    assert.equal(res.body.action, action);
  }

  const customApi = await api(srv.url, '/api/v1/model-providers/custom-api/test', {
    method: 'POST',
  });
  assert.equal(customApi.status, 422);
  assert.equal(customApi.body.code, 42201);
  assert.equal(customApi.body.reasonCode, 'GATEWAY_NOT_CONFIGURED');
  assert.equal(customApi.body.action, 'test');
});

test('POST /model-providers/:id/test：OpenAI 厂商只做 GET /v1/models', async () => {
  const upstream = await startFakeHttpServer(modelsHandler(['model-a', 'model-b']));
  const key = testKey('openai');
  const vendor = makeVendor({
    id: 'vendor-openai',
    name: 'Fake OpenAI',
    protocol: 'openai',
    baseUrl: upstream.url,
    models: ['model-a', 'model-b'],
  });
  const srv = await startRouterServer({
    gateway: null,
    catalog: catalogWithVendor(vendor, key),
  });

  const res = await api(srv.url, `/api/v1/model-providers/${vendor.id}/test`, {
    method: 'POST',
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.code, 0);
  assert.equal(res.body.data.ok, true);
  assert.equal(res.body.data.protocol, 'openai');
  assert.equal(res.body.data.status, 200);
  assert.equal(res.body.data.modelCount, 2);
  assert.ok(res.body.data.latencyMs >= 0);
  assert.equal(upstream.requests.length, 1);
  assert.equal(upstream.requests[0].method, 'GET');
  assert.equal(upstream.requests[0].url, '/v1/models');
  assert.equal(upstream.requests[0].headers.authorization, `Bearer ${key}`);
  assert.equal(upstream.requests[0].headers['x-api-key'], undefined);
  assert.ok(!JSON.stringify(res.body).includes(key), '响应中不得出现 API Key');
});

test('POST /model-providers/:id/test：/v1 结尾不重复，Anthropic 用 x-api-key', async () => {
  const upstream = await startFakeHttpServer(modelsHandler(['claude-test']));
  const key = testKey('anthropic');
  const vendor = makeVendor({
    id: 'vendor-anthropic',
    name: 'Fake Anthropic',
    protocol: 'anthropic',
    baseUrl: `${upstream.url}/v1`,
    models: ['claude-test'],
  });
  const srv = await startRouterServer({
    gateway: null,
    catalog: catalogWithVendor(vendor, key),
  });

  const res = await api(srv.url, `/api/v1/model-providers/${vendor.id}/test`, {
    method: 'POST',
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.ok, true);
  assert.equal(upstream.requests.length, 1);
  assert.equal(upstream.requests[0].url, '/v1/models');
  assert.equal(upstream.requests[0].headers['x-api-key'], key);
  assert.equal(upstream.requests[0].headers['anthropic-version'], '2023-06-01');
  assert.equal(upstream.requests[0].headers.authorization, undefined);
  assert.ok(!JSON.stringify(res.body).includes(key), '响应中不得出现 API Key');
});

test('POST /model-providers/:id/test：5xx、非 JSON、超时都返回 ok:false', async () => {
  const failing = await startFakeHttpServer((_req, res) => {
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end('down');
  });
  const failingVendor = makeVendor({
    id: 'vendor-503',
    name: 'Failing',
    protocol: 'openai',
    baseUrl: failing.url,
    models: ['m'],
  });
  const failingSrv = await startRouterServer({
    gateway: null,
    catalog: catalogWithVendor(failingVendor, 'key-503'),
  });
  const failed = await api(failingSrv.url, `/api/v1/model-providers/${failingVendor.id}/test`, {
    method: 'POST',
  });
  assert.equal(failed.status, 200);
  assert.equal(failed.body.data.ok, false);
  assert.equal(failed.body.data.status, 503);
  assert.match(failed.body.data.message, /HTTP 503/);

  const html = await startFakeHttpServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html>not json</html>');
  });
  const htmlVendor = makeVendor({
    id: 'vendor-html',
    name: 'HTML',
    protocol: 'openai',
    baseUrl: html.url,
    models: ['m'],
  });
  const htmlSrv = await startRouterServer({
    gateway: null,
    catalog: catalogWithVendor(htmlVendor, 'key-html'),
  });
  const invalid = await api(htmlSrv.url, `/api/v1/model-providers/${htmlVendor.id}/test`, {
    method: 'POST',
  });
  assert.equal(invalid.status, 200);
  assert.equal(invalid.body.data.ok, false);
  assert.match(invalid.body.data.message, /不是合法 JSON/);

  const slow = await startFakeHttpServer((_req, res) => {
    setTimeout(() => {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [] }));
    }, 250);
  });
  const slowVendor = makeVendor({
    id: 'vendor-slow',
    name: 'Slow',
    protocol: 'openai',
    baseUrl: slow.url,
    models: ['m'],
  });
  const slowSrv = await startRouterServer({
    gateway: null,
    catalog: catalogWithVendor(slowVendor, 'key-slow'),
    providerTestTimeoutMs: 50,
  });
  const timedOut = await api(slowSrv.url, `/api/v1/model-providers/${slowVendor.id}/test`, {
    method: 'POST',
  });
  assert.equal(timedOut.status, 200);
  assert.equal(timedOut.body.data.ok, false);
  assert.equal(timedOut.body.data.status, 0);
  assert.match(timedOut.body.data.message, /超时/);
});

test('POST /model-providers/:id/test：未知厂商 404、内置来源与缺 Key 40002', async () => {
  const vendor = makeVendor({
    id: 'vendor-no-key',
    name: 'No Key',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:1',
    models: ['m'],
  });
  const srv = await startRouterServer({
    gateway: null,
    catalog: catalogWithVendor(vendor, null),
  });

  const unknown = await api(srv.url, '/api/v1/model-providers/vendor-nope/test', {
    method: 'POST',
  });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.code, 40400);

  const builtIn = await api(srv.url, '/api/v1/model-providers/codex/test', {
    method: 'POST',
  });
  assert.equal(builtIn.status, 422);
  assert.equal(builtIn.body.code, 40002);
  assert.equal(builtIn.body.errors[0].rule, 'custom-vendor-only');

  const missingKey = await api(srv.url, `/api/v1/model-providers/${vendor.id}/test`, {
    method: 'POST',
  });
  assert.equal(missingKey.status, 422);
  assert.equal(missingKey.body.code, 40002);
  assert.match(missingKey.body.errors[0].message, /没有已保存的 Key/);
});

test('providerCatalog 默认可从 real 基础目录合并自定义厂商', () => {
  const providers = createRealModelProviders();
  assert.ok(providers.some((provider) => provider.id === 'custom-api'));
  assert.ok(providers.some((provider) => provider.id === 'codex'));
});
