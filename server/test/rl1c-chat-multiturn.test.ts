import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { FakeAgentAdapter } from '../agents/fakeAgentAdapter';
import { createBudgetService, localDateOf } from '../services/budgetService';
import { createEvidenceService } from '../services/evidenceService';
import { createRunService } from '../services/runService';
import { createSettingsService } from '../services/settingsService';
import { SlotService } from '../services/slotService';
import { makeTempDir, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const REAL_FAKE = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' } as const;
const CHAT_CAPABILITIES = {
  processTreeKill: true,
  worktreeCompatible: true,
  approvalControl: true,
  resume: true,
};

function initGitRepo(dir: string): void {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RL-1c Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'rl1c@example.invalid'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# RL-1c fixture\n', 'utf8');
  execFileSync('git', ['-C', dir, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--quiet', '-m', 'init'], { stdio: 'ignore' });
}

async function openProject(srv: TestServer, dir: string): Promise<{ id: string; commit: string }> {
  const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return { id: opened.body.data.id as string, commit: (opened.body.data.commit as string) || '0000000' };
}

async function createGoal(
  srv: TestServer,
  projectId: string,
  prompt: string,
  approvalMode: 'on_request' | 'full_access' = 'on_request'
): Promise<{ goalId: string; taskId: string }> {
  const created = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: { projectId, prompt, divisionMode: 'single', providerId: 'fake', model: 'fake-model-v1', approvalMode },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const taskIds = created.body.data.goal.goalTaskIds as string[];
  assert.equal(taskIds.length, 1);
  return { goalId: created.body.data.goal.id as string, taskId: taskIds[0] };
}

async function send(srv: TestServer, goalId: string, content: string) {
  return srv.api(`/api/v1/conversations/${goalId}/messages`, {
    method: 'POST',
    json: { content },
  });
}

async function waitRun(srv: TestServer, runId: string): Promise<void> {
  await srv.runs.waitFor(runId);
}

function counts(srv: TestServer, goalId: string) {
  const db = srv.db!;
  const n = (sql: string, ...params: unknown[]) =>
    Number(db.prepare(sql).get<{ n: number }>(...params)?.n ?? 0);
  return {
    messages: n('SELECT COUNT(*) AS n FROM goal_messages WHERE goal_id = ?', goalId),
    runs: n(
      `SELECT COUNT(*) AS n FROM runs r LEFT JOIN tasks t ON t.id = r.task_id
        WHERE COALESCE(r.goal_id, t.goal_id) = ?`,
      goalId
    ),
    sessions: n('SELECT COUNT(*) AS n FROM chat_sessions WHERE goal_id = ?', goalId),
    turns: n(
      `SELECT COUNT(*) AS n FROM chat_turns ct JOIN chat_sessions s ON s.id = ct.chat_session_id
        WHERE s.goal_id = ?`,
      goalId
    ),
    tasks: n('SELECT COUNT(*) AS n FROM tasks WHERE goal_id = ?', goalId),
  };
}

function messages(srv: TestServer, goalId: string) {
  return srv.db!
    .prepare('SELECT seq, sender_type, message_json FROM goal_messages WHERE goal_id = ? ORDER BY seq')
    .all<{ seq: number; sender_type: string; message_json: string }>(goalId)
    .map((row) => ({ ...row, message: JSON.parse(row.message_json) as Record<string, any> }));
}

test('RL-1c 两 turn 连续成功：同一 task/worktree/分支、续接 session_ref、turn 计数=2', async () => {
  const repo = makeTempDir('rl1c-two-turn-');
  const turnCounts = new Map<string, number>();
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: {
      script: 'chat-stream',
      chatStreamChunks: 2,
      stepDelayMs: 0,
      capabilities: CHAT_CAPABILITIES,
      turnCounts,
      worktreeWrites: [
        { path: 'rl1c-turn-1.txt', content: 'first turn\n' },
        { path: 'rl1c-turn-2.txt', content: 'second turn\n' },
      ],
    } as any,
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId, taskId } = await createGoal(srv, project.id, '两 turn 连续成功');

    const first = await send(srv, goalId, '第一句话');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.data.delivery, 'chat_run');
    const run1Id = first.body.data.runId as string;
    await waitRun(srv, run1Id);

    const firstRow = srv.db!
      .prepare('SELECT session_ref, worktree_id, task_id FROM runs WHERE id = ?')
      .get<{ session_ref: string; worktree_id: string; task_id: string }>(run1Id)!;
    const session1 = srv.db!
      .prepare('SELECT session_ref, latest_run_id, status FROM chat_sessions WHERE goal_id = ?')
      .get<{ session_ref: string; latest_run_id: string; status: string }>(goalId)!;
    assert.equal(session1.status, 'idle');
    assert.equal(session1.latest_run_id, run1Id);
    assert.equal(session1.session_ref, firstRow.session_ref);

    const second = await send(srv, goalId, '第二句话');
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.data.delivery, 'chat_run');
    assert.equal(second.body.data.taskId, taskId);
    const run2Id = second.body.data.runId as string;
    assert.notEqual(run2Id, run1Id);
    await waitRun(srv, run2Id);

    const run2 = srv.db!
      .prepare(
        `SELECT r.task_id, r.worktree_id, r.session_ref, w.branch
           FROM runs r LEFT JOIN worktrees w ON w.id = r.worktree_id WHERE r.id = ?`
      )
      .get<{ task_id: string; worktree_id: string; session_ref: string; branch: string }>(run2Id)!;
    const run1 = srv.db!
      .prepare(
        `SELECT r.task_id, r.worktree_id, w.branch
           FROM runs r LEFT JOIN worktrees w ON w.id = r.worktree_id WHERE r.id = ?`
      )
      .get<{ task_id: string; worktree_id: string; branch: string }>(run1Id)!;
    assert.equal(run2.task_id, run1.task_id);
    assert.equal(run2.worktree_id, run1.worktree_id);
    assert.equal(run2.branch, run1.branch);
    assert.equal(run2.session_ref, firstRow.session_ref);
    assert.equal(counts(srv, goalId).tasks, 1);
    assert.equal(
      Number(srv.db!.prepare('SELECT COUNT(*) AS n FROM worktrees WHERE task_id = ?').get<{ n: number }>(taskId)?.n),
      1
    );

    const turns = srv.db!
      .prepare(
        `SELECT ct.run_id, ct.turn_no FROM chat_turns ct
           JOIN chat_sessions s ON s.id = ct.chat_session_id
          WHERE s.goal_id = ? ORDER BY ct.turn_no`
      )
      .all<{ run_id: string; turn_no: number }>(goalId)
      .map((row) => ({ run_id: row.run_id, turn_no: Number(row.turn_no) }));
    assert.deepEqual(turns, [
      { run_id: run1Id, turn_no: 1 },
      { run_id: run2Id, turn_no: 2 },
    ]);

    const agentMessages = messages(srv, goalId).filter((row) => row.sender_type === 'agent');
    assert.equal(agentMessages.length, 2);
    assert.equal(agentMessages[0].message.content, 'turn 1 完成');
    assert.equal(agentMessages[1].message.content, 'turn 2 完成');
    assert.equal(
      Number(
        srv.db!
          .prepare("SELECT COUNT(*) AS n FROM approvals WHERE task_id = ? AND action_kind = 'merge'")
          .get<{ n: number }>(taskId)?.n
      ),
      0
    );

    const changes = await srv.api(`/api/v1/tasks/${taskId}/changes`);
    assert.equal(changes.status, 200, JSON.stringify(changes.body));
    const paths = (changes.body.data.files as Array<{ path: string }>).map((file) => file.path);
    assert.ok(paths.includes('rl1c-turn-1.txt'), JSON.stringify(paths));
    assert.ok(paths.includes('rl1c-turn-2.txt'), JSON.stringify(paths));
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rl1c-two-turn');
  }
});

