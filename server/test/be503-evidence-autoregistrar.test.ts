import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SqliteDriverPreference } from '../config';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { EventHub } from '../events/eventHub';
import { createOutbox, type Outbox } from '../events/outbox';
import { appendStateEvent } from '../events/stateEvents';
import { createGitService, type GitService } from '../git';
import { LOCAL_USER } from '../services/actor';
import { createDomainService, type DomainService } from '../services/domainService';
import { createEvidenceService, sha256Hex, type EvidenceService } from '../services/evidenceService';
import {
  RUN_TERMINAL_EVENT_TYPES,
  createEvidenceAutoRegistrar,
  type EvidenceAutoRegistrar,
  type MergeDiffInput,
} from '../services/evidenceAutoRegistrar';
import {
  createMergeService,
  type HooksProbe,
  type MergeExecutionResult,
  type MergeService,
} from '../services/mergeService';
import type { WorktreeDto } from '../worktree';
import { removeTempDirWithRetry } from './helpers';

const DRIVER: SqliteDriverPreference =
  process.env.NEXUS_SQLITE_DRIVER === 'node:sqlite' ? 'node:sqlite' : 'auto';
const TASK_ID = 'task-be503';
const GOAL_ID = 'goal-be503';
const PROJECT_ID = 'proj-be503';
const WORKTREE_ID = 'wt-be503';
const APPROVAL_ID = 'app-be503';
const MERGE_ID = 'merge-be503';
const RUN_ID = 'run-be503';
const REPO_PATH = 'C:/repo-be503';
const NOW = '2026-12-11T00:00:00.000Z';
const PATCH = 'diff --git a/feature.txt b/feature.txt\nnew file mode 100644\n--- /dev/null\n+++ b/feature.txt\n@@ -0,0 +1 @@\n+feature\n';

