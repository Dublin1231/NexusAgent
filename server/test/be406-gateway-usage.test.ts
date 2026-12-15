import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { FakeScript } from '../agents/fakeAgentAdapter';
import { makeTempDir, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const REAL_FAKE = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' };
// 用量链路永远不应该出现的敏感串（Admin Key / 厂商 Key 形态）
const KEY_CANARY = 'cd'.repeat(32);
const SK_CANARY = 'sk-be406-canary';
// 派发型任务会走能力门禁；替身显式声明 processTreeKill 已验证，避免 fail-closed 误拦（RI-1A 记录过的假适配器默认值）
const USAGE_SCRIPT = {
  fakeAdapter: {
    script: 'usage' as unknown as FakeScript,
    capabilities: { processTreeKill: true },
  },
};

async function withServer(fn: (srv: TestServer, projectDir: string) => Promise<void>): Promise<void> {
  const dir = makeTempDir('nexus-be406-');
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'BE406 Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'be406@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  const srv = await startTestServer(REAL_FAKE, USAGE_SCRIPT);
  try {
    const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    await fn(srv, dir);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(dir, 'be406 test');
  }
}

async function dispatchUsageRun(srv: TestServer, projectId: string, projectDir: string): Promise<string> {
  const goal = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: {
      projectId,
      prompt: '只读用量核对任务',
      divisionMode: 'single',
      providerId: 'custom-api',
      model: 'fake-model-v1',
    },
  });
  assert.equal(goal.status, 200, JSON.stringify(goal.body));
  const taskId = goal.body.data.goal.goalTaskIds[0];
  assert.ok(taskId, 'goal 必须产出任务');
  const commit = execFileSync('git', ['-C', projectDir, 'rev-parse', '--short=7', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
  const started = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId, commit } });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  await srv.runs.waitFor(started.body.data.id);
  return started.body.data.id;
}

function usageRows(srv: TestServer, runId: string): any[] {
  return srv.db!
    .prepare('SELECT * FROM usage_records WHERE run_id = ? ORDER BY recorded_at, id')
    .all<any>(runId);
}

function assertNoKeys(payload: unknown, label: string): void {
  const text = JSON.stringify(payload);
  assert.equal(text.includes(KEY_CANARY), false, `${label} 不得出现 Admin Key`);
  assert.equal(text.includes(SK_CANARY), false, `${label} 不得出现厂商 Key`);
  // 仅匹配独立的 sk- Key 形态；`task-<id>` 里的 "sk-" 是假阳性
  assert.equal(/(^|[^A-Za-z])sk-[A-Za-z0-9]{8,}/.test(text), false, `${label} 不得出现 sk- 形态 Key`);
}

test('BE-406 网关用量按 run/task 关联并以 source=gateway 入账；Key 不泄露', async () => {
  await withServer(async (srv, projectDir) => {
    const price = await srv.api('/api/v1/pricing', {
      method: 'PUT',
      json: { modelPattern: 'fake-model-v1', inputPerMtokRmb: 10, outputPerMtokRmb: 20 },
    });
    assert.equal(price.status, 200, JSON.stringify(price.body));
    const project = srv.db!
      .prepare('SELECT id FROM projects WHERE directory_path = ?')
      .get<{ id: string }>(projectDir)!;
    const runId = await dispatchUsageRun(srv, project.id, projectDir);

    const before = usageRows(srv, runId);
    assert.equal(before.length, 3, 'agent 事件应写入 3 条 agent_event 记录');
    assert.ok(before.every((row) => row.source === 'agent_event'), '派发路径本身只产生 agent_event');
    assert.equal(before.some((row) => row.source === 'gateway'), false);

    const recorded = srv.runs.recordGatewayUsage({
      runId,
      model: 'fake-model-v1',
      inputTokens: 1700,
      outputTokens: 550,
    });
    assert.equal(recorded.recorded, true);
    assert.ok(recorded.deviation, '两个来源都存在时必须返回偏差');
    assert.equal(recorded.deviation!.gatewayTotalTokens, 2250);
    assert.equal(recorded.deviation!.agentEventTotalTokens, 2250);
    assert.equal(recorded.deviation!.ratio, 0, 'token 总量一致时偏差应为 0');

    const rows = usageRows(srv, runId);
    const gateway = rows.filter((row) => row.source === 'gateway');
    assert.equal(gateway.length, 1, '每次网关入账写一条 gateway 记录');
    const run = srv.db!
      .prepare('SELECT goal_id, task_id, executor_id, usage_source, cost_rmb, input_tokens, output_tokens FROM runs WHERE id = ?')
      .get<any>(runId);
    assert.equal(gateway[0].run_id, runId);
    assert.equal(gateway[0].goal_id, run.goal_id, 'gateway 记录关联 goal');
    assert.equal(gateway[0].project_id, project.id, 'gateway 记录关联 task 所在项目');
    assert.equal(gateway[0].executor_id, run.executor_id, 'gateway 记录关联运行执行者');
    assert.equal(gateway[0].total_tokens, 2250);
    assert.equal(run.usage_source, 'gateway');
    assert.ok(Number(run.input_tokens) >= 1700);
    assert.ok(Number(run.cost_rmb) > 0, '命中价格表后网关用量应计入运行金额');

    const diagnostics = srv.db!
      .prepare('SELECT kind FROM run_diagnostics WHERE run_id = ?')
      .all<any>(runId);
    assert.equal(
      diagnostics.some((d) => d.kind === 'usage.gateway_deviation'),
      false,
      '偏差未超过 10% 不写诊断'
    );

    const detail = await srv.api(`/api/v1/runs/${runId}`);
    assert.equal(detail.status, 200);
    assertNoKeys(rows, 'usage_records');
    assertNoKeys(diagnostics, 'run_diagnostics');
    assertNoKeys(detail.body, 'run DTO');
  });
});