test('RL-1c 续接失败：run failed + resume_failed，session failed，追加系统消息', async () => {
  const repo = makeTempDir('rl1c-resume-fail-');
  const fakeOptions: Record<string, unknown> = {
    script: 'chat-stream',
    chatStreamChunks: 1,
    stepDelayMs: 0,
    capabilities: CHAT_CAPABILITIES,
    failResume: true,
  };
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: fakeOptions as any,
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId } = await createGoal(srv, project.id, '续接失败');
    const first = await send(srv, goalId, '第一句话');
    await waitRun(srv, first.body.data.runId);
    const before = counts(srv, goalId);

    const second = await send(srv, goalId, '第二句话');
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const run2Id = second.body.data.runId as string;
    await waitRun(srv, run2Id);

    const run2 = srv.db!
      .prepare('SELECT outcome, failure_reason FROM runs WHERE id = ?')
      .get<{ outcome: string; failure_reason: string }>(run2Id)!;
    assert.equal(run2.outcome, 'failed');
    assert.match(run2.failure_reason, /resume_failed/);
    assert.equal(
      srv.db!.prepare('SELECT status FROM chat_sessions WHERE goal_id = ?').get<{ status: string }>(goalId)?.status,
      'failed'
    );
    const tail = messages(srv, goalId).at(-1)!;
    assert.equal(tail.sender_type, 'agent');
    assert.equal(tail.message.agentId, 'system');
    assert.match(String(tail.message.content), /resume_failed/);
    assert.equal(counts(srv, goalId).runs, before.runs + 1);

    fakeOptions.failResume = false;
    const retried = await send(srv, goalId, '续接失败后重试');
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    await waitRun(srv, retried.body.data.runId);
    assert.equal(
      srv.db!.prepare('SELECT status FROM chat_sessions WHERE goal_id = ?').get<{ status: string }>(goalId)?.status,
      'idle'
    );
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rl1c-resume-fail');
  }
});