function seedBase(db: SqlDatabase): void {
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'BE503 Repo', ?, 0, 'main', 'base000', 'main', 'base000', ?, ?)`
  ).run(PROJECT_ID, REPO_PATH, NOW, NOW);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, created_at, updated_at)
     VALUES (?, ?, 'BE503', 'evidence', 'single', 'codex', 'fake-model', 'single', 'codex', 'idle', 'single', ?, ?)`
  ).run(GOAL_ID, PROJECT_ID, NOW, NOW);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
     VALUES (?, ?, ?, '503', 'BE-503 存证自动登记', '进行中', 'nexus/be503', ?, ?)`
  ).run(TASK_ID, GOAL_ID, PROJECT_ID, NOW, NOW);
  db.prepare(
    `INSERT INTO worktrees
      (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, head_commit, status, dirty, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'C:/wt-be503', 'nexus/be503', 'refs/heads/main', 'base000', 'source0', 'ready', 0, ?, ?)`
  ).run(WORKTREE_ID, TASK_ID, GOAL_ID, PROJECT_ID, NOW, NOW);
}

function seedRun(
  db: SqlDatabase,
  id: string,
  outcome: 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'interrupted' | 'start_failed',
  status: '已完成' | '已终止'
): void {
  db.prepare(
    `INSERT INTO runs
      (id, task_id, goal_id, adapter_id, status, outcome, commit_ref, priority, exit_code, model,
       total_tokens, duration_ms, queued_at, started_at, ended_at, version, created_at, updated_at)
     VALUES (?, ?, ?, 'fake', ?, ?, 'source0', 0, 0, 'fake-model', 12, 1000, ?, ?, ?, 1, ?, ?)`
  ).run(id, TASK_ID, GOAL_ID, status, outcome, NOW, NOW, NOW, NOW, NOW);
}

function seedApproval(db: SqlDatabase): void {
  db.prepare(
    `INSERT INTO approvals
      (id, goal_id, task_id, title, type, requester_actor_type, requester_id, requester_name, project_name,
       status, action_summary, impacts_json, evidence_summary_json, reason, validity_note, commit_hash,
       action_kind, command_text, revision, decision_comment, decided_by, decided_at, version, created_at, updated_at)
     VALUES (?, ?, ?, '合并任务「BE-503」到 main', '敏感发布', 'USER', 'local-user', '本机用户', 'BE503 Repo',
       '已批准', 'git merge --no-ff nexus/be503', '[]', '[]', '', '', 'source0',
       'merge', 'git merge --no-ff nexus/be503', 1, '同意合并', 'local-user', ?, 1, ?, ?)`
  ).run(APPROVAL_ID, GOAL_ID, TASK_ID, NOW, NOW, NOW);
}

function seedMerge(db: SqlDatabase): void {
  db.prepare(
    `INSERT INTO merges
      (id, task_id, approval_id, target_branch, source_branch, strategy, status, merge_commit,
       expected_target_head, expected_source_head, pre_merge_ref, created_at, finished_at)
     VALUES (?, ?, ?, 'main', 'nexus/be503', 'merge', 'succeeded', 'mergecommit',
       'base000', 'source0', 'refs/nexus/pre-merge/task-be503', ?, ?)`
  ).run(MERGE_ID, TASK_ID, APPROVAL_ID, NOW, NOW);
}

function emit(db: SqlDatabase, table: string, aggregateId: string, eventType: string): void {
  db.transaction(() => {
    appendStateEvent(db, table, { aggregateId, eventType, actorType: 'SYSTEM' });
  });
}

interface RegistrarRig {
  db: SqlDatabase;
  hub: EventHub;
  outbox: Outbox;
  evidence: EvidenceService;
  registrar: EvidenceAutoRegistrar;
}

function createRegistrarRig(
  options: { diffReader?: (input: MergeDiffInput) => Promise<string>; db?: SqlDatabase } = {}
): RegistrarRig {
  const db = options.db ?? openDatabase(':memory:', DRIVER);
  runMigrations(db);
  seedBase(db);
  const hub = new EventHub(db);
  const outbox = createOutbox(db, hub);
  const evidence = createEvidenceService(db);
  const registrar = createEvidenceAutoRegistrar({
    db,
    hub,
    evidence,
    ...(options.diffReader ? { diffReader: options.diffReader } : {}),
    now: () => Date.parse('2026-12-11T01:00:00.000Z'),
  });
  return { db, hub, outbox, evidence, registrar };
}

function evidenceRows(db: SqlDatabase): any[] {
  return db.prepare('SELECT id, run_id, name, type, sha256, content FROM evidence ORDER BY type, name').all<any>();
}

test('[BE-503] 六种运行终态事件自动登记运行报告，哈希由服务端计算', async () => {
  const rig = createRegistrarRig();
  try {
    rig.registrar.start();
    const cases: {
      eventType: (typeof RUN_TERMINAL_EVENT_TYPES)[number];
      outcome: 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'interrupted' | 'start_failed';
      status: '已完成' | '已终止';
    }[] = [
      { eventType: 'run.succeeded', outcome: 'succeeded', status: '已完成' },
      { eventType: 'run.failed', outcome: 'failed', status: '已终止' },
      { eventType: 'run.cancelled', outcome: 'cancelled', status: '已终止' },
      { eventType: 'run.timeout', outcome: 'timeout', status: '已终止' },
      { eventType: 'run.interrupted', outcome: 'interrupted', status: '已终止' },
      { eventType: 'run.start_failed', outcome: 'start_failed', status: '已终止' },
    ];
    cases.forEach((item, index) => {
      const runId = `run-terminal-${index}`;
      seedRun(rig.db, runId, item.outcome, item.status);
      emit(rig.db, 'run_state_events', runId, item.eventType);
    });

    assert.equal(await rig.registrar.flush(), 6);
    const rows = evidenceRows(rig.db);
    assert.equal(rows.length, 6);
    for (const row of rows) {
      assert.equal(row.type, '运行报告');
      assert.equal(row.sha256, sha256Hex(row.content));
      const report = JSON.parse(row.content);
      assert.equal(report.kind, 'run-report');
      assert.equal(report.runId, row.run_id);
      assert.equal(report.rawOutput, `runs/${row.run_id}/stdout.jsonl`);
      assert.equal(report.generatedAt, '2026-12-11T01:00:00.000Z');
    }
    assert.deepEqual(
      rows.map((r) => JSON.parse(r.content).outcome).sort(),
      cases.map((c) => c.outcome).sort()
    );
    assert.equal(
      rig.db.prepare('SELECT COUNT(*) AS n FROM evidence_auto_registrations').get<{ n: number }>()?.n,
      6
    );
  } finally {
    rig.registrar.stop();
    rig.db.close();
  }
});

test('[BE-503] 合并完成事件回读数据库，登记代码 Diff、运行报告与审批记录', async () => {
  const diffInputs: MergeDiffInput[] = [];
  const rig = createRegistrarRig({
    diffReader: async (input) => {
      diffInputs.push(input);
      return PATCH;
    },
  });
  try {
    seedRun(rig.db, RUN_ID, 'succeeded', '已完成');
    seedApproval(rig.db);
    seedMerge(rig.db);
    rig.db.prepare("UPDATE tasks SET status = '已完成' WHERE id = ?").run(TASK_ID);
    rig.db.prepare("UPDATE worktrees SET status = 'merged' WHERE id = ?").run(WORKTREE_ID);
    rig.registrar.start();

    emit(rig.db, 'worktree_state_events', WORKTREE_ID, 'worktree.merged');
    assert.equal(await rig.registrar.flush(), 1);

    const rows = evidenceRows(rig.db);
    assert.equal(rows.length, 3);
    const byType = new Map(rows.map((row) => [row.type, row]));
    const diff = byType.get('代码Diff');
    const report = byType.get('运行报告');
    const approval = byType.get('审批记录');
    assert.ok(diff && report && approval);
    assert.equal(diff!.content, PATCH);
    assert.equal(diff!.sha256, sha256Hex(PATCH));
    assert.equal(diff!.run_id, RUN_ID);
    assert.equal(report!.sha256, sha256Hex(report!.content));
    assert.equal(approval!.sha256, sha256Hex(approval!.content));
    assert.deepEqual(diffInputs, [{ repoPath: REPO_PATH, baseCommit: 'base000', headCommit: 'mergecommit' }]);

    const approvalSnapshot = JSON.parse(approval!.content);
    assert.equal(approvalSnapshot.kind, 'approval-record');
    assert.equal(approvalSnapshot.approvalId, APPROVAL_ID);
    assert.equal(approvalSnapshot.mergeId, MERGE_ID);
    assert.equal(approvalSnapshot.decidedBy, 'local-user');
    assert.equal(approvalSnapshot.decidedAt, NOW);
    assert.equal(approvalSnapshot.decisionComment, '同意合并');
    assert.equal(approvalSnapshot.revision, 1);

    // 审批记录类型可登记、可按类型查询
    const page = rig.evidence.list(
      { type: '审批记录', taskId: TASK_ID },
      { page: 1, pageSize: 10, order: 'DESC', sortColumn: 'e.updated_at' }
    );
    assert.equal(page.total, 1);
    assert.equal(page.items[0].type, '审批记录');
    assert.equal(rig.evidence.get(approval!.id).type, '审批记录');

    const ledger = rig.db
      .prepare('SELECT source_type, source_id, evidence_kind FROM evidence_auto_registrations ORDER BY source_type')
      .all<any>();
    assert.deepEqual(
      ledger.map((row) => `${row.source_type}:${row.source_id}:${row.evidence_kind}`),
      [
        `approval_decided:${APPROVAL_ID}:r1:审批记录`,
        `merge_succeeded:${MERGE_ID}:代码Diff`,
        `run_terminal:${RUN_ID}:运行报告`,
      ]
    );
  } finally {
    rig.registrar.stop();
    rig.db.close();
  }
});

test('[BE-503] 同一事件与同一来源重复触发：不重复插入存证或状态事件', async () => {
  const rig = createRegistrarRig({ diffReader: async () => PATCH });
  try {
    seedRun(rig.db, RUN_ID, 'succeeded', '已完成');
    seedApproval(rig.db);
    seedMerge(rig.db);
    rig.registrar.start();

    emit(rig.db, 'run_state_events', RUN_ID, 'run.succeeded');
    emit(rig.db, 'worktree_state_events', WORKTREE_ID, 'worktree.merged');
    await rig.registrar.flush();
    assert.equal(evidenceRows(rig.db).length, 3);

    emit(rig.db, 'run_state_events', RUN_ID, 'run.succeeded');
    emit(rig.db, 'worktree_state_events', WORKTREE_ID, 'worktree.merged');
    await rig.registrar.flush();
    const rows = evidenceRows(rig.db);
    assert.equal(rows.length, 3);
    assert.equal(
      rig.db.prepare('SELECT COUNT(*) AS n FROM evidence_auto_registrations').get<{ n: number }>()?.n,
      3
    );
    for (const row of rows) {
      assert.equal(
        rig.db
          .prepare('SELECT COUNT(*) AS n FROM evidence_state_events WHERE aggregate_id = ?')
          .get<{ n: number }>(row.id)?.n,
        1
      );
    }
  } finally {
    rig.registrar.stop();
    rig.db.close();
  }
});

test('[BE-503] stop 解除订阅并阻止已排队回调访问数据库', async () => {
  const realDb = openDatabase(':memory:', DRIVER);
  let dbAccess = 0;
  const countedDb = new Proxy(realDb, {
    get(target, prop, receiver) {
      if (prop === 'prepare') {
        return (sql: string) => {
          dbAccess += 1;
          return target.prepare(sql);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as SqlDatabase;

  const schedulerRef: { scheduled: (() => void) | null } = { scheduled: null };
  let cleared = 0;
  const rig = createRegistrarRig({
    db: realDb,
    diffReader: async () => PATCH,
  });
  const registrar = createEvidenceAutoRegistrar({
    db: countedDb,
    hub: rig.hub,
    evidence: rig.evidence,
    now: () => Date.parse(NOW),
    setTimeoutFn: (fn) => {
      schedulerRef.scheduled = fn;
      return 1 as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: () => {
      cleared += 1;
    },
  });
  try {
    seedRun(realDb, RUN_ID, 'succeeded', '已完成');
    registrar.start();
    emit(realDb, 'run_state_events', RUN_ID, 'run.succeeded');
    assert.ok(schedulerRef.scheduled, '事件到达后应排队一个回调');

    registrar.stop();
    assert.equal(registrar.running, false);
    assert.equal(cleared, 1);
    assert.equal(dbAccess, 0);

    const queued = schedulerRef.scheduled!;
    schedulerRef.scheduled = null;
    queued();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(dbAccess, 0, 'stop 后已排队回调不得访问数据库');

    emit(realDb, 'run_state_events', RUN_ID, 'run.succeeded');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(dbAccess, 0, 'stop 后解除订阅，新事件不得再入队');
    assert.equal(evidenceRows(realDb).length, 0);
  } finally {
    registrar.stop();
    realDb.close();
  }
});

const SOURCE_BRANCH = 'nexus/be503-merge';

function rawGit(cwd: string, args: string[]): string {
  return execFileSync('git', ['--no-pager', '-c', 'core.longpaths=true', '-c', 'core.quotepath=false', ...args], {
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

function writeFile(base: string, relPath: string, content: string): void {
  const full = path.join(base, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function getWorktree(db: SqlDatabase, taskId: string): WorktreeDto | null {
  const row = db.prepare('SELECT * FROM worktrees WHERE task_id = ?').get<any>(taskId);
  if (!row) return null;
  return {
    id: row.id,
    taskId: row.task_id,
    goalId: row.goal_id,
    projectId: row.project_id,
    path: row.path,
    branch: row.branch,
    baseRef: row.base_ref,
    baseCommit: row.base_commit,
    headCommit: row.head_commit,
    status: row.status,
    dirty: Number(row.dirty) === 1,
    removalAttempts: Number(row.removal_attempts),
    lastError: row.last_error,
    version: Number(row.version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface MergeRig {
  root: string;
  repo: string;
  worktreePath: string;
  db: SqlDatabase;
  domain: DomainService;
  merges: MergeService;
}

async function createMergeRig(onMergeSucceeded?: (result: MergeExecutionResult) => void): Promise<MergeRig> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-be503-merge-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  rawGit(repo, ['init', '-b', 'main']);
  rawGit(repo, ['config', 'user.email', 'be503@nexus.local']);
  rawGit(repo, ['config', 'user.name', 'BE503 Tester']);
  rawGit(repo, ['config', 'core.autocrlf', 'false']);
  writeFile(repo, 'README.md', 'base\n');
  rawGit(repo, ['add', '-A']);
  rawGit(repo, ['commit', '-m', 'base']);
  const base = rawGit(repo, ['rev-parse', 'HEAD']).trim();

  const worktreePath = path.join(root, 'worktree');
  rawGit(repo, ['worktree', 'add', '-b', SOURCE_BRANCH, worktreePath, base]);
  rawGit(worktreePath, ['config', 'user.email', 'be503@nexus.local']);
  rawGit(worktreePath, ['config', 'user.name', 'BE503 Tester']);
  writeFile(worktreePath, 'feature.txt', 'feature\n');
  rawGit(worktreePath, ['add', '-A']);
  rawGit(worktreePath, ['commit', '-m', 'source']);
  const sourceHead = rawGit(worktreePath, ['rev-parse', 'HEAD']).trim();

  const db = openDatabase(':memory:', DRIVER);
  runMigrations(db);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'BE503 Merge', ?, 1, 'main', ?, 'main', ?, ?, ?)`
  ).run(PROJECT_ID, repo, base, base, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, created_at, updated_at)
     VALUES (?, ?, 'BE503', 'merge', 'single', 'codex', 'fake-model', 'single', 'codex', 'idle', 'single', ?, ?)`
  ).run(GOAL_ID, PROJECT_ID, now, now);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
     VALUES (?, ?, ?, '503', 'BE-503 合并', '待审批', ?, ?, ?)`
  ).run(TASK_ID, GOAL_ID, PROJECT_ID, SOURCE_BRANCH, now, now);
  db.prepare(
    `INSERT INTO worktrees
      (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, head_commit, status, dirty, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'refs/heads/main', ?, ?, 'ready', 0, ?, ?)`
  ).run(WORKTREE_ID, TASK_ID, GOAL_ID, PROJECT_ID, worktreePath, SOURCE_BRANCH, base, sourceHead, now, now);
  db.prepare(
    `INSERT INTO changes
      (id, task_id, goal_id, run_id, base_commit, head_commit, file_path, old_path, change_type, additions, deletions,
       size_bytes, is_large, status, created_at)
     VALUES ('chg-be503', ?, ?, NULL, ?, ?, 'feature.txt', NULL, 'added', 1, 0, NULL, 0, 'pending', ?)`
  ).run(TASK_ID, GOAL_ID, base, sourceHead, now);

  const git: GitService = await createGitService();
  let merges!: MergeService;
  const domain = createDomainService(db, {
    triggerMerge: async (approvalId, actor) => merges.executeApprovedMerge(approvalId, actor),
  });
  const hooksProbe: HooksProbe = async () => ({ entries: [], issues: [], highRisk: false });
  merges = createMergeService({
    db,
    git,
    domain,
    worktrees: { getByTaskId: (taskId) => getWorktree(db, taskId) },
    hooksProbe,
    ...(onMergeSucceeded ? { onMergeSucceeded } : {}),
  });
  return { root, repo, worktreePath, db, domain, merges };
}

