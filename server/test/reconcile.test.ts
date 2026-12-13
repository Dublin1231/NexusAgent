import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgentAdapter, ManualFakeClock, type FakeClock } from '../agents/fakeAgentAdapter';
import { loadServerConfig } from '../config';
import { openDatabase, isDriverAvailable, type SqlDatabase, type SqliteDriverName } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { EventHub, type StreamEvent } from '../events/eventHub';
import { PROCESS_LOSS_REASON, createOutbox, type OutboxOptions } from '../events/outbox';
import { GitError, GitService, createGitService } from '../git';
import { pidFilePath } from '../process/pidFile';
import { ProcessManager } from '../process/processManager';
import { isPidAlive, listWindowsProcesses } from '../process/windowsProcess';
import { createBudgetService } from '../services/budgetService';
import { createEvidenceService } from '../services/evidenceService';
import {
  RECONCILE_APPROVAL_COMMENT,
  RECONCILE_INTERRUPTED_REASON,
  formatReconcileSummary,
  reconcile,
} from '../services/reconcileService';
import { createRunService } from '../services/runService';
import { createSettingsService } from '../services/settingsService';
import { SlotService } from '../services/slotService';
import { ReconcileStartupError, prepareServerBeforeListen } from '../startup';
import { WorktreeRemovalScheduler, createWorktreeService } from '../worktree';
import { removeTempDirWithRetry } from './helpers';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TEST_DIR, '../..');
const FAKE_AGENT = path.join(TEST_DIR, 'fixtures', 'fakeAgentTree.mjs');
const PROC_GUARD = path.join(ROOT, 'tools', 'procguard', 'bin', 'nexus-procguard.exe');
const IS_WINDOWS = process.platform === 'win32';

const drivers: SqliteDriverName[] = (['better-sqlite3', 'node:sqlite'] as SqliteDriverName[]).filter(
  isDriverAvailable
);

async function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-reconcile-'));
  try {
    return await fn(dir);
  } finally {
    await removeTempDirWithRetry(dir, 'reconcile.test');
  }
}

function rawGit(cwd: string, args: string[]): string {
  return execFileSync('git', ['--no-pager', '-c', 'core.longpaths=true', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      LC_ALL: 'C',
    },
  });
}

function initRepo(dir: string, branch = 'main'): string {
  fs.mkdirSync(dir, { recursive: true });
  rawGit(dir, ['init', '-b', branch]);
  rawGit(dir, ['config', 'user.email', 'reconcile-tester@nexus.local']);
  rawGit(dir, ['config', 'user.name', 'Nexus Reconcile Tester']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'init\n', 'utf8');
  rawGit(dir, ['add', '.']);
  rawGit(dir, ['commit', '-m', 'init']);
  return rawGit(dir, ['rev-parse', 'HEAD']).trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(30);
  }
  throw new Error(`等待超时：${label}`);
}

function readLoggedPids(file: string): number[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

function seedProjectGoalTasks(db: SqlDatabase, repoPath: string, taskIds: string[]): void {
  const now = '2026-11-27T10:00:00.000Z';
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES ('p1', 'Proj', ?, 1, 'main', 'abc123', 'main', 'abc123', ?, ?)`
  ).run(repoPath, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, created_at, updated_at)
     VALUES ('g1', 'p1', 'Goal', 'Do work', 'single', 'claude-code', 'sonnet', 'single', 'claude-code', 'idle', 'single', ?, ?)`
  ).run(now, now);
  taskIds.forEach((taskId, i) => {
    db.prepare(
      `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
       VALUES (?, 'g1', 'p1', ?, ?, '进行中', ?, ?, ?)`
    ).run(taskId, `${i + 1}.`, `Task ${taskId}`, `nexus/${taskId}`, now, now);
  });
}

function createRig(
  dir: string,
  driver: SqliteDriverName,
  opts: {
    outboxOpts?: OutboxOptions;
    stepDelayMs?: number;
    clock?: FakeClock;
    withAdapter?: boolean;
    worktreeRetryDelaysMs?: readonly number[];
    now?: () => Date;
    supportsResume?: (adapterId: string) => boolean;
    rmSyncFn?: typeof fs.rmSync;
    git?: GitService;
  } = {}
) {
  const dbPath = path.join(dir, 'nexus.db');
  const db = openDatabase(dbPath, driver);
  runMigrations(db);
  const hub = new EventHub(db);
  const outbox = createOutbox(db, hub, opts.outboxOpts);
  const events: StreamEvent[] = [];
  hub.subscribe((e) => events.push(e));
  const settings = createSettingsService(db);
  const budget = createBudgetService(db, settings);
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => settings.get().worktreeMaxParallel);
  const worktrees = createWorktreeService({
    db,
    git: opts.git,
    rootDir: path.join(dir, 'worktrees'),
    retryDelaysMs: opts.worktreeRetryDelaysMs,
    now: opts.now,
    supportsResume: opts.supportsResume,
    rmSyncFn: opts.rmSyncFn,
  });
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    worktrees,
    adapterFactory:
      opts.withAdapter === false
        ? null
        : () =>
            new FakeAgentAdapter({
              stepDelayMs: opts.stepDelayMs ?? (opts.clock ? 1 : 150),
              clock: opts.clock,
            }),
    queueTimeoutMs: () => settings.get().runQueueTimeoutMs,
  });
  const config = loadServerConfig({
    NEXUS_DATA_MODE: 'real',
    NEXUS_FS_MODE: 'real',
    NEXUS_DATA_DIR: dir,
    NEXUS_LOCAL_TOKEN: 'test-token',
    NEXUS_SQLITE_DRIVER: driver,
    NEXUS_ADAPTER: 'fake',
  });
  return {
    db,
    hub,
    outbox,
    events,
    settings,
    slots,
    runs,
    worktrees,
    config,
    close: async () => {
      await runs.drain();
      db.close();
    },
  };
}