test('RL-1c session_ref 为空：后续 turn 409，不写消息不建 run', async () => {
  const repo = makeTempDir('rl1c-empty-ref-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: { script: 'chat-stream', stepDelayMs: 0, capabilities: CHAT_CAPABILITIES } as any,
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId } = await createGoal(srv, project.id, 'session_ref 为空');
    const first = await send(srv, goalId, '第一句话');
    await waitRun(srv, first.body.data.runId);
    srv.db!.prepare('UPDATE chat_sessions SET session_ref = NULL WHERE goal_id = ?').run(goalId);
    const before = counts(srv, goalId);

    const second = await send(srv, goalId, '第二句话');
    assert.equal(second.status, 409, JSON.stringify(second.body));
    assert.match(String(second.body.error?.message ?? second.body.message ?? ''), /session_ref/);
    assert.deepEqual(counts(srv, goalId), before);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rl1c-empty-ref');
  }
});

test('RL-1c 暂停后发第二 turn：40904 不落消息不建 run，恢复后重试成功', async () => {
  const repo = makeTempDir('rl1c-paused-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: { script: 'chat-stream', stepDelayMs: 0, capabilities: CHAT_CAPABILITIES } as any,
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId } = await createGoal(srv, project.id, '暂停后第二 turn');
    const first = await send(srv, goalId, '第一句话');
    await waitRun(srv, first.body.data.runId);

    srv.db!
      .prepare(
        "INSERT INTO usage_records (id, cost_rmb, source, local_date, recorded_at) VALUES ('u-rl1c', 10, 'gateway', ?, 'x')"
      )
      .run(localDateOf(new Date()));
    assert.equal(
      (await srv.api('/api/v1/budget', { method: 'PUT', json: { dailyBudgetRmb: 10 } })).status,
      200
    );
    const before = counts(srv, goalId);
    const paused = await send(srv, goalId, '暂停时第二句话');
    assert.equal(paused.status, 409, JSON.stringify(paused.body));
    assert.equal(paused.body.code, ApiStatusCode.BUDGET_PAUSED);
    assert.deepEqual(counts(srv, goalId), before);

    assert.equal(
      (await srv.api('/api/v1/budget', { method: 'PUT', json: { dailyBudgetRmb: 20 } })).status,
      200
    );
    const retried = await send(srv, goalId, '恢复后第二句话');
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    await waitRun(srv, retried.body.data.runId);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rl1c-paused');
  }
});

