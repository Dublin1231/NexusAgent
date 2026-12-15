import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { stopRuntimeServices } from '../app';
import { startTestServer } from './helpers';

const REAL = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };
const FALLBACK_MESSAGE = /real 模式尚未实现该接口/;

test('M1-4 W：real 段新路由已挂载，并沿用统一本机鉴权', async () => {
  const srv = await startTestServer(REAL);
  try {
    const probes = [
      {
        path: '/api/v1/evidence/archived/list',
        method: 'GET',
        expectedStatus: 200,
        expectedCode: 0,
      },
      {
        path: '/api/v1/goals/goal-m1-4-wire-missing/context',
        method: 'GET',
        expectedStatus: 404,
        expectedCode: ApiStatusCode.NOT_FOUND,
      },
      {
        path: '/api/v1/tasks/task-m1-4-wire-missing/commits',
        method: 'GET',
        expectedStatus: 404,
        expectedCode: ApiStatusCode.NOT_FOUND,
      },
      {
        path: '/api/v1/runs/run-m1-4-wire-missing/resume',
        method: 'POST',
        expectedStatus: 404,
        expectedCode: ApiStatusCode.NOT_FOUND,
      },
    ] as const;

    for (const probe of probes) {
      const unauth = await fetch(srv.baseUrl + probe.path, {
        method: probe.method,
        headers: probe.method === 'POST' ? { 'content-type': 'application/json' } : undefined,
        body: probe.method === 'POST' ? '{}' : undefined,
      });
      assert.equal(unauth.status, 401, probe.path);
      assert.equal(((await unauth.json()) as any).code, ApiStatusCode.UNAUTHORIZED, probe.path);

      const authorized = await srv.api(probe.path, {
        method: probe.method,
        json: probe.method === 'POST' ? {} : undefined,
      });
      assert.equal(authorized.status, probe.expectedStatus, `${probe.path}: ${JSON.stringify(authorized.body)}`);
      assert.equal(authorized.body.code, probe.expectedCode, probe.path);
      assert.doesNotMatch(String(authorized.body.message), FALLBACK_MESSAGE, probe.path);
    }
  } finally {
    await srv.close();
  }
});

test('M1-4 W：demo 模式挂载存证补充路由，原有鉴权与接口锚点不变', async () => {
  const srv = await startTestServer({});
  try {
    const anchor = await srv.api('/api/v1/contracts');
    assert.equal(anchor.status, 200);
    assert.equal(anchor.body.code, 0);

    const extra = await srv.api('/api/v1/evidence/archived/list');
    assert.equal(extra.status, 200, JSON.stringify(extra.body));
    assert.equal(typeof extra.body, 'object');
    assert.equal(extra.body.code, 0);
    assert.doesNotMatch(String(extra.body.message), /demo 模式尚未实现该接口/);
  } finally {
    await srv.close();
  }
});

test('M1-4 W：运行时关闭顺序为订阅/投影先停，数据库最后关闭', () => {
  const calls: string[] = [];
  stopRuntimeServices({
    inboxRouter: { stop: () => calls.push('inbox') },
    evidenceAutoRegistrar: { stop: () => calls.push('evidence') },
    conversationCards: { stop: () => calls.push('cards') },
    db: { close: () => calls.push('db') },
  });
  assert.deepEqual(calls, ['inbox', 'evidence', 'cards', 'db']);
});
