import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import { startTestServer, makeTempDir, removeTempDirWithRetry, type TestServer } from './helpers';

const REAL = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };
const COMPLEX_PROMPT = '重构 SSE 流式协议并补齐断网重连回归测试';
const SHA = 'a1b2c3d';

async function withReal(fn: (srv: TestServer, projectId: string) => Promise<void>) {
  const dir = makeTempDir('nexus-proj-');
  const srv = await startTestServer(REAL);
  try {
    const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    await fn(srv, opened.body.data.id);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(dir, 'domainApi.test');
  }
}

const goalBody = (projectId: string, prompt = COMPLEX_PROMPT, divisionMode = 'auto') => ({
  projectId,
  prompt,
  divisionMode,
  providerId: 'codex',
  model: 'gpt-5.3-codex',
});

function events(srv: TestServer, table: string, id: string) {
  return srv.db!.prepare(`SELECT sequence, event_type, actor_type FROM ${table} WHERE aggregate_id = ? ORDER BY sequence`).all(id) as any[];
}

// ---------------------------------------------------------------- goals
test('goals：自动模式 + 复杂目标 → 单任务 + 拆分建议；列表分页', async () => {
  await withReal(async (srv, projectId) => {
    const r = await srv.api('/api/v1/goals', { method: 'POST', json: goalBody(projectId) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { goal, splitSuggestion } = r.body.data;
    assert.match(goal.id, /^conv-/);
    assert.equal(goal.goalKind, 'single');
    assert.equal(goal.goalTaskIds.length, 1);
    assert.equal(goal.version, 1);
    assert.equal(splitSuggestion.status, 'pending');
    assert.equal(splitSuggestion.taskCount, 3);
    assert.equal(splitSuggestion.usageMultiplier, null, '无真实历史估算时必须返回 null');
    assert.equal(splitSuggestion.proposedPlan.totalEstimatedCostRmb, 0, '价格表未配置时金额为 0，不编造');
    assert.deepEqual(events(srv, 'goal_state_events', goal.id).map((e) => e.event_type), ['goal.created']);

    const list = await srv.api('/api/v1/goals?pageSize=1');
    assert.equal(list.body.data.total, 1);
    assert.equal(list.body.data.items[0].messages.length, 0, '列表省略消息');
    const detail = await srv.api(`/api/v1/goals/${goal.id}`);
    assert.equal(detail.body.data.messages.length, 2);
    const splitMessage = detail.body.data.messages.find((m: any) => m.splitSuggestion);
    assert.equal(splitMessage.splitSuggestion.usageMultiplier, null, 'GET 目标消息 JSON 不得把 null 吞成 0');
  });
});

test('goals：参数校验失败返回 40002；项目不存在返回 40400', async () => {
  await withReal(async (srv, projectId) => {
    const bad = await srv.api('/api/v1/goals', { method: 'POST', json: { ...goalBody(projectId), divisionMode: 'team', prompt: '' } });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.code, 40002);
    assert.deepEqual(bad.body.errors.map((e: any) => e.field).sort(), ['divisionMode', 'prompt']);
    const missing = await srv.api('/api/v1/goals', { method: 'POST', json: goalBody('proj-nope') });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 40400);
    const page = await srv.api('/api/v1/goals?pageSize=500');
    assert.equal(page.body.code, 40002);
  });
});

test('goals：Idempotency-Key 重放返回同一目标；不同请求体返回 40901', async () => {
  await withReal(async (srv, projectId) => {
    const headers = { 'idempotency-key': 'idem-goal-0001' };
    const a = await srv.api('/api/v1/goals', { method: 'POST', headers, json: goalBody(projectId) });
    const b = await srv.api('/api/v1/goals', { method: 'POST', headers, json: goalBody(projectId) });
    assert.equal(b.body.message, 'OK (replayed)');
    assert.equal(b.body.data.goal.id, a.body.data.goal.id);
    assert.equal(b.body.data.splitSuggestion.id, a.body.data.splitSuggestion.id);
    assert.equal((await srv.api('/api/v1/goals')).body.data.total, 1);
    const c = await srv.api('/api/v1/goals', { method: 'POST', headers, json: goalBody(projectId, '别的目标') });
    assert.equal(c.status, 409);
    assert.equal(c.body.code, 40901);
  });
});

