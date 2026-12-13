import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers';

const REAL = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };

test('model-providers：kind/enabled 过滤、id 升序、分页边界与契约结构', async () => {
  const srv = await startTestServer({});
  try {
    const all = await srv.api('/api/v1/model-providers');
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.deepEqual(Object.keys(all.body.data).sort(), ['hasMore', 'items', 'page', 'pageSize', 'total']);
    assert.equal(all.body.data.total, 10);
    assert.equal(all.body.data.page, 1);
    assert.equal(all.body.data.pageSize, 20);
    assert.equal(all.body.data.hasMore, false);
    const ids = all.body.data.items.map((item: { id: string }) => item.id);
    assert.deepEqual(ids, [...ids].sort());

    const subscriptions = await srv.api('/api/v1/model-providers?kind=subscription');
    assert.equal(subscriptions.body.data.total, 9);
    assert.ok(subscriptions.body.data.items.every((item: { kind: string }) => item.kind === 'subscription'));

    const customApi = await srv.api('/api/v1/model-providers?kind=custom-api');
    assert.equal(customApi.body.data.total, 1);
    assert.equal(customApi.body.data.items[0].id, 'custom-api');

    const enabled = await srv.api('/api/v1/model-providers?enabled=true');
    assert.equal(enabled.body.data.total, 3);
    assert.ok(enabled.body.data.items.every((item: { enabled: boolean }) => item.enabled));

    const combined = await srv.api('/api/v1/model-providers?kind=subscription&enabled=true');
    assert.deepEqual(
      combined.body.data.items.map((item: { id: string }) => item.id),
      ['claude-code', 'codex']
    );

    const first = await srv.api('/api/v1/model-providers?page=1&pageSize=3');
    assert.equal(first.body.data.total, 10);
    assert.equal(first.body.data.items.length, 3);
    assert.equal(first.body.data.page, 1);
    assert.equal(first.body.data.pageSize, 3);
    assert.equal(first.body.data.hasMore, true);

    const last = await srv.api('/api/v1/model-providers?page=4&pageSize=3');
    assert.equal(last.body.data.items.length, 1);
    assert.equal(last.body.data.page, 4);
    assert.equal(last.body.data.hasMore, false);

    const beyond = await srv.api('/api/v1/model-providers?page=5&pageSize=3');
    assert.equal(beyond.body.data.items.length, 0);
    assert.equal(beyond.body.data.total, 10);
    assert.equal(beyond.body.data.hasMore, false);

    const maxPageSize = await srv.api('/api/v1/model-providers?pageSize=100');
    assert.equal(maxPageSize.body.data.items.length, 10);
    assert.equal(maxPageSize.body.data.pageSize, 100);

    for (const query of [
      'kind=foo',
      'enabled=1',
      'enabled=TRUE',
      'page=0',
      'page=1.5',
      'pageSize=0',
      'pageSize=101',
      'kind=subscription&kind=custom-api',
    ]) {
      const bad = await srv.api(`/api/v1/model-providers?${query}`);
      assert.equal(bad.status, 422, `${query}: ${JSON.stringify(bad.body)}`);
      assert.equal(bad.body.code, 40002, query);
    }
  } finally {
    await srv.close();
  }
});

test('executors：providerId/permission 组合过滤与分页边界', async () => {
  const srv = await startTestServer(REAL);
  try {
    const inputs = [
      { name: '执行者 A', providerId: 'codex', model: 'o3-mini', permission: '只读' },
      { name: '执行者 B', providerId: 'codex', model: 'o3-mini', permission: '可写' },
      { name: '执行者 C', providerId: 'claude-code', model: 'claude-sonnet-4', permission: '只读' },
      { name: '执行者 D', providerId: 'claude-code', model: 'claude-sonnet-4', permission: '需审批' },
      { name: '执行者 E', providerId: 'codex', model: 'o3-mini', permission: '只读' },
    ];
    for (const input of inputs) {
      const created = await srv.api('/api/v1/executors', { method: 'POST', json: input });
      assert.equal(created.status, 200, JSON.stringify(created.body));
    }

    const all = await srv.api('/api/v1/executors');
    assert.deepEqual(Object.keys(all.body.data).sort(), ['hasMore', 'items', 'page', 'pageSize', 'total']);
    assert.equal(all.body.data.total, 5);
    assert.equal(all.body.data.page, 1);
    assert.equal(all.body.data.pageSize, 20);

    const byProvider = await srv.api('/api/v1/executors?providerId=codex');
    assert.equal(byProvider.body.data.total, 3);
    assert.ok(byProvider.body.data.items.every((item: { providerId: string }) => item.providerId === 'codex'));

    const byPermission = await srv.api('/api/v1/executors?permission=%E5%8F%AA%E8%AF%BB');
    assert.equal(byPermission.body.data.total, 3);
    assert.ok(byPermission.body.data.items.every((item: { permission: string }) => item.permission === '只读'));

    const combined = await srv.api('/api/v1/executors?providerId=codex&permission=%E5%8F%AA%E8%AF%BB');
    assert.equal(combined.body.data.total, 2);

    const first = await srv.api('/api/v1/executors?page=1&pageSize=2');
    assert.equal(first.body.data.total, 5);
    assert.equal(first.body.data.items.length, 2);
    assert.equal(first.body.data.hasMore, true);

    const last = await srv.api('/api/v1/executors?page=3&pageSize=2');
    assert.equal(last.body.data.items.length, 1);
    assert.equal(last.body.data.hasMore, false);

    const beyond = await srv.api('/api/v1/executors?page=4&pageSize=2');
    assert.equal(beyond.body.data.items.length, 0);
    assert.equal(beyond.body.data.total, 5);
    assert.equal(beyond.body.data.hasMore, false);

    for (const query of [
      'permission=root',
      'page=0',
      'pageSize=101',
      'providerId=codex&providerId=claude-code',
    ]) {
      const bad = await srv.api(`/api/v1/executors?${query}`);
      assert.equal(bad.status, 422, `${query}: ${JSON.stringify(bad.body)}`);
      assert.equal(bad.body.code, 40002, query);
    }
  } finally {
    await srv.close();
  }
});
