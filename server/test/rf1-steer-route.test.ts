import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { AppContext } from '../app';
import { localDateOf } from '../services/budgetService';
import {
  makeTempDir,
  removeTempDirWithRetry,
  startTestServer,
  TEST_TOKEN,
  type TestServer,
} from './helpers';

const REAL_FAKE = {
  NEXUS_DATA_MODE: 'real',
  NEXUS_FS_MODE: 'real',
  NEXUS_ADAPTER: 'fake',
} as const;
const ACTOR = { type: 'USER' as const, id: 'rf1-test', name: 'RF-1' };

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RF-1 Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'rf1@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

async function startRig(fakeAdapter: AppContext['fakeAdapter']) {
  const projectDir = makeTempDir('rf1-git-');
  const commit = initGitRepo(projectDir);
  const srv = await startTestServer(REAL_FAKE, { fakeAdapter });
  const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: projectDir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return { srv, projectDir, commit, projectId: opened.body.data.id as string };
}

async function createGoalTask(srv: TestServer, projectId: string, prompt: string) {
  const created = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: {
      projectId,
      prompt,
      divisionMode: 'single',
      providerId: 'codex',
      model: 'gpt-5.3-codex',
    },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const goalId = created.body.data.goal.id as string;
  const taskId = created.body.data.goal.goalTaskIds[0] as string;
  const row = srv.db!.prepare('SELECT status FROM tasks WHERE id = ?').get<{ status: string }>(taskId);
  assert.equal(row?.status, '待开始', '派发前任务必须处于真实初始状态');
  return { goalId, taskId };
}

async function waitForStatus(srv: TestServer, runId: string, status: string, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const detail = await srv.api(`/api/v1/runs/${runId}`);
    if (detail.body?.data?.status === status) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`运行 ${runId} 未在 ${timeoutMs}ms 内进入「${status}」`);
}

async function startRunningRun(srv: TestServer, taskId: string, commit: string): Promise<string> {
  const started = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId, commit } });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const runId = started.body.data.id as string;
  await waitForStatus(srv, runId, '运行中');
  return runId;
}

function countGoalMessages(srv: TestServer, goalId: string): number {
  return srv.db!
    .prepare('SELECT COUNT(*) AS n FROM goal_messages WHERE goal_id = ?')
    .get<{ n: number }>(goalId)!.n;
}

function steerDiagnostics(srv: TestServer, runId: string): number {
  return srv.db!
    .prepare("SELECT COUNT(*) AS n FROM run_diagnostics WHERE run_id = ? AND kind = 'run.steer'")
    .get<{ n: number }>(runId)!.n;
}

