import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { FakeScript } from '../agents/fakeAgentAdapter';
import { createRunEventSink } from '../orchestrator/runEventSink';
import { computeUsageCost, type PricingRow } from '../services/usageService';
import { makeTempDir, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const REAL_FAKE = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' };

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RB-2A Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'rb2a@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

async function openProject(srv: TestServer, dir: string): Promise<{ id: string; commit: string }> {
  const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return { id: opened.body.data.id, commit: opened.body.data.commit || '0000000' };
}

async function createGoalTask(
  srv: TestServer,
  projectId: string,
  providerId: string,
  model: string
): Promise<{ goalId: string; taskId: string }> {
  const created = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: { projectId, prompt: '只读用量汇总文档', divisionMode: 'single', providerId, model },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  return {
    goalId: created.body.data.goal.id,
    taskId: created.body.data.goal.goalTaskIds[0],
  };
}

async function runUsageTask(
  srv: TestServer,
  taskId: string,
  commit: string
): Promise<string> {
  const started = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId, commit } });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  await srv.runs.waitFor(started.body.data.id);
  return started.body.data.id;
}

function runUsageContext(srv: TestServer, runId: string) {
  return srv.db!
    .prepare(
      `SELECT e.provider_id, e.vendor_id
       FROM runs r LEFT JOIN executors e ON e.id = r.executor_id WHERE r.id = ?`
    )
    .get<{ provider_id: string | null; vendor_id: string | null }>(runId)!;
}

function usageRecords(srv: TestServer, runId: string) {
  return srv.db!
    .prepare('SELECT cost_rmb, price_known, provider_id, vendor_id FROM usage_records WHERE run_id = ? ORDER BY rowid')
    .all<{ cost_rmb: number | null; price_known: number; provider_id: string | null; vendor_id: string | null }>(runId);
}

function replayUsageEvents(
  srv: TestServer,
  runId: string,
  context: { provider_id: string | null; vendor_id: string | null }
) {
  const prices = srv.db!.prepare('SELECT * FROM pricing').all<PricingRow>();
  const events = srv.db!
    .prepare(
      `SELECT sequence, payload_json, received_at FROM run_events
       WHERE run_id = ? AND event_type = 'usage.delta' ORDER BY sequence`
    )
    .all<{ sequence: number; payload_json: string; received_at: string }>(runId);
  const emitted: any[] = [];
  const sink = createRunEventSink({
    resolveCostRmb: (input) =>
      computeUsageCost(prices, {
        ...input,
        providerId: context.provider_id,
        vendorId: context.vendor_id,
      }).costRmb,
    emitUsage: (_runId, usage) => emitted.push(usage),
  });
  for (const event of events) {
    sink.consume(runId, {
      sequence: Number(event.sequence),
      type: 'usage.delta',
      at: event.received_at,
      payload: JSON.parse(event.payload_json),
    });
  }
  return emitted;
}

async function withUsageServer(fn: (srv: TestServer, repo: string, commit: string) => Promise<void>) {
  const repo = makeTempDir('rb2a-usage-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: { script: 'usage' as unknown as FakeScript },
  });
  try {
    const commit = initGitRepo(repo);
    await fn(srv, repo, commit);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rb2a-usage-cost-parity.test');
  }
}

test('RB-2a 已知价格：逐条 run.usage 与 usage_records 同额，runs 累计等于逐条之和', async () => {
  await withUsageServer(async (srv, repo, commit) => {
    const project = await openProject(srv, repo);
    const put = await srv.api('/api/v1/pricing', {
      method: 'PUT',
      json: { modelPattern: 'fake-model-v1', inputPerMtokRmb: 10, cachedInputPerMtokRmb: 1, outputPerMtokRmb: 20 },
    });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    const { taskId } = await createGoalTask(srv, project.id, 'fake', 'fake-model-v1');

    const runId = await runUsageTask(srv, taskId, commit);
    const context = runUsageContext(srv, runId);
    const records = usageRecords(srv, runId);
    const emitted = replayUsageEvents(srv, runId, context);
    assert.equal(records.length, 3);
    assert.equal(emitted.length, records.length);
    for (let i = 0; i < records.length; i++) {
      assert.equal(emitted[i].sseEvent.event, 'run.usage');
      assert.equal(emitted[i].sseEvent.data.costRmb, records[i].cost_rmb);
      assert.equal(records[i].price_known, 1);
    }

    const run = srv.db!
      .prepare('SELECT cost_rmb FROM runs WHERE id = ?')
      .get<{ cost_rmb: number | null }>(runId)!;
    const sum = records.reduce((acc, row) => acc + Number(row.cost_rmb), 0);
    assert.ok(Math.abs(Number(run.cost_rmb) - sum) < 1e-9);
  });
});

test('RB-2a 未知价格：run.usage 与 usage_records 都为 null', async () => {
  await withUsageServer(async (srv, repo, commit) => {
    const project = await openProject(srv, repo);
    const { taskId } = await createGoalTask(srv, project.id, 'fake', 'unknown-rb2a-model');
    const runId = await runUsageTask(srv, taskId, commit);
    const records = usageRecords(srv, runId);
    const emitted = replayUsageEvents(srv, runId, runUsageContext(srv, runId));
    assert.equal(records.length, 3);
    assert.ok(records.every((row) => row.cost_rmb === null && Number(row.price_known) === 0));
    assert.ok(emitted.every((usage) => usage.sseEvent.data.costRmb === null && usage.costRmb === null));
    const run = srv.db!
      .prepare('SELECT cost_rmb FROM runs WHERE id = ?')
      .get<{ cost_rmb: number | null }>(runId)!;
    assert.equal(run.cost_rmb, null);
  });
});

test('RB-2a 订阅制：run.usage 与 usage_records 都为 0', async () => {
  await withUsageServer(async (srv, repo, commit) => {
    const project = await openProject(srv, repo);
    const { taskId } = await createGoalTask(srv, project.id, 'claude-code', 'claude-sonnet-4');
    const now = new Date().toISOString();
    srv.db!
      .prepare(
        `INSERT INTO executors (id, name, provider_id, model, vendor_id, permission, created_at, updated_at)
         VALUES ('ex-rb2a-sub', 'RB-2A Subscription', 'claude-code', 'claude-sonnet-4', NULL, '只读', ?, ?)`
      )
      .run(now, now);
    srv.db!.prepare('UPDATE tasks SET owner_id = ? WHERE id = ?').run('ex-rb2a-sub', taskId);

    const runId = await runUsageTask(srv, taskId, commit);
    const records = usageRecords(srv, runId);
    const emitted = replayUsageEvents(srv, runId, runUsageContext(srv, runId));
    assert.equal(records.length, 3);
    assert.ok(records.every((row) => Number(row.cost_rmb) === 0 && Number(row.price_known) === 1));
    assert.ok(emitted.every((usage) => usage.sseEvent.data.costRmb === 0));
    const run = srv.db!
      .prepare('SELECT cost_rmb FROM runs WHERE id = ?')
      .get<{ cost_rmb: number | null }>(runId)!;
    assert.equal(Number(run.cost_rmb), 0);
  });
});
