import test from 'node:test';
import assert from 'node:assert/strict';
import type { SqlDatabase } from '../db/driver';
import { startTestServer, type TestServer } from './helpers';

const REAL_FAKE = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' };

async function withServer(fn: (srv: TestServer) => Promise<void>): Promise<void> {
  const srv = await startTestServer(REAL_FAKE);
  try {
    await fn(srv);
  } finally {
    await srv.close();
  }
}

function insertRun(
  db: SqlDatabase,
  input: {
    id: string;
    taskId: string;
    goalId: string;
    executorId: string;
    adapterId: string;
    status: string;
    outcome: string | null;
    queuedAt: string;
    startedAt: string | null;
    endedAt: string | null;
    worktreeId?: string | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
    costRmb?: number | null;
    usageSource?: string | null;
    durationMs?: number | null;
    failureReason?: string | null;
  }
): void {
  const totalTokens =
    input.inputTokens === null || input.outputTokens === null ||
    input.inputTokens === undefined || input.outputTokens === undefined
      ? null
      : input.inputTokens + input.outputTokens;
  db.prepare(
    `INSERT INTO runs (
       id, task_id, goal_id, executor_id, adapter_id, status, outcome, failure_reason,
       commit_ref, priority, exit_code, model, total_tokens, duration_ms, queued_at,
       started_at, ended_at, version, created_at, updated_at, will_execute_command,
       worktree_id, input_tokens, output_tokens, cost_rmb, usage_source, cwd
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'abc1234', 0, ?, 'gpt-5', ?, ?, ?, ?, ?, 1, ?, ?, 1, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.id,
    input.taskId,
    input.goalId,
    input.executorId,
    input.adapterId,
    input.status,
    input.outcome,
    input.failureReason ?? null,
    input.status === '已完成' ? 0 : null,
    totalTokens,
    input.durationMs ?? null,
    input.queuedAt,
    input.startedAt,
    input.endedAt,
    input.queuedAt,
    input.startedAt ?? input.queuedAt,
    input.worktreeId ?? null,
    input.inputTokens ?? null,
    input.outputTokens ?? null,
    input.costRmb ?? null,
    input.usageSource ?? null,
    input.worktreeId ? 'C:\\temp\\be508-worktree' : 'C:\\temp\\be508-project'
  );
}

function seed(db: SqlDatabase): void {
  db.transaction(() => {
    db.prepare(
      `INSERT INTO projects (
         id, name, directory_path, is_git, branch, commit_ref,
         candidate_branch, candidate_commit, created_at, updated_at
       ) VALUES ('proj-508', 'BE-508 项目', 'C:\\temp\\be508-project', 0, 'main', 'abc1234',
         'main', 'abc1234', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z')`
    ).run();
    const insertGoal = db.prepare(
      `INSERT INTO goals (
         id, project_id, title, prompt, division_mode, provider_id, model, mode,
         primary_agent_id, thread_status, goal_kind, approval_mode, created_at, updated_at
       ) VALUES (?, 'proj-508', ?, 'Do work', 'single', 'codex-cli', 'gpt-5', 'single',
         'codex-cli', 'idle', 'single', 'on_request', ?, ?)`
    );
    insertGoal.run('goal-508-a', '目标 A', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
    insertGoal.run('goal-508-b', '目标 B', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
    const insertTask = db.prepare(
      `INSERT INTO tasks (
         id, goal_id, project_id, number, title, description, status, branch, created_at, updated_at
       ) VALUES (?, ?, 'proj-508', ?, ?, 'desc', '进行中', ?, ?, ?)`
    );
    insertTask.run('task-508-a', 'goal-508-a', '1.', 'Alpha 任务', 'nexus/alpha', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
    insertTask.run('task-508-b', 'goal-508-a', '2.', 'Beta 任务', 'nexus/beta', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
    insertTask.run('task-508-c', 'goal-508-b', '3.', 'Gamma 任务', 'nexus/gamma', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
    insertTask.run('task-508-d', 'goal-508-b', '4.', 'Delta 任务', 'nexus/delta', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
    const insertExecutor = db.prepare(
      `INSERT INTO executors (id, name, provider_id, model, role_tag, permission, created_at, updated_at)
       VALUES (?, ?, ?, 'gpt-5', '', '只读', ?, ?)`
    );
    insertExecutor.run('exec-508-codex', 'Codex 执行者', 'codex-cli', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
    insertExecutor.run('exec-508-claude', 'Claude 执行者', 'claude-code', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
    db.prepare(
      `INSERT INTO worktrees (
         id, task_id, goal_id, project_id, path, branch, base_ref, base_commit,
         status, created_at, updated_at
       ) VALUES ('wt-508-a', 'task-508-a', 'goal-508-a', 'proj-508', 'C:\\temp\\be508-worktree',
         'nexus/alpha', 'main', 'abc1234', 'ready', ?, ?)`
    ).run('2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');

    insertRun(db, {
      id: 'run-508-1',
      taskId: 'task-508-a',
      goalId: 'goal-508-a',
      executorId: 'exec-508-codex',
      adapterId: 'codex-cli',
      status: '运行中',
      outcome: null,
      queuedAt: '2026-12-10T00:00:00.000Z',
      startedAt: '2026-12-10T00:00:01.000Z',
      endedAt: null,
      worktreeId: 'wt-508-a',
      inputTokens: 10,
      outputTokens: 5,
      costRmb: 0.01,
      usageSource: 'agent_event',
    });
    insertRun(db, {
      id: 'run-508-2',
      taskId: 'task-508-b',
      goalId: 'goal-508-a',
      executorId: 'exec-508-claude',
      adapterId: 'claude-code',
      status: '等待中',
      outcome: null,
      queuedAt: '2026-12-10T00:01:00.000Z',
      startedAt: null,
      endedAt: null,
    });
    insertRun(db, {
      id: 'run-508-3',
      taskId: 'task-508-a',
      goalId: 'goal-508-a',
      executorId: 'exec-508-claude',
      adapterId: 'claude-code',
      status: '已完成',
      outcome: 'succeeded',
      queuedAt: '2026-12-10T00:02:00.000Z',
      startedAt: '2026-12-10T00:02:01.000Z',
      endedAt: '2026-12-10T00:03:01.000Z',
      inputTokens: 100,
      outputTokens: 50,
      costRmb: 0.12,
      usageSource: 'gateway',
      durationMs: 60_000,
    });
    insertRun(db, {
      id: 'run-508-4',
      taskId: 'task-508-c',
      goalId: 'goal-508-b',
      executorId: 'exec-508-codex',
      adapterId: 'codex-cli',
      status: '已终止',
      outcome: 'interrupted',
      queuedAt: '2026-12-10T00:03:00.000Z',
      startedAt: '2026-12-10T00:03:01.000Z',
      endedAt: '2026-12-10T00:03:31.000Z',
      durationMs: 30_000,
      failureReason: '应用关闭时中断',
    });
    insertRun(db, {
      id: 'run-508-5',
      taskId: 'task-508-d',
      goalId: 'goal-508-b',
      executorId: 'exec-508-claude',
      adapterId: 'claude-code',
      status: '待人工干预',
      outcome: null,
      queuedAt: '2026-12-10T00:04:00.000Z',
      startedAt: '2026-12-10T00:04:01.000Z',
      endedAt: null,
    });
    insertRun(db, {
      id: 'run-508-6',
      taskId: 'task-508-b',
      goalId: 'goal-508-a',
      executorId: 'exec-508-codex',
      adapterId: 'codex-cli',
      status: '已完成',
      outcome: 'succeeded',
      queuedAt: '2026-12-10T00:05:00.000Z',
      startedAt: '2026-12-10T00:05:01.000Z',
      endedAt: '2026-12-10T00:06:01.000Z',
      inputTokens: 20,
      outputTokens: 10,
      costRmb: 0.02,
      usageSource: 'gateway',
      durationMs: 60_000,
    });

    const insertStep = db.prepare(
      `INSERT INTO run_steps (
         run_id, seq, kind, title, status, detail_json, started_at, ended_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    insertStep.run(
      'run-508-1',
      1,
      'message',
      '读取规格',
      'completed',
      JSON.stringify({ itemId: 's1', sourceSequence: 1, detail: { summary: '读取规格' } }),
      '2026-12-10T00:00:01.000Z',
      '2026-12-10T00:00:01.500Z'
    );
    insertStep.run(
      'run-508-1',
      2,
      'command',
      '执行测试命令',
      'completed',
      JSON.stringify({ itemId: 's2', sourceSequence: 2, detail: { command: 'npm test -- --runInBand' } }),
      '2026-12-10T00:00:02.000Z',
      '2026-12-10T00:00:03.500Z'
    );
    insertStep.run(
      'run-508-1',
      3,
      'tool',
      '更新文件',
      'completed',
      JSON.stringify({ itemId: 's3', sourceSequence: 3, detail: { path: 'a.ts' } }),
      '2026-12-10T00:00:03.000Z',
      '2026-12-10T00:00:04.000Z'
    );
    insertStep.run(
      'run-508-1',
      4,
      'command',
      '构建产物',
      'running',
      JSON.stringify({ itemId: 's4', sourceSequence: 4, detail: { cmd: 'npm run build' } }),
      '2026-12-10T00:00:04.000Z',
      null
    );
    insertStep.run(
      'run-508-1',
      5,
      'message',
      '报告错误',
      'failed',
      JSON.stringify({ itemId: 's5', sourceSequence: 5 }),
      '2026-12-10T00:00:05.000Z',
      '2026-12-10T00:00:06.000Z'
    );
    insertStep.run(
      'run-508-2',
      1,
      'message',
      '另一运行',
      'completed',
      JSON.stringify({ itemId: 'other', sourceSequence: 1 }),
      '2026-12-10T00:01:00.000Z',
      '2026-12-10T00:01:01.000Z'
    );

    const insertEvent = db.prepare(
      `INSERT INTO run_events (run_id, sequence, event_type, payload_json, received_at)
       VALUES (?, ?, ?, ?, ?)`
    );
    insertEvent.run(
      'run-508-1',
      1,
      'turn.status',
      JSON.stringify({ status: 'started' }),
      '2026-12-10T00:00:01.000Z'
    );
    insertEvent.run(
      'run-508-1',
      2,
      'item.started',
      JSON.stringify({ itemId: 's2', kind: 'command', title: '执行测试命令' }),
      '2026-12-10T00:00:02.000Z'
    );
  });
}

test('BE-508 运行列表：分页、过滤、联表字段与统一信封', async () => {
  await withServer(async (srv) => {
    seed(srv.db!);

    const firstPage = await srv.api('/api/v1/runs?page=1&pageSize=2&sort=queuedAt&order=asc');
    assert.equal(firstPage.status, 200, JSON.stringify(firstPage.body));
    assert.equal(firstPage.body.code, 0);
    assert.equal(firstPage.body.message, 'OK');
    assert.equal(typeof firstPage.body.traceId, 'string');
    assert.equal(firstPage.body.data.total, 6);
    assert.equal(firstPage.body.data.page, 1);
    assert.equal(firstPage.body.data.pageSize, 2);
    assert.equal(firstPage.body.data.hasMore, true);
    assert.deepEqual(firstPage.body.data.items.map((item: any) => item.id), ['run-508-1', 'run-508-2']);
    const running = firstPage.body.data.items[0];
    assert.equal(running.taskTitle, 'Alpha 任务');
    assert.equal(running.executorName, 'Codex 执行者');
    assert.equal(running.branch, 'nexus/alpha');
    assert.equal(running.inputTokens, 10);
    assert.equal(running.outputTokens, 5);
    assert.equal(running.totalTokens, 15);
    assert.equal(running.costRmb, 0.01);
    assert.equal(running.usageSource, 'agent_event');
    assert.equal(running.queuePosition, null);

    const secondPage = await srv.api('/api/v1/runs?page=2&pageSize=2&sort=queuedAt&order=asc');
    assert.deepEqual(secondPage.body.data.items.map((item: any) => item.id), ['run-508-3', 'run-508-4']);
    assert.equal(secondPage.body.data.hasMore, true);
    const lastPage = await srv.api('/api/v1/runs?page=3&pageSize=2&sort=queuedAt&order=asc');
    assert.deepEqual(lastPage.body.data.items.map((item: any) => item.id), ['run-508-5', 'run-508-6']);
    assert.equal(lastPage.body.data.hasMore, false);

    const commaStatus = await srv.api(
      `/api/v1/runs?status=${encodeURIComponent('已完成,已终止')}&pageSize=100`
    );
    assert.deepEqual(
      commaStatus.body.data.items.map((item: any) => item.id).sort(),
      ['run-508-3', 'run-508-4', 'run-508-6']
    );
    const repeatedStatus = await srv.api(
      `/api/v1/runs?status=${encodeURIComponent('已完成')}&status=${encodeURIComponent('已终止')}&pageSize=100`
    );
    assert.equal(repeatedStatus.body.data.total, 3);
    const history = await srv.api(`/api/v1/runs?status=${encodeURIComponent('历史')}&pageSize=100`);
    assert.equal(history.body.data.total, 3);
    const taskAndStatus = await srv.api(
      `/api/v1/runs?taskId=task-508-a&status=${encodeURIComponent('已完成')}&pageSize=100`
    );
    assert.deepEqual(taskAndStatus.body.data.items.map((item: any) => item.id), ['run-508-3']);
    const adapterAndExecutor = await srv.api(
      '/api/v1/runs?adapterId=claude-code&executorId=exec-508-claude&pageSize=100'
    );
    assert.deepEqual(
      adapterAndExecutor.body.data.items.map((item: any) => item.id).sort(),
      ['run-508-2', 'run-508-3', 'run-508-5']
    );
    const goalFiltered = await srv.api('/api/v1/runs?goalId=goal-508-b&pageSize=100');
    assert.deepEqual(goalFiltered.body.data.items.map((item: any) => item.id).sort(), ['run-508-4', 'run-508-5']);

    for (const path of [
      '/api/v1/runs?page=0',
      '/api/v1/runs?pageSize=101',
      `/api/v1/runs?status=${encodeURIComponent('未知状态')}`,
      '/api/v1/runs?sort=unknown',
    ]) {
      const bad = await srv.api(path);
      assert.equal(bad.status, 422, `${path}: ${JSON.stringify(bad.body)}`);
      assert.equal(bad.body.code, 40002);
      assert.equal(bad.body.data, null);
      assert.ok(Array.isArray(bad.body.errors));
    }
  });
});

test('BE-508 运行步骤：游标分页、搜索、过滤与参数错误', async () => {
  await withServer(async (srv) => {
    seed(srv.db!);

    const page = await srv.api('/api/v1/runs/run-508-1/steps?afterSeq=1&limit=2');
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.equal(page.body.code, 0);
    assert.equal(page.body.data.total, 5);
    assert.equal(page.body.data.nextAfterSeq, 3);
    assert.equal(page.body.data.hasMore, true);
    assert.deepEqual(page.body.data.items.map((item: any) => item.seq), [2, 3]);
    const commandStep = page.body.data.items[0];
    assert.equal(commandStep.command, 'npm test -- --runInBand');
    assert.equal(commandStep.itemId, 's2');
    assert.equal(commandStep.sourceSequence, 2);
    assert.equal(commandStep.durationMs, 1500);
    assert.deepEqual(commandStep.detail.detail, { command: 'npm test -- --runInBand' });

    const next = await srv.api('/api/v1/runs/run-508-1/steps?afterSeq=3&limit=2');
    assert.deepEqual(next.body.data.items.map((item: any) => item.seq), [4, 5]);
    assert.equal(next.body.data.nextAfterSeq, 5);
    assert.equal(next.body.data.hasMore, false);
    const exhausted = await srv.api('/api/v1/runs/run-508-1/steps?afterSeq=5');
    assert.deepEqual(exhausted.body.data.items, []);
    assert.equal(exhausted.body.data.nextAfterSeq, 5);
    assert.equal(exhausted.body.data.hasMore, false);

    const searched = await srv.api(`/api/v1/runs/run-508-1/steps?q=${encodeURIComponent('runInBand')}`);
    assert.deepEqual(searched.body.data.items.map((item: any) => item.seq), [2]);
    assert.equal(searched.body.data.total, 1);
    const titleSearched = await srv.api(`/api/v1/runs/run-508-1/steps?q=${encodeURIComponent('读取规格')}`);
    assert.deepEqual(titleSearched.body.data.items.map((item: any) => item.seq), [1]);
    const commandOnly = await srv.api('/api/v1/runs/run-508-1/steps?kind=command');
    assert.deepEqual(commandOnly.body.data.items.map((item: any) => item.seq), [2, 4]);
    const failedOnly = await srv.api('/api/v1/runs/run-508-1/steps?status=failed');
    assert.deepEqual(failedOnly.body.data.items.map((item: any) => item.seq), [5]);

    for (const path of [
      '/api/v1/runs/run-508-1/steps?afterSeq=-1',
      '/api/v1/runs/run-508-1/steps?limit=0',
      '/api/v1/runs/run-508-1/steps?limit=501',
      `/api/v1/runs/run-508-1/steps?q=${'x'.repeat(201)}`,
      '/api/v1/runs/run-508-1/steps?kind=unknown',
      '/api/v1/runs/run-508-1/steps?status=unknown',
    ]) {
      const bad = await srv.api(path);
      assert.equal(bad.status, 422, `${path}: ${JSON.stringify(bad.body)}`);
      assert.equal(bad.body.code, 40002);
      assert.equal(bad.body.data, null);
      assert.ok(Array.isArray(bad.body.errors));
    }
    const missing = await srv.api('/api/v1/runs/run-508-missing/steps');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 40400);
    assert.equal(missing.body.data, null);
  });
});

test('BE-508 单事件、日志校验与 404', async () => {
  await withServer(async (srv) => {
    seed(srv.db!);

    const event = await srv.api('/api/v1/runs/run-508-1/events/2');
    assert.equal(event.status, 200, JSON.stringify(event.body));
    assert.equal(event.body.code, 0);
    assert.deepEqual(event.body.data, {
      runId: 'run-508-1',
      sequence: 2,
      type: 'item.started',
      payload: { itemId: 's2', kind: 'command', title: '执行测试命令' },
      receivedAt: '2026-12-10T00:00:02.000Z',
    });

    for (const path of ['/api/v1/runs/run-508-1/events/0', '/api/v1/runs/run-508-1/events/foo']) {
      const bad = await srv.api(path);
      assert.equal(bad.status, 422, `${path}: ${JSON.stringify(bad.body)}`);
      assert.equal(bad.body.code, 40002);
    }
    const missingEvent = await srv.api('/api/v1/runs/run-508-1/events/99');
    assert.equal(missingEvent.status, 404);
    assert.equal(missingEvent.body.code, 40400);
    const missingEventRun = await srv.api('/api/v1/runs/run-508-missing/events/1');
    assert.equal(missingEventRun.status, 404);
    assert.equal(missingEventRun.body.code, 40400);

    const logs = await srv.api('/api/v1/runs/run-508-1/logs?afterSeq=0');
    assert.equal(logs.status, 200, JSON.stringify(logs.body));
    assert.deepEqual(logs.body.data, []);
    const badLogs = await srv.api('/api/v1/runs/run-508-1/logs?afterSeq=-1');
    assert.equal(badLogs.status, 422);
    assert.equal(badLogs.body.code, 40002);
    const missingLogsRun = await srv.api('/api/v1/runs/run-508-missing/logs');
    assert.equal(missingLogsRun.status, 404);
    assert.equal(missingLogsRun.body.code, 40400);
  });
});