test('RF-1 新 steer 路由：与会话路径共用 RunService.steer，错误码与落库语义一致', async () => {
  const rig = await startRig({
    stepDelayMs: 1000,
    capabilities: { steer: true, processTreeKill: true },
  });
  const { srv, commit, projectId } = rig;
  try {
    const { goalId, taskId } = await createGoalTask(srv, projectId, 'RF-1 steer 主链路');
    const runId = await startRunningRun(srv, taskId, commit);
    const before = countGoalMessages(srv, goalId);

    const ok = await srv.api(`/api/v1/runs/${runId}/steer`, {
      method: 'POST',
      json: { instruction: '  请先补单元测试  ' },
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.data, { runId, delivery: 'steer' });
    assert.equal(countGoalMessages(srv, goalId), before + 1, '有关联目标时消息落库');
    const stored = srv.db!
      .prepare('SELECT message_json FROM goal_messages WHERE goal_id = ? ORDER BY seq DESC LIMIT 1')
      .get<{ message_json: string }>(goalId)!;
    assert.equal(JSON.parse(stored.message_json).content, '请先补单元测试', '与会话消息同样 trim');
    assert.equal(steerDiagnostics(srv, runId), 1, 'run.steer 诊断只在 session.steer 成功后写入');

    const conversation = await srv.api(`/api/v1/conversations/${goalId}/messages`, {
      method: 'POST',
      json: { content: '再补一条' },
    });
    assert.equal(conversation.status, 200, JSON.stringify(conversation.body));
    assert.equal(conversation.body.data.delivery, 'steer');
    assert.equal(conversation.body.data.runId, runId);
    assert.equal(countGoalMessages(srv, goalId), before + 2);
    assert.equal(steerDiagnostics(srv, runId), 2, '会话路径与新路由命中同一 RunService.steer');

    const empty = await srv.api(`/api/v1/runs/${runId}/steer`, {
      method: 'POST',
      json: { instruction: '   ' },
    });
    assert.equal(empty.status, 422);
    assert.equal(empty.body.code, ApiStatusCode.VALIDATION_FAILED);
    assert.equal(countGoalMessages(srv, goalId), before + 2, '校验失败不落库');

    const missing = await srv.api('/api/v1/runs/run-rf1-missing/steer', {
      method: 'POST',
      json: { instruction: '不存在' },
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, ApiStatusCode.NOT_FOUND);
    assert.match(missing.body.message, /运行不存在/);

    const badOrigin = await fetch(`${srv.baseUrl}/api/v1/runs/${runId}/steer`, {
      method: 'POST',
      headers: {
        'x-nexus-local-token': TEST_TOKEN,
        origin: 'https://evil.rf1.invalid',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ instruction: '伪造来源' }),
    });
    assert.equal(badOrigin.status, 403);
    assert.equal(((await badOrigin.json()) as { code: number }).code, 40300);
    assert.equal(steerDiagnostics(srv, runId), 2, '被拒请求不得到达服务层');

    await srv.runs.waitFor(runId);
    const finished = await srv.api(`/api/v1/runs/${runId}/steer`, {
      method: 'POST',
      json: { instruction: '结束后再发' },
    });
    assert.equal(finished.status, 409);
    assert.equal(finished.body.code, ApiStatusCode.INVALID_STATE_TRANSITION);
    assert.equal(
      countGoalMessages(srv, goalId),
      before + 3,
      '与会话路径同序：先落库再报 40003，消息留给下一轮'
    );

    srv.db!
      .prepare(
        "INSERT INTO usage_records (id, cost_rmb, source, local_date, recorded_at) VALUES ('u-rf1', 10, 'gateway', ?, 'x')"
      )
      .run(localDateOf(new Date()));
    assert.equal(
      (await srv.api('/api/v1/budget', { method: 'PUT', json: { dailyBudgetRmb: 10 } })).status,
      200
    );
    const pausedRoute = await srv.api(`/api/v1/runs/${runId}/steer`, {
      method: 'POST',
      json: { instruction: '预算暂停' },
    });
    const pausedConversation = await srv.api(`/api/v1/conversations/${goalId}/messages`, {
      method: 'POST',
      json: { content: '预算暂停' },
    });
    assert.equal(pausedRoute.status, 409);
    assert.equal(pausedRoute.body.code, ApiStatusCode.BUDGET_PAUSED);
    assert.equal(pausedConversation.body.code, pausedRoute.body.code);
    assert.equal(countGoalMessages(srv, goalId), before + 3, '预算暂停在落库前拦截');
  } finally {
    await srv.close();
    await removeTempDirWithRetry(rig.projectDir, 'rf1-steer-route main');
  }
});

test('RF-1 新 steer 路由：适配器不支持 steer 时返回 42230', async () => {
  const rig = await startRig({
    stepDelayMs: 1000,
    capabilities: { steer: false, processTreeKill: true },
  });
  const { srv, commit, projectId } = rig;
  try {
    const { goalId, taskId } = await createGoalTask(srv, projectId, 'RF-1 steer 能力门禁');
    const runId = await startRunningRun(srv, taskId, commit);
    const before = countGoalMessages(srv, goalId);
    const res = await srv.api(`/api/v1/runs/${runId}/steer`, {
      method: 'POST',
      json: { instruction: '能力不支持' },
    });
    assert.equal(res.status, 422);
    assert.equal(res.body.code, ApiStatusCode.CAPABILITY_GATE_FAILED);
    assert.equal(
      countGoalMessages(srv, goalId),
      before + 1,
      '与会话路径一致：能力不支持时消息仍落库，供下一轮执行'
    );
    assert.equal(steerDiagnostics(srv, runId), 0);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(rig.projectDir, 'rf1-steer-route capability');
  }
});

test('RF-1 新 steer 路由：无关联目标时只 steer、不落库', async () => {
  const rig = await startRig({
    stepDelayMs: 1000,
    capabilities: { steer: true, processTreeKill: true },
  });
  const { srv, commit } = rig;
  try {
    const task = await srv.api('/api/v1/tasks', {
      method: 'POST',
      json: { title: 'RF-1 无目标任务' },
    });
    assert.equal(task.status, 200, JSON.stringify(task.body));
    // goal-less 任务经公开 POST /runs 会被 precheck 以 no_goal 拒绝；这里用服务层 start
    // 从「待开始」经真实编排进入「运行中」，仅用于覆盖“无关联目标”分支。
    const run = srv.runs.start({ taskId: task.body.data.id, commit }, ACTOR);
    await waitForStatus(srv, run.id, '运行中');
    const before = srv.db!
      .prepare('SELECT COUNT(*) AS n FROM goal_messages')
      .get<{ n: number }>()!.n;
    const res = await srv.api(`/api/v1/runs/${run.id}/steer`, {
      method: 'POST',
      json: { instruction: '无目标 steer' },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.data, { runId: run.id, delivery: 'steer' });
    assert.equal(
      srv.db!.prepare('SELECT COUNT(*) AS n FROM goal_messages').get<{ n: number }>()!.n,
      before,
      '无关联目标时不得落库'
    );
    assert.equal(steerDiagnostics(srv, run.id), 1);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(rig.projectDir, 'rf1-steer-route no-goal');
  }
});

test('RF-1 demo legacy 清理：死路由仍由真实路由响应，POST /agents 不再回显', async () => {
  const srv = await startTestServer({});
  try {
    const task = await srv.api('/api/v1/tasks', {
      method: 'POST',
      json: { title: 'demo 真实任务路由' },
    });
    assert.equal(task.status, 200, JSON.stringify(task.body));
    assert.ok(task.body.data.id, 'POST /tasks 仍由 domainRoutes 真实创建任务');

    const verify = await srv.api('/api/v1/evidence/ev-rf1/verify', {
      method: 'PATCH',
      json: { status: '已核验', note: '缺少二次确认' },
    });
    assert.equal(verify.status, 422);
    assert.equal(verify.body.code, ApiStatusCode.VALIDATION_FAILED, 'PATCH verify 由 m3Routes 处理');

    const decision = await srv.api('/api/v1/approvals/app-rf1/decision', {
      method: 'POST',
      json: { decision: '已批准' },
    });
    assert.equal(decision.status, 422);
    assert.equal(decision.body.code, ApiStatusCode.VALIDATION_FAILED, '审批决策由 domainRoutes 处理');

    const agents = await srv.api('/api/v1/agents', {
      method: 'POST',
      json: { name: 'fullstack-dev', runtime: 'Codex', model: 'gpt-5.3-codex' },
    });
    assert.equal(agents.status, 404);
    assert.equal(agents.body.code, ApiStatusCode.NOT_FOUND, 'demo 下 POST /agents 不再回显 agent');
    assert.equal(typeof agents.body, 'object', 'demo 下未命中 /api/v1 统一返回 404 包络');
  } finally {
    await srv.close();
  }
});
