import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { createSecretStore } from '../services/secretStore';
import { createCatalogService } from '../services/catalogService';
import {
  MagpieAdminClient,
  configureMagpieAdminRuntime,
  getDefaultMagpieAdminClient,
  resetMagpieAdminRuntime,
} from '../gateway/magpieAdmin';
import { openStream, startTestServer } from './helpers';

const REAL = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };
const API_KEY = 'sk-be403-route-0123456789abcdef';
const NEW_KEY = 'sk-be403-route-fedcba9876543210';
const ADMIN_KEY = 'admin-be403-route-0123456789abcdef';

interface CapturedRequest {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}

async function startFakeMagpie() {
  let response = { status: 200, body: '{"ok":true}' };
  const requests: CapturedRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const text = Buffer.concat(chunks).toString('utf8');
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    requests.push({ path: req.url ?? '', headers: req.headers, body });
    res.writeHead(response.status, { 'content-type': 'application/json' });
    res.end(response.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    setResponse(next: { status: number; body: string }) {
      response = next;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
}

function captureConsole() {
  const logs: string[] = [];
  const original = { log: console.log, warn: console.warn, error: console.error };
  const capture = (...args: unknown[]) => {
    logs.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
  };
  console.log = capture as typeof console.log;
  console.warn = capture as typeof console.warn;
  console.error = capture as typeof console.error;
  return {
    logs,
    restore() {
      console.log = original.log;
      console.warn = original.warn;
      console.error = original.error;
    },
  };
}

test('catalogService：厂商新建/修改/删除在事务提交后同步 Magpie，密钥随 provider_secrets 更新', async () => {
  const fake = await startFakeMagpie();
  const db = openDatabase(':memory:');
  runMigrations(db);
  const secrets = createSecretStore(null);
  const client = new MagpieAdminClient({ baseUrl: () => fake.url, adminKey: () => ADMIN_KEY });
  const catalog = createCatalogService(db, secrets, { magpie: client });
  try {
    const created = catalog.createVendor({
      name: 'Kimi',
      protocol: 'openai',
      baseUrl: 'https://api.example.invalid/v1',
      models: ['kimi-k2', 'kimi-k2'],
      requiresKey: true,
      apiKey: API_KEY,
    });
    await client.whenIdle();
    assert.equal(created.hasKey, true);
    assert.equal(created.apiKeyLast4, API_KEY.slice(-4));
    assert.equal(fake.requests.length, 1);
    assert.deepEqual(fake.requests[0].body, {
      id: created.id,
      name: 'Kimi',
      models: ['kimi-k2'],
      chat: 'https://api.example.invalid/v1',
      key: API_KEY,
      new: true,
    });

    const renamed = catalog.updateVendor(created.id, {
      name: 'Kimi 新版',
      models: ['kimi-k2', 'kimi-k2-pro', 'kimi-k2'],
    });
    await client.whenIdle();
    assert.equal(renamed.name, 'Kimi 新版');
    assert.deepEqual(renamed.models, ['kimi-k2', 'kimi-k2-pro']);
    assert.equal(fake.requests[1].body.name, 'Kimi 新版');
    assert.equal(fake.requests[1].body.key, API_KEY, '未改 Key 时同步仍带原 Key，避免 Magpie 丢配置');
    assert.equal(fake.requests[1].body.new, undefined, '更新不带 new=true');

    const replaced = catalog.updateVendor(created.id, { apiKey: NEW_KEY });
    await client.whenIdle();
    assert.equal(replaced.apiKeyLast4, NEW_KEY.slice(-4));
    assert.equal(fake.requests[2].body.key, NEW_KEY);
    const stored = db.prepare('SELECT ciphertext FROM provider_secrets WHERE vendor_id = ?').get<{ ciphertext: string }>(created.id)!;
    assert.equal(secrets.decrypt(stored.ciphertext), NEW_KEY);
    assert.ok(!JSON.stringify(created).includes(API_KEY));
    assert.ok(!JSON.stringify(renamed).includes(API_KEY));
    assert.ok(!JSON.stringify(replaced).includes(NEW_KEY));

    const cleared = catalog.updateVendor(created.id, { apiKey: null });
    await client.whenIdle();
    assert.equal(cleared.hasKey, false);
    assert.equal(cleared.apiKeyLast4, undefined);
    assert.equal(fake.requests[3].body.key, undefined);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM provider_secrets').get<any>()!.n, 0);

    const deleted = catalog.deleteVendor(created.id);
    await client.whenIdle();
    assert.deepEqual(deleted, { id: created.id, deleted: true });
    assert.equal(fake.requests[4].path, '/v1/magpie/admin/provider/delete');
    assert.deepEqual(fake.requests[4].body, { id: created.id });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM provider_secrets').get<any>()!.n, 0);
    assert.deepEqual(client.getPending(), []);
  } finally {
    db.close();
    await fake.close();
  }
});

test('AC-23：接口响应、错误、日志、SSE、数据库与待同步快照都不出现完整 Key/Admin Key', async () => {
  const fake = await startFakeMagpie();
  configureMagpieAdminRuntime(() => ({ baseUrl: fake.url, adminKey: ADMIN_KEY }));
  const captured = captureConsole();
  const srv = await startTestServer(REAL);
  const stream = await openStream(srv.baseUrl, '/api/v1/stream');
  try {
    await stream.waitFor((events) => events.some((event) => event.event === 'ready'));
    const body = {
      name: 'Kimi 路由',
      protocol: 'openai',
      baseUrl: 'https://api.example.invalid/v1',
      apiKey: API_KEY,
      models: ['kimi-k2'],
      requiresKey: true,
    };
    const created = await srv.api('/api/v1/model-providers', {
      method: 'POST',
      headers: { 'idempotency-key': 'be403-vendor-0001' },
      json: body,
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    await getDefaultMagpieAdminClient().whenIdle();
    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0].body.key, API_KEY);
    assert.equal(fake.requests[0].headers.authorization, `Bearer ${ADMIN_KEY}`);

    const missingKey = await srv.api('/api/v1/model-providers', {
      method: 'POST',
      json: { ...body, apiKey: undefined },
    });
    assert.equal(missingKey.status, 422);
    const badUrl = await srv.api('/api/v1/model-providers', {
      method: 'POST',
      json: { ...body, baseUrl: 'ftp://x' },
    });
    assert.equal(badUrl.status, 422);
    const list = await srv.api('/api/v1/model-providers');
    const bootstrap = await srv.api('/api/v1/bootstrap');
    await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '触发 SSE 事件' } });
    await stream.waitFor((events) => events.some((event) => event.event === 'task.created'));

    const texts = [
      JSON.stringify(created.body),
      JSON.stringify(missingKey.body),
      JSON.stringify(badUrl.body),
      JSON.stringify(list.body),
      JSON.stringify(bootstrap.body),
      JSON.stringify(stream.events),
      captured.logs.join('\n'),
      JSON.stringify(getDefaultMagpieAdminClient().getPending()),
      JSON.stringify(srv.db!.prepare('SELECT * FROM idempotency_keys').all()),
      JSON.stringify(srv.db!.prepare('SELECT * FROM provider_secrets').all()),
    ];
    for (const text of texts) {
      assert.ok(!text.includes(API_KEY), '输出中出现了完整厂商 Key');
      assert.ok(!text.includes(ADMIN_KEY), '输出中出现了完整 Admin Key');
    }

    const removed = await srv.api(`/api/v1/model-providers/${created.body.data.id}`, { method: 'DELETE' });
    assert.deepEqual(removed.body.data, { id: created.body.data.id, deleted: true });
    await getDefaultMagpieAdminClient().whenIdle();
    assert.equal(fake.requests.at(-1)!.path, '/v1/magpie/admin/provider/delete');
    assert.equal(srv.db!.prepare('SELECT COUNT(*) AS n FROM provider_secrets').get<any>()!.n, 0);
  } finally {
    await stream.close();
    await srv.close();
    resetMagpieAdminRuntime();
    captured.restore();
    await fake.close();
  }
});

