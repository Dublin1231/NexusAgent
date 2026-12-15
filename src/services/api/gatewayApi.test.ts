import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeGatewayStatus,
  gatewayApi,
  isGatewayStartDisabled,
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

const MANIFEST_EMPTY: GatewayStatus = {
  status: 'stopped',
  port: null,
  actualPort: null,
  error: '未找到 Magpie 资源清单',
  lifecycle: 'stopped',
  availability: 'unavailable',
  installed: false,
  installation: 'invalid',
  reasonCode: 'MANIFEST_EMPTY',
  reason: '未找到 Magpie 资源清单',
};

const START_FAILED_RETRYABLE: GatewayStatus = {
  status: 'failed',
  port: null,
  actualPort: null,
  error: '端口占用',
  lifecycle: 'failed',
  availability: 'unavailable',
  installed: true,
  installation: 'verified',
  reasonCode: 'GATEWAY_START_FAILED',
  reason: '端口占用',
};

const STOPPED_READY: GatewayStatus = {
  status: 'stopped',
  port: null,
  actualPort: null,
  lifecycle: 'stopped',
  availability: 'stopped',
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

test('describeGatewayStatus 原样展示后端原因码', () => {
  const unavailable = describeGatewayStatus(MANIFEST_EMPTY);
  assert.equal(unavailable.label, '不可用');
  assert.equal(unavailable.code, 'MANIFEST_EMPTY');
  assert.match(unavailable.detail, /未找到 Magpie 资源清单/);

  const failed = describeGatewayStatus(START_FAILED_RETRYABLE);
  assert.equal(failed.label, '启动失败');
  assert.equal(failed.code, 'GATEWAY_START_FAILED');

  assert.equal(describeGatewayStatus(RUNNING).code, null);
  assert.equal(describeGatewayStatus(null).code, null);
});

test('isGatewayStartDisabled 在资源校验失败时禁用，失败但资源可用时可重试', () => {
  assert.equal(isGatewayStartDisabled(MANIFEST_EMPTY, false), true);
  assert.equal(
    isGatewayStartDisabled(
      { ...MANIFEST_EMPTY, availability: 'not_installed', installation: 'missing' },
      false
    ),
    true
  );
  assert.equal(isGatewayStartDisabled(START_FAILED_RETRYABLE, false), false);
  assert.equal(isGatewayStartDisabled(STOPPED_READY, false), false);
  assert.equal(isGatewayStartDisabled(RUNNING, false), true);
  assert.equal(
    isGatewayStartDisabled({ ...STOPPED_READY, lifecycle: 'starting', availability: 'starting' }, false),
    true
  );
  assert.equal(isGatewayStartDisabled(UNCONFIGURED, false), true);
  assert.equal(isGatewayStartDisabled(STOPPED_READY, true), true);
});

test('gatewayApi 启动失败时把后端 422 错误码原样抛出', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        code: 42201,
        message: '网关启动失败：未找到 Magpie 资源清单',
        data: null,
      }),
      { status: 422, headers: { 'content-type': 'application/json' } }
    )) as typeof fetch;
  try {
    await assert.rejects(
      () => gatewayApi.start(),
      (error: unknown) => {
        const e = error as { code?: string | number; message?: string };
        assert.equal(Number(e.code), 42201);
        assert.match(String(e.message), /未找到 Magpie 资源清单/);
        return true;
      }
    );
  } finally {
    globalThis.fetch = original;
  }
});
