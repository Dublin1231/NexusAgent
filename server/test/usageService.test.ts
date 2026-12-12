import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import { openDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { createBudgetService } from '../services/budgetService';
import { createSettingsService } from '../services/settingsService';
import {
  computeCostRmb,
  createUsageService,
  matchPrice,
  seedBuiltinPricing,
  type PricingRow,
} from '../services/usageService';
import { makeTempDir, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const TZ = 'Asia/Taipei';
const AT = new Date('2026-12-01T04:00:00.000Z');
const REAL_FAKE = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' };

function createRig() {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const usage = createUsageService(db, { timeZone: TZ, now: () => AT });
  return { db, usage };
}

const priceRow = (over: Partial<PricingRow>): PricingRow => ({
  id: 'p',
  vendor_id: null,
  model_pattern: 'm',
  input_per_mtok_rmb: 1,
  cached_input_per_mtok_rmb: null,
  output_per_mtok_rmb: 1,
  source: 'builtin',
  updated_at: 'x',
  ...over,
});

test('价格匹配：精确 > 通配 > 前缀，厂商专属优先于全局', () => {
  const prices = [
    priceRow({ id: 'p-short', model_pattern: 'claude-sonnet' }),
    priceRow({ id: 'p-wild', model_pattern: 'claude-*' }),
    priceRow({ id: 'p-long', model_pattern: 'claude-sonnet-4' }),
    priceRow({ id: 'p-other-vendor', model_pattern: 'claude-sonnet-4', vendor_id: 'v-other' }),
  ];
  assert.equal(matchPrice(prices, 'claude-sonnet-4', null)?.id, 'p-long');
  assert.equal(matchPrice(prices, 'claude-sonnet-4-20250101', null)?.id, 'p-long');
  assert.equal(matchPrice(prices, 'claude-sonnet-x', null)?.id, 'p-short');
  assert.equal(matchPrice(prices, 'claude-haiku-9', null)?.id, 'p-wild');
  assert.equal(matchPrice(prices, 'gpt-4o', null), null);
  assert.equal(matchPrice(prices, 'claude-sonnet-4', 'v-other')?.id, 'p-other-vendor');
});

test('计价：cached 按子集处理；未配置 cached 单价时回落普通 input 单价', () => {
  const withCached = priceRow({ input_per_mtok_rmb: 20, cached_input_per_mtok_rmb: 2, output_per_mtok_rmb: 100 });
  assert.equal(computeCostRmb(withCached, 1_000_000, 400_000, 0), 12.8);
  const noCached = priceRow({ input_per_mtok_rmb: 10, cached_input_per_mtok_rmb: null, output_per_mtok_rmb: 20 });
  assert.equal(computeCostRmb(noCached, 1_000_000, 500_000, 0), 10);
});

test('recordUsage：价格命中写 price_known=1 并算出金额', () => {
  const { db, usage } = createRig();
  seedBuiltinPricing(db);
  const r = usage.recordUsage({
    id: 'u-hit',
    providerId: 'custom-api',
    vendorId: 'v-x',
    model: 'claude-sonnet-4',
    inputTokens: 1000,
    outputTokens: 0,
    source: 'gateway',
  });
  assert.equal(r.priceKnown, 1);
  assert.equal(r.isSubscription, false);
  assert.equal(r.costRmb, 0.02);
  assert.equal(r.matchedPattern, 'claude-sonnet-4*');
  const row = db.prepare('SELECT * FROM usage_records WHERE id = ?').get<any>('u-hit');
  assert.equal(row.price_known, 1);
  assert.equal(Number(row.cost_rmb), 0.02);
  assert.equal(Number(row.total_tokens), 1000);
  assert.equal(row.local_date, '2026-12-01');
});

test('recordUsage：价格表查不到 → cost_rmb=NULL、price_known=0', () => {
  const { db, usage } = createRig();
  seedBuiltinPricing(db);
  const r = usage.recordUsage({
    id: 'u-miss',
    providerId: 'custom-api',
    vendorId: 'v-x',
    model: 'unknown-model-xyz',
    inputTokens: 100,
    outputTokens: 10,
    source: 'gateway',
  });
  assert.equal(r.priceKnown, 0);
  assert.equal(r.costRmb, null);
  const row = db.prepare('SELECT * FROM usage_records WHERE id = ?').get<any>('u-miss');
  assert.equal(row.cost_rmb, null);
  assert.equal(row.price_known, 0);
});

test('recordUsage：订阅来源只记 token、金额 0，且不计入 status().usedRmb', () => {
  const { db, usage } = createRig();
  const budget = createBudgetService(db, createSettingsService(db), { timeZone: TZ, now: () => AT });
  const r = usage.recordUsage({
    id: 'u-sub',
    providerId: 'claude-code',
    vendorId: null,
    model: 'claude-sonnet-4',
    inputTokens: 5000,
    outputTokens: 500,
    source: 'agent_event',
  });
  assert.equal(r.isSubscription, true);
  assert.equal(r.costRmb, 0);
  assert.equal(r.priceKnown, 1);
  const status = budget.status();
  assert.equal(status.usedRmb, 0);
  assert.equal(status.unpricedRecords, 0);
  const row = db.prepare('SELECT * FROM usage_records WHERE id = ?').get<any>('u-sub');
  assert.equal(Number(row.input_tokens), 5000);
  assert.equal(Number(row.cost_rmb), 0);
});

test('recordUsage：cached_input_tokens 走缓存单价', () => {
  const { db, usage } = createRig();
  seedBuiltinPricing(db);
  const r = usage.recordUsage({
    id: 'u-cached',
    providerId: 'custom-api',
    vendorId: 'v-x',
    model: 'claude-sonnet-4',
    inputTokens: 1_000_000,
    cachedInputTokens: 400_000,
    outputTokens: 0,
    source: 'gateway',
  });
  assert.equal(r.costRmb, 12.8);
  assert.equal(r.priceKnown, 1);
});

test('seedBuiltinPricing：重复调用不重复插入', () => {
  const { db } = createRig();
  const first = seedBuiltinPricing(db);
  assert.ok(first > 0);
  assert.equal(seedBuiltinPricing(db), 0);
  const count = db.prepare('SELECT COUNT(*) AS n FROM pricing').get<any>();
  assert.equal(Number(count.n), first);
});

// ---------------------------------------------------------------- HTTP 契约 + runs 汇总
async function withServer(env: Record<string, string>, fn: (srv: TestServer) => Promise<void>, extra = {}) {
  const dir = makeTempDir('nexus-usage-');
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Usage Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'usage@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  const srv = await startTestServer(env, extra);
  try {
    await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
    await fn(srv);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(dir, 'usageService.test');
  }
}

test('GET/PUT /pricing：内置种子可读、用户覆盖生效、非法数值拒绝', async () => {
  await withServer(REAL_FAKE, async (srv) => {
    const seeded = await srv.api('/api/v1/pricing');
    assert.equal(seeded.status, 200);
    assert.ok(Array.isArray(seeded.body.data.items));
    assert.ok(seeded.body.data.items.length >= 6);
    assert.ok(seeded.body.data.items.every((p: any) => p.source === 'builtin'));

    const put = await srv.api('/api/v1/pricing', {
      method: 'PUT',
      json: { modelPattern: 'fake-model-v1', inputPerMtokRmb: 10, cachedInputPerMtokRmb: 1, outputPerMtokRmb: 20 },
    });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal(put.body.data.source, 'user');
    assert.equal(put.body.data.input_per_mtok_rmb, 10);

    const bad = await srv.api('/api/v1/pricing', {
      method: 'PUT',
      json: { modelPattern: 'bad', inputPerMtokRmb: -1, outputPerMtokRmb: 0 },
    });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.code, 40002);
  });
});

test('GET /budget/today 与 GET /budget 同口径', async () => {
  await withServer(REAL_FAKE, async (srv) => {
    const today = await srv.api('/api/v1/budget/today');
    const plain = await srv.api('/api/v1/budget');
    assert.equal(today.status, 200);
    assert.deepEqual(today.body.data, plain.body.data);
    assert.match(today.body.data.localDate, /^\d{4}-\d{2}-\d{2}$/);
  });
});

test('runs 汇总：emitUsage 触发后 usage_records 入账且 token/cost/usage_source 累加', async () => {
  await withServer(
    REAL_FAKE,
    async (srv) => {
      await srv.api('/api/v1/pricing', {
        method: 'PUT',
        json: { modelPattern: 'fake-model-v1', inputPerMtokRmb: 10, cachedInputPerMtokRmb: 1, outputPerMtokRmb: 20 },
      });
      const project = srv.db!
        .prepare('SELECT id, directory_path FROM projects WHERE archived_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1')
        .get<{ id: string; directory_path: string }>()!;
      const goal = await srv.api('/api/v1/goals', {
        method: 'POST',
        json: {
          projectId: project.id,
          prompt: '只读用量汇总文档',
          divisionMode: 'single',
          providerId: 'custom-api',
          model: 'fake-model-v1',
        },
      });
      assert.equal(goal.status, 200, JSON.stringify(goal.body));
      const taskId = goal.body.data.goal.goalTaskIds[0];
      const commit = execFileSync('git', ['-C', project.directory_path, 'rev-parse', '--short=7', 'HEAD'], {
        encoding: 'utf8',
      }).trim();
      const started = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId, commit } });
      assert.equal(started.status, 200, JSON.stringify(started.body));
      await srv.runs.waitFor(started.body.data.id);

      const run = srv.db!
        .prepare('SELECT input_tokens, output_tokens, cost_rmb, usage_source FROM runs WHERE id = ?')
        .get<any>(started.body.data.id);
      assert.equal(Number(run.input_tokens), 1700);
      assert.equal(Number(run.output_tokens), 550);
      assert.equal(run.usage_source, 'agent_event');
      assert.ok(Math.abs(Number(run.cost_rmb) - 0.0235) < 1e-9, `cost_rmb=${run.cost_rmb}`);

      const records = srv.db!
        .prepare('SELECT COUNT(*) AS n FROM usage_records WHERE run_id = ?')
        .get<any>(started.body.data.id);
      assert.equal(Number(records.n), 3);
    },
    { fakeAdapter: { script: 'usage' } }
  );
});
