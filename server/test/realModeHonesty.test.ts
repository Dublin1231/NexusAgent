import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers';

const REAL = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };

test('real 模式：/api/gemini/chat 返回 42201，不返回演示兜底文本', async () => {
  const srv = await startTestServer(REAL);
  try {
    const chat = await srv.api('/api/gemini/chat', { method: 'POST', json: { prompt: '你好', projectName: '测试项目' } });
    assert.equal(chat.status, 422);
    assert.equal(chat.body.code, 42201);
    assert.equal(chat.body.message, '对话后端未接入');
    assert.equal(chat.body.data, null);
    assert.ok(!('reply' in chat.body));
  } finally {
    await srv.close();
  }
});

test('real 模式：/api/gemini/generate-workflow 返回 42201，不返回演示兜底文本', async () => {
  const srv = await startTestServer(REAL);
  try {
    const workflow = await srv.api('/api/gemini/generate-workflow', { method: 'POST', json: { prompt: '生成发布流水线' } });
    assert.equal(workflow.status, 422);
    assert.equal(workflow.body.code, 42201);
    assert.equal(workflow.body.message, '对话后端未接入');
    assert.equal(workflow.body.data, null);
    assert.ok(!('workflow' in workflow.body));
  } finally {
    await srv.close();
  }
});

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

test('demo 模式：Gemini 兜底与演示账号保持原行为', async () => {
  const srv = await startTestServer({});
  try {
    const chat = await srv.api('/api/gemini/chat', { method: 'POST', json: { prompt: '你好' } });
    assert.equal(chat.status, 200);
    assert.equal(chat.body.code, 0);
    assert.match(chat.body.reply, /已收到指令并分析完毕/);

    const providers = (await srv.api('/api/v1/model-providers')).body.data.items as any[];
    const codex = providers.find((p) => p.id === 'codex');
    assert.equal(codex.loggedIn, true);
    assert.match(codex.accountLabel, /演示账号/);
  } finally {
    await srv.close();
  }
});