test('幂等：tasks / approvals 同键不同请求体返回 40901', async () => {
  await withReal(async (srv) => {
    const taskHeaders = { 'idempotency-key': 'idem-task-0001' };
    const taskBody = { title: '幂等任务 A' };
    const task1 = await srv.api('/api/v1/tasks', { method: 'POST', headers: taskHeaders, json: taskBody });
    assert.equal(task1.status, 200, JSON.stringify(task1.body));
    const task2 = await srv.api('/api/v1/tasks', { method: 'POST', headers: taskHeaders, json: { title: '幂等任务 B' } });
    assert.equal(task2.status, 409);
    assert.equal(task2.body.code, 40901);

    const approvalHeaders = { 'idempotency-key': 'idem-approval-0001' };
    const approvalBody = { title: '幂等审批 A', type: '敏感发布', actionSummary: '合并到 main', commitHash: SHA };
    const approval1 = await srv.api('/api/v1/approvals', { method: 'POST', headers: approvalHeaders, json: approvalBody });
    assert.equal(approval1.status, 200, JSON.stringify(approval1.body));
    const approval2 = await srv.api('/api/v1/approvals', {
      method: 'POST',
      headers: approvalHeaders,
      json: { ...approvalBody, title: '幂等审批 B' },
    });
    assert.equal(approval2.status, 409);
    assert.equal(approval2.body.code, 40901);
  });
});

test('goals/split：接受拆分创建任务且幂等；已接受后改为继续独立返回 40003', async () => {
  await withReal(async (srv, projectId) => {
    const { goal, splitSuggestion } = (await srv.api('/api/v1/goals', { method: 'POST', json: goalBody(projectId) })).body.data;
    const storedBefore = srv.db!
      .prepare('SELECT usage_multiplier FROM split_suggestions WHERE id = ?')
      .get<{ usage_multiplier: number | null }>(splitSuggestion.id);
    assert.equal(storedBefore?.usage_multiplier, null, '落库必须保留 NULL');
    const accept = { decision: 'accept', suggestionId: splitSuggestion.id, planId: splitSuggestion.proposedPlan.id };
    const r1 = await srv.api(`/api/v1/goals/${goal.id}/split`, { method: 'POST', json: accept });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.equal(r1.body.data.goalKind, 'collab');
    assert.equal(r1.body.data.createdTaskIds.length, 3);
    assert.equal(r1.body.data.dispatched, false, '未接真实执行者，不能声称已派发');

    const r2 = await srv.api(`/api/v1/goals/${goal.id}/split`, { method: 'POST', json: accept });
    assert.equal(r2.body.message, 'OK (replayed)');
    assert.deepEqual(r2.body.data.createdTaskIds, r1.body.data.createdTaskIds);
    const tasks = await srv.api(`/api/v1/tasks?goalId=${goal.id}`);
    assert.equal(tasks.body.data.total, 4, '1 个初始任务 + 3 个拆分任务，不重复创建');

    const r3 = await srv.api(`/api/v1/goals/${goal.id}/split`, { method: 'POST', json: { ...accept, decision: 'continue' } });
    assert.equal(r3.status, 409);
    assert.equal(r3.body.code, 40003);
    const missing = await srv.api(`/api/v1/goals/${goal.id}/split`, { method: 'POST', json: { ...accept, suggestionId: 'split-nope' } });
    assert.equal(missing.body.code, 40400);
  });
});

test('goals/split：继续独立 → splitSuggestionDismissed，版本递增', async () => {
  await withReal(async (srv, projectId) => {
    const { goal, splitSuggestion } = (await srv.api('/api/v1/goals', { method: 'POST', json: goalBody(projectId) })).body.data;
    const r = await srv.api(`/api/v1/goals/${goal.id}/split`, { method: 'POST', json: { decision: 'continue', suggestionId: splitSuggestion.id } });
    assert.equal(r.body.data.splitSuggestionDismissed, true);
    const detail = (await srv.api(`/api/v1/goals/${goal.id}`)).body.data;
    assert.equal(detail.splitSuggestionDismissed, true);
    assert.equal(detail.version, 2);
  });
});

