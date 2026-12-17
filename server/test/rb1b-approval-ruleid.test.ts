import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { FakeScript } from '../agents/fakeAgentAdapter';
import { isDriverAvailable, openDatabase, type SqliteDriverName } from '../db/driver';
import { loadMigrations, runMigrations } from '../db/migrate';
import { evaluatePolicy } from '../orchestrator/policyEngine';
import { createDomainService } from '../services/domainService';
import { makeTempDir, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const drivers: SqliteDriverName[] = (['better-sqlite3', 'node:sqlite'] as SqliteDriverName[]).filter(
  isDriverAvailable
);

async function waitFor<T>(
  read: () => T | null | undefined,
  timeoutMs = 5_000,
  describe?: () => string,
  abortWhen?: () => string | null
): Promise<T> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const value = read();
    if (value) return value;
    const abortReason = abortWhen?.();
    if (abortReason) throw new Error(`${abortReason}${formatDiagnostics(describe)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`等待条件超时${formatDiagnostics(describe)}`);
}

/** 诊断自身失败时只把原因附在主错误末尾，绝不替换或吞掉主错误。 */
function formatDiagnostics(describe?: () => string): string {
  if (!describe) return '';
  try {
    return `：${describe()}`;
  } catch (error) {
    return `（诊断失败：${(error as Error).message}）`;
  }
}

function initGitRepo(repoDir: string): string {
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'RB-1B Test'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'rb1b@example.invalid'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: repoDir, stdio: 'pipe' });
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# RB-1B fixture\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'chore: init RB-1B fixture'], { cwd: repoDir, stdio: 'pipe' });
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
}

function seedPendingGoalTask(srv: TestServer, repoDir: string, head: string): { goalId: string; taskId: string } {
  const db = srv.db!;
  const projectId = 'p-rb1b-policy';
  const goalId = 'g-rb1b-policy';
  const taskId = 't-rb1b-policy';
  const now = '2026-12-12T00:00:00.000Z';
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'RB-1B Policy Project', ?, 1, 'main', ?, 'main', ?, ?, ?)`
  ).run(projectId, repoDir, head, head, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id,
       thread_status, goal_kind, approval_mode, created_at, updated_at)
     VALUES (?, ?, 'RB-1B Policy Goal', '验证审批 ruleId', 'single', 'fake', 'fake-model-v1', 'single', 'fake',
       'idle', 'single', 'on_request', ?, ?)`
  ).run(goalId, projectId, now, now);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, owner_id, owner_name,
       branch, created_at, updated_at)
     VALUES (?, ?, ?, '1.', 'RB-1B Policy Task', '触发删除审批', '待开始', 'fake', 'fake', 'nexus/rb1b', ?, ?)`
  ).run(taskId, goalId, projectId, now, now);
  return { goalId, taskId };
}

for (const driver of drivers) {
  test(`[${driver}] RB-1B 旧库迁移后既有审批 ruleId 为 null 且可读取`, async () => {
    const dir = makeTempDir('nexus-rb1b-mig-');
    try {
      const db = openDatabase(path.join(dir, 'old.db'), driver);
      const before018 = loadMigrations().filter((migration) => migration.version < 18);
      runMigrations(db, before018);
      const now = '2026-12-12T00:00:00.000Z';
      db.prepare(
        `INSERT INTO approvals (id, title, type, requester_actor_type, requester_id, requester_name,
           status, action_summary, commit_hash, created_at, updated_at)
         VALUES ('app-rb1b-old', '旧审批', '敏感发布', 'USER', 'u-rb1b', 'RB-1B',
           '待审批', '旧数据', 'abc1234', ?, ?)`
      ).run(now, now);

      assert.deepEqual(runMigrations(db).applied, [18, 19, 20, 21]);
      const row = db
        .prepare('SELECT rule_id FROM approvals WHERE id = ?')
        .get<{ rule_id: string | null }>('app-rb1b-old');
      assert.equal(row?.rule_id, null);

      const domain = createDomainService(db);
      const dto = domain.getApproval('app-rb1b-old');
      assert.equal(dto.ruleId, null);
      assert.deepEqual(runMigrations(db).applied, []);
      db.close();
    } finally {
      await removeTempDirWithRetry(dir, 'rb1b-approval-ruleid.test');
    }
  });
}