async function drainRunsWithFakeClock(runs: { drain(): Promise<void> }, clock: ManualFakeClock): Promise<void> {
  const drainPromise = runs.drain();
  let settled = false;
  void drainPromise.finally(() => {
    settled = true;
  });
  const deadline = Date.now() + 60_000;
  while (!settled && Date.now() < deadline) {
    if (clock.pendingWaiterCount > 0) {
      await clock.advance(1);
    } else {
      // BE-324b：运行启动现在包含真实 worktree/DB IO，无假时钟 waiter 时按真实时间让出
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
  }
  await drainPromise;
}

for (const driver of drivers) {
  test(`[${driver}] R1 TASKS 验收：运行中+待审批+排队+removing worktree 全部按 §7.3 恢复`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const dataDir = path.join(tmp, 'data');
      const sha = initRepo(repo, 'main');
      const fakeClock = new ManualFakeClock();
      const rig = createRig(dataDir, driver, { clock: fakeClock });
      const scheduler = new WorktreeRemovalScheduler({ service: rig.worktrees });

      try {
        // 并发上限设 1，使第 1 个排队运行占槽，其余留在 slots.queuedIds 验证相对顺序
        rig.db
          .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('worktreeMaxParallel', '1', '2026-11-27T00:00:00Z')")
          .run();
        seedProjectGoalTasks(rig.db, repo, ['t1', 't_wt']);

        const now = '2026-11-27T10:00:00.000Z';
        // 1) 运行中的 run + 关联待审批单
        rig.db
          .prepare(
            `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, priority, queued_at, started_at, created_at, updated_at)
             VALUES ('r_running', 't1', 'g1', 'fake', '运行中', ?, 0, ?, ?, ?, ?)`
          )
          .run(sha, now, now, now, now);
        rig.db
          .prepare(
            `INSERT INTO approvals (id, goal_id, task_id, run_id, title, type, requester_actor_type, requester_id, requester_name, status, action_summary, commit_hash, created_at, updated_at)
             VALUES ('ap_wait', 'g1', 't1', 'r_running', '高危删除', '批量删除', 'AGENT', 'fake', 'Fake', '待审批', 'rm -rf dist', ?, ?, ?)`
          )
          .run(sha, now, now);

        // 2) 三个等待中的 run：不同优先级 + 同优先级不同入队时间
        rig.db
          .prepare(
            `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, priority, queued_at, created_at, updated_at)
             VALUES
               ('q_low', 't1', 'g1', 'fake', '等待中', ?, 1, '2026-11-27T10:00:01.000Z', ?, ?),
               ('q_high_early', 't1', 'g1', 'fake', '等待中', ?, 10, '2026-11-27T10:00:02.000Z', ?, ?),
               ('q_high_late', 't1', 'g1', 'fake', '等待中', ?, 10, '2026-11-27T10:00:03.000Z', ?, ?)`
          )
          .run(sha, now, now, sha, now, now, sha, now, now);

        // 3) removing 状态的 worktree
        const { worktree } = await rig.worktrees.ensureForTask({
          projectId: 'p1',
          projectSlug: 'nexus',
          repoPath: repo,
          taskId: 't_wt',
          taskShort: 'rem',
          goalId: 'g1',
        });
        rig.db.prepare("UPDATE worktrees SET status = 'removing' WHERE id = ?").run(worktree.id);

        const report = await reconcile({
          db: rig.db,
          config: rig.config,
          outbox: rig.outbox,
          runs: rig.runs,
          worktrees: rig.worktrees,
        });

        assert.equal(report.hasFailure, false);
        assert.equal(report.steps.process.status, 'ok');
        assert.equal(report.steps.runs.status, 'ok');
        assert.deepEqual(report.steps.runs.data?.interruptedRunIds, ['r_running']);
        assert.deepEqual(report.steps.runs.data?.rejectedApprovalIds, ['ap_wait']);
        assert.equal(report.steps.queue.status, 'ok');
        assert.deepEqual(report.steps.queue.data?.requeuedRunIds, ['q_high_early', 'q_high_late', 'q_low']);
        assert.equal(report.steps.worktree.status, 'ok');
        assert.deepEqual(report.steps.worktree.data?.recover.pendingRemoving, [worktree.id]);
        assert.equal(report.steps.outbox.status, 'ok');
        assert.equal(report.steps.gateway.status, 'skipped');

        // 运行中 → 已终止 / interrupted / 应用关闭时中断
        const runRow = rig.db.prepare('SELECT status, outcome, failure_reason FROM runs WHERE id = ?').get<any>('r_running');
        assert.equal(runRow.status, '已终止');
        assert.equal(runRow.outcome, 'interrupted');
        assert.equal(runRow.failure_reason, RECONCILE_INTERRUPTED_REASON);

        // 关联待审批 → 已拒绝（运行已中断）
        const apRow = rig.db.prepare('SELECT status, decision_comment FROM approvals WHERE id = ?').get<any>('ap_wait');
        assert.equal(apRow.status, '已拒绝');
        assert.equal(apRow.decision_comment, RECONCILE_APPROVAL_COMMENT);

        // 排队中按原优先级与入队时间重新入队：q_high_early 拿到唯一槽位并暂停在假时钟上，
        // 第 4 步 worktree 恢复完成前队列不推进，q_high_late 在 q_low 之前
        assert.equal(rig.slots.activeCount, 1);
        assert.deepEqual(rig.slots.queuedIds, ['q_high_late', 'q_low']);

        // removing worktree 由调度器推进到 removed，分支保留
        assert.equal(rig.worktrees.getById(worktree.id)?.status, 'removing');
        scheduler.start();
        await waitFor(() => rig.worktrees.getById(worktree.id)?.status === 'removed', 5_000, 'worktree 推进到 removed');
        await scheduler.stop();
        assert.equal(fs.existsSync(worktree.path), false);
        const realGit = await createGitService();
        assert.equal(await realGit.branchExists(repo, worktree.branch), true);

        // 第 4 步 worktree 恢复完成且调度器收尾后，显式推进假时钟完成排队任务
        await drainRunsWithFakeClock(rig.runs, fakeClock);
        assert.equal(rig.slots.activeCount, 0);
        assert.deepEqual(rig.slots.queuedIds, []);
        for (const id of ['q_high_early', 'q_high_late', 'q_low']) {
          const row = rig.db.prepare('SELECT status, outcome FROM runs WHERE id = ?').get<any>(id);
          assert.equal(row.status, '已完成');
          assert.equal(row.outcome, 'succeeded');
        }
      } finally {
        await scheduler.stop();
        await drainRunsWithFakeClock(rig.runs, fakeClock).catch(() => {});
        await rig.close();
      }
    });
  });

  test(`[${driver}] R2 待人工干预的 run 同样被终止为 interrupted`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const dataDir = path.join(tmp, 'data');
      const sha = initRepo(repo, 'main');
      const rig = createRig(dataDir, driver, { withAdapter: false });
      try {
        seedProjectGoalTasks(rig.db, repo, ['t1']);
        const now = '2026-11-27T10:00:00.000Z';
        rig.db
          .prepare(
            `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, queued_at, started_at, created_at, updated_at)
             VALUES ('r_wait_human', 't1', 'g1', 'claude-code', '待人工干预', ?, ?, ?, ?, ?)`
          )
          .run(sha, now, now, now, now);
        rig.db
          .prepare(
            `INSERT INTO approvals (id, goal_id, task_id, run_id, title, type, requester_actor_type, requester_id, requester_name, status, action_summary, commit_hash, created_at, updated_at)
             VALUES ('ap_human', 'g1', 't1', 'r_wait_human', '外网发布', '敏感发布', 'AGENT', 'claude-code', 'Claude', '待审批', 'npm publish', ?, ?, ?)`
          )
          .run(sha, now, now);

        const report = await reconcile({
          db: rig.db,
          config: rig.config,
          outbox: rig.outbox,
          runs: rig.runs,
          worktrees: rig.worktrees,
        });
        assert.equal(report.hasFailure, false);
        const runRow = rig.db.prepare('SELECT status, outcome, failure_reason FROM runs WHERE id = ?').get<any>('r_wait_human');
        assert.equal(runRow.status, '已终止');
        assert.equal(runRow.outcome, 'interrupted');
        assert.equal(runRow.failure_reason, RECONCILE_INTERRUPTED_REASON);
        const apRow = rig.db.prepare('SELECT status, decision_comment FROM approvals WHERE id = ?').get<any>('ap_human');
        assert.equal(apRow.status, '已拒绝');
        assert.equal(apRow.decision_comment, RECONCILE_APPROVAL_COMMENT);
      } finally {
        await rig.close();
      }
    });
  });

  test(`[${driver}] R3 process_bound 副作用取消与 run 终结同事务；注入失败一起回滚且不抛 EffectRecoveryError`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const dataDir = path.join(tmp, 'data');
      const sha = initRepo(repo, 'main');

      // 先测试注入失败回滚：终结写入后抛错 → outbox_effects 取消与 run 终结事件一起回滚
      const rigFail = createRig(dataDir, driver, {
        withAdapter: false,
        outboxOpts: { autoFlush: false, autoDispatchEffects: false },
      });
      try {
        seedProjectGoalTasks(rigFail.db, repo, ['t1']);
        const now = '2026-11-27T10:00:00.000Z';
        rigFail.db
          .prepare(
            `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, queued_at, started_at, created_at, updated_at)
             VALUES ('r_pb', 't1', 'g1', 'claude-code', '运行中', ?, ?, ?, ?, ?)`
          )
          .run(sha, now, now, now, now);
        rigFail.outbox.registerEffect('turn.start', { category: 'process_bound', run: () => {} });
        rigFail.db.transaction(() => {
          rigFail.outbox.enqueueEffect({
            effectType: 'turn.start',
            category: 'process_bound',
            aggregateType: 'run',
            aggregateId: 'r_pb',
            payload: {},
          });
        });

        const failReport = await reconcile({
          db: rigFail.db,
          config: rigFail.config,
          outbox: rigFail.outbox,
          runs: rigFail.runs,
          worktrees: rigFail.worktrees,
          onAfterTerminateRunEventInTx: () => {
            throw new Error('模拟终结写入失败');
          },
        });
        assert.equal(failReport.hasFailure, true);
        assert.equal(failReport.steps.runs.status, 'failed');
        assert.match(failReport.steps.runs.error ?? '', /模拟终结写入失败/);

        // 事务回滚断言：副作用保持 pending，run 保持 运行中，无 run.interrupted 状态事件
        const effBefore = rigFail.db.prepare('SELECT status, cancel_reason FROM outbox_effects').get<any>();
        assert.equal(effBefore.status, 'pending');
        assert.equal(effBefore.cancel_reason, null);
        assert.equal(rigFail.db.prepare('SELECT status FROM runs WHERE id = ?').get<any>('r_pb').status, '运行中');
        assert.equal(
          rigFail.db.prepare("SELECT COUNT(*) AS n FROM run_state_events WHERE aggregate_id = 'r_pb' AND event_type = 'run.interrupted'").get<any>()!.n,
          0
        );
      } finally {
        await rigFail.close();
      }

      // 重新以正常环境启动恢复：process_bound 被取消、run 被终结，且不再抛 EffectRecoveryError
      const rigOk = createRig(dataDir, driver, { withAdapter: false });
      try {
        const okReport = await reconcile({
          db: rigOk.db,
          config: rigOk.config,
          outbox: rigOk.outbox,
          runs: rigOk.runs,
          worktrees: rigOk.worktrees,
        });
        assert.equal(okReport.hasFailure, false);
        assert.equal(okReport.steps.runs.status, 'ok');
        assert.equal(okReport.steps.runs.data?.cancelledProcessBoundEffects, 1);
        assert.deepEqual(okReport.steps.runs.data?.interruptedRunIds, ['r_pb']);

        const effAfter = rigOk.db.prepare('SELECT status, cancel_reason FROM outbox_effects').get<any>();
        assert.equal(effAfter.status, 'cancelled');
        assert.equal(effAfter.cancel_reason, PROCESS_LOSS_REASON);
        const runAfter = rigOk.db.prepare('SELECT status, outcome FROM runs WHERE id = ?').get<any>('r_pb');
        assert.equal(runAfter.status, '已终止');
        assert.equal(runAfter.outcome, 'interrupted');
        assert.equal(
          rigOk.db.prepare("SELECT COUNT(*) AS n FROM run_state_events WHERE aggregate_id = 'r_pb' AND event_type = 'run.interrupted'").get<any>()!.n,
          1
        );
      } finally {
        await rigOk.close();
      }
    });
  });

  test(`[${driver}] R5 幂等性：连续执行两次 reconcile，第二次 0 新状态事件、0 新发布、队列不变`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const dataDir = path.join(tmp, 'data');
      const sha = initRepo(repo, 'main');
      const rig = createRig(dataDir, driver, { stepDelayMs: 5 });
      let slotHolder: { release: () => void } | null = null;
      try {
        rig.db
          .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('worktreeMaxParallel', '1', '2026-11-27T00:00:00Z')")
          .run();
        seedProjectGoalTasks(rig.db, repo, ['t1']);
        // 占住唯一并发槽位，使 r_q1 / r_q2 保持在等待队列中，验证两次 reconcile 间队列不变
        slotHolder = await rig.slots.acquire('test-slot-holder', { priority: 100 });
        const now = '2026-11-27T10:00:00.000Z';
        rig.db
          .prepare(
            `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, priority, queued_at, started_at, created_at, updated_at)
             VALUES ('r_run', 't1', 'g1', 'fake', '运行中', ?, 0, ?, ?, ?, ?)`
          )
          .run(sha, now, now, now, now);
        rig.db
          .prepare(
            `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, priority, queued_at, created_at, updated_at)
             VALUES
               ('r_q1', 't1', 'g1', 'fake', '等待中', ?, 5, '2026-11-27T10:00:01.000Z', ?, ?),
               ('r_q2', 't1', 'g1', 'fake', '等待中', ?, 1, '2026-11-27T10:00:02.000Z', ?, ?)`
          )
          .run(sha, now, now, sha, now, now);
        rig.db
          .prepare(
            `INSERT INTO approvals (id, goal_id, task_id, run_id, title, type, requester_actor_type, requester_id, requester_name, status, action_summary, commit_hash, created_at, updated_at)
             VALUES ('ap1', 'g1', 't1', 'r_run', '审批', '高危脚本', 'AGENT', 'fake', 'Fake', '待审批', 'rm', ?, ?, ?)`
          )
          .run(sha, now, now);

        const first = await reconcile({
          db: rig.db,
          config: rig.config,
          outbox: rig.outbox,
          runs: rig.runs,
          worktrees: rig.worktrees,
        });
        assert.equal(first.hasFailure, false);
        assert.deepEqual(first.steps.queue.data?.requeuedRunIds, ['r_q1', 'r_q2']);
        assert.deepEqual(rig.slots.queuedIds, ['r_q1', 'r_q2']);

        const countEvents = () => ({
          run: Number(rig.db.prepare('SELECT COUNT(*) AS n FROM run_state_events').get<any>()!.n),
          approval: Number(rig.db.prepare('SELECT COUNT(*) AS n FROM approval_state_events').get<any>()!.n),
          worktree: Number(rig.db.prepare('SELECT COUNT(*) AS n FROM worktree_state_events').get<any>()!.n),
          sse: Number(rig.db.prepare('SELECT COUNT(*) AS n FROM sse_log').get<any>()!.n),
          publishedEvents: rig.events.length,
        });
        const snapBeforeSecond = countEvents();

        const second = await reconcile({
          db: rig.db,
          config: rig.config,
          outbox: rig.outbox,
          runs: rig.runs,
          worktrees: rig.worktrees,
        });
        assert.equal(second.hasFailure, false);
        assert.deepEqual(second.steps.runs.data?.interruptedRunIds, []);
        assert.deepEqual(second.steps.runs.data?.rejectedApprovalIds, []);
        assert.deepEqual(second.steps.queue.data?.requeuedRunIds, []);
        assert.deepEqual(second.steps.queue.data?.alreadyQueuedRunIds, ['r_q1', 'r_q2']);
        assert.equal(second.steps.outbox.data?.republished, 0);
        assert.deepEqual(rig.slots.queuedIds, ['r_q1', 'r_q2']);
        assert.deepEqual(countEvents(), snapBeforeSecond);
      } finally {
        slotHolder?.release();
        await rig.close();
      }
    });
  });

  test(`[${driver}] R6 第 2 步失败跳过第 3 步；startup 级别 fail-closed 不监听端口`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const dataDir = path.join(tmp, 'data');
      const sha = initRepo(repo, 'main');
      const rig = createRig(dataDir, driver, {
        outboxOpts: { autoFlush: false, autoDispatchEffects: false },
      });
      const scheduler = new WorktreeRemovalScheduler({ service: rig.worktrees });

      try {
        seedProjectGoalTasks(rig.db, repo, ['t1']);
        const now = '2026-11-27T10:00:00.000Z';
        rig.db
          .prepare(
            `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, queued_at, started_at, created_at, updated_at)
             VALUES
               ('r_active', 't1', 'g1', 'fake', '运行中', ?, ?, ?, ?, ?),
               ('r_queued', 't1', 'g1', 'fake', '等待中', ?, ?, NULL, ?, ?)`
          )
          .run(sha, now, now, now, now, sha, now, now, now);
        rig.outbox.registerEffect('turn.start', { category: 'process_bound', run: () => {} });
        rig.db.transaction(() => {
          rig.outbox.enqueueEffect({
            effectType: 'turn.start',
            category: 'process_bound',
            aggregateType: 'run',
            aggregateId: 'r_active',
            payload: {},
          });
        });

        let listenCalled = false;
        await assert.rejects(
          async () => {
            await prepareServerBeforeListen({
              config: rig.config,
              db: rig.db,
              outbox: rig.outbox,
              runs: rig.runs,
              worktrees: rig.worktrees,
              removalScheduler: scheduler,
              checkGitFn: async () => ({ ok: true, version: '2.53.0', warning: null, git: null }),
              log: () => {},
              reconcileExtra: {
                onAfterTerminateRunEventInTx: () => {
                  throw new Error('第 2 步故意失败');
                },
              },
            });
            listenCalled = true;
          },
          (err: unknown) => {
            assert.ok(err instanceof ReconcileStartupError);
            assert.equal(err.report.blocking, true);
            assert.equal(err.report.hasFailure, true);
            assert.equal(err.report.steps.runs.status, 'failed');
            assert.equal(err.report.steps.queue.status, 'skipped');
            assert.equal(err.report.steps.worktree.status, 'ok');
            assert.equal(err.report.steps.outbox.status, 'ok');
            return true;
          }
        );

        assert.equal(listenCalled, false, 'fail-closed 不得进入监听');
        assert.equal(scheduler.running, false, '失败时不得启动调度器');
        assert.equal(rig.slots.activeCount, 0);
        assert.deepEqual(rig.slots.queuedIds, []);

        // 第 1 步（process）失败同样触发 blocking=true / fail-closed
        await assert.rejects(
          async () => {
            await prepareServerBeforeListen({
              config: rig.config,
              db: rig.db,
              outbox: rig.outbox,
              runs: rig.runs,
              worktrees: rig.worktrees,
              removalScheduler: scheduler,
              checkGitFn: async () => ({ ok: true, version: '2.53.0', warning: null, git: null }),
              log: () => {},
              reconcileExtra: {
                reconcilePidsFn: async () => {
                  throw new Error('第 1 步 PID 扫描失败');
                },
              },
            });
          },
          (err: unknown) => {
            assert.ok(err instanceof ReconcileStartupError);
            assert.equal(err.report.blocking, true);
            assert.equal(err.report.steps.process.status, 'failed');
            return true;
          }
        );
      } finally {
        await scheduler.stop();
        await rig.close();
      }
    });
  });

  test(`[${driver}] R11 第 4/5/6 步失败降级为警告：blocking=false、status=degraded、console.warn 并照常监听`, async () => {
    await withTempDir(async (tmp) => {
      const dataDir = path.join(tmp, 'data');
      const rig = createRig(dataDir, driver, { withAdapter: false });
      const scheduler = new WorktreeRemovalScheduler({ service: rig.worktrees });

      // 构造第 4 步失败
      const origRecover = rig.worktrees.recover.bind(rig.worktrees);
      rig.worktrees.recover = async () => {
        throw new Error('git 二进制不可用');
      };

      // 构造第 5 步失败
      const origFlush = rig.outbox.flush.bind(rig.outbox);
      let failOutboxFlush = true;
      rig.outbox.flush = () => {
        if (failOutboxFlush) {
          throw new Error('outbox 补发异常');
        }
        return origFlush();
      };

      const logs: string[] = [];
      const warns: string[] = [];
      try {
        // outbox.recover() 在第 2 步也会调 flush()，因此先只让第 4 步和第 6 步失败测试一次，再单独测第 5 步
        failOutboxFlush = false;
        const res46 = await prepareServerBeforeListen({
          config: rig.config,
          db: rig.db,
          outbox: rig.outbox,
          runs: rig.runs,
          worktrees: rig.worktrees,
          removalScheduler: scheduler,
          checkGitFn: async () => ({ ok: true, version: '2.53.0', warning: null, git: null }),
          log: (m) => logs.push(m),
          warn: (m) => warns.push(m),
          reconcileExtra: {
            startGatewayIfConfigured: async () => {
              throw new Error('Magpie 端口被占用');
            },
          },
        });
        assert.equal(res46.reconcileReport?.blocking, false);
        assert.equal(res46.reconcileReport?.hasFailure, true);
        assert.equal(res46.reconcileReport?.steps.worktree.status, 'failed');
        assert.equal(res46.reconcileReport?.steps.gateway.status, 'failed');
        assert.equal(scheduler.running, true, '非阻塞降级应继续启动调度器并进入监听');
        assert.match(logs[0], /status=degraded/);
        assert.match(warns[0], /worktree: git 二进制不可用/);
        assert.match(warns[0], /gateway: Magpie 端口被占用/);
        await scheduler.stop();

        // 再单独测第 5 步（outbox.flush 在第 2 步 recover 之后、第 5 步抛错）
        rig.worktrees.recover = origRecover;
        let flushCalls = 0;
        rig.outbox.flush = () => {
          flushCalls += 1;
          if (flushCalls === 2) throw new Error('第 5 步补发失败');
          return origFlush();
        };
        const logs5: string[] = [];
        const warns5: string[] = [];
        const res5 = await prepareServerBeforeListen({
          config: rig.config,
          db: rig.db,
          outbox: rig.outbox,
          runs: rig.runs,
          worktrees: rig.worktrees,
          removalScheduler: scheduler,
          checkGitFn: async () => ({ ok: true, version: '2.53.0', warning: null, git: null }),
          log: (m) => logs5.push(m),
          warn: (m) => warns5.push(m),
        });
        assert.equal(res5.reconcileReport?.blocking, false);
        assert.equal(res5.reconcileReport?.hasFailure, true);
        assert.equal(res5.reconcileReport?.steps.outbox.status, 'failed');
        assert.match(formatReconcileSummary(res5.reconcileReport!), /status=degraded/);
        assert.match(warns5[0], /outbox: 第 5 步补发失败/);
      } finally {
        await scheduler.stop();
        await rig.close();
      }
    });
  });

  test(`[${driver}] R12 第 4 步单项目/仓库错误隔离：缺目录、非 git、git 异常不影响其他项目恢复与自动清理`, async () => {
    await withTempDir(async (tmp) => {
      const dataDir = path.join(tmp, 'data');
      const goodRepo = path.join(tmp, 'repo-good');
      const gitErrRepo = path.join(tmp, 'repo-git-err');
      const nonGitDir = path.join(tmp, 'dir-not-git');
      const deletedRepo = path.join(tmp, 'repo-deleted');
      const shaGood = initRepo(goodRepo, 'main');
      initRepo(gitErrRepo, 'main');
      fs.mkdirSync(nonGitDir, { recursive: true });

      const realGit = await createGitService();
      const faultGit = Object.create(realGit) as GitService;
      faultGit.worktreeList = async (cwd: string) => {
        if (path.resolve(cwd).toLowerCase() === path.resolve(gitErrRepo).toLowerCase()) {
          throw new GitError('模拟该仓库 git worktree list 失败');
        }
        return realGit.worktreeList(cwd);
      };

      const fixedNow = new Date('2026-11-27T12:00:00.000Z');
      const rig = createRig(dataDir, driver, {
        withAdapter: false,
        git: faultGit,
        now: () => fixedNow,
      });

      try {
        const now = '2026-11-27T10:00:00.000Z';
        const tenDaysAgo = '2026-11-17T12:00:00.000Z';
        // 4 个项目：已删除、非 git、git 抛错、健康仓库
        for (const [id, dirPath] of [
          ['p_del', deletedRepo],
          ['p_nongit', nonGitDir],
          ['p_giterr', gitErrRepo],
          ['p_good', goodRepo],
        ]) {
          rig.db
            .prepare(
              `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
               VALUES (?, ?, ?, 1, 'main', 'abc', 'main', 'abc', ?, ?)`
            )
            .run(id, id, dirPath, now, now);
          rig.db
            .prepare(
              `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, created_at, updated_at)
               VALUES (?, ?, 'Goal', 'Work', 'single', 'claude-code', 'sonnet', 'single', 'claude-code', 'idle', 'single', ?, ?)`
            )
            .run(`g_${id}`, id, now, now);
        }

        // p_giterr 拥有一个磁盘上健康存在的 ready worktree（不得因 repo_scan 失败被误标 orphaned）
        rig.db
          .prepare(
            `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
             VALUES ('t_giterr', 'g_p_giterr', 'p_giterr', '1.', 'giterr task', '进行中', 'nexus/giterr', ?, ?)`
          )
          .run(now, now);
        const gitErrWt = (
          await rig.worktrees.ensureForTask({
            projectId: 'p_giterr',
            projectSlug: 'giterr',
            repoPath: gitErrRepo,
            taskId: 't_giterr',
            taskShort: 'giterr',
            goalId: 'g_p_giterr',
          })
        ).worktree;
        assert.equal(gitErrWt.status, 'ready');

        // p_good 拥有：1) creating 但已登记的 worktree；2) 库外孤儿目录；3) 10 天前合并可自动清理的 worktree
        rig.db
          .prepare(
            `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
             VALUES
               ('t_good_cre', 'g_p_good', 'p_good', '1.', 'good cre', '进行中', 'nexus/good-cre', ?, ?),
               ('t_good_merged', 'g_p_good', 'p_good', '2.', 'good merged', '已完成', 'nexus/good-merged', ?, ?)`
          )
          .run(now, now, now, now);

        const goodCrePath = path.join(rig.worktrees.rootDir, 'good-cre');
        await realGit.worktreeAdd(goodRepo, { path: goodCrePath, branch: 'nexus/good-cre', baseCommit: shaGood });
        rig.db
          .prepare(
            `INSERT INTO worktrees (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, status, created_at, updated_at)
             VALUES ('wt_good_cre', 't_good_cre', 'g_p_good', 'p_good', ?, 'nexus/good-cre', 'refs/heads/main', ?, 'creating', ?, ?)`
          )
          .run(goodCrePath, shaGood, now, now);

        const goodOrphanPath = path.join(rig.worktrees.rootDir, 'good-orphan');
        await realGit.worktreeAdd(goodRepo, { path: goodOrphanPath, branch: 'nexus/good-orphan', baseCommit: shaGood });

        const goodMergedWt = (
          await rig.worktrees.ensureForTask({
            projectId: 'p_good',
            projectSlug: 'good',
            repoPath: goodRepo,
            taskId: 't_good_merged',
            taskShort: 'gmerged',
            goalId: 'g_p_good',
          })
        ).worktree;
        rig.db.prepare("UPDATE worktrees SET status = 'merged' WHERE id = ?").run(goodMergedWt.id);
        rig.db
          .prepare(
            `INSERT INTO merges (id, task_id, target_branch, strategy, status, merge_commit, created_at, finished_at)
             VALUES ('m_good', 't_good_merged', 'main', 'merge', 'succeeded', ?, ?, ?)`
          )
          .run(shaGood, tenDaysAgo, tenDaysAgo);

        // 同时造一条 p_del 下的 merged worktree，验证 autoCleanMerged 单项目失败也不影响 p_good 清理
        rig.db
          .prepare(
            `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
             VALUES ('t_del_merged', 'g_p_del', 'p_del', '1.', 'del merged', '已完成', 'nexus/del-merged', ?, ?)`
          )
          .run(now, now);
        rig.db
          .prepare(
            `INSERT INTO worktrees (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, status, created_at, updated_at)
             VALUES ('wt_del_merged', 't_del_merged', 'g_p_del', 'p_del', ?, 'nexus/del-merged', 'refs/heads/main', ?, 'merged', ?, ?)`
          )
          .run(path.join(rig.worktrees.rootDir, 'del-wt'), shaGood, now, now);
        rig.db
          .prepare(
            `INSERT INTO merges (id, task_id, target_branch, strategy, status, merge_commit, created_at, finished_at)
             VALUES ('m_del', 't_del_merged', 'main', 'merge', 'succeeded', ?, ?, ?)`
          )
          .run(shaGood, tenDaysAgo, tenDaysAgo);

        const warns: string[] = [];
        const scheduler = new WorktreeRemovalScheduler({ service: rig.worktrees });
        const { reconcileReport } = await prepareServerBeforeListen({
          config: rig.config,
          db: rig.db,
          outbox: rig.outbox,
          runs: rig.runs,
          worktrees: rig.worktrees,
          removalScheduler: scheduler,
          checkGitFn: async () => ({ ok: true, version: '2.53.0', warning: null, git: null }),
          log: () => {},
          warn: (m) => warns.push(m),
        });
        await scheduler.stop();

        assert.equal(reconcileReport?.blocking, false);
        assert.equal(reconcileReport?.hasFailure, false);
        assert.equal(reconcileReport?.steps.worktree.status, 'ok');

        const wtReport = reconcileReport!.steps.worktree.data!.recover;
        assert.equal(wtReport.errors.length, 3, JSON.stringify(wtReport.errors));
        assert.ok(wtReport.errors.some((e) => e.projectId === 'p_del' && /不存在/.test(e.error)));
        assert.ok(wtReport.errors.some((e) => e.projectId === 'p_nongit' && /不是 git/.test(e.error)));
        assert.ok(wtReport.errors.some((e) => e.projectId === 'p_giterr' && /git worktree list 失败/.test(e.error)));
        assert.equal(warns.length, 1);
        assert.match(warns[0], /已隔离 3 个项目\/仓库错误/);

        // p_giterr 的健康 worktree 未被误标 orphaned
        assert.equal(rig.worktrees.getById(gitErrWt.id)?.status, 'ready');
        // p_good 的恢复与自动清理照常完成
        assert.deepEqual(wtReport.recoveredReadyFromCreating, ['wt_good_cre']);
        assert.equal(rig.worktrees.getById('wt_good_cre')?.status, 'ready');
        assert.equal(wtReport.orphanedDiskWorktrees.length, 1);
        assert.equal(path.resolve(wtReport.orphanedDiskWorktrees[0].path), path.resolve(goodOrphanPath));
        assert.equal(rig.worktrees.getById(goodMergedWt.id)?.status, 'removed');

        await realGit.worktreeRemove(goodRepo, goodOrphanPath);
      } finally {
        await rig.close();
      }
    });
  });

  test(`[${driver}] R7 删除退避新语义：EPERM 兜底保持 removing 不抛、并发删除互斥`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const dataDir = path.join(tmp, 'data');
      initRepo(repo, 'main');

      const realGit = await createGitService();
      let gitRemoveCount = 0;
      const lockedGit = Object.create(realGit) as GitService;
      lockedGit.worktreeRemove = async () => {
        gitRemoveCount += 1;
        await sleep(20);
        throw new GitError('EPERM: locked');
      };

      let currentMs = Date.parse('2026-11-27T12:00:00.000Z');
      let failNative = true;
      const customRmSync: typeof fs.rmSync = (target, opts) => {
        if (failNative) {
          const e = new Error('EPERM: native unlink failed') as NodeJS.ErrnoException;
          e.code = 'EPERM';
          throw e;
        }
        return fs.rmSync(target, opts);
      };

      const rig = createRig(dataDir, driver, {
        withAdapter: false,
        git: lockedGit,
        worktreeRetryDelaysMs: [10, 20],
        now: () => new Date(currentMs),
        rmSyncFn: customRmSync,
      });
      const scheduler = new WorktreeRemovalScheduler({
        service: rig.worktrees,
        retryDelaysMs: [10, 20],
        now: () => new Date(currentMs),
      });

      try {
        seedProjectGoalTasks(rig.db, repo, ['t_wt']);
        const { worktree } = await rig.worktrees.ensureForTask({
          projectId: 'p1',
          projectSlug: 'nexus',
          repoPath: repo,
          taskId: 't_wt',
          taskShort: 'wt',
          goalId: 'g1',
        });

        // 并发调用 remove：同一时刻只执行一次 git worktree remove，第二次立即返回 removing
        const [rA, rB] = await Promise.all([
          rig.worktrees.remove({ id: worktree.id, repoPath: repo }),
          rig.worktrees.remove({ id: worktree.id, repoPath: repo }),
        ]);
        assert.equal(gitRemoveCount, 1);
        assert.equal(rA.status, 'removing');
        assert.equal(rB.status, 'removing');

        // 推进第 1 次重试（+10ms）
        currentMs += 10;
        const step1 = await scheduler.runDue();
        assert.equal(step1.length, 1);
        assert.equal(step1[0].status, 'removing');
        assert.equal(step1[0].attempts, 2);

        // 推进第 2 次重试（+20ms）：用尽退避进入原生删除，但 rmSync 抛 EPERM → 不抛错，保持 removing 并记 lastError
        currentMs += 20;
        const step2 = await scheduler.runDue();
        assert.equal(step2.length, 1);
        assert.equal(step2[0].status, 'removing');
        assert.equal(step2[0].usedNativeFallback, true);
        assert.equal(step2[0].pruned, false);
        const midRow = rig.worktrees.getById(worktree.id)!;
        assert.equal(midRow.status, 'removing');
        assert.match(midRow.lastError ?? '', /EPERM/);

        // 解除文件锁后下一轮调度（+20ms）完成原生删除 + prune → removed
        failNative = false;
        currentMs += 20;
        const step3 = await scheduler.runDue();
        assert.equal(step3.length, 1);
        assert.equal(step3[0].status, 'removed');
        assert.equal(step3[0].pruned, true);
        assert.equal(rig.worktrees.getById(worktree.id)?.status, 'removed');
        assert.equal(fs.existsSync(worktree.path), false);
      } finally {
        await scheduler.stop();
        await rig.close();
      }
    });
  });

  test(`[${driver}] R8 S-13 收紧判定：仅 outcome=interrupted 可续接；outcome=failed/cancelled 不阻止自动清理`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const dataDir = path.join(tmp, 'data');
      const sha = initRepo(repo, 'main');
      const fixedNow = new Date('2026-11-27T12:00:00.000Z');
      const rig = createRig(dataDir, driver, {
        withAdapter: false,
        now: () => fixedNow,
        supportsResume: (id) => id === 'claude-code',
      });

      try {
        seedProjectGoalTasks(rig.db, repo, ['t_int', 't_fail', 't_cancel']);
        const wtInt = (
          await rig.worktrees.ensureForTask({ projectId: 'p1', projectSlug: 'nexus', repoPath: repo, taskId: 't_int', taskShort: 'int' })
        ).worktree;
        const wtFail = (
          await rig.worktrees.ensureForTask({ projectId: 'p1', projectSlug: 'nexus', repoPath: repo, taskId: 't_fail', taskShort: 'fail' })
        ).worktree;
        const wtCancel = (
          await rig.worktrees.ensureForTask({ projectId: 'p1', projectSlug: 'nexus', repoPath: repo, taskId: 't_cancel', taskShort: 'cancel' })
        ).worktree;

        const tenDaysAgo = '2026-11-17T12:00:00.000Z';
        rig.db.prepare("UPDATE worktrees SET status = 'merged'").run();

        for (const [idx, tId] of ['t_int', 't_fail', 't_cancel'].entries()) {
          rig.db
            .prepare(
              `INSERT INTO merges (id, task_id, target_branch, strategy, status, merge_commit, created_at, finished_at)
               VALUES (?, ?, 'main', 'merge', 'succeeded', ?, ?, ?)`
            )
            .run(`m_${idx}`, tId, sha, tenDaysAgo, tenDaysAgo);
        }

        rig.db
          .prepare(
            `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, outcome, commit_ref, session_ref, worktree_id, queued_at, created_at, updated_at)
             VALUES
               ('r_int', 't_int', 'g1', 'claude-code', '已终止', 'interrupted', ?, 'sess-int', ?, ?, ?, ?),
               ('r_fail', 't_fail', 'g1', 'claude-code', '已终止', 'failed', ?, 'sess-fail', ?, ?, ?, ?),
               ('r_cancel', 't_cancel', 'g1', 'claude-code', '已终止', 'cancelled', ?, 'sess-cancel', ?, ?, ?, ?)`
          )
          .run(
            sha, wtInt.id, tenDaysAgo, tenDaysAgo, tenDaysAgo,
            sha, wtFail.id, tenDaysAgo, tenDaysAgo, tenDaysAgo,
            sha, wtCancel.id, tenDaysAgo, tenDaysAgo, tenDaysAgo
          );

        assert.equal(rig.worktrees.hasResumableInterruptedRun(wtInt.id), true);
        assert.equal(rig.worktrees.hasResumableInterruptedRun(wtFail.id), false);
        assert.equal(rig.worktrees.hasResumableInterruptedRun(wtCancel.id), false);

        const cleaned = await rig.worktrees.autoCleanMerged({ retentionDays: 7 });
        const byTask = new Map(cleaned.map((c) => [c.taskId, c]));
        assert.equal(byTask.get('t_int')?.action, 'skipped');
        assert.equal(fs.existsSync(wtInt.path), true);

        assert.equal(byTask.get('t_fail')?.action, 'removed');
        assert.equal(fs.existsSync(wtFail.path), false);

        assert.equal(byTask.get('t_cancel')?.action, 'removed');
        assert.equal(fs.existsSync(wtCancel.path), false);
      } finally {
        await rig.close();
      }
    });
  });

  test(`[${driver}] R10 启动顺序：reconcile 完成与调度器启动在 listen 之前`, async () => {
    await withTempDir(async (tmp) => {
      const dataDir = path.join(tmp, 'data');
      const rig = createRig(dataDir, driver, { withAdapter: false });
      const scheduler = new WorktreeRemovalScheduler({ service: rig.worktrees });
      const order: string[] = [];

      const origStart = scheduler.start.bind(scheduler);
      scheduler.start = () => {
        order.push('scheduler.start');
        origStart();
      };

      try {
        await prepareServerBeforeListen({
          config: rig.config,
          db: rig.db,
          outbox: rig.outbox,
          runs: rig.runs,
          worktrees: rig.worktrees,
          removalScheduler: scheduler,
          checkGitFn: async () => {
            order.push('checkGit');
            return { ok: true, version: '2.53.0', warning: null, git: null };
          },
          reconcileExtra: {
            reconcilePidsFn: async () => {
              order.push('reconcile');
              return [];
            },
          },
          log: () => {},
        });
        order.push('listen');

        assert.deepEqual(order, ['checkGit', 'reconcile', 'scheduler.start', 'listen']);
        assert.equal(scheduler.running, true);
      } finally {
        await scheduler.stop();
        await rig.close();
      }
    });
  });
}

