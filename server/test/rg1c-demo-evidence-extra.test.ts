import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { startTestServer } from './helpers';

const DEMO_FALLBACK = /demo 模式尚未实现该接口/;

test('[RG-1c] demo 挂载存证补充路由：归档列表、正文、归档与 save-evidence 均命中业务路由', async () => {
  const srv = await startTestServer({});
  try {
    const list = await srv.api('/api/v1/evidence');
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.equal(list.body.code, 0);
    assert.ok(list.body.data.items.length > 0);
    const seed = list.body.data.items[0] as { id: string };

    const archivedBefore = await srv.api('/api/v1/evidence/archived/list');
    assert.equal(archivedBefore.status, 200, JSON.stringify(archivedBefore.body));
    assert.equal(archivedBefore.body.code, 0);
    assert.doesNotMatch(String(archivedBefore.body.message), DEMO_FALLBACK);

    const content = await srv.api(`/api/v1/evidence/${seed.id}/content`);
    assert.equal(content.status, 404, JSON.stringify(content.body));
    assert.equal(content.body.code, ApiStatusCode.NOT_FOUND);
    assert.match(String(content.body.message), /存证正文/);
    assert.doesNotMatch(String(content.body.message), DEMO_FALLBACK);

    const archived = await srv.api(`/api/v1/evidence/${seed.id}/archive`, {
      method: 'POST',
      json: { note: 'RG-1c demo 归档' },
    });
    assert.equal(archived.status, 200, JSON.stringify(archived.body));
    assert.equal(archived.body.code, 0);
    assert.equal(typeof archived.body.data.archivedAt, 'string');

    const archivedAfter = await srv.api('/api/v1/evidence/archived/list');
    assert.equal(archivedAfter.status, 200, JSON.stringify(archivedAfter.body));
    assert.equal(archivedAfter.body.code, 0);
    assert.equal(archivedAfter.body.data.total, archivedBefore.body.data.total + 1);
    assert.ok(
      archivedAfter.body.data.items.some(
        (item: { id: string; archivedAt: string | null }) =>
          item.id === seed.id && typeof item.archivedAt === 'string'
      )
    );

    const missingRun = await srv.api('/api/v1/runs/run-rg1c-missing/save-evidence', {
      method: 'POST',
      json: { name: 'rg1c.log', type: '测试日志', content: 'rg-1c' },
    });
    assert.equal(missingRun.status, 404, JSON.stringify(missingRun.body));
    assert.equal(missingRun.body.code, ApiStatusCode.NOT_FOUND);
    assert.match(String(missingRun.body.message), /运行/);
    assert.doesNotMatch(String(missingRun.body.message), DEMO_FALLBACK);
  } finally {
    await srv.close();
  }
});
