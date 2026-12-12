import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import {
  makeTempDir,
  removeTempDirWithRetry,
  startTestServer,
  type TestServer,
} from './helpers';

const REAL_FAKE = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' };

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Executor Vendor Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'executor@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

async function withServer(fn: (srv: TestServer) => Promise<void>, extra = {}): Promise<void> {
  const srv = await startTestServer(REAL_FAKE, extra);
  try {
    await fn(srv);
  } finally {
    await srv.close();
  }
}

async function createVendor(srv: TestServer, name: string): Promise<string> {
  const r = await srv.api('/api/v1/model-providers', {
    method: 'POST',
    json: {
      name,
      protocol: 'openai',
      baseUrl: 'https://example.com/v1',
      models: ['fake-model-v1'],
      requiresKey: false,
    },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.data.id;
}

function createExecutor(srv: TestServer, over: Record<string, unknown> = {}) {
  return srv.api('/api/v1/executors', {
    method: 'POST',
    json: {
      name: '自定义执行者',
      providerId: 'custom-api',
      model: 'fake-model-v1',
      roleTag: '',
      permission: '只读',
      ...over,
    },
  });
}

test('executor.vendorId：custom-api 可绑定，创建/列表回显；PATCH 可改绑与置空', async () => {
  await withServer(async (srv) => {
    const vendorId = await createVendor(srv, '厂商甲');
    const created = await createExecutor(srv, { vendorId });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.data.vendorId, vendorId);
    const executorId = created.body.data.id;

    const list = await srv.api('/api/v1/executors');
    assert.equal(list.body.data.items.find((x: any) => x.id === executorId).vendorId, vendorId);

    const unbound = await srv.api(`/api/v1/executors/${executorId}`, {
      method: 'PATCH',
      json: { model: 'fake-model-v1', expectedVersion: 1 },
    });
    assert.equal(unbound.body.data.vendorId, vendorId, '未传 vendorId 时保持原绑定');

    const cleared = await srv.api(`/api/v1/executors/${executorId}`, {
      method: 'PATCH',
      json: { vendorId: null, expectedVersion: 1 },
    });
    assert.equal(cleared.body.data.vendorId, null, '显式 null 表示解除绑定');

    const rebound = await srv.api(`/api/v1/executors/${executorId}`, {
      method: 'PATCH',
      json: { vendorId, expectedVersion: 2 },
    });
    assert.equal(rebound.body.data.vendorId, vendorId);
  });
});

test('executor.vendorId：codex/claude-code 带 vendorId 被拒绝，不静默忽略', async () => {
  await withServer(async (srv) => {
    const vendorId = await createVendor(srv, '厂商乙');
    for (const providerId of ['codex', 'claude-code']) {
      const r = await createExecutor(srv, { providerId, vendorId });
      assert.equal(r.status, 422, JSON.stringify(r.body));
      assert.equal(r.body.code, 40002);
      assert.equal(r.body.errors[0].field, 'vendorId');
      assert.equal(r.body.errors[0].rule, 'only-for-custom-api');
    }

    const exec = await createExecutor(srv);
    assert.equal(exec.status, 200, JSON.stringify(exec.body));
    const conflict = await srv.api(`/api/v1/executors/${exec.body.data.id}`, {
      method: 'PATCH',
      json: { providerId: 'codex', vendorId, expectedVersion: 1 },
    });
    assert.equal(conflict.status, 422, JSON.stringify(conflict.body));
    assert.equal(conflict.body.code, 40002);

    const switchWithExistingVendor = await createExecutor(srv, { vendorId });
    const switched = await srv.api(`/api/v1/executors/${switchWithExistingVendor.body.data.id}`, {
      method: 'PATCH',
      json: { providerId: 'codex', expectedVersion: 1 },
    });
    assert.equal(switched.status, 422, '改到 codex 时必须同步解除 vendorId，不能带着绑定落库');
  });
});

test('executor.vendorId：不存在或已软删除的厂商被拒绝', async () => {
  await withServer(async (srv) => {
    const missing = await createExecutor(srv, { vendorId: 'vendor-not-exist' });
    assert.equal(missing.status, 422, JSON.stringify(missing.body));
    assert.equal(missing.body.errors[0].rule, 'not-found-or-deleted');

    const vendorId = await createVendor(srv, '厂商丙');
    const del = await srv.api(`/api/v1/model-providers/${vendorId}`, { method: 'DELETE' });
    assert.equal(del.status, 200, JSON.stringify(del.body));
    const deleted = await createExecutor(srv, { vendorId });
    assert.equal(deleted.status, 422, JSON.stringify(deleted.body));
    assert.equal(deleted.body.errors[0].rule, 'not-found-or-deleted');
  });
});

test('runService：绑定 vendor_id 的执行者把 vendorId 传入 recordUsage，并按厂商专属价计价', async () => {
  const projectDir = makeTempDir('rb1c-executor-vendor-');
  try {
    await withServer(async (srv) => {
      const commit = initGitRepo(projectDir);
      const project = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: projectDir } });
      assert.equal(project.status, 200, JSON.stringify(project.body));
      const vendorId = await createVendor(srv, '厂商丁');
      const executor = await createExecutor(srv, { vendorId });
      assert.equal(executor.status, 200, JSON.stringify(executor.body));
      const executorId = executor.body.data.id;

      // 全局价故意设成 1/1，厂商价 100/10/200：最终金额只能来自厂商专属价
      const global = await srv.api('/api/v1/pricing', {
        method: 'PUT',
        json: { modelPattern: 'fake-model-v1', inputPerMtokRmb: 1, cachedInputPerMtokRmb: 1, outputPerMtokRmb: 1 },
      });
      assert.equal(global.status, 200, JSON.stringify(global.body));
      const vendorPrice = await srv.api('/api/v1/pricing', {
        method: 'PUT',
        json: {
          modelPattern: 'fake-model-v1',
          vendorId,
          inputPerMtokRmb: 100,
          cachedInputPerMtokRmb: 10,
          outputPerMtokRmb: 200,
        },
      });
      assert.equal(vendorPrice.status, 200, JSON.stringify(vendorPrice.body));
      assert.equal(vendorPrice.body.data.vendor_id, vendorId);

      const goal = await srv.api('/api/v1/goals', {
        method: 'POST',
        json: {
          projectId: project.body.data.id,
          prompt: '只读计费文档',
          divisionMode: 'single',
        providerId: 'custom-api',
        model: 'fake-model-v1',
        },
      });
      assert.equal(goal.status, 200, JSON.stringify(goal.body));
      const task = await srv.api('/api/v1/tasks', {
        method: 'POST',
        json: { title: '只读厂商计费文档', ownerId: executorId, goalId: goal.body.data.goal.id },
      });
      assert.equal(task.status, 200, JSON.stringify(task.body));
      const started = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId: task.body.data.id, commit } });
      assert.equal(started.status, 200, JSON.stringify(started.body));
      const runId = started.body.data.id;
      await srv.runs.waitFor(runId);

      const usageRows = srv.db!.prepare('SELECT * FROM usage_records WHERE run_id = ?').all<any>(runId);
      assert.equal(usageRows.length, 3);
      for (const row of usageRows) {
        assert.equal(row.vendor_id, vendorId);
        assert.equal(row.provider_id, 'custom-api');
        assert.equal(row.executor_id, executorId);
        assert.equal(Number(row.price_known), 1);
      }
      const run = srv.db!.prepare('SELECT executor_id, cost_rmb FROM runs WHERE id = ?').get<any>(runId);
      assert.equal(run.executor_id, executorId, 'runs.executor_id 必须落库');
      assert.ok(Math.abs(Number(run.cost_rmb) - 0.235) < 1e-9, `cost_rmb=${run.cost_rmb}`);
    }, { fakeAdapter: { script: 'usage' } });
  } finally {
    await removeTempDirWithRetry(projectDir, 'rb1c-executor-vendor');
  }
});
