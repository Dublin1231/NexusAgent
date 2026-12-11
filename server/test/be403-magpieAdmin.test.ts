import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { MagpieAdminClient } from '../gateway/magpieAdmin';

const API_KEY = 'sk-be403-test-0123456789abcdef';
const ADMIN_KEY = 'admin-be403-test-0123456789abcdef';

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

test('Magpie Admin：保存/删除走 Bearer Admin Key，不带 Origin，协议映射正确', async () => {
  const fake = await startFakeMagpie();
  const client = new MagpieAdminClient({ baseUrl: () => fake.url, adminKey: () => ADMIN_KEY });
  try {
    const saved = await client.saveProvider({
      id: 'vendor-be403-a',
      name: 'Kimi',
      protocol: 'openai',
      baseUrl: 'https://api.example.invalid/v1',
      models: ['kimi-k2', 'kimi-k2'],
      key: API_KEY,
      create: true,
    });
    assert.deepEqual(saved, { ok: true, pending: false });
    assert.equal(fake.requests.length, 1);
    const save = fake.requests[0];
    assert.equal(save.path, '/v1/magpie/admin/provider/save');
    assert.equal(save.headers.authorization, `Bearer ${ADMIN_KEY}`);
    assert.equal(save.headers.origin, undefined, '后端调用管理 API 不能带 Origin');
    assert.deepEqual(save.body, {
      id: 'vendor-be403-a',
      name: 'Kimi',
      models: ['kimi-k2', 'kimi-k2'],
      chat: 'https://api.example.invalid/v1',
      key: API_KEY,
      new: true,
    });

    const removed = await client.deleteProvider('vendor-be403-a');
    assert.deepEqual(removed, { ok: true, pending: false });
    assert.equal(fake.requests[1].path, '/v1/magpie/admin/provider/delete');
    assert.equal(fake.requests[1].headers.authorization, `Bearer ${ADMIN_KEY}`);
    assert.deepEqual(fake.requests[1].body, { id: 'vendor-be403-a' });
    assert.deepEqual(client.getPending(), []);
  } finally {
    await fake.close();
  }
});

test('Magpie Admin：网关失败不抛、记录待同步，日志/错误/快照不含 Key；恢复后重试清空', async () => {
  const bad = await startFakeMagpie();
  const good = await startFakeMagpie();
  bad.setResponse({
    status: 500,
    body: JSON.stringify({ echo: API_KEY, admin: ADMIN_KEY }),
  });
  let endpoint = bad.url;
  const client = new MagpieAdminClient({ baseUrl: () => endpoint, adminKey: () => ADMIN_KEY });
  const logs: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    logs.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
  };
  try {
    const failed = await client.saveProvider({
      id: 'vendor-be403-b',
      name: 'Kimi B',
      protocol: 'anthropic',
      baseUrl: 'https://api.example.invalid',
      models: ['kimi-k2'],
      key: API_KEY,
      create: true,
    });
    assert.deepEqual(failed, { ok: false, pending: true, error: 'HTTP 500' });
    const pending = client.getPending();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].vendorId, 'vendor-be403-b');
    assert.equal(pending[0].operation, 'save');
    assert.equal(pending[0].attempts, 1);
    assert.ok(!JSON.stringify(pending).includes(API_KEY), '待同步快照不能包含厂商 Key');
    assert.ok(!JSON.stringify(pending).includes(ADMIN_KEY), '待同步快照不能包含 Admin Key');
    const logText = logs.join('\n');
    assert.ok(logText.includes('厂商同步失败'), '失败应有可观测日志');
    assert.ok(!logText.includes(API_KEY), '日志不能包含厂商 Key');
    assert.ok(!logText.includes(ADMIN_KEY), '日志不能包含 Admin Key');

    endpoint = good.url;
    const retried = await client.retryPending();
    assert.deepEqual(retried, { attempted: 1, succeeded: 1, failed: 0 });
    assert.deepEqual(client.getPending(), []);
    assert.equal(good.requests.length, 1);
    assert.equal(good.requests[0].body.anthropic, 'https://api.example.invalid');
    assert.equal(good.requests[0].body.key, API_KEY);
  } finally {
    console.warn = originalWarn;
    await bad.close();
    await good.close();
  }
});

test('Magpie Admin：未配置地址/Admin Key 时只记录待同步，不发起请求', async () => {
  const client = new MagpieAdminClient({ baseUrl: () => null, adminKey: () => null });
  const result = await client.saveProvider({
    id: 'vendor-be403-c',
    name: 'Kimi C',
    protocol: 'openai',
    baseUrl: 'https://api.example.invalid/v1',
    models: ['kimi-k2'],
    key: API_KEY,
    create: true,
  });
  assert.deepEqual(result, { ok: false, pending: true, error: '网关地址或 Admin Key 未配置' });
  assert.equal(client.getPending().length, 1);
});