test('R4 pid 记录与 runs.pid 写库集成：reconcile 结束真实进程树 0 残留，哈希不匹配只删文件', { skip: !IS_WINDOWS }, async () => {
  await withTempDir(async (tmp) => {
    const repo = path.join(tmp, 'repo');
    const dataDir = path.join(tmp, 'data');
    const sha = initRepo(repo, 'main');
    const rig = createRig(dataDir, drivers[0], { withAdapter: false });
    const manager = new ProcessManager({
      dataDir,
      procguardPath: PROC_GUARD,
      db: rig.db,
    });

    const agentsToCleanup: Awaited<ReturnType<ProcessManager['spawnAgent']>>[] = [];
    try {
      seedProjectGoalTasks(rig.db, repo, ['t1']);
      const now = '2026-11-27T10:00:00.000Z';
      rig.db
        .prepare(
          `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, queued_at, started_at, created_at, updated_at)
           VALUES
             ('run_pid_match', 't1', 'g1', 'fake', '运行中', ?, ?, ?, ?, ?),
             ('run_pid_mismatch', 't1', 'g1', 'fake', '运行中', ?, ?, ?, ?, ?)`
        )
        .run(sha, now, now, now, now, sha, now, now, now, now);

      const logMatch = path.join(tmp, 'pids-match.log');
      const agentMatch = await manager.spawnAgent({
        runId: 'run_pid_match',
        command: process.execPath,
        args: [FAKE_AGENT, '--pid-log', logMatch, '--tree', '--hold'],
        cwd: ROOT,
      });
      agentsToCleanup.push(agentMatch);
      await waitFor(() => readLoggedPids(logMatch).length >= 4, 15_000, 'match 进程树 4 个进程启动');
      const matchPids = readLoggedPids(logMatch);

      // runs.pid 写库集成断言
      const dbPidMatch = rig.db.prepare('SELECT pid FROM runs WHERE id = ?').get<{ pid: number | null }>('run_pid_match')?.pid;
      assert.equal(Number(dbPidMatch), agentMatch.pid);

      const logMismatch = path.join(tmp, 'pids-mismatch.log');
      const agentMismatch = await manager.spawnAgent({
        runId: 'run_pid_mismatch',
        command: process.execPath,
        args: [FAKE_AGENT, '--pid-log', logMismatch, '--tree', '--hold'],
        cwd: ROOT,
      });
      agentsToCleanup.push(agentMismatch);
      await waitFor(() => readLoggedPids(logMismatch).length >= 4, 15_000, 'mismatch 进程树 4 个进程启动');
      const mismatchPids = readLoggedPids(logMismatch);

      // 篡改 mismatch 的 commandHash，模拟 PID 复用场景
      const mismatchFile = pidFilePath(dataDir, 'run_pid_mismatch');
      const parsed = JSON.parse(fs.readFileSync(mismatchFile, 'utf8')) as { commandHash: string };
      parsed.commandHash = '0'.repeat(64);
      fs.writeFileSync(mismatchFile, `${JSON.stringify(parsed, null, 2)}\n`);

      const reconcileStartedAt = Date.now();
      const report = await reconcile({
        db: rig.db,
        config: rig.config,
        outbox: rig.outbox,
        runs: rig.runs,
        worktrees: rig.worktrees,
      });
      const reconcileMs = Date.now() - reconcileStartedAt;
      const stepStatuses = {
        process: report.steps.process.status,
        runs: report.steps.runs.status,
        queue: report.steps.queue.status,
        worktree: report.steps.worktree.status,
        outbox: report.steps.outbox.status,
        gateway: report.steps.gateway.status,
      };
      console.log(`[R4 diag] reconcile ms=${reconcileMs} steps=${JSON.stringify(stepStatuses)}`);
      assert.equal(
        report.hasFailure,
        false,
        `R4 reconcile hasFailure; steps=${JSON.stringify(report.steps)}`
      );
      assert.equal(report.steps.process.status, 'ok');
      assert.equal(report.steps.process.data?.killed, 1);
      assert.equal(report.steps.process.data?.cleaned, 1);
      assert.equal(report.steps.process.data?.leftover, 0);

      // match 整棵树经 CIM 复核 0 残留，pid 文件已清理
      assert.equal(fs.existsSync(pidFilePath(dataDir, 'run_pid_match')), false);
      await waitFor(() => matchPids.every((pid) => !isPidAlive(pid)), 15_000, 'match 进程树退出');
      const aliveMatch = listWindowsProcesses()
        .filter((row) => matchPids.includes(row.pid))
        .map((row) => row.pid);
      console.log(`[CIM R4] match 残留查询 pids=${JSON.stringify(matchPids)} -> ${JSON.stringify(aliveMatch)}`);
      assert.deepEqual(aliveMatch, []);

      // mismatch 只删 pid 文件，进程仍存活
      assert.equal(fs.existsSync(mismatchFile), false);
      assert.equal(isPidAlive(agentMismatch.pid), true);

      // 测试收尾清理 mismatch 进程树
      await agentMismatch.forceKill();
      await agentMismatch.exited;
      await waitFor(() => mismatchPids.every((pid) => !isPidAlive(pid)), 15_000, 'mismatch 进程树清理');
    } finally {
      for (const a of agentsToCleanup) {
        if (a.child.exitCode === null) {
          await a.forceKill().catch(() => {});
          await Promise.race([a.exited, sleep(5_000)]);
        }
      }
      await rig.close();
    }
  });
});