test('catalogService：网关 500 时厂商接口仍成功，记录待同步且不泄露响应体里的 Key', async () => {
  const fake = await startFakeMagpie();
  fake.setResponse({ status: 500, body: JSON.stringify({ echo: API_KEY, admin: ADMIN_KEY }) });
  configureMagpieAdminRuntime(() => ({ baseUrl: fake.url, adminKey: ADMIN_KEY }));
  const captured = captureConsole();
  const srv = await startTestServer(REAL);
  try {
    const body = {
      name: 'Kimi 待同步',
      protocol: 'anthropic',
      baseUrl: 'https://api.example.invalid',
      apiKey: API_KEY,
      models: ['kimi-k2'],
      requiresKey: true,
    };
    const created = await srv.api('/api/v1/model-providers', { method: 'POST', json: body });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.data.hasKey, true);
    const client = getDefaultMagpieAdminClient();
    await client.whenIdle();
    const pending = client.getPending().filter((entry) => entry.vendorId === created.body.data.id);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].operation, 'save');
    assert.equal(pending[0].error, 'HTTP 500');
    const list = await srv.api('/api/v1/model-providers');
    for (const text of [JSON.stringify(created.body), JSON.stringify(list.body), JSON.stringify(pending), captured.logs.join('\n')]) {
      assert.ok(!text.includes(API_KEY), '网关失败路径泄露了厂商 Key');
      assert.ok(!text.includes(ADMIN_KEY), '网关失败路径泄露了 Admin Key');
    }
  } finally {
    await srv.close();
    resetMagpieAdminRuntime();
    captured.restore();
    await fake.close();
  }
});
