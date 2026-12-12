import fs from 'node:fs';
import path from 'node:path';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { SqlDatabase } from '../db/driver';
import { DomainError, invalidTransition, notFound } from '../errors';
import { appendStateEvent } from '../events/stateEvents';
import {
  GitError,
  createGitService,
  runGit,
  validateRef,
  type DiffSummaryResult,
  type GitService,
} from '../git';
import { newId, nowIso } from '../ids';
import type { TaskStatus } from '../../src/shared/domain';
import type { WorktreeDto, WorktreeService } from '../worktree';
import type { Actor } from './actor';
import type { ApprovalDto, DomainService } from './domainService';
import { projectGoal } from './goalProjector';
import { canTransitionTask } from './stateMachines';

export type MergeStrategy = 'merge' | 'squash';
export type MergeStatus = 'pending' | 'succeeded' | 'conflict' | 'failed';
export type MergeConflictOption = 'agent' | 'manual' | 'abandon';

export interface MergeConflictChoice {
  id: MergeConflictOption;
  label: string;
  description: string;
}

export const MERGE_CONFLICT_OPTIONS: readonly MergeConflictChoice[] = [
  {
    id: 'agent',
    label: '让 Agent 解决',
    description: '在同一 worktree 新开运行，把目标分支合入当前分支并解决冲突',
  },
  {
    id: 'manual',
    label: '我自己处理',
    description: '打开 worktree 目录手动解决冲突，处理完成后重新申请合并',
  },
  {
    id: 'abandon',
    label: '放弃合并',
    description: '保留 worktree 与分支，结束本次合并审批',
  },
];

export type HookSource = 'git-hooks' | 'husky' | 'git-config';

export interface HookEntry {
  source: HookSource;
  path: string;
  command: string;
}

export interface HookIssue {
  source: HookSource;
  path: string;
  message: string;
}

export interface HookInspection {
  entries: HookEntry[];
  issues: HookIssue[];
  highRisk: boolean;
}

export type HooksProbe = (repoPath: string) => Promise<HookInspection>;

export interface MergeDto {
  id: string;
  taskId: string;
  approvalId: string | null;
  targetBranch: string;
  sourceBranch: string | null;
  strategy: MergeStrategy;
  status: MergeStatus;
  mergeCommit: string | null;
  conflicts: string[];
  expectedTargetHead: string | null;
  expectedSourceHead: string | null;
  preMergeRef: string | null;
  reason: string | null;
  resolvedOption: MergeConflictOption | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface MergePrecheckDto {
  worktreeDirty: boolean;
  targetDirty: boolean;
  rebased: boolean;
  targetBranch: string;
  targetHead: string;
  sourceBranch: string;
  sourceHead: string;
  diff: DiffSummaryResult | null;
  diffError: string | null;
  hooks: HookInspection;
}

export interface MergeRequestResult {
  mergeId: string;
  approvalId: string;
  approval: ApprovalDto;
  merge: MergeDto;
  precheck?: MergePrecheckDto;
  replayed: boolean;
}

export interface MergeExecutionResult {
  mergeId: string;
  approvalId: string;
  status: 'succeeded';
  targetBranch: string;
  sourceBranch: string;
  strategy: MergeStrategy;
  mergeCommit: string;
  taskId: string;
  taskStatus: '已完成';
  worktreeId: string;
  worktreeStatus: 'merged';
  changesMerged: number;
}

export interface MergeResolutionResult {
  mergeId: string;
  taskId: string;
  option: MergeConflictOption;
  status: MergeStatus;
  taskStatus: string;
  worktreePath: string;
  replayed: boolean;
  message: string;
}

export interface MergeServiceOptions {
  db: SqlDatabase;
  git?: GitService;
  worktrees: Pick<WorktreeService, 'getByTaskId'>;
  domain: Pick<DomainService, 'createApproval' | 'getApproval'>;
  hooksProbe?: HooksProbe;
  /** 成功合并并落库后调用；默认不传时行为完全不变。回调应快速返回，不得抛错影响合并结果。 */
  onMergeSucceeded?: (result: MergeExecutionResult) => void;
}

interface MergeRow {
  id: string;
  task_id: string;
  approval_id: string | null;
  target_branch: string;
  source_branch: string | null;
  strategy: MergeStrategy;
  status: MergeStatus;
  merge_commit: string | null;
  conflicts_json: string | null;
  expected_target_head: string | null;
  expected_source_head: string | null;
  pre_merge_ref: string | null;
  reason: string | null;
  resolved_option: MergeConflictOption | null;
  resolved_at: string | null;
  created_at: string;
  finished_at: string | null;
}

interface TaskRow {
  id: string;
  goal_id: string | null;
  project_id: string | null;
  title: string;
  status: string;
  branch: string;
  version: number;
}

interface ProjectRow {
  id: string;
  directory_path: string;
}

interface ApprovalRow {
  id: string;
  status: string;
  action_kind: string | null;
}

interface WorktreeRow {
  id: string;
  status: string;
}

function shortSha(sha: string): string {
  return sha.slice(0, 12);
}

function parseConflictFiles(json: string | null): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as { files?: unknown; conflicts?: unknown };
    if (Array.isArray(parsed.files)) return parsed.files.filter((x): x is string => typeof x === 'string');
    if (Array.isArray(parsed.conflicts)) return parsed.conflicts.filter((x): x is string => typeof x === 'string');
  } catch {
    return [];
  }
  return [];
}

function isPendingMergeApprovalConflict(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed: approvals\.task_id/i.test(message);
}