test('M1-5 R4：接受拆分后派发卡持久化，刷新后仍未派发', async () => {
  await withReal(async (srv, projectId) => {
    const { goal, splitSuggestion } = (await srv.api('/api/v1/goals', { method: 'POST', json: goalBody(projectId) })).body.data;
    const accept = { decision: 'accept', suggestionId: splitSuggestion.id, planId: splitSuggestion.proposedPlan.id };
    const accepted = await srv.api(`/api/v1/goals/${goal.id}/split`, { method: 'POST', json: accept });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));

    const detail = (await srv.api(`/api/v1/goals/${goal.id}`)).body.data;
    const dispatchMessage = detail.messages.find((message: any) => message.routerDispatch);
    assert.ok(dispatchMessage, '接受拆分后必须把派发卡写入 goal_messages');
    assert.equal(dispatchMessage.routerDispatch.dispatched, false);
    assert.equal(dispatchMessage.routerDispatch.intentSummary, COMPLEX_PROMPT);
    assert.equal(dispatchMessage.routerDispatch.steps.length, splitSuggestion.proposedPlan.steps.length);
    assert.ok(dispatchMessage.routerDispatch.steps.every((step: any) => step.status === 'pending'));

    const cardRow = srv.db!
      .prepare(
        `SELECT kind, ref_type, ref_id, payload_json
           FROM goal_messages
          WHERE goal_id = ? AND kind = 'dispatch_card'`
      )
      .get<{ kind: string; ref_type: string | null; ref_id: string | null; payload_json: string }>(goal.id);
    assert.ok(cardRow, '派发卡必须以 dispatch_card 落库');
    assert.equal(cardRow.ref_type, 'split_suggestion');
    assert.equal(cardRow.ref_id, splitSuggestion.id);
    const cardPayload = JSON.parse(cardRow.payload_json);
    assert.equal(cardPayload.suggestionId, splitSuggestion.id);
    assert.equal(cardPayload.planId, splitSuggestion.proposedPlan.id);
    assert.equal(cardPayload.dispatched, false);

    const bootstrap = (await srv.api('/api/v1/bootstrap')).body.data;
    const refreshedGoal = bootstrap.conversations.find((conversation: any) => conversation.id === goal.id);
    const refreshedCard = refreshedGoal.messages.find((message: any) => message.routerDispatch);
    assert.ok(refreshedCard, 'bootstrap 刷新后仍应返回同一张派发卡');
    assert.deepEqual(refreshedCard.routerDispatch, dispatchMessage.routerDispatch);
  });
});

// ---------------------------------------------------------------- tasks
test('tasks：创建（默认待开始、未采集字段为 null）+ 合法状态流转 + 事件追加', async () => {
  await withReal(async (srv) => {
    const c = await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '补充断网重连回归测试', branch: 'work/integration' } });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    const t = c.body.data;
    assert.equal(t.status, '待开始');
    assert.equal(t.version, 1);
    for (const k of ['latestCommitHash', 'duration', 'fileCount', 'additions']) assert.equal(t[k], null, k);

    const s1 = await srv.api(`/api/v1/tasks/${t.id}/status`, { method: 'PATCH', headers: { 'if-match': '1' }, json: { status: '进行中' } });
    assert.equal(s1.status, 200, JSON.stringify(s1.body));
    assert.equal(s1.body.data.version, 2);
    assert.ok(s1.body.data.startedAt);
    const s2 = await srv.api(`/api/v1/tasks/${t.id}/status`, { method: 'PATCH', json: { status: '待审批', expectedVersion: 2, note: '提交审批' } });
    assert.equal(s2.body.data.status, '待审批');
    assert.deepEqual(events(srv, 'task_state_events', t.id).map((e) => [e.sequence, e.event_type]), [
      [1, 'task.created'],
      [2, 'task.status_changed'],
      [3, 'task.status_changed'],
    ]);
    // 同一目标状态重复 PATCH 视为幂等
    const again = await srv.api(`/api/v1/tasks/${t.id}/status`, { method: 'PATCH', json: { status: '待审批', expectedVersion: 3 } });
    assert.equal(again.body.message, 'OK (replayed)');
    assert.equal(events(srv, 'task_state_events', t.id).length, 3);
  });
});

