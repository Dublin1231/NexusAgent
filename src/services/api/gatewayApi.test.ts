import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeGatewayStatus,
  gatewayApi,
  type GatewayStatus,
} from './gatewayApi';

interface FetchCall {
  url: string;
  method: string;
  body?: unknown;
}

function stubFetch(payloads: unknown[]) {
  const original = globalThis.fetch;
  const calls: FetchCall[] = [];
  let index = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return new Response(
      JSON.stringify({ code: 0, message: 'OK', data: payloads[index++] }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

const UNCONFIGURED: GatewayStatus = {
  status: 'stopped',
  port: null,
  actualPort: null,
  error: '网关未接入：GatewayManager 未配置',
  lifecycle: null,
  availability: 'unavailable',
  installed: false,
  installation: 'unknown',
  reasonCode: 'GATEWAY_NOT_CONFIGURED',
  reason: '网关未接入：GatewayManager 未配置',
};

const RUNNING: GatewayStatus = {
  status: 'running',
  port: 'dynamic',
  actualPort: 52341,
  lifecycle: 'running',
  availability: 'running',
  installed: true,
  installation: 'verified',
  reasonCode: null,
  reason: null,
};

test('describeGatewayStatus 对 null / 未配置显示未接入，运行中不伪造端口', () => {
  assert.equal(describeGatewayStatus(null).label, '未接入');
  assert.match(describeGatewayStatus(null).detail, /后端未返回网关状态/);
  assert.equal(describeGatewayStatus(UNCONFIGURED).label, '未接入');
  assert.match(describeGatewayStatus(UNCONFIGURED).detail, /GatewayManager 未配置/);

  const running = describeGatewayStatus(RUNNING);
  assert.equal(running.label, '运行中');
  assert.match(running.detail, /127\.0\.0\.1:52341/);
});

test('gatewayApi 使用真实网关与厂商测试路由', async () => {
  const stub = stubFetch([RUNNING, RUNNING, UNCONFIGURED, { ok: true }]);
  try {
    await gatewayApi.getStatus();
    await gatewayApi.start();
    await gatewayApi.stop();
    await gatewayApi.testProvider('vendor /一');

    assert.deepEqual(
      stub.calls.map((call) => [call.method, call.url]),
      [
        ['GET', '/api/v1/gateway'],
        ['POST', '/api/v1/gateway/start'],
        ['POST', '/api/v1/gateway/stop'],
        ['POST', '/api/v1/model-providers/vendor%20%2F%E4%B8%80/test'],
      ]
    );
  } finally {
    stub.restore();
  }
});