test('BE-406 同一运行两个来源偏差超过 10% 时写入诊断', async () => {
  await withServer(async (srv, projectDir) => {
    const project = srv.db!
      .prepare('SELECT id FROM projects WHERE directory_path = ?')
      .get<{ id: string }>(projectDir)!;
    const runId = await dispatchUsageRun(srv, project.id, projectDir);

    const recorded = srv.runs.recordGatewayUsage({
      runId,
      model: 'fake-model-v1',
      inputTokens: 1000,
      outputTokens: 100,
    });
    assert.equal(recorded.recorded, true);
    assert.ok(recorded.deviation);
    const expectedRatio = Math.abs(1100 - 2250) / 1100;
    assert.ok(Math.abs(recorded.deviation!.ratio - expectedRatio) < 1e-9);
    assert.ok(recorded.deviation!.ratio > 0.1);

    const diag = srv.db!
      .prepare("SELECT detail_json FROM run_diagnostics WHERE run_id = ? AND kind = 'usage.gateway_deviation'")
      .all<any>(runId);
    assert.equal(diag.length, 1, '偏差超过 10% 必须写一条诊断');
    const detail = JSON.parse(diag[0].detail_json);
    assert.equal(detail.gatewayTotalTokens, 1100);
    assert.equal(detail.agentEventTotalTokens, 2250);
    assert.equal(detail.threshold, 0.1);
    assert.ok(Math.abs(detail.ratio - expectedRatio) < 1e-9);
    assertNoKeys(diag, 'deviation diagnostic');
  });
});

test('BE-406 预算口径：网关来源按 local_date 汇总计入当日已用金额', async () => {
  await withServer(async (srv, projectDir) => {
    const price = await srv.api('/api/v1/pricing', {
      method: 'PUT',
      json: { modelPattern: 'fake-model-v1', inputPerMtokRmb: 10, outputPerMtokRmb: 20 },
    });
    assert.equal(price.status, 200, JSON.stringify(price.body));
    const project = srv.db!
      .prepare('SELECT id FROM projects WHERE directory_path = ?')
      .get<{ id: string }>(projectDir)!;
    const runId = await dispatchUsageRun(srv, project.id, projectDir);

    const todayBefore = await srv.api('/api/v1/budget/today');
    assert.equal(todayBefore.status, 200);
    const usedBefore = Number(todayBefore.body.data.usedRmb);

    srv.runs.recordGatewayUsage({
      runId,
      model: 'fake-model-v1',
      inputTokens: 1_000_000,
      outputTokens: 0,
    });

    const todayAfter = await srv.api('/api/v1/budget/today');
    assert.equal(todayAfter.status, 200);
    const usedAfter = Number(todayAfter.body.data.usedRmb);
    const gatewayRow = srv.db!
      .prepare("SELECT cost_rmb FROM usage_records WHERE run_id = ? AND source = 'gateway'")
      .get<any>(runId);
    const gatewayCost = Number(gatewayRow.cost_rmb);
    assert.ok(gatewayCost > 0, '网关用量命中价格表后应有金额');
    assert.ok(
      Math.abs(usedAfter - (usedBefore + gatewayCost)) < 1e-9,
      `预算必须计入 gateway 来源：before=${usedBefore} after=${usedAfter} gateway=${gatewayCost}`
    );
    assert.equal(todayAfter.body.data.localDate, todayBefore.body.data.localDate);
  });
});

test('BE-406 非网关路径不变：未调用网关入账时只有 agent_event 记录', async () => {
  await withServer(async (srv, projectDir) => {
    const project = srv.db!
      .prepare('SELECT id FROM projects WHERE directory_path = ?')
      .get<{ id: string }>(projectDir)!;
    const runId = await dispatchUsageRun(srv, project.id, projectDir);
    const rows = usageRows(srv, runId);
    assert.equal(rows.length, 3);
    assert.deepEqual(
      rows.map((row) => row.source),
      ['agent_event', 'agent_event', 'agent_event']
    );
    const run = srv.db!.prepare('SELECT usage_source FROM runs WHERE id = ?').get<any>(runId);
    assert.equal(run.usage_source, 'agent_event');
  });
});