test('RL-1c 并发两条消息：仅 1 条接受，另一条 409', async () => {
  const repo = makeTempDir('rl1c-concurrent-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: {
      script: 'chat-stream',
      chatStreamChunks: 3,
      stepDelayMs: 40,
      capabilities: CHAT_CAPABILITIES,
    } as any,
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId } = await createGoal(srv, project.id, '并发消息');
    const first = await send(srv, goalId, '第一句话');
    await waitRun(srv, first.body.data.runId);
    const before = counts(srv, goalId);

    const [a, b] = await Promise.all([send(srv, goalId, '并发 A'), send(srv, goalId, '并发 B')]);
    const statuses = [a.status, b.status].sort((x, y) => x - y);
    assert.deepEqual(statuses, [200, 409], JSON.stringify([a.body, b.body]));
    const accepted = a.status === 200 ? a : b;
    await waitRun(srv, accepted.body.data.runId);
    const after = counts(srv, goalId);
    assert.equal(after.runs, before.runs + 1);
    assert.equal(after.messages, before.messages + 2);
    assert.equal(after.turns, before.turns + 1);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rl1c-concurrent');
  }
});

test('RL-1c run 运行中再发消息：409', async () => {
  const repo = makeTempDir('rl1c-running-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: {
      script: 'chat-stream',
      chatStreamChunks: 5,
      stepDelayMs: 50,
      capabilities: CHAT_CAPABILITIES,
    } as any,
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId } = await createGoal(srv, project.id, '运行中再发');
    const first = await send(srv, goalId, '第一句话');
    await waitRun(srv, first.body.data.runId);
    const running = await send(srv, goalId, '运行中的第二句话');
    assert.equal(running.status, 200, JSON.stringify(running.body));
    const before = counts(srv, goalId);
    const again = await send(srv, goalId, '运行中再次发送');
    assert.equal(again.status, 409, JSON.stringify(again.body));
    assert.deepEqual(counts(srv, goalId), before);
    await waitRun(srv, running.body.data.runId);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rl1c-running');
  }
});

test('RL-1c merge-request 之后（待审批）发 turn：409，不新建 worktree', async () => {
  const repo = makeTempDir('rl1c-merge-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: {
      script: 'chat-stream',
      stepDelayMs: 0,
      capabilities: CHAT_CAPABILITIES,
      worktreeWrite: { path: 'rl1c-merge.txt', content: 'merge\n' },
    } as any,
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId, taskId } = await createGoal(srv, project.id, '待审批后发 turn');
    const first = await send(srv, goalId, '第一句话');
    await waitRun(srv, first.body.data.runId);
    const requested = await srv.api(`/api/v1/tasks/${taskId}/merge-request`, { method: 'POST', json: {} });
    assert.equal(requested.status, 200, JSON.stringify(requested.body));
    const before = counts(srv, goalId);
    const worktreesBefore = srv.db!
      .prepare('SELECT COUNT(*) AS n FROM worktrees WHERE task_id = ?')
      .get<{ n: number }>(taskId)!.n;

    const blocked = await send(srv, goalId, '待审批后的第二句话');
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
    assert.deepEqual(counts(srv, goalId), before);
    assert.equal(
      srv.db!.prepare('SELECT COUNT(*) AS n FROM worktrees WHERE task_id = ?').get<{ n: number }>(taskId)?.n,
      worktreesBefore
    );
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rl1c-merge');
  }
});