test('tasks：非法转换 40003、版本冲突 40900、缺版本 40002、不存在 40400、分支非法 40002', async () => {
  await withReal(async (srv) => {
    const t = (await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '一个任务' } })).body.data;
    const illegal = await srv.api(`/api/v1/tasks/${t.id}/status`, { method: 'PATCH', json: { status: '待审批', expectedVersion: 1 } });
    assert.equal(illegal.status, 409);
    assert.equal(illegal.body.code, 40003);
    const stale = await srv.api(`/api/v1/tasks/${t.id}/status`, { method: 'PATCH', json: { status: '进行中', expectedVersion: 7 } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 40900);
    assert.equal(stale.body.latestVersion, 1);
    const noVersion = await srv.api(`/api/v1/tasks/${t.id}/status`, { method: 'PATCH', json: { status: '进行中' } });
    assert.equal(noVersion.body.code, 40002);
    const missing = await srv.api('/api/v1/tasks/task-nope/status', { method: 'PATCH', json: { status: '进行中', expectedVersion: 1 } });
    assert.equal(missing.body.code, 40400);
    const badBranch = await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '分支非法', branch: 'a b;rm' } });
    assert.equal(badBranch.body.code, 40002);
    const badDep = await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '依赖不存在', dependencies: ['task-nope'] } });
    assert.equal(badDep.body.code, 40400);
  });
});

// ---------------------------------------------------------------- approvals
async function createApproval(srv: TestServer, extra: Record<string, unknown> = {}) {
  const r = await srv.api('/api/v1/approvals', {
    method: 'POST',
    json: { title: '生产发布审批', type: '敏感发布', actionSummary: '合并 work/integration 到 main', commitHash: SHA, ...extra },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.data;
}

test('approvals：批准为终态，再次决策 40003；commitHash 不一致 40902', async () => {
  await withReal(async (srv) => {
    const a = await createApproval(srv);
    assert.equal(a.status, '待审批');
    assert.equal(a.revision, 1);
    const stale = await srv.api(`/api/v1/approvals/${a.id}/decision`, { method: 'POST', json: { decision: '已批准', expectedVersion: 1, commitHash: 'fffffff' } });
    assert.equal(stale.body.code, 40902);
    const ok = await srv.api(`/api/v1/approvals/${a.id}/decision`, { method: 'POST', json: { decision: '已批准', expectedVersion: 1, commitHash: SHA } });
    assert.equal(ok.body.data.status, '已批准');
    assert.equal(ok.body.data.decidedBy, 'local-user');
    const again = await srv.api(`/api/v1/approvals/${a.id}/decision`, { method: 'POST', json: { decision: '已拒绝', expectedVersion: 2 } });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 40003);
  });
});

test('approvals：驳回 → 已驳回 → 发起人重新提交（复用原单、revision+1、保留历史）', async () => {
  await withReal(async (srv) => {
    const a = await createApproval(srv);
    const noComment = await srv.api(`/api/v1/approvals/${a.id}/decision`, { method: 'POST', json: { decision: '驳回', expectedVersion: 1 } });
    assert.equal(noComment.body.code, 40002, '驳回必须填写意见');
    const rej = await srv.api(`/api/v1/approvals/${a.id}/decision`, { method: 'POST', json: { decision: '驳回', comment: '缺少回滚方案', expectedVersion: 1 } });
    assert.equal(rej.body.data.status, '已驳回');
    assert.equal(rej.body.data.decisionComment, '缺少回滚方案');

    const listed = await srv.api('/api/v1/approvals?status=' + encodeURIComponent('已驳回'));
    assert.equal(listed.body.data.total, 1);

    const decideWhileRejected = await srv.api(`/api/v1/approvals/${a.id}/decision`, { method: 'POST', json: { decision: '已批准', expectedVersion: 2 } });
    assert.equal(decideWhileRejected.body.code, 40003);

    const re = await srv.api(`/api/v1/approvals/${a.id}/resubmit`, {
      method: 'POST',
      json: { expectedVersion: 2, actionSummary: '合并到 main，附回滚方案', commitHash: 'b2c3d4e' },
    });
    assert.equal(re.status, 200, JSON.stringify(re.body));
    assert.equal(re.body.data.id, a.id);
    assert.equal(re.body.data.status, '待审批');
    assert.equal(re.body.data.revision, 2);
    assert.equal(re.body.data.decisionComment, null);

    const detail = (await srv.api(`/api/v1/approvals/${a.id}`)).body.data;
    assert.deepEqual(detail.history.map((h: any) => h.revision), [1, 2]);
    assert.equal(detail.history[0].snapshot.commitHash, SHA);
    assert.deepEqual(events(srv, 'approval_state_events', a.id).map((e) => e.event_type), [
      'approval.created',
      'approval.decided',
      'approval.resubmitted',
    ]);
    const resubmitPending = await srv.api(`/api/v1/approvals/${a.id}/resubmit`, { method: 'POST', json: { expectedVersion: 3 } });
    assert.equal(resubmitPending.body.code, 40003);
  });
});

test('approvals：目标过滤只含该目标及其子任务；任务执行者不能审批自己的任务', async () => {
  await withReal(async (srv, projectId) => {
    const { goal } = (await srv.api('/api/v1/goals', { method: 'POST', json: goalBody(projectId, '修复登录按钮样式', 'single') })).body.data;
    const taskId = goal.goalTaskIds[0];
    await createApproval(srv, { taskId });
    await createApproval(srv); // 全局审批，不属于该目标
    const filtered = await srv.api(`/api/v1/approvals?goalId=${goal.id}`);
    assert.equal(filtered.body.data.total, 1);
    assert.equal(filtered.body.data.items[0].goalId, goal.id, 'goalId 存 conv-* 即为正确值');

    const own = (await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '本机用户自己执行的任务', ownerId: 'local-user' } })).body.data;
    const selfApproval = await createApproval(srv, { taskId: own.id });
    const denied = await srv.api(`/api/v1/approvals/${selfApproval.id}/decision`, { method: 'POST', json: { decision: '已批准', expectedVersion: 1 } });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 40300);
  });
});