test('RB-1B 公开派发路径写入 PolicyEngine ruleId，并通过审批 API 返回', async (t) => {
  const fakeAdapter = {
    script: 'approval',
    stepDelayMs: 0,
  } as unknown as { script: FakeScript; stepDelayMs: number };
  const srv = await startTestServer(
    { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' },
    { fakeAdapter }
  );
  try {
    const repoDir = path.join(srv.dataDir, 'policy-repo');
    const head = initGitRepo(repoDir);
    const { goalId, taskId } = seedPendingGoalTask(srv, repoDir, head);
    assert.equal(
      srv.db!.prepare('SELECT status FROM tasks WHERE id = ?').get<{ status: string }>(taskId)?.status,
      '待开始'
    );

    const dispatchStartedAt = Date.now();
    const dispatch = await srv.api(`/api/v1/goals/${goalId}/dispatch`, {
      method: 'POST',
      json: { willExecuteCommand: false },
    });
    const dispatchReturnedAt = Date.now();
    assert.equal(dispatch.status, 200, JSON.stringify(dispatch.body));

    const waitStartedAt = Date.now();
    const approval = await waitFor(
      () =>
        srv.db!
          .prepare('SELECT id, rule_id FROM approvals WHERE goal_id = ?')
          .get<{ id: string; rule_id: string | null }>(goalId),
      // 本用例断言 ruleId 正确性，不是派发延迟；首轮全量负载下准备阶段即耗时约 9.8s
      // （rd-2-test-default.log:963），5s 不是产品契约，故存活上限取 30s。
      30_000,
      () => {
        const db = srv.db!;
        const goal = db
          .prepare('SELECT thread_status FROM goals WHERE id = ?')
          .get<{ thread_status: string }>(goalId);
        const task = db
          .prepare('SELECT status FROM tasks WHERE id = ?')
          .get<{ status: string }>(taskId);
        const runs = db
          .prepare(
            'SELECT id, status, outcome, created_at, started_at FROM runs WHERE goal_id = ? ORDER BY created_at'
          )
          .all<{
            id: string;
            status: string;
            outcome: string | null;
            created_at: string;
            started_at: string | null;
          }>(goalId);
        const recentEvents = runs.map((run) => ({
          runId: run.id,
          events: db
            .prepare(
              'SELECT event_type, received_at FROM run_events WHERE run_id = ? ORDER BY sequence DESC LIMIT 20'
            )
            .all<{ event_type: string; received_at: string }>(run.id),
        }));
        const approvals = db
          .prepare('SELECT COUNT(*) AS count FROM approvals WHERE goal_id = ?')
          .get<{ count: number }>(goalId);
        return JSON.stringify({
          goalThreadStatus: goal?.thread_status ?? null,
          taskStatus: task?.status ?? null,
          timing: {
            dispatchStartedAt: new Date(dispatchStartedAt).toISOString(),
            dispatchReturnedAt: new Date(dispatchReturnedAt).toISOString(),
            waitStartedAt: new Date(waitStartedAt).toISOString(),
            now: new Date().toISOString(),
          },
          runs,
          recentEvents,
          approvalCount: approvals?.count ?? 0,
        });
      },
      () => {
        const terminal = srv.db!
          .prepare(
            `SELECT id, status, outcome FROM runs
              WHERE goal_id = ? AND (status IN ('已完成', '已终止') OR outcome IS NOT NULL)
              LIMIT 1`
          )
          .get<{ id: string; status: string; outcome: string | null }>(goalId);
        return terminal
          ? `运行已进入终态但未产生审批：${JSON.stringify(terminal)}`
          : null;
      }
    );
    t.diagnostic(
      `RB-1B dispatch→approval ${Date.now() - dispatchReturnedAt}ms（dispatch 请求 ${dispatchReturnedAt - dispatchStartedAt}ms）`
    );
    const expected = evaluatePolicy(
      { type: 'commandExecution', command: 'rm -rf dist' },
      {
        approvalMode: 'on_request',
        worktreeRoot: repoDir,
        projectRoot: repoDir,
        platform: process.platform,
      }
    );
    assert.equal(expected.ruleId, 'approval.delete');
    assert.equal(approval.rule_id, expected.ruleId);

    const dto = await srv.api(`/api/v1/approvals/${approval.id}`);
    assert.equal(dto.status, 200, JSON.stringify(dto.body));
    assert.equal(dto.body.data.ruleId, expected.ruleId);
  } finally {
    const activeRuns = srv
      .db!.prepare("SELECT id FROM runs WHERE status IN ('等待中', '运行中', '待人工干预')")
      .all<{ id: string }>();
    for (const run of activeRuns) {
      await srv.api(`/api/v1/runs/${run.id}/terminate`, { method: 'POST', json: {} });
    }
    await srv.close();
  }
});
