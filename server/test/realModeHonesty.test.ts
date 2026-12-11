import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers';

const REAL = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };

test('real 模式：model-providers 不返回演示账号、loggedIn:true、固定网关端口或演示厂商', async () => {
  const srv = await startTestServer(REAL);
  try {
    const res = await srv.api('/api/v1/model-providers');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const items = res.body.data.items as any[];
    assert.equal(items.length, 10);

    const raw = JSON.stringify(res.body);
    assert.ok(!raw.includes('演示账号'));
    assert.ok(!raw.includes('"loggedIn":true'));
    assert.ok(!raw.includes('64288'));
    assert.ok(!raw.includes('vendor-deepseek'));

    for (const provider of items) {
      if (provider.kind === 'subscription') {
        assert.equal(provider.accountLabel, null, provider.id);
        assert.equal(provider.loggedIn, null, provider.id);
        assert.equal(provider.loginCheckStatus, null, provider.id);
      }
    }
    const custom = items.find((p) => p.id === 'custom-api');
    assert.equal(custom.gatewayStatus, null);
    assert.equal(custom.gatewayActualPort, null);
    assert.deepEqual(custom.gatewayVendors, []);
    assert.deepEqual(custom.models, []);
    assert.equal(custom.configured, false);
  } finally {
    await srv.close();
  }
});

test('demo 模式：演示账号保持原行为', async () => {
  const srv = await startTestServer({});
  try {
    const providers = (await srv.api('/api/v1/model-providers')).body.data.items as any[];
    const codex = providers.find((p) => p.id === 'codex');
    assert.equal(codex.loggedIn, true);
    assert.match(codex.accountLabel, /演示账号/);
  } finally {
    await srv.close();
  }
});