test('数据持久化：real 模式重启后仍能读到目标、任务、审批', async () => {
  const dir = makeTempDir('nexus-proj-');
  const dataDir = makeTempDir('nexus-persist-');
  const env = { ...REAL, NEXUS_DATA_DIR: dataDir };
  let goalId = '';
  const srv1 = await startTestServer(env);
  try {
    const projectId = (await srv1.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } })).body.data.id;
    goalId = (await srv1.api('/api/v1/goals', { method: 'POST', json: goalBody(projectId) })).body.data.goal.id;
    await createApproval(srv1, { goalId });
  } finally {
    await srv1.close({ keepData: true });
  }
  const srv2 = await startTestServer(env);
  try {
    const boot = (await srv2.api('/api/v1/bootstrap')).body.data;
    assert.deepEqual(boot.conversations.map((c: any) => c.id), [goalId]);
    assert.equal(boot.tasks.length, 1);
    assert.equal(boot.approvals.length, 1);
  } finally {
    await srv2.close();
    await removeTempDirWithRetry(dir, 'domainApi.test');
  }
});

// ---------------------------------------------------------------- demo 与 real 关键流程
for (const mode of ['demo', 'real'] as const) {
  test(`[${mode}] 关键流程：建目标 → 拆分确认 → 任务推进到待审批 → 审批驳回 → 重新提交 → 批准`, async () => {
    const dir = makeTempDir('nexus-proj-');
    const srv = await startTestServer(mode === 'real' ? REAL : {});
    try {
      const projectId =
        mode === 'real'
          ? (await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } })).body.data.id
          : 'proj-cs';
      if (mode === 'demo') {
        const seeded = await srv.api('/api/v1/approvals?goalId=conv-1');
        assert.ok(seeded.body.data.total >= 1, 'demo 模式带种子审批');
      }
      const { goal, splitSuggestion } = (await srv.api('/api/v1/goals', { method: 'POST', json: goalBody(projectId) })).body.data;
      const split = await srv.api(`/api/v1/goals/${goal.id}/split`, { method: 'POST', json: { decision: 'accept', suggestionId: splitSuggestion.id } });
      const taskId = split.body.data.createdTaskIds[0];
      await srv.api(`/api/v1/tasks/${taskId}/status`, { method: 'PATCH', json: { status: '进行中', expectedVersion: 1 } });
      const pending = await srv.api(`/api/v1/tasks/${taskId}/status`, { method: 'PATCH', json: { status: '待审批', expectedVersion: 2 } });
      assert.equal(pending.body.data.status, '待审批');

      const a = await createApproval(srv, { taskId });
      assert.equal(a.goalId, goal.id);
      await srv.api(`/api/v1/approvals/${a.id}/decision`, { method: 'POST', json: { decision: '驳回', comment: '补测试', expectedVersion: 1 } });
      await srv.api(`/api/v1/approvals/${a.id}/resubmit`, { method: 'POST', json: { expectedVersion: 2 } });
      const done = await srv.api(`/api/v1/approvals/${a.id}/decision`, { method: 'POST', json: { decision: '已批准', expectedVersion: 3 } });
      assert.equal(done.body.data.status, '已批准');
      assert.equal(done.body.data.revision, 2);
      // 存证核验在 M3 接入
    } finally {
      await srv.close();
      await removeTempDirWithRetry(dir, 'domainApi.test');
    }
  });
}