async function closeMergeRig(rig: MergeRig): Promise<void> {
  rig.db.close();
  try {
    rawGit(rig.repo, ['worktree', 'remove', '--force', rig.worktreePath]);
  } catch {
    /* 临时目录整体删除即可 */
  }
  await removeTempDirWithRetry(rig.root, 'be503-evidence-autoregistrar.test');
}

test('[BE-503] mergeService 不传回调时原合并逻辑不变', async () => {
  const rig = await createMergeRig();
  try {
    const request = await rig.merges.requestMerge(TASK_ID, LOCAL_USER);
    const decided = await rig.domain.decideApprovalWithSideEffects(
      request.approvalId,
      { decision: '已批准', expectedVersion: 1 },
      LOCAL_USER
    );
    const executed = decided.merge as MergeExecutionResult;
    assert.equal(executed.status, 'succeeded');
    assert.equal(executed.taskStatus, '已完成');
    assert.equal(rawGit(rig.repo, ['rev-parse', 'HEAD']).trim(), executed.mergeCommit);
    assert.equal(rig.db.prepare('SELECT status FROM tasks WHERE id = ?').get<any>(TASK_ID).status, '已完成');
    assert.equal(rig.db.prepare('SELECT status FROM worktrees WHERE id = ?').get<any>(WORKTREE_ID).status, 'merged');
  } finally {
    await closeMergeRig(rig);
  }
});

test('[BE-503] mergeService 成功合并后调用可选回调，默认路径之外无额外行为', async () => {
  const calls: MergeExecutionResult[] = [];
  const rig = await createMergeRig((result) => calls.push(result));
  try {
    const request = await rig.merges.requestMerge(TASK_ID, LOCAL_USER);
    const decided = await rig.domain.decideApprovalWithSideEffects(
      request.approvalId,
      { decision: '已批准', expectedVersion: 1 },
      LOCAL_USER
    );
    const executed = decided.merge as MergeExecutionResult;
    assert.equal(calls.length, 1);
    assert.equal(calls[0].mergeId, executed.mergeId);
    assert.equal(calls[0].status, 'succeeded');
    assert.equal(calls[0].mergeCommit, rawGit(rig.repo, ['rev-parse', 'HEAD']).trim());
  } finally {
    await closeMergeRig(rig);
  }
});