test(
  'RD1-A 进程遗留可见但不阻塞：leftover 计入 process.data 与 summary',
  { skip: drivers.length === 0 },
  async () => {
    await withTempDir(async (tmp) => {
      const dataDir = path.join(tmp, 'data');
      const repo = path.join(tmp, 'repo');
      fs.mkdirSync(repo, { recursive: true });
      initRepo(repo, 'main');
      const rig = createRig(dataDir, drivers[0], { withAdapter: false });

      try {
        seedProjectGoalTasks(rig.db, repo, ['t_leftover']);
        const report = await reconcile({
          db: rig.db,
          config: rig.config,
          outbox: rig.outbox,
          runs: rig.runs,
          worktrees: rig.worktrees,
          reconcilePidsFn: async () => [
            {
              runId: 'r_leftover',
              pid: 1234,
              action: 'leftover',
              reason: 'root 身份未知（启动时未取得 createdAt）',
            },
          ],
        });

        assert.equal(report.steps.process.status, 'ok');
        assert.equal(report.steps.process.data?.total, 1);
        assert.equal(report.steps.process.data?.leftover, 1);
        assert.equal(report.steps.process.data?.killed, 0);
        assert.equal(report.steps.process.data?.cleaned, 0);
        assert.equal(report.blocking, false, 'leftover 不得阻塞启动');
        assert.equal(report.hasFailure, false, 'leftover 不计为失败');
        assert.match(formatReconcileSummary(report), /leftover=1/);
      } finally {
        await rig.close();
      }
    });
  }
);