function toMergeDto(row: MergeRow): MergeDto {
  return {
    id: row.id,
    taskId: row.task_id,
    approvalId: row.approval_id,
    targetBranch: row.target_branch,
    sourceBranch: row.source_branch,
    strategy: row.strategy,
    status: row.status,
    mergeCommit: row.merge_commit,
    conflicts: parseConflictFiles(row.conflicts_json),
    expectedTargetHead: row.expected_target_head,
    expectedSourceHead: row.expected_source_head,
    preMergeRef: row.pre_merge_ref,
    reason: row.reason,
    resolvedOption: row.resolved_option,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

export function targetBranchFromBaseRef(baseRef: string): string {
  const ref = baseRef.trim();
  if (ref.startsWith('refs/heads/')) return ref.slice('refs/heads/'.length);
  if (ref.startsWith('refs/remotes/')) {
    const rest = ref.slice('refs/remotes/'.length);
    const slash = rest.indexOf('/');
    return slash >= 0 ? rest.slice(slash + 1) : rest;
  }
  if (ref.startsWith('refs/')) return ref.slice('refs/'.length);
  if (ref.startsWith('origin/')) return ref.slice('origin/'.length);
  return ref;
}

function commandSnippet(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#!'))
    .slice(0, 2)
    .join(' ; ')
    .slice(0, 500);
}

function hookIssue(source: HookSource, targetPath: string, err: unknown): HookIssue {
  return {
    source,
    path: targetPath,
    message: err instanceof Error ? err.message : String(err),
  };
}

async function scanHookDirectory(
  dir: string,
  source: HookSource,
  entries: HookEntry[],
  issues: HookIssue[],
  seen: Set<string>,
  depth = 0
): Promise<void> {
  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    issues.push(hookIssue(source, dir, err));
    return;
  }

  for (const dirent of dirents) {
    const fullPath = path.join(dir, dirent.name);
    if (dirent.isDirectory()) {
      if (depth < 3) await scanHookDirectory(fullPath, source, entries, issues, seen, depth + 1);
      continue;
    }
    if (!dirent.isFile() || dirent.name.endsWith('.sample')) continue;
    const key = `${source}:${fullPath}`;
    if (seen.has(key)) continue;
    try {
      const content = fs.readFileSync(fullPath, 'utf8');
      entries.push({ source, path: fullPath, command: commandSnippet(content) });
      seen.add(key);
    } catch (err) {
      issues.push(hookIssue(source, fullPath, err));
    }
  }
}

export async function inspectGitHooks(repoPath: string): Promise<HookInspection> {
  const entries: HookEntry[] = [];
  const issues: HookIssue[] = [];
  const seen = new Set<string>();

  try {
    const res = await runGit(['rev-parse', '--git-path', 'hooks'], { cwd: repoPath });
    const raw = res.stdout.trim();
    const hooksDir = path.isAbsolute(raw) ? raw : path.resolve(repoPath, raw);
    await scanHookDirectory(hooksDir, 'git-hooks', entries, issues, seen);
  } catch (err) {
    issues.push(hookIssue('git-hooks', repoPath, err));
  }

  try {
    const res = await runGit(['config', '--get', 'core.hooksPath'], {
      cwd: repoPath,
      allowedExitCodes: [0, 1],
    });
    if (res.exitCode === 0 && res.stdout.trim()) {
      const configured = res.stdout.trim();
      const hooksDir = path.isAbsolute(configured) ? configured : path.resolve(repoPath, configured);
      await scanHookDirectory(hooksDir, 'git-hooks', entries, issues, seen);
    }
  } catch (err) {
    issues.push(hookIssue('git-hooks', 'core.hooksPath', err));
  }

  const huskyDir = path.join(repoPath, '.husky');
  if (fs.existsSync(huskyDir)) {
    await scanHookDirectory(huskyDir, 'husky', entries, issues, seen);
  }

  try {
    const res = await runGit(['config', '--get-regexp', '^hook\\.'], {
      cwd: repoPath,
      allowedExitCodes: [0, 1],
    });
    if (res.exitCode === 0) {
      for (const line of res.stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const firstSpace = trimmed.indexOf(' ');
        const key = firstSpace >= 0 ? trimmed.slice(0, firstSpace) : trimmed;
        const value = firstSpace >= 0 ? trimmed.slice(firstSpace + 1) : '';
        entries.push({ source: 'git-config', path: key, command: value.slice(0, 500) });
      }
    }
  } catch (err) {
    issues.push(hookIssue('git-config', 'hook.*', err));
  }

  return { entries, issues, highRisk: issues.length > 0 };
}

export class MergeService {
  private readonly db: SqlDatabase;
  private readonly hooksProbe: HooksProbe;
  private gitPromise: Promise<GitService> | null = null;
  private readonly inflightRequests = new Map<string, Promise<MergeRequestResult>>();

  constructor(private readonly options: MergeServiceOptions) {
    this.db = options.db;
    this.hooksProbe = options.hooksProbe ?? inspectGitHooks;
  }

  private async getGit(): Promise<GitService> {
    if (this.options.git) return this.options.git;
    if (!this.gitPromise) this.gitPromise = createGitService();
    return this.gitPromise;
  }

  private getTask(taskId: string): TaskRow {
    const row = this.db
      .prepare('SELECT id, goal_id, project_id, title, status, branch, version FROM tasks WHERE id = ?')
      .get<TaskRow>(taskId);
    if (!row) throw notFound('任务', taskId);
    return row;
  }

  private getProject(projectId: string): ProjectRow {
    const row = this.db
      .prepare('SELECT id, directory_path FROM projects WHERE id = ?')
      .get<ProjectRow>(projectId);
    if (!row) throw notFound('项目', projectId);
    return row;
  }

  private getWorktree(taskId: string): WorktreeDto {
    const worktree = this.options.worktrees.getByTaskId(taskId);
    if (!worktree) throw notFound('worktree', taskId);
    return worktree;
  }

  private getMergeRow(id: string): MergeRow {
    const row = this.db.prepare('SELECT * FROM merges WHERE id = ?').get<MergeRow>(id);
    if (!row) throw notFound('合并单', id);
    return row;
  }

  private findMergeByApproval(approvalId: string): MergeRow | null {
    return (
      this.db
        .prepare('SELECT * FROM merges WHERE approval_id = ? ORDER BY created_at DESC, id DESC LIMIT 1')
        .get<MergeRow>(approvalId) ?? null
    );
  }

  private findSucceededMerge(taskId: string): MergeRow | null {
    return (
      this.db
        .prepare("SELECT * FROM merges WHERE task_id = ? AND status = 'succeeded' ORDER BY finished_at DESC, id DESC LIMIT 1")
        .get<MergeRow>(taskId) ?? null
    );
  }

  private findPendingMerge(taskId: string): MergeRow | null {
    return (
      this.db
        .prepare("SELECT * FROM merges WHERE task_id = ? AND status = 'pending' ORDER BY created_at DESC, id DESC LIMIT 1")
        .get<MergeRow>(taskId) ?? null
    );
  }

  private readStrategy(): MergeStrategy {
    const row = this.db
      .prepare("SELECT value_json FROM settings WHERE key = 'mergeStrategy'")
      .get<{ value_json: string }>();
    if (!row) return 'merge';
    try {
      return JSON.parse(row.value_json) === 'squash' ? 'squash' : 'merge';
    } catch {
      return 'merge';
    }
  }

  private async revParse(repoPath: string, ref: string): Promise<string | null> {
    const res = await runGit(['rev-parse', '--verify', `${ref}^{commit}`], {
      cwd: repoPath,
      allowedExitCodes: [0, 128],
    });
    return res.exitCode === 0 ? res.stdout.trim() : null;
  }

  private async inspectHooks(repoPath: string): Promise<HookInspection> {
    try {
      return await this.hooksProbe(repoPath);
    } catch (err) {
      return {
        entries: [],
        issues: [hookIssue('git-hooks', repoPath, err)],
        highRisk: true,
      };
    }
  }

  private buildCommand(strategy: MergeStrategy, taskId: string, mergeId: string, sourceBranch: string): string {
    const message = `nexus: merge ${taskId} (${mergeId})`;
    return strategy === 'squash'
      ? `git merge --squash ${sourceBranch} && git commit -m "${message}"`
      : `git merge --no-ff -m "${message}" ${sourceBranch}`;
  }

  private failPrecheck(input: {
    code: ApiStatusCode;
    message: string;
    task: TaskRow;
    worktree: WorktreeDto;
    targetBranch: string;
    sourceBranch: string;
    strategy: MergeStrategy;
    expectedTargetHead: string | null;
    expectedSourceHead: string | null;
    reason: string;
    conflicts?: string[];
    messages?: unknown[];
    details?: Record<string, unknown>;
  }): never {
    const now = nowIso();
    const mergeId = newId('merge');
    const conflicts = input.conflicts ?? [];
    const conflictsJson = JSON.stringify({
      reason: input.reason,
      files: conflicts,
      messages: input.messages ?? [],
      ...(input.details ?? {}),
    });
    this.db
      .prepare(
        `INSERT INTO merges
          (id, task_id, approval_id, target_branch, source_branch, strategy, status, conflicts_json,
           expected_target_head, expected_source_head, reason, created_at, finished_at)
         VALUES (?, ?, NULL, ?, ?, ?, 'conflict', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        mergeId,
        input.task.id,
        input.targetBranch,
        input.sourceBranch,
        input.strategy,
        conflictsJson,
        input.expectedTargetHead,
        input.expectedSourceHead,
        input.reason,
        now,
        now
      );
    throw new DomainError(input.code, input.message, undefined, {
      mergeId,
      taskId: input.task.id,
      reason: input.reason,
      conflicts,
      options: MERGE_CONFLICT_OPTIONS,
      ...(input.details ?? {}),
    });
  }

  requestMerge(taskId: string, actor: Actor): Promise<MergeRequestResult> {
    const existing = this.inflightRequests.get(taskId);
    if (existing) return existing;
    const request = this.requestMergeImpl(taskId, actor);
    this.inflightRequests.set(taskId, request);
    request.then(
      () => {
        if (this.inflightRequests.get(taskId) === request) this.inflightRequests.delete(taskId);
      },
      () => {
        if (this.inflightRequests.get(taskId) === request) this.inflightRequests.delete(taskId);
      }
    );
    return request;
  }

  private markTaskAwaitingApproval(taskId: string, actor: Actor, mergeId: string, approvalId: string): void {
    const task = this.getTask(taskId);
    if (task.status === '待审批' || task.status !== '进行中') return;
    if (!canTransitionTask(task.status as TaskStatus, '待审批')) return;
    const now = nowIso();
    const updated = this.db
      .prepare('UPDATE tasks SET status = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?')
      .run('待审批', now, task.id, task.version);
    if (updated.changes !== 1) {
      if (this.getTask(taskId).status === '待审批') return;
      throw invalidTransition('任务', task.status, '待审批');
    }
    appendStateEvent(this.db, 'task_state_events', {
      aggregateId: task.id,
      eventType: 'task.status_changed',
      actorType: actor.type,
      actorId: actor.id,
      payload: { from: '进行中', to: '待审批', note: '合并审批已创建', mergeId, approvalId },
    });
    if (task.goal_id) projectGoal(this.db, task.goal_id);
  }

  private async requestMergeImpl(taskId: string, actor: Actor): Promise<MergeRequestResult> {
    const task = this.getTask(taskId);
    const worktree = this.getWorktree(taskId);
    const project = this.getProject(worktree.projectId);
    const strategy = this.readStrategy();
    const targetBranch = targetBranchFromBaseRef(worktree.baseRef);
    const sourceBranch = worktree.branch;
    const repoPath = project.directory_path;
    let expectedTargetHead = worktree.baseCommit;

    const succeeded = this.findSucceededMerge(taskId);
    if (succeeded?.approval_id) {
      return {
        mergeId: succeeded.id,
        approvalId: succeeded.approval_id,
        approval: this.options.domain.getApproval(succeeded.approval_id),
        merge: toMergeDto(succeeded),
        replayed: true,
      };
    }

    const pending = this.findPendingMerge(taskId);
    if (pending?.approval_id) {
      const approval = this.options.domain.getApproval(pending.approval_id);
      if (approval.status === '待审批') {
        this.db.transaction(() =>
          this.markTaskAwaitingApproval(taskId, actor, pending.id, pending.approval_id!)
        );
        return {
          mergeId: pending.id,
          approvalId: pending.approval_id,
          approval,
          merge: toMergeDto(pending),
          replayed: true,
        };
      }
    }

    if (task.status === '已完成') {
      throw invalidTransition('任务', task.status, '再次申请合并');
    }
    if (task.status !== '进行中' && task.status !== '待审批') {
      throw invalidTransition('任务', task.status, '申请合并');
    }
    if (worktree.status !== 'ready' && worktree.status !== 'in_use') {
      throw invalidTransition('worktree', worktree.status, 'merge-request');
    }
    if (!fs.existsSync(worktree.path)) {
      this.failPrecheck({
        code: ApiStatusCode.MERGE_PRECHECK_FAILED,
        message: `worktree 目录不存在：${worktree.path}`,
        task,
        worktree,
        targetBranch,
        sourceBranch,
        strategy,
        expectedTargetHead,
        expectedSourceHead: null,
        reason: 'worktree-missing',
      });
    }
    if (!fs.existsSync(repoPath)) {
      this.failPrecheck({
        code: ApiStatusCode.MERGE_PRECHECK_FAILED,
        message: `项目仓库目录不存在：${repoPath}`,
        task,
        worktree,
        targetBranch,
        sourceBranch,
        strategy,
        expectedTargetHead,
        expectedSourceHead: null,
        reason: 'repo-missing',
      });
    }

    const git = await this.getGit();
    const worktreeDirty = await git.dirty(worktree.path);
    if (worktreeDirty) {
      this.failPrecheck({
        code: ApiStatusCode.MERGE_PRECHECK_FAILED,
        message: 'worktree 存在未提交改动，请先生成运行快照或提交后再申请合并',
        task,
        worktree,
        targetBranch,
        sourceBranch,
        strategy,
        expectedTargetHead,
        expectedSourceHead: null,
        reason: 'worktree-dirty',
      });
    }

    const sourceHead = await this.revParse(repoPath, `refs/heads/${sourceBranch}`);
    if (!sourceHead) {
      this.failPrecheck({
        code: ApiStatusCode.MERGE_PRECHECK_FAILED,
        message: `源分支不存在或没有提交：${sourceBranch}`,
        task,
        worktree,
        targetBranch,
        sourceBranch,
        strategy,
        expectedTargetHead,
        expectedSourceHead: null,
        reason: 'source-branch-missing',
      });
    }

    const targetHead = await this.revParse(repoPath, `refs/heads/${targetBranch}`);
    if (!targetHead) {
      this.failPrecheck({
        code: ApiStatusCode.MERGE_PRECHECK_FAILED,
        message: `目标分支不存在或没有提交：${targetBranch}`,
        task,
        worktree,
        targetBranch,
        sourceBranch,
        strategy,
        expectedTargetHead,
        expectedSourceHead: sourceHead,
        reason: 'target-branch-missing',
      });
    }
    let rebased = false;
    if (targetHead !== expectedTargetHead) {
      const incorporated = await runGit(['merge-base', '--is-ancestor', targetHead, sourceHead], {
        cwd: repoPath,
        allowedExitCodes: [0, 1],
      });
      if (incorporated.exitCode !== 0) {
        this.failPrecheck({
          code: ApiStatusCode.MERGE_PRECHECK_FAILED,
          message: `目标分支 ${targetBranch} 已前进，请重新预检后再申请合并`,
          task,
          worktree,
          targetBranch,
          sourceBranch,
          strategy,
          expectedTargetHead,
          expectedSourceHead: sourceHead,
          reason: 'target-advanced',
          details: { expectedTargetHead, currentTargetHead: targetHead },
        });
      }
      expectedTargetHead = targetHead;
      rebased = true;
    }

    const currentBranch = await git.branch(repoPath);
    if (currentBranch !== targetBranch) {
      this.failPrecheck({
        code: ApiStatusCode.MERGE_PRECHECK_FAILED,
        message: `主仓库当前在 ${currentBranch ?? 'detached HEAD'}，必须先切到目标分支 ${targetBranch}`,
        task,
        worktree,
        targetBranch,
        sourceBranch,
        strategy,
        expectedTargetHead,
        expectedSourceHead: sourceHead,
        reason: 'target-not-checked-out',
        details: { currentBranch },
      });
    }

    const targetDirty = await git.dirty(repoPath);
    if (targetDirty) {
      this.failPrecheck({
        code: ApiStatusCode.MERGE_PRECHECK_FAILED,
        message: '主仓库存在未提交改动，平台不会替你 stash，请先处理后再申请合并',
        task,
        worktree,
        targetBranch,
        sourceBranch,
        strategy,
        expectedTargetHead,
        expectedSourceHead: sourceHead,
        reason: 'target-dirty',
      });
    }

    const mergeTree = await git.mergeTree(repoPath, {
      branch1: expectedTargetHead,
      branch2: sourceHead,
    });
    if (!mergeTree.clean) {
      this.failPrecheck({
        code: ApiStatusCode.MERGE_CONFLICT,
        message: `合并预检发现 ${mergeTree.conflicts.length} 个冲突文件`,
        task,
        worktree,
        targetBranch,
        sourceBranch,
        strategy,
        expectedTargetHead,
        expectedSourceHead: sourceHead,
        reason: 'merge-tree-conflict',
        conflicts: mergeTree.conflicts,
        messages: mergeTree.messages,
      });
    }

    let diff: DiffSummaryResult | null = null;
    let diffError: string | null = null;
    try {
      diff = await git.diffSummary(repoPath, { base: expectedTargetHead, head: sourceHead });
    } catch (err) {
      diffError = err instanceof Error ? err.message : String(err);
    }

    const hooks = await this.inspectHooks(repoPath);
    const mergeId = newId('merge');
    const commandText = this.buildCommand(strategy, task.id, mergeId, sourceBranch);
    const impacts = [
      {
        category: '合并',
        detail: `目标分支 ${targetBranch} @ ${shortSha(expectedTargetHead)}；源分支 ${sourceBranch} @ ${shortSha(sourceHead)}`,
      },
      ...hooks.entries.slice(0, 20).map((entry) => ({
        category: 'git hook',
        detail: `${entry.source} ${entry.path}: ${entry.command}`,
      })),
      ...hooks.issues.map((issue) => ({
        category: 'hooks 预检',
        detail: `读取失败（高危）：${issue.source} ${issue.path} — ${issue.message}`,
      })),
      ...(diffError
        ? [{ category: '变更摘要', detail: `读取失败：${diffError}` }]
        : []),
    ];
    const evidenceSummary = [
      { label: 'worktree 无未提交改动', passed: true },
      {
        label: rebased ? '目标分支 HEAD 前进已由源分支包含' : '目标分支 HEAD 与派发记录一致',
        passed: true,
      },
      { label: 'merge-tree 无冲突', passed: true },
      { label: 'hooks 三来源读取完成', passed: hooks.issues.length === 0 },
    ];
    const actionSummary = [
      commandText,
      diff ? `变更 ${diff.totalFiles} 个文件，+${diff.totalAdditions}/-${diff.totalDeletions}` : '变更摘要不可用',
      `hooks ${hooks.entries.length} 个，读取失败 ${hooks.issues.length} 处`,
    ].join('；');

    let approval: ApprovalDto;
    try {
      approval = this.db.transaction(() => {
        const created = this.options.domain.createApproval(
          {
            title: `合并任务「${task.title}」到 ${targetBranch}`,
            type: '敏感发布',
            goalId: task.goal_id ?? undefined,
            taskId: task.id,
            actionSummary,
            commitHash: sourceHead,
            reason: `目标 ${targetBranch} HEAD ${expectedTargetHead} ${rebased ? '已由源分支包含，按当前值重新预检' : '未变化'}；策略 ${strategy}；hooks 读取失败 ${hooks.issues.length} 处`,
            validityNote: `预期目标 HEAD ${expectedTargetHead}；执行前若变化将拒绝并转冲突处理`,
            impacts,
            evidenceSummary,
            actionKind: 'merge',
            commandText,
          },
          actor
        );
        this.db
          .prepare(
            `INSERT INTO merges
              (id, task_id, approval_id, target_branch, source_branch, strategy, status,
               expected_target_head, expected_source_head, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
          )
          .run(
            mergeId,
            task.id,
            created.id,
            targetBranch,
            sourceBranch,
            strategy,
            expectedTargetHead,
            sourceHead,
            nowIso()
          );
        this.markTaskAwaitingApproval(task.id, actor, mergeId, created.id);
        return created;
      });
    } catch (err) {
      if (!isPendingMergeApprovalConflict(err)) throw err;
      const pendingAfterConflict = this.findPendingMerge(taskId);
      if (pendingAfterConflict?.approval_id) {
        const existingApproval = this.options.domain.getApproval(pendingAfterConflict.approval_id);
        if (existingApproval.status === '待审批') {
          this.db.transaction(() =>
            this.markTaskAwaitingApproval(taskId, actor, pendingAfterConflict.id, pendingAfterConflict.approval_id!)
          );
          return {
            mergeId: pendingAfterConflict.id,
            approvalId: pendingAfterConflict.approval_id,
            approval: existingApproval,
            merge: toMergeDto(pendingAfterConflict),
            replayed: true,
          };
        }
      }
      throw err;
    }

    return {
      mergeId,
      approvalId: approval.id,
      approval,
      merge: toMergeDto(this.getMergeRow(mergeId)),
      precheck: {
        worktreeDirty,
        targetDirty,
        rebased,
        targetBranch,
        targetHead,
        sourceBranch,
        sourceHead,
        diff,
        diffError,
        hooks,
      },
      replayed: false,
    };
  }

  private async collectConflictFiles(repoPath: string): Promise<string[]> {
    const res = await runGit(['diff', '--name-only', '--diff-filter=U', '-z'], {
      cwd: repoPath,
      allowedExitCodes: [0, 1],
    });
    return res.stdout.split('\0').filter(Boolean);
  }

  private async abortMerge(repoPath: string): Promise<string | null> {
    try {
      const abort = await runGit(['merge', '--abort'], {
        cwd: repoPath,
        allowedExitCodes: [0, 1, 128],
      });
      if (abort.exitCode === 0) return null;
      const reset = await runGit(['reset', '--merge', 'HEAD'], {
        cwd: repoPath,
        allowedExitCodes: [0, 1],
      });
      return reset.exitCode === 0 ? null : reset.stderr.trim() || abort.stderr.trim() || 'abort failed';
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  private recordConflict(
    mergeId: string,
    reason: string,
    files: string[],
    details: Record<string, unknown> = {}
  ): void {
    this.db
      .prepare(
        `UPDATE merges SET status = 'conflict', reason = ?, conflicts_json = ?, finished_at = ?
         WHERE id = ?`
      )
      .run(reason, JSON.stringify({ reason, files, ...details }), nowIso(), mergeId);
  }

  private recordFailure(mergeId: string, reason: string, detail: string): void {
    this.db
      .prepare(
        `UPDATE merges SET status = 'failed', reason = ?, conflicts_json = ?, finished_at = ?
         WHERE id = ?`
      )
      .run(reason, JSON.stringify({ reason, detail }), nowIso(), mergeId);
  }

  private throwExecutionConflict(merge: MergeRow, reason: string, files: string[], detail?: string): never {
    this.recordConflict(merge.id, reason, files, detail ? { detail } : {});
    throw new DomainError(
      ApiStatusCode.MERGE_CONFLICT,
      `合并冲突：${files.length > 0 ? files.join('、') : detail ?? reason}`,
      undefined,
      {
        mergeId: merge.id,
        taskId: merge.task_id,
        reason,
        conflicts: files,
        options: MERGE_CONFLICT_OPTIONS,
        ...(detail ? { detail } : {}),
      }
    );
  }

  private throwExecutionPrecheck(merge: MergeRow, reason: string, message: string, details: Record<string, unknown> = {}): never {
    this.recordConflict(merge.id, reason, [], details);
    throw new DomainError(ApiStatusCode.MERGE_PRECHECK_FAILED, message, undefined, {
      mergeId: merge.id,
      taskId: merge.task_id,
      reason,
      options: MERGE_CONFLICT_OPTIONS,
      ...details,
    });
  }

  async executeApprovedMerge(approvalId: string, actor: Actor): Promise<MergeExecutionResult> {
    const merge = this.findMergeByApproval(approvalId);
    if (!merge) throw notFound('合并单', `approval:${approvalId}`);
    if (merge.status === 'succeeded' && merge.merge_commit) {
      return this.executionResult(merge, merge.merge_commit, 0);
    }
    if (merge.status !== 'pending') {
      throw invalidTransition('合并单', merge.status, '执行合并');
    }

    const approval = this.db
      .prepare('SELECT id, status, action_kind FROM approvals WHERE id = ?')
      .get<ApprovalRow>(approvalId);
    if (!approval) throw notFound('审批单', approvalId);
    if (approval.status !== '已批准') {
      throw invalidTransition('审批单', approval.status, '执行合并');
    }
    if (approval.action_kind !== 'merge') {
      throw invalidTransition('审批单', approval.action_kind ?? 'unknown', '执行合并');
    }
    if (!merge.expected_target_head || !merge.expected_source_head) {
      this.throwExecutionPrecheck(merge, 'missing-expected-head', '合并单缺少预期 HEAD，请重新申请合并');
    }

    const task = this.getTask(merge.task_id);
    const worktree = this.getWorktree(merge.task_id);
    const project = this.getProject(worktree.projectId);
    const repoPath = project.directory_path;
    const targetBranch = merge.target_branch;
    const sourceBranch = merge.source_branch ?? worktree.branch;
    const strategy = merge.strategy;
    const expectedTargetHead = merge.expected_target_head;
    const expectedSourceHead = merge.expected_source_head;

    if (task.status !== '已完成' && !canTransitionTask(task.status as TaskStatus, '已完成')) {
      this.throwExecutionPrecheck(merge, 'task-not-ready', `任务当前状态为 ${task.status}，不能完成合并`);
    }
    if (worktree.status !== 'ready' && worktree.status !== 'in_use') {
      this.throwExecutionPrecheck(merge, 'worktree-not-ready', `worktree 当前状态为 ${worktree.status}，不能合并`);
    }

    const git = await this.getGit();
    const targetHead = await this.revParse(repoPath, `refs/heads/${targetBranch}`);
    if (targetHead !== expectedTargetHead) {
      this.throwExecutionPrecheck(merge, 'target-advanced', `目标分支 ${targetBranch} 已前进，拒绝执行合并`, {
        expectedTargetHead,
        currentTargetHead: targetHead,
      });
    }
    const sourceHead = await this.revParse(repoPath, `refs/heads/${sourceBranch}`);
    if (sourceHead !== expectedSourceHead) {
      this.throwExecutionPrecheck(merge, 'source-advanced', `源分支 ${sourceBranch} 在审批后发生变化，请重新申请合并`, {
        expectedSourceHead,
        currentSourceHead: sourceHead,
      });
    }
    const currentBranch = await git.branch(repoPath);
    if (currentBranch !== targetBranch) {
      this.throwExecutionPrecheck(merge, 'target-not-checked-out', `主仓库当前在 ${currentBranch ?? 'detached HEAD'}，无法合并到 ${targetBranch}`, {
        currentBranch,
      });
    }
    if (await git.dirty(repoPath)) {
      this.throwExecutionPrecheck(merge, 'target-dirty', '主仓库存在未提交改动，拒绝执行合并');
    }

    const backupRef = `refs/nexus/pre-merge/${task.id}`;
    try {
      validateRef(backupRef, 'backupRef');
      await runGit(['update-ref', backupRef, targetHead], { cwd: repoPath });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.recordFailure(merge.id, 'backup-ref-failed', message);
      throw new DomainError(ApiStatusCode.MERGE_PRECHECK_FAILED, `写入合并回退点失败：${message}`, undefined, {
        mergeId: merge.id,
        taskId: merge.task_id,
        reason: 'backup-ref-failed',
      });
    }
    this.db.prepare('UPDATE merges SET pre_merge_ref = ? WHERE id = ?').run(backupRef, merge.id);

    const message = `nexus: merge ${task.id} (${merge.id})`;
    try {
      if (strategy === 'squash') {
        await runGit(['merge', '--squash', sourceBranch], { cwd: repoPath, timeoutMs: 120_000 });
        await runGit(['commit', '-m', message], { cwd: repoPath, timeoutMs: 120_000 });
      } else {
        await runGit(['merge', '--no-ff', '-m', message, sourceBranch], {
          cwd: repoPath,
          timeoutMs: 120_000,
        });
      }
    } catch (err) {
      const files = await this.collectConflictFiles(repoPath).catch(() => []);
      const abortError = await this.abortMerge(repoPath);
      const isConflict =
        err instanceof GitError &&
        (err.exitCode === 1 || /CONFLICT|Automatic merge failed|needs merge/i.test(err.stderr));
      if (isConflict) {
        if (abortError) {
          this.recordFailure(merge.id, 'abort-failed', abortError);
          throw new DomainError(ApiStatusCode.MERGE_CONFLICT, `合并冲突且中止失败：${abortError}`, undefined, {
            mergeId: merge.id,
            taskId: merge.task_id,
            reason: 'abort-failed',
            conflicts: files,
            options: MERGE_CONFLICT_OPTIONS,
          });
        }
        const afterAbort = await this.revParse(repoPath, `refs/heads/${targetBranch}`);
        if (afterAbort !== targetHead) {
          this.recordFailure(
            merge.id,
            'abort-head-mismatch',
            `中止前 ${targetHead}，中止后 ${afterAbort ?? 'null'}`
          );
          throw new DomainError(ApiStatusCode.INTERNAL_ERROR, '合并冲突后目标分支 HEAD 未恢复到合并前，未标记任务完成', undefined, {
            mergeId: merge.id,
            taskId: merge.task_id,
            reason: 'abort-head-mismatch',
          });
        }
        this.throwExecutionConflict(merge, 'merge-conflict', files);
      }
      const detail = err instanceof Error ? err.message : String(err);
      this.recordFailure(merge.id, 'git-error', detail);
      throw new DomainError(ApiStatusCode.CONFLICT, `执行合并失败：${detail}`, undefined, {
        mergeId: merge.id,
        taskId: merge.task_id,
        reason: 'git-error',
      });
    }

    const newHead = await this.revParse(repoPath, `refs/heads/${targetBranch}`);
    const verificationError = await this.verifyMerged(repoPath, strategy, targetBranch, expectedSourceHead, targetHead, newHead);
    if (verificationError) {
      this.recordFailure(merge.id, 'verify-merged-failed', verificationError);
      throw new DomainError(ApiStatusCode.INTERNAL_ERROR, `合并后校验失败：${verificationError}`, undefined, {
        mergeId: merge.id,
        taskId: merge.task_id,
        reason: 'verify-merged-failed',
      });
    }

    const confirmedHead = await this.revParse(repoPath, `refs/heads/${targetBranch}`);
    if (!newHead || confirmedHead !== newHead) {
      this.recordFailure(merge.id, 'target-head-reread-mismatch', `首次读取 ${newHead ?? 'null'}，重读 ${confirmedHead ?? 'null'}`);
      throw new DomainError(ApiStatusCode.INTERNAL_ERROR, '合并后重读目标分支 HEAD 不一致，未标记任务完成', undefined, {
        mergeId: merge.id,
        taskId: merge.task_id,
        reason: 'target-head-reread-mismatch',
      });
    }

    const changesMerged = this.completeMerge(
      { merge, task, worktree, actor, mergeCommit: newHead, message }
    );
    const result = this.executionResult(merge, newHead, changesMerged);
    this.options.onMergeSucceeded?.(result);
    return result;
  }

  private async verifyMerged(
    repoPath: string,
    strategy: MergeStrategy,
    targetBranch: string,
    expectedSourceHead: string,
    oldHead: string,
    newHead: string | null
  ): Promise<string | null> {
    if (!newHead) return '目标分支 HEAD 读取失败';
    if (newHead === oldHead) return '目标分支 HEAD 未产生新提交';
    const reread = await this.revParse(repoPath, `refs/heads/${targetBranch}`);
    if (reread !== newHead) return `目标分支 HEAD 重读不一致（${reread ?? 'null'}）`;

    if (strategy === 'squash') {
      const diff = await runGit(['diff', '--quiet', newHead, expectedSourceHead], {
        cwd: repoPath,
        allowedExitCodes: [0, 1],
      });
      if (diff.exitCode !== 0) return 'squash 提交内容与源分支不一致';
      return null;
    }

    const ancestor = await runGit(['merge-base', '--is-ancestor', expectedSourceHead, newHead], {
      cwd: repoPath,
      allowedExitCodes: [0, 1],
    });
    if (ancestor.exitCode !== 0) return '源提交不是目标分支新 HEAD 的祖先';
    const parents = await runGit(['rev-list', '--parents', '-n', '1', newHead], { cwd: repoPath });
    if (!parents.stdout.split(/\s+/).includes(expectedSourceHead)) return '合并提交未包含源分支父提交';
    return null;
  }

  private completeMerge(input: {
    merge: MergeRow;
    task: TaskRow;
    worktree: WorktreeDto;
    actor: Actor;
    mergeCommit: string;
    message: string;
  }): number {
    return this.db.transaction(() => {
      const task = this.getTask(input.task.id);
      const now = nowIso();
      if (task.status !== '已完成') {
        if (!canTransitionTask(task.status as TaskStatus, '已完成')) {
          throw invalidTransition('任务', task.status, '已完成');
        }
        const res = this.db
          .prepare(
            `UPDATE tasks SET status = '已完成', progress = 100, latest_commit_hash = ?, latest_commit_msg = ?,
               latest_commit_time = ?, version = version + 1, updated_at = ?
             WHERE id = ? AND version = ?`
          )
          .run(input.mergeCommit, input.message, now, now, task.id, task.version);
        if (res.changes !== 1) throw invalidTransition('任务', task.status, '已完成');
        appendStateEvent(this.db, 'task_state_events', {
          aggregateId: task.id,
          eventType: 'task.status_changed',
          actorType: input.actor.type,
          actorId: input.actor.id,
          payload: {
            from: task.status,
            to: '已完成',
            note: `合并 ${input.merge.target_branch} 完成`,
            mergeId: input.merge.id,
            approvalId: input.merge.approval_id,
            commit: input.mergeCommit,
          },
        });
      }

      const worktree = this.db
        .prepare('SELECT id, status FROM worktrees WHERE task_id = ?')
        .get<WorktreeRow>(task.id);
      if (!worktree) throw notFound('worktree', task.id);
      this.db
        .prepare(
          `UPDATE worktrees SET status = 'merged', head_commit = ?, dirty = 0, version = version + 1, updated_at = ?
           WHERE id = ?`
        )
        .run(input.merge.expected_source_head ?? input.mergeCommit, now, worktree.id);
      if (worktree.status !== 'merged') {
        appendStateEvent(this.db, 'worktree_state_events', {
          aggregateId: worktree.id,
          eventType: 'worktree.merged',
          actorType: input.actor.type,
          actorId: input.actor.id,
          payload: {
            from: worktree.status,
            to: 'merged',
            mergeId: input.merge.id,
            commit: input.mergeCommit,
          },
        });
      }

      const changes = this.db
        .prepare("UPDATE changes SET status = 'merged' WHERE task_id = ? AND status = 'pending'")
        .run(task.id);
      const mergeRes = this.db
        .prepare(
          `UPDATE merges SET status = 'succeeded', merge_commit = ?, conflicts_json = NULL, reason = NULL, finished_at = ?
           WHERE id = ? AND status = 'pending'`
        )
        .run(input.mergeCommit, now, input.merge.id);
      if (mergeRes.changes !== 1) throw invalidTransition('合并单', input.merge.status, 'succeeded');
      if (task.goal_id) projectGoal(this.db, task.goal_id);
      return Number(changes.changes);
    });
  }

  private executionResult(merge: MergeRow, mergeCommit: string, changesMerged: number): MergeExecutionResult {
    const worktree = this.getWorktree(merge.task_id);
    return {
      mergeId: merge.id,
      approvalId: merge.approval_id ?? '',
      status: 'succeeded',
      targetBranch: merge.target_branch,
      sourceBranch: merge.source_branch ?? worktree.branch,
      strategy: merge.strategy,
      mergeCommit,
      taskId: merge.task_id,
      taskStatus: '已完成',
      worktreeId: worktree.id,
      worktreeStatus: 'merged',
      changesMerged,
    };
  }

  resolveConflict(
    taskId: string,
    input: { mergeId: string; option: MergeConflictOption },
    actor: Actor
  ): MergeResolutionResult {
    const task = this.getTask(taskId);
    const worktree = this.getWorktree(taskId);
    const merge = this.getMergeRow(input.mergeId);
    if (merge.task_id !== taskId) throw notFound('合并单', input.mergeId);
    if (merge.status !== 'conflict') {
      throw invalidTransition('合并单', merge.status, `解决冲突：${input.option}`);
    }
    if (merge.resolved_option === input.option) {
      return {
        mergeId: merge.id,
        taskId,
        option: input.option,
        status: merge.status,
        taskStatus: task.status,
        worktreePath: worktree.path,
        replayed: true,
        message: '该冲突处理选项已记录',
      };
    }

    const now = nowIso();
    this.db.transaction(() => {
      const current = this.getTask(taskId);
      if (input.option === 'abandon') {
        if (current.status !== '进行中') {
          this.db
            .prepare(
              'UPDATE tasks SET status = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?'
            )
            .run('进行中', now, taskId, current.version);
          appendStateEvent(this.db, 'task_state_events', {
            aggregateId: taskId,
            eventType: 'task.status_changed',
            actorType: actor.type,
            actorId: actor.id,
            payload: { from: current.status, to: '进行中', note: '放弃合并', mergeId: merge.id },
          });
        }
        this.db
          .prepare(
            `UPDATE merges SET status = 'failed', reason = 'abandoned', resolved_option = 'abandon',
               resolved_at = ?, finished_at = ? WHERE id = ?`
          )
          .run(now, now, merge.id);
      } else {
        if (current.status !== '进行中') {
          this.db
            .prepare(
              'UPDATE tasks SET status = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?'
            )
            .run('进行中', now, taskId, current.version);
          appendStateEvent(this.db, 'task_state_events', {
            aggregateId: taskId,
            eventType: 'task.status_changed',
            actorType: actor.type,
            actorId: actor.id,
            payload: {
              from: current.status,
              to: '进行中',
              note: input.option === 'agent' ? '冲突交给 Agent 解决' : '用户手动解决冲突',
              mergeId: merge.id,
            },
          });
        }
        this.db
          .prepare('UPDATE merges SET resolved_option = ?, resolved_at = ? WHERE id = ?')
          .run(input.option, now, merge.id);
      }
      if (task.goal_id) projectGoal(this.db, task.goal_id);
    });

    if (input.option === 'abandon') {
      return {
        mergeId: merge.id,
        taskId,
        option: input.option,
        status: 'failed',
        taskStatus: '进行中',
        worktreePath: worktree.path,
        replayed: false,
        message: '已放弃本次合并，worktree 与源分支保留',
      };
    }
    return {
      mergeId: merge.id,
      taskId,
      option: input.option,
      status: 'conflict',
      taskStatus: '进行中',
      worktreePath: worktree.path,
      replayed: false,
      message:
        input.option === 'agent'
          ? '已记录由 Agent 在同一个 worktree 解决冲突；实际重派发需上层 Flow 接线'
          : '已记录手动处理冲突，请在 worktree 内解决后重新申请合并',
    };
  }
}

export function createMergeService(options: MergeServiceOptions): MergeService {
  return new MergeService(options);
}
