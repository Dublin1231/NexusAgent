import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import { verifyGatewayModels } from '../agents/claude/claudeAdapter';
import { verifyModelInGateway } from '../agents/codex/codexAdapter';
import { AgentAdapterError } from '../agents/types';

const MODEL_CLAUDE = 'claude-sonnet-4-5';
const MODEL_CODEX = 'm1';
const MODELS = [MODEL_CLAUDE, MODEL_CODEX];

type MockGateway = {
  baseUrl: string;
  readonly connections: number;
  readonly requestConnections: Array<string | undefined>;
  server: http.Server;
  close: () => Promise<void>;
};

async function startMockGateway(): Promise<MockGateway> {
  let connections = 0;
  const requestConnections: Array<string | undefined> = [];
  const server = http.createServer((req, res) => {
    requestConnections.push(req.headers.connection);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: MODELS.map((id) => ({ id })) }));
  });
  server.on('connection', () => {
    connections += 1;
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    get connections() {
      return connections;
    },
    requestConnections,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

async function getClosedPort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = (srv.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return port;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test('RF-FIX1-a claude：两次预检各用独立连接且请求头为 Connection: close', async () => {
  const gw = await startMockGateway();
  try {
    await verifyGatewayModels(fetch, gw.baseUrl, MODEL_CLAUDE, 5000);
    await sleep(300);
    await verifyGatewayModels(fetch, gw.baseUrl, MODEL_CLAUDE, 5000);
    assert.equal(gw.connections, 2);
    assert.deepEqual(gw.requestConnections, ['close', 'close']);
  } finally {
    await gw.close();
  }
});

test('RF-FIX1-a codex：两次预检各用独立连接且请求头为 Connection: close', async () => {
  const gw = await startMockGateway();
  try {
    await verifyModelInGateway({ gatewayBaseUrl: gw.baseUrl, model: MODEL_CODEX });
    await sleep(300);
    await verifyModelInGateway({ gatewayBaseUrl: gw.baseUrl, model: MODEL_CODEX });
    assert.equal(gw.connections, 2);
    assert.deepEqual(gw.requestConnections, ['close', 'close']);
  } finally {
    await gw.close();
  }
});

test('RF-FIX1-b claude：网关销毁空闲连接后第二次预检仍成功', async () => {
  const gw = await startMockGateway();
  try {
    await verifyGatewayModels(fetch, gw.baseUrl, MODEL_CLAUDE, 5000);
    gw.server.closeAllConnections();
    await verifyGatewayModels(fetch, gw.baseUrl, MODEL_CLAUDE, 5000);
  } finally {
    await gw.close();
  }
});

test('RF-FIX1-b codex：网关销毁空闲连接后第二次预检仍成功', async () => {
  const gw = await startMockGateway();
  try {
    await verifyModelInGateway({ gatewayBaseUrl: gw.baseUrl, model: MODEL_CODEX });
    gw.server.closeAllConnections();
    await verifyModelInGateway({ gatewayBaseUrl: gw.baseUrl, model: MODEL_CODEX });
  } finally {
    await gw.close();
  }
});

test('RF-FIX1-c claude：连接被拒时保留错误码与原前缀，并附 ECONNREFUSED cause', async () => {
  const port = await getClosedPort();
  await assert.rejects(
    () => verifyGatewayModels(fetch, `http://127.0.0.1:${port}`, MODEL_CLAUDE, 3000),
    (err: unknown) => {
      assert.ok(err instanceof AgentAdapterError);
      assert.equal(err.code, 'GATEWAY_UNREACHABLE');
      assert.match(err.message, /^网关 \/v1\/models 校验失败/);
      assert.match(err.message, /ECONNREFUSED/);
      return true;
    }
  );
});

test('RF-FIX1-c codex：连接被拒时保留错误码与原前缀，并附 ECONNREFUSED cause', async () => {
  const port = await getClosedPort();
  await assert.rejects(
    () => verifyModelInGateway({ gatewayBaseUrl: `http://127.0.0.1:${port}`, model: MODEL_CODEX, timeoutMs: 3000 }),
    (err: unknown) => {
      assert.ok(err instanceof AgentAdapterError);
      assert.equal(err.code, 'GATEWAY_UNREACHABLE');
      assert.match(err.message, /^启动前零消耗校验失败：无法连接网关/);
      assert.match(err.message, /ECONNREFUSED/);
      return true;
    }
  );
});
