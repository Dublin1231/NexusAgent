import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { isDriverAvailable, openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { DomainError, HTTP_STATUS_BY_CODE } from '../errors';
import { createGitService, type GitService } from '../git';
import { createDomainService, type DomainService } from '../services/domainService';
import {
  MERGE_CONFLICT_OPTIONS,
  createMergeService,
  type HooksProbe,
  type MergeExecutionResult,
  type MergeService,
} from '../services/mergeService';
import { createMergeRouter } from '../routes/mergeRoutes';
import { createDomainRouter } from '../routes/domainRoutes';
import { LOCAL_USER } from '../services/actor';
import type { WorktreeDto } from '../worktree';
import { removeTempDirWithRetry } from './helpers';

const DRIVER = isDriverAvailable('better-sqlite3') ? 'better-sqlite3' : 'node:sqlite';
const TASK_ID = 'task-be502';
const GOAL_ID = 'goal-be502';
const PROJECT_ID = 'proj-be502';
const WORKTREE_ID = 'wt-be502';
const SOURCE_BRANCH = 'nexus/be502';

interface Rig {
  root: string;
  repo: string;
  worktreePath: string;
  base: string;
  sourceHead: string;
  db: SqlDatabase;
  git: GitService;
  domain: DomainService;
  merges: MergeService;
}

interface RigOptions {
  hooksProbe?: HooksProbe;
  strategy?: 'merge' | 'squash';
}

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

function seedDb(db: SqlDatabase, repo: string, worktreePath: string, base: string, sourceHead: string): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'BE502 Repo', ?, 1, 'main', ?, 'main', ?, ?, ?)`
  ).run(PROJECT_ID, repo, base, base, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, created_at, updated_at)
     VALUES (?, ?, 'BE502', 'merge', 'single', 'codex', 'gpt', 'single', 'codex', 'idle', 'single', ?, ?)`
  ).run(GOAL_ID, PROJECT_ID, now, now);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, status, owner_id, branch, created_at, updated_at)
     VALUES (?, ?, ?, '502', 'BE-502 合并', '待审批', '', ?, ?, ?)`
  ).run(TASK_ID, GOAL_ID, PROJECT_ID, SOURCE_BRANCH, now, now);
  db.prepare(
    `INSERT INTO worktrees
      (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, head_commit, status, dirty, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'refs/heads/main', ?, ?, 'ready', 0, ?, ?)`
  ).run(WORKTREE_ID, TASK_ID, GOAL_ID, PROJECT_ID, worktreePath, SOURCE_BRANCH, base, sourceHead, now, now);
  db.prepare(
    `INSERT INTO changes
      (id, task_id, goal_id, run_id, base_commit, head_commit, file_path, old_path, change_type, additions, deletions, size_bytes, is_large, status, created_at)
     VALUES ('chg-be502', ?, ?, NULL, ?, ?, 'feature.txt', NULL, 'added', 1, 0, NULL, 0, 'pending', ?)`
  ).run(TASK_ID, GOAL_ID, base, sourceHead, now);
}

async function createRig(options: RigOptions = {}): Promise<Rig> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-merge-test-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  rawGit(repo, ['init', '-b', 'main']);
  rawGit(repo, ['config', 'user.email', 'merge-tester@nexus.local']);
  rawGit(repo, ['config', 'user.name', 'Nexus Merge Tester']);
  rawGit(repo, ['config', 'core.autocrlf', 'false']);

  writeFile(repo, 'README.md', 'base\n');
  writeFile(repo, 'conflict.txt', 'base\n');
  rawGit(repo, ['add', '-A']);
  rawGit(repo, ['commit', '-m', 'base']);
  const base = rawGit(repo, ['rev-parse', 'HEAD']).trim();

  const worktreePath = path.join(root, 'worktree');
  rawGit(repo, ['worktree', 'add', '-b', SOURCE_BRANCH, worktreePath, base]);
  rawGit(worktreePath, ['config', 'user.email', 'merge-tester@nexus.local']);
  rawGit(worktreePath, ['config', 'user.name', 'Nexus Merge Tester']);
  writeFile(worktreePath, 'feature.txt', 'feature\n');
  writeFile(worktreePath, 'conflict.txt', 'source\n');
  rawGit(worktreePath, ['add', '-A']);
  rawGit(worktreePath, ['commit', '-m', 'source']);
  const sourceHead = rawGit(worktreePath, ['rev-parse', 'HEAD']).trim();

  const db = openDatabase(':memory:', DRIVER);
  runMigrations(db);
  seedDb(db, repo, worktreePath, base, sourceHead);
  if (options.strategy) {
    db.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('mergeStrategy', ?, ?)").run(
      JSON.stringify(options.strategy),
      new Date().toISOString()
    );
  }

  const git = await createGitService();
  let merges!: MergeService;
  const domain = createDomainService(db, {
    triggerMerge: async (approvalId, actor) => merges.executeApprovedMerge(approvalId, actor),
  });
  merges = createMergeService({
    db,
    git,
    domain,
    worktrees: { getByTaskId: (taskId) => getWorktree(db, taskId) },
    hooksProbe: options.hooksProbe,
  });

  return { root, repo, worktreePath, base, sourceHead, db, git, domain, merges };
}

async function closeRig(rig: Rig): Promise<void> {
  rig.db.close();
  try {
    rawGit(rig.repo, ['worktree', 'remove', '--force', rig.worktreePath]);
  } catch {
    /* 临时目录整体删除即可 */
  }
  await removeTempDirWithRetry(rig.root, 'be502-merge.test');
}

function advanceMain(rig: Rig, file = 'main-advanced.txt', content = 'advanced\n'): string {
  writeFile(rig.repo, file, content);
  rawGit(rig.repo, ['add', '-A']);
  rawGit(rig.repo, ['commit', '-m', `advance ${file}`]);
  return rawGit(rig.repo, ['rev-parse', 'HEAD']).trim();
}

async function startMergeServer(merges: MergeService): Promise<{ server: Server; baseUrl: string; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  app.use(createMergeRouter({ merges }));
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (res.headersSent) return;
    const status = err instanceof DomainError ? HTTP_STATUS_BY_CODE[err.code] ?? 500 : 500;
    res.status(status).json({
      code: err instanceof DomainError ? err.code : ApiStatusCode.INTERNAL_ERROR,
      message: err instanceof Error ? err.message : String(err),
      ...(err instanceof DomainError ? err.extra ?? {} : {}),
    });
  });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function startDomainServer(rig: Rig): Promise<{ server: Server; baseUrl: string; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  app.use(createDomainRouter(rig.db, rig.domain, {} as any));
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (res.headersSent) return;
    const status = err instanceof DomainError ? HTTP_STATUS_BY_CODE[err.code] ?? 500 : 500;
    res.status(status).json({
      code: err instanceof DomainError ? err.code : ApiStatusCode.INTERNAL_ERROR,
      message: err instanceof Error ? err.message : String(err),
      ...(err instanceof DomainError ? err.extra ?? {} : {}),
    });
  });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function postJson(baseUrl: string, pathname: string, json: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(baseUrl + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(json),
  });
  return { status: res.status, body: await res.json() };
}

test('[BE-502][AC-15] 正常 --no-ff 合并：重读确认后才完成任务、worktree 与 changes', async () => {
  const rig = await createRig();
  try {
    const request = await rig.merges.requestMerge(TASK_ID, LOCAL_USER);
    assert.equal(request.replayed, false);
    assert.equal(request.approval.actionKind, 'merge');
    assert.equal(request.approval.commitHash, rig.sourceHead);
    assert.equal(request.merge.expectedTargetHead, rig.base);
    assert.equal(request.precheck?.targetHead, rig.base);
    assert.deepEqual(request.precheck?.hooks.issues, []);

    const decided = await rig.domain.decideApprovalWithSideEffects(
      request.approvalId,
      { decision: '已批准', expectedVersion: 1 },
      LOCAL_USER
    );
    const executed = decided.merge as MergeExecutionResult;
    assert.equal(executed.status, 'succeeded');
    assert.equal(executed.taskStatus, '已完成');
    assert.equal(executed.worktreeStatus, 'merged');
    assert.equal(executed.changesMerged, 1);

    const targetHead = rawGit(rig.repo, ['rev-parse', 'HEAD']).trim();
    assert.equal(targetHead, executed.mergeCommit);
    const parents = rawGit(rig.repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(/\s+/);
    assert.equal(parents.length, 3);
    assert.equal(parents[0], executed.mergeCommit);
    assert.ok(parents.includes(rig.sourceHead));
    assert.equal(rawGit(rig.repo, ['rev-parse', 'refs/nexus/pre-merge/task-be502']).trim(), rig.base);
    assert.equal(rawGit(rig.repo, ['status', '--porcelain']).trim(), '');

    const task = rig.db.prepare('SELECT status, progress, latest_commit_hash FROM tasks WHERE id = ?').get<any>(TASK_ID);
    assert.equal(task.status, '已完成');
    assert.equal(Number(task.progress), 100);
    assert.equal(task.latest_commit_hash, executed.mergeCommit);
    const worktree = rig.db.prepare('SELECT status, head_commit FROM worktrees WHERE task_id = ?').get<any>(TASK_ID);
    assert.equal(worktree.status, 'merged');
    assert.equal(worktree.head_commit, rig.sourceHead);
    assert.equal(rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim(), worktree.head_commit);
    assert.equal(rig.db.prepare("SELECT status FROM changes WHERE task_id = ? AND status = 'pending'").get(TASK_ID), undefined);
    assert.equal(rig.db.prepare("SELECT status FROM changes WHERE task_id = ?").get<any>(TASK_ID).status, 'merged');
    const merge = rig.db.prepare('SELECT status, merge_commit, pre_merge_ref FROM merges WHERE id = ?').get<any>(request.mergeId);
    assert.equal(merge.status, 'succeeded');
    assert.equal(merge.merge_commit, executed.mergeCommit);
    assert.equal(merge.pre_merge_ref, 'refs/nexus/pre-merge/task-be502');
    assert.equal(
      rig.db.prepare('SELECT status FROM approvals WHERE id = ?').get<{ status: string }>(request.approvalId)?.status,
      '已批准'
    );
  } finally {
    await closeRig(rig);
  }
});

test('[BE-502][AC-16] 目标分支前进：批准后执行被拒并转冲突，目标分支保持前进后的 HEAD', async () => {
  const rig = await createRig();
  const server = await startDomainServer(rig);
  try {
    const request = await rig.merges.requestMerge(TASK_ID, LOCAL_USER);
    const advancedHead = advanceMain(rig);

    const decided = await postJson(
      server.baseUrl,
      `/api/v1/approvals/${request.approvalId}/decision`,
      { decision: '已批准', expectedVersion: 1 }
    );
    assert.equal(decided.status, 409);
    assert.equal(decided.body.code, ApiStatusCode.MERGE_PRECHECK_FAILED);
    assert.equal(decided.body.reason, 'target-advanced');
    assert.equal(decided.body.mergeId, request.mergeId);

    assert.equal(rawGit(rig.repo, ['rev-parse', 'HEAD']).trim(), advancedHead);
    assert.equal(rig.db.prepare('SELECT status FROM tasks WHERE id = ?').get<any>(TASK_ID).status, '待审批');
    assert.equal(rig.db.prepare('SELECT status FROM worktrees WHERE task_id = ?').get<any>(TASK_ID).status, 'ready');
    assert.equal(rig.db.prepare('SELECT status FROM changes WHERE task_id = ?').get<any>(TASK_ID).status, 'pending');
    const merge = rig.db.prepare('SELECT status, reason FROM merges WHERE id = ?').get<any>(request.mergeId);
    assert.equal(merge.status, 'conflict');
    assert.equal(merge.reason, 'target-advanced');
    assert.equal(rig.db.prepare('SELECT status FROM approvals WHERE id = ?').get<any>(request.approvalId).status, '已批准');
  } finally {
    await server.close();
    await closeRig(rig);
  }
});

test('[BE-502][AC-16] merge-tree 冲突：请求返回 40910、冲突文件和三选项，且不改目标分支', async () => {
  const rig = await createRig();
  try {
    const advancedHead = advanceMain(rig, 'conflict.txt', 'main\n');
    rig.db.prepare('UPDATE worktrees SET base_commit = ? WHERE task_id = ?').run(advancedHead, TASK_ID);
    let conflictExtra: any;

    await assert.rejects(
      () => rig.merges.requestMerge(TASK_ID, LOCAL_USER),
      (err: unknown) => {
        assert.ok(err instanceof DomainError);
        assert.equal(err.code, ApiStatusCode.MERGE_CONFLICT);
        conflictExtra = err.extra;
        assert.ok((err.extra as any)?.conflicts.includes('conflict.txt'));
        assert.equal((err.extra as any)?.options.length, 3);
        return true;
      }
    );

    assert.equal(rawGit(rig.repo, ['rev-parse', 'HEAD']).trim(), advancedHead);
    const merge = rig.db.prepare('SELECT status, reason, conflicts_json FROM merges WHERE id = ?').get<any>(conflictExtra.mergeId);
    assert.equal(merge.status, 'conflict');
    assert.equal(merge.reason, 'merge-tree-conflict');
    assert.ok(JSON.parse(merge.conflicts_json).files.includes('conflict.txt'));
    assert.equal(rig.db.prepare('SELECT status FROM tasks WHERE id = ?').get<any>(TASK_ID).status, '待审批');
    assert.equal(rig.db.prepare('SELECT status FROM worktrees WHERE task_id = ?').get<any>(TASK_ID).status, 'ready');
  } finally {
    await closeRig(rig);
  }
});

test('[BE-502][AC-15] squash：按设置生成单父提交并完成', async () => {
  const rig = await createRig({ strategy: 'squash' });
  try {
    const request = await rig.merges.requestMerge(TASK_ID, LOCAL_USER);
    assert.equal(request.merge.strategy, 'squash');
    const decided = await rig.domain.decideApprovalWithSideEffects(
      request.approvalId,
      { decision: '已批准', expectedVersion: 1 },
      LOCAL_USER
    );
    const executed = decided.merge as MergeExecutionResult;
    assert.equal(executed.status, 'succeeded');

    const parents = rawGit(rig.repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(/\s+/);
    assert.equal(parents.length, 2);
    assert.equal(parents[0], executed.mergeCommit);
    assert.equal(
      rawGit(rig.repo, ['rev-parse', 'HEAD^{tree}']).trim(),
      rawGit(rig.repo, ['rev-parse', `${SOURCE_BRANCH}^{tree}`]).trim()
    );
    assert.equal(rig.db.prepare('SELECT status FROM tasks WHERE id = ?').get<any>(TASK_ID).status, '已完成');
    assert.equal(rig.db.prepare('SELECT status FROM worktrees WHERE task_id = ?').get<any>(TASK_ID).status, 'merged');
  } finally {
    await closeRig(rig);
  }
});

test('[BE-502][AC-15] hooks 三来源：.git/hooks、husky 转发脚本、git config hook.* 均进入审批单', async () => {
  const rig = await createRig();
  try {
    writeFile(rig.repo, '.git/hooks/pre-merge-commit', '#!/bin/sh\necho git-hook\n');
    writeFile(rig.repo, '.husky/pre-commit', '#!/bin/sh\necho husky\n');
    fs.appendFileSync(path.join(rig.repo, '.git/info/exclude'), '\n.husky/\n');
    rawGit(rig.repo, ['config', 'hook.custom.command', 'echo config-hook']);

    const request = await rig.merges.requestMerge(TASK_ID, LOCAL_USER);
    const sources = new Set(request.precheck?.hooks.entries.map((entry) => entry.source));
    assert.ok(sources.has('git-hooks'));
    assert.ok(sources.has('husky'));
    assert.ok(sources.has('git-config'));
    assert.equal(request.precheck?.hooks.issues.length, 0);
    assert.equal(request.precheck?.hooks.highRisk, false);
    assert.ok(request.approval.impacts.some((impact) => impact.detail.includes('pre-merge-commit')));
    assert.ok(request.approval.impacts.some((impact) => impact.detail.includes('.husky')));
    assert.ok(request.approval.impacts.some((impact) => impact.detail.includes('hook.custom.command')));
    assert.equal(
      request.approval.evidenceSummary.find((item) => item.label === 'hooks 三来源读取完成')?.passed,
      true
    );
  } finally {
    await closeRig(rig);
  }
});

test('[BE-502][AC-15] hooks 读取失败：按高危写入审批单但仍可生成待审批记录', async () => {
  const rig = await createRig({
    hooksProbe: async () => {
      throw new Error('EACCES: hooks 读取失败');
    },
  });
  try {
    const request = await rig.merges.requestMerge(TASK_ID, LOCAL_USER);
    assert.equal(request.approval.status, '待审批');
    assert.equal(request.approval.actionKind, 'merge');
    assert.equal(request.precheck?.hooks.highRisk, true);
    assert.equal(request.precheck?.hooks.issues.length, 1);
    assert.equal(
      request.approval.evidenceSummary.find((item) => item.label === 'hooks 三来源读取完成')?.passed,
      false
    );
    assert.ok(request.approval.impacts.some((impact) => impact.detail.includes('读取失败（高危）')));
    assert.equal(rig.db.prepare('SELECT status FROM merges WHERE id = ?').get<any>(request.mergeId).status, 'pending');
  } finally {
    await closeRig(rig);
  }
});

test('[BE-502] 冲突三选项：manual/abandon 更新任务与合并审计状态', async () => {
  const rig = await createRig();
  try {
    const advancedHead = advanceMain(rig, 'conflict.txt', 'main\n');
    rig.db.prepare('UPDATE worktrees SET base_commit = ? WHERE task_id = ?').run(advancedHead, TASK_ID);
    let mergeId = '';
    await assert.rejects(
      () => rig.merges.requestMerge(TASK_ID, LOCAL_USER),
      (err: unknown) => {
        mergeId = (err as DomainError).extra?.mergeId as string;
        return err instanceof DomainError && err.code === ApiStatusCode.MERGE_CONFLICT;
      }
    );

    const manual = rig.merges.resolveConflict(TASK_ID, { mergeId, option: 'manual' }, LOCAL_USER);
    assert.equal(manual.option, 'manual');
    assert.equal(manual.taskStatus, '进行中');
    assert.equal(manual.worktreePath, rig.worktreePath);
    assert.equal(rig.db.prepare('SELECT status FROM tasks WHERE id = ?').get<any>(TASK_ID).status, '进行中');
    assert.equal(rig.db.prepare('SELECT resolved_option FROM merges WHERE id = ?').get<any>(mergeId).resolved_option, 'manual');

    const abandon = rig.merges.resolveConflict(TASK_ID, { mergeId, option: 'abandon' }, LOCAL_USER);
    assert.equal(abandon.status, 'failed');
    const merge = rig.db.prepare('SELECT status, reason, resolved_option FROM merges WHERE id = ?').get<any>(mergeId);
    assert.equal(merge.status, 'failed');
    assert.equal(merge.reason, 'abandoned');
    assert.equal(merge.resolved_option, 'abandon');
    assert.equal(rig.db.prepare('SELECT status FROM worktrees WHERE task_id = ?').get<any>(TASK_ID).status, 'ready');
    assert.equal(rig.db.prepare('SELECT status FROM changes WHERE task_id = ?').get<any>(TASK_ID).status, 'pending');
  } finally {
    await closeRig(rig);
  }
});

test('[BE-502] 冲突解决后重新申请：源分支已包含新目标 HEAD 时按当前 HEAD 重新预检并合并', async () => {
  const rig = await createRig();
  try {
    const advancedHead = advanceMain(rig, 'conflict.txt', 'main\n');
    rig.db.prepare('UPDATE worktrees SET base_commit = ? WHERE task_id = ?').run(advancedHead, TASK_ID);
    await assert.rejects(
      () => rig.merges.requestMerge(TASK_ID, LOCAL_USER),
      (err: unknown) => err instanceof DomainError && err.code === ApiStatusCode.MERGE_CONFLICT
    );

    try {
      rawGit(rig.worktreePath, ['merge', 'main']);
    } catch {
      /* 预期冲突，下面手工解决 */
    }
    writeFile(rig.worktreePath, 'conflict.txt', 'resolved\n');
    rawGit(rig.worktreePath, ['add', '-A']);
    rawGit(rig.worktreePath, ['commit', '-m', 'resolve conflict']);

    rig.db.prepare('UPDATE worktrees SET base_commit = ? WHERE task_id = ?').run(rig.base, TASK_ID);
    const retry = await rig.merges.requestMerge(TASK_ID, LOCAL_USER);
    assert.equal(retry.precheck?.rebased, true);
    assert.equal(retry.merge.expectedTargetHead, advancedHead);
    assert.equal(retry.precheck?.targetHead, advancedHead);
    assert.equal(
      retry.approval.evidenceSummary.find((item) => item.label === '目标分支 HEAD 前进已由源分支包含')?.passed,
      true
    );

    const decided = await rig.domain.decideApprovalWithSideEffects(
      retry.approvalId,
      { decision: '已批准', expectedVersion: 1 },
      LOCAL_USER
    );
    assert.equal((decided.merge as MergeExecutionResult).status, 'succeeded');
    assert.equal(rig.db.prepare('SELECT status FROM tasks WHERE id = ?').get<any>(TASK_ID).status, '已完成');
  } finally {
    await closeRig(rig);
  }
});

test('[RB-2b-i] 两个合并服务并发申请：唯一索引兜底并返回同一张待审批单', async () => {
  const rig = await createRig();
  try {
    const concurrent = createMergeService({
      db: rig.db,
      git: rig.git,
      domain: rig.domain,
      worktrees: { getByTaskId: (taskId) => getWorktree(rig.db, taskId) },
    });
    const [first, second] = await Promise.all([
      rig.merges.requestMerge(TASK_ID, LOCAL_USER),
      concurrent.requestMerge(TASK_ID, LOCAL_USER),
    ]);
    assert.equal(first.approvalId, second.approvalId);
    assert.equal(first.mergeId, second.mergeId);
    assert.deepEqual(
      { replayed: [first.replayed, second.replayed].sort() },
      { replayed: [false, true] }
    );
    const pendingApprovals = rig.db
      .prepare(
        "SELECT COUNT(*) AS n FROM approvals WHERE task_id = ? AND action_kind = 'merge' AND status = '待审批'"
      )
      .get<{ n: number }>(TASK_ID)!;
    const pendingMerges = rig.db
      .prepare("SELECT COUNT(*) AS n FROM merges WHERE task_id = ? AND status = 'pending'")
      .get<{ n: number }>(TASK_ID)!;
    assert.equal(Number(pendingApprovals.n), 1);
    assert.equal(Number(pendingMerges.n), 1);
  } finally {
    await closeRig(rig);
  }
});

test('[BE-502] HTTP 路由：merge-request 成功包络、冲突 409/40910、resolve 可用', async () => {
  const successRig = await createRig();
  const conflictRig = await createRig();
  const successServer = await startMergeServer(successRig.merges);
  const conflictServer = await startMergeServer(conflictRig.merges);
  try {
    const ok = await postJson(successServer.baseUrl, `/api/v1/tasks/${TASK_ID}/merge-request`, {});
    assert.equal(ok.status, 200);
    assert.equal(ok.body.code, 0);
    assert.ok(ok.body.data.mergeId);
    assert.equal(ok.body.data.approval.actionKind, 'merge');

    const advancedHead = advanceMain(conflictRig, 'conflict.txt', 'main\n');
    conflictRig.db.prepare('UPDATE worktrees SET base_commit = ? WHERE task_id = ?').run(advancedHead, TASK_ID);
    const conflict = await postJson(conflictServer.baseUrl, `/api/v1/tasks/${TASK_ID}/merge-request`, {});
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, ApiStatusCode.MERGE_CONFLICT);
    assert.equal(conflict.body.options.length, MERGE_CONFLICT_OPTIONS.length);
    assert.ok(conflict.body.conflicts.includes('conflict.txt'));

    const resolved = await postJson(conflictServer.baseUrl, `/api/v1/tasks/${TASK_ID}/merge-conflict/resolve`, {
      mergeId: conflict.body.mergeId,
      option: 'manual',
    });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.code, 0);
    assert.equal(resolved.body.data.option, 'manual');
  } finally {
    await successServer.close();
    await conflictServer.close();
    await closeRig(successRig);
    await closeRig(conflictRig);
  }
});