test('RL-1c 每个 turn 的 run 使用当时 approvalMode', async () => {
  const repo = makeTempDir('rl1c-approval-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: { script: 'chat-stream', stepDelayMs: 0, capabilities: CHAT_CAPABILITIES } as any,
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId } = await createGoal(srv, project.id, '逐 turn 审批模式', 'on_request');
    const first = await send(srv, goalId, '第一句话');
    await waitRun(srv, first.body.data.runId);
    assert.equal(
      srv.db!.prepare('SELECT approval_mode FROM runs WHERE id = ?').get<{ approval_mode: string }>(
        first.body.data.runId
      )?.approval_mode,
      'on_request'
    );

    const goal = await srv.api(`/api/v1/goals/${goalId}`);
    assert.equal(goal.status, 200, JSON.stringify(goal.body));
    const patched = await srv.api(`/api/v1/goals/${goalId}`, {
      method: 'PATCH',
      json: { approvalMode: 'full_access', expectedVersion: Number(goal.body.data.version) },
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));

    const second = await send(srv, goalId, '第二句话');
    assert.equal(second.status, 200, JSON.stringify(second.body));
    await waitRun(srv, second.body.data.runId);
    assert.equal(
      srv.db!.prepare('SELECT approval_mode FROM runs WHERE id = ?').get<{ approval_mode: string }>(
        second.body.data.runId
      )?.approval_mode,
      'full_access'
    );
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rl1c-approval');
  }
});

test('RL-1c 非最新 turn 的 chat run 经 requeue finalize 不 requestMerge', async () => {
  const repo = makeTempDir('rl1c-old-turn-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: {
      script: 'chat-stream',
      stepDelayMs: 0,
      capabilities: CHAT_CAPABILITIES,
      worktreeWrite: { path: 'rl1c-nonlatest.txt', content: 'nonlatest\n' },
    } as any,
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId, taskId } = await createGoal(srv, project.id, '非最新 turn finalize');
    const first = await send(srv, goalId, '第一句话');
    const oldRunId = first.body.data.runId as string;
    await waitRun(srv, oldRunId);

    const now = new Date().toISOString();
    const newerRunId = `run-rl1c-newer-${Date.now()}`;
    srv.db!
      .prepare(
        `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, outcome, commit_ref, priority, queued_at, created_at, updated_at)
         VALUES (?, ?, ?, 'fake', '已终止', 'cancelled', ?, 0, ?, ?, ?)`
      )
      .run(newerRunId, taskId, goalId, project.commit, now, now, now);
    srv.db!.prepare('UPDATE chat_sessions SET latest_run_id = ? WHERE goal_id = ?').run(newerRunId, goalId);
    srv.db!
      .prepare(
        `UPDATE runs
            SET status = '等待中', outcome = NULL, failure_reason = NULL, ended_at = NULL,
                pid = NULL, exit_code = NULL, version = version + 1, updated_at = ?
          WHERE id = ?`
      )
      .run(now, oldRunId);

    let mergeCalls = 0;
    const runs = createRunService({
      db: srv.db!,
      slots: new SlotService(() => 1),
      budget: createBudgetService(srv.db!, createSettingsService(srv.db!)),
      evidence: createEvidenceService(srv.db!),
      worktrees: srv.worktrees,
      adapterFactory: () =>
        new FakeAgentAdapter({
          script: 'chat-stream',
          stepDelayMs: 0,
          capabilities: CHAT_CAPABILITIES,
          worktreeWrite: { path: 'rl1c-nonlatest.txt', content: 'nonlatest\n' },
        }),
      queueTimeoutMs: 0,
      requestMerge: async () => {
        mergeCalls += 1;
      },
    });
    assert.equal(runs.requeue(oldRunId), true);
    await runs.waitFor(oldRunId);
    await runs.drain();

    assert.equal(mergeCalls, 0);
    assert.equal(
      srv.db!
        .prepare('SELECT COUNT(*) AS n FROM chat_turns WHERE run_id = ?')
        .get<{ n: number }>(oldRunId)?.n,
      1
    );
    assert.equal(
      srv.db!
        .prepare('SELECT latest_run_id FROM chat_sessions WHERE goal_id = ?')
        .get<{ latest_run_id: string }>(goalId)?.latest_run_id,
      newerRunId
    );
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rl1c-old-turn');
  }
});
