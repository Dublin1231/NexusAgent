import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { SqlDatabase } from '../db/driver';
import { DomainError, notFound, validationFailed } from '../errors';
import { appendStateEvent } from '../events/stateEvents';
import { newId, nowIso } from '../ids';
import {
  GitError,
  GitIndexLockError,
  createGitService,
  parseNameStatusZ,
  parseNumstatZ,
  runGit,
  type DiffFileResult,
  type DiffFileStatus,
  type GitService,
} from '../git';

const MAX_DIFF_BYTES = 1024 * 1024;
const MAX_DIFF_LINES = 5000;
const BINARY_CHANGED_MARKER = '二进制文件已变更';
const ACTIVE_RUN_STATUSES = ['等待中', '运行中', '待人工干预'] as const;

export type ChangeType = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied';

export interface ChangeFileSummary {
  path: string;
  oldPath?: string;
  changeType: ChangeType;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}

export interface TaskChangesDto {
  taskId: string;
  worktreeId: string | null;
  worktreePath: string | null;
  branch: string | null;
  baseRef: string | null;
  baseCommit: string | null;
  headCommit: string | null;
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  files: ChangeFileSummary[];
}

export interface ChangeFileDto {
  taskId: string;
  worktreeId: string;
  baseCommit: string;
  path: string;
  oldPath?: string;
  changeType: ChangeType;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  truncated: boolean;
  patch: string;
}

export interface RevertChangeInput {
  filePath?: string;
  all?: boolean;
}

export interface RevertChangeResult {
  taskId: string;
  worktreeId: string;
  branch: string;
  baseCommit: string;
  reverted: ChangeFileSummary[];
  committed: boolean;
  commit: string | null;
  headCommit: string | null;
}

export interface SnapshotFileSummary {
  path: string;
  oldPath?: string;
  changeType: Exclude<ChangeType, 'copied'> | 'binary';
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface SnapshotResult {
  taskId: string;
  runId: string;
  worktreeId: string;
  baseCommit: string;
  headCommit: string;
  commit: string | null;
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  files: SnapshotFileSummary[];
}

export interface ChangeServiceOptions {
  db: SqlDatabase;
  git?: GitService;
  maxDiffBytes?: number;
  maxDiffLines?: number;
}

interface TaskRow {
  id: string;
  goal_id: string | null;
}

interface RunRow {
  id: string;
  task_id: string;
  goal_id: string | null;
  worktree_id: string | null;
}

interface WorktreeRow {
  id: string;
  task_id: string;
  path: string;
  branch: string;
  base_ref: string;
  base_commit: string;
  status: string;
}

interface ActiveRunRow {
  id: string;
  status: string;
}

const CHANGE_TYPE_BY_GIT_STATUS: Record<DiffFileStatus, ChangeType> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'modified',
  U: 'modified',
  X: 'modified',
};

const SNAPSHOT_CHANGE_TYPE_BY_GIT_STATUS: Record<DiffFileStatus, Exclude<ChangeType, 'copied'>> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  C: 'added',
  T: 'modified',
  U: 'modified',
  X: 'modified',
};

function indexLockError(detail?: string): DomainError {
  return new DomainError(
    ApiStatusCode.CONFLICT,
    'Git 索引锁被占用（index.lock），请等待占用进程结束或人工确认后清理，本次未执行撤销',
    undefined,
    { reason: 'index-lock', detail: detail ?? null }
  );
}

function assertSafeRelativePath(filePath: string): string {
  const invalid = (message: string) =>
    validationFailed([{ field: 'filePath', rule: 'safe-relative-path', message }]);
  if (!filePath.trim()) throw invalid('文件路径不能为空');
  if (/[\x00\r\n]/.test(filePath)) throw invalid('文件路径不能包含空字节或换行符');

  const normalized = filePath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw invalid('文件路径必须是 worktree 内的相对路径');
  }
  const segments = normalized.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..' || s.toLowerCase() === '.git')) {
    throw invalid('文件路径不能包含空段、.、.. 或 .git');
  }
  return filePath;
}

function asChangeFile(file: {
  path: string;
  oldPath?: string;
  status: DiffFileStatus;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}): ChangeFileSummary {
  return {
    path: file.path,
    ...(file.oldPath !== undefined ? { oldPath: file.oldPath } : {}),
    changeType: CHANGE_TYPE_BY_GIT_STATUS[file.status],
    additions: file.additions,
    deletions: file.deletions,
    binary: file.binary,
  };
}

function splitZ(output: string): string[] {
  return output.split('\0').filter((value) => value.length > 0);
}

export class ChangeService {
  private readonly db: SqlDatabase;
  private readonly maxDiffBytes: number;
  private readonly maxDiffLines: number;
  private gitInstance: GitService | null;
  private readonly reverting = new Set<string>();

  constructor(options: ChangeServiceOptions) {
    this.db = options.db;
    this.gitInstance = options.git ?? null;
    this.maxDiffBytes = options.maxDiffBytes ?? MAX_DIFF_BYTES;
    this.maxDiffLines = options.maxDiffLines ?? MAX_DIFF_LINES;
  }

  private async getGit(): Promise<GitService> {
    if (!this.gitInstance) {
      this.gitInstance = await createGitService();
    }
    return this.gitInstance;
  }

  private getTask(taskId: string): TaskRow {
    const task = this.db.prepare('SELECT id, goal_id FROM tasks WHERE id = ?').get<TaskRow>(taskId);
    if (!task) throw notFound('任务', taskId);
    return task;
  }

  private getRun(runId: string): RunRow {
    const run = this.db
      .prepare('SELECT id, task_id, goal_id, worktree_id FROM runs WHERE id = ?')
      .get<RunRow>(runId);
    if (!run) throw notFound('运行', runId);
    return run;
  }

  private getWorktree(taskId: string, required: boolean): WorktreeRow | null {
    this.getTask(taskId);
    const row = this.db.prepare('SELECT * FROM worktrees WHERE task_id = ?').get<WorktreeRow>(taskId);
    if (!row && required) {
      throw notFound('任务 worktree', taskId);
    }
    return row ?? null;
  }

  private assertWorktreePathExists(worktree: WorktreeRow): void {
    if (!fs.existsSync(worktree.path)) {
      throw new DomainError(ApiStatusCode.CONFLICT, `worktree 目录不存在：${worktree.path}`, undefined, {
        reason: 'worktree-missing',
        worktreeId: worktree.id,
      });
    }
  }

  private assertRevertAllowed(worktree: WorktreeRow): void {
    if (worktree.status === 'merged') {
      throw new DomainError(ApiStatusCode.CONFLICT, '已合并的变更不能撤销', undefined, {
        reason: 'changes-merged',
        worktreeId: worktree.id,
      });
    }
    const merged = this.db
      .prepare("SELECT 1 AS found FROM merges WHERE task_id = ? AND status = 'succeeded' LIMIT 1")
      .get<{ found: number }>(worktree.task_id);
    if (merged) {
      throw new DomainError(ApiStatusCode.CONFLICT, '已合并的变更不能撤销', undefined, {
        reason: 'changes-merged',
        worktreeId: worktree.id,
      });
    }
    this.assertWorktreePathExists(worktree);
    this.assertExclusive(worktree);
    if (worktree.status !== 'ready') {
      throw new DomainError(
        ApiStatusCode.CONFLICT,
        `worktree 当前状态为 ${worktree.status}，不允许执行撤销`,
        undefined,
        { reason: 'worktree-not-ready', worktreeId: worktree.id, status: worktree.status }
      );
    }
  }

  private assertExclusive(worktree: WorktreeRow): void {
    if (worktree.status === 'in_use') {
      throw new DomainError(ApiStatusCode.CONFLICT, 'worktree 正被运行占用，不能执行撤销', undefined, {
        reason: 'worktree-not-exclusive',
        worktreeId: worktree.id,
      });
    }

    const placeholders = ACTIVE_RUN_STATUSES.map(() => '?').join(', ');
    const active = this.db
      .prepare(
        `SELECT id, status FROM runs
         WHERE (task_id = ? OR worktree_id = ?) AND status IN (${placeholders})
         ORDER BY queued_at ASC`
      )
      .all<ActiveRunRow>(worktree.task_id, worktree.id, ...ACTIVE_RUN_STATUSES);
    if (active.length > 0) {
      throw new DomainError(ApiStatusCode.CONFLICT, 'worktree 正被运行占用，不能执行撤销', undefined, {
        reason: 'worktree-not-exclusive',
        worktreeId: worktree.id,
        runs: active.map((r) => ({ id: r.id, status: r.status })),
      });
    }

    if (this.reverting.has(worktree.id)) {
      throw new DomainError(ApiStatusCode.CONFLICT, '该 worktree 已有撤销操作在执行', undefined, {
        reason: 'revert-in-progress',
        worktreeId: worktree.id,
      });
    }
  }

  private async assertNoIndexLock(worktreePath: string): Promise<void> {
    const res = await runGit(['rev-parse', '--git-path', 'index.lock'], { cwd: worktreePath });
    const lockPath = res.stdout.trim();
    if (lockPath && fs.existsSync(path.resolve(worktreePath, lockPath))) {
      throw indexLockError(lockPath);
    }
  }

  private async readPreStagedPaths(worktreePath: string): Promise<string[]> {
    const [nameOnly, nameStatus] = await Promise.all([
      runGit(['diff', '--cached', '--name-only', '-M', '-z'], { cwd: worktreePath }),
      runGit(['diff', '--cached', '--name-status', '-M', '-z'], { cwd: worktreePath }),
    ]);
    const paths = new Set(splitZ(nameOnly.stdout));
    for (const entry of parseNameStatusZ(nameStatus.stdout)) {
      if (entry.path) paths.add(entry.path);
      if (entry.oldPath) paths.add(entry.oldPath);
    }
    return [...paths];
  }

  private async readSnapshotFiles(
    worktreePath: string,
    baseCommit: string,
    env: NodeJS.ProcessEnv
  ): Promise<SnapshotFileSummary[]> {
    const [numstat, nameStatus] = await Promise.all([
      runGit(['diff', '--cached', '--numstat', '-M', '-z', baseCommit], { cwd: worktreePath, env }),
      runGit(['diff', '--cached', '--name-status', '-M', '-z', baseCommit], { cwd: worktreePath, env }),
    ]);
    const statusByKey = new Map<string, DiffFileStatus>();
    for (const entry of parseNameStatusZ(nameStatus.stdout)) {
      const key = entry.oldPath === undefined ? entry.path : `${entry.oldPath}\0${entry.path}`;
      statusByKey.set(key, entry.status);
    }
    return parseNumstatZ(numstat.stdout).map((entry) => {
      const key = entry.oldPath === undefined ? entry.path : `${entry.oldPath}\0${entry.path}`;
      const status = statusByKey.get(key) ?? (entry.oldPath === undefined ? 'M' : 'R');
      return {
        path: entry.path,
        ...(entry.oldPath === undefined ? {} : { oldPath: entry.oldPath }),
        changeType: entry.binary ? 'binary' : SNAPSHOT_CHANGE_TYPE_BY_GIT_STATUS[status],
        additions: entry.binary || entry.additions === null ? 0 : entry.additions,
        deletions: entry.binary || entry.deletions === null ? 0 : entry.deletions,
        binary: entry.binary,
      };
    });
  }

  private async readSnapshotPaths(worktreePath: string, env: NodeJS.ProcessEnv): Promise<string[]> {
    const res = await runGit(['diff', '--cached', '--name-status', '-M', '-z'], { cwd: worktreePath, env });
    const paths = new Set<string>();
    for (const entry of parseNameStatusZ(res.stdout)) {
      if (entry.path) paths.add(entry.path);
      if (entry.oldPath) paths.add(entry.oldPath);
    }
    return [...paths];
  }

  async getTaskChanges(taskId: string): Promise<TaskChangesDto> {
    const worktree = this.getWorktree(taskId, false);
    if (!worktree) {
      return {
        taskId,
        worktreeId: null,
        worktreePath: null,
        branch: null,
        baseRef: null,
        baseCommit: null,
        headCommit: null,
        totalFiles: 0,
        totalAdditions: 0,
        totalDeletions: 0,
        files: [],
      };
    }
    this.assertWorktreePathExists(worktree);
    await this.withGitErrors(taskId, '检查索引锁', () => this.assertNoIndexLock(worktree.path));

    const git = await this.getGit();
    const [summary, headCommit] = await Promise.all([
      this.withGitErrors(taskId, '读取变更', () =>
        git.diffSummary(worktree.path, { base: worktree.base_commit })
      ),
      this.withGitErrors(taskId, '读取 HEAD', () => git.head(worktree.path)),
    ]);

    return {
      taskId,
      worktreeId: worktree.id,
      worktreePath: worktree.path,
      branch: worktree.branch,
      baseRef: worktree.base_ref,
      baseCommit: worktree.base_commit,
      headCommit,
      totalFiles: summary.totalFiles,
      totalAdditions: summary.totalAdditions,
      totalDeletions: summary.totalDeletions,
      files: summary.files.map(asChangeFile),
    };
  }

  async snapshot(runId: string): Promise<SnapshotResult> {
    const run = this.getRun(runId);
    const task = this.getTask(run.task_id);
    const worktree = this.getWorktree(run.task_id, true)!;
    this.assertWorktreePathExists(worktree);
    await this.withGitErrors(run.task_id, '检查索引锁', () => this.assertNoIndexLock(worktree.path));

    const preStagedPaths = await this.withGitErrors(run.task_id, '读取暂存区', () =>
      this.readPreStagedPaths(worktree.path)
    );
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-change-index-'));
    const tempIndex = path.join(tempDir, 'index');
    const tempEnv = { GIT_INDEX_FILE: tempIndex };
    let commit: string | null = null;
    let headCommit = '';
    let files: SnapshotFileSummary[] = [];
    let snapshotPaths: string[] = [];

    try {
      await this.withGitErrors(run.task_id, '生成运行快照', async () => {
        await runGit(['read-tree', 'HEAD'], { cwd: worktree.path, env: tempEnv });
        await runGit(['add', '-A'], { cwd: worktree.path, env: tempEnv });
        if (preStagedPaths.length > 0) {
          await runGit(['reset', '-q', 'HEAD', '--', ...preStagedPaths], {
            cwd: worktree.path,
            env: tempEnv,
          });
        }

        const tree = (await runGit(['write-tree'], { cwd: worktree.path, env: tempEnv })).stdout.trim();
        const headTree = (await runGit(['rev-parse', 'HEAD^{tree}'], { cwd: worktree.path })).stdout.trim();
        if (tree !== headTree) {
          files = await this.readSnapshotFiles(worktree.path, worktree.base_commit, tempEnv);
          snapshotPaths = await this.readSnapshotPaths(worktree.path, tempEnv);
          if (snapshotPaths.length === 0) {
            snapshotPaths = [
              ...new Set(files.flatMap((file) => (file.oldPath ? [file.path, file.oldPath] : [file.path]))),
            ];
          }
          const newCommit = (
            await runGit(['commit-tree', tree, '-p', 'HEAD', '-m', `nexus: snapshot ${runId}`], {
              cwd: worktree.path,
            })
          ).stdout.trim();
          await runGit(['update-ref', 'HEAD', newCommit], { cwd: worktree.path });
          commit = newCommit;
          await runGit(['reset', '--mixed', 'HEAD', '--', ...snapshotPaths], { cwd: worktree.path });
        }
        headCommit = (await runGit(['rev-parse', 'HEAD'], { cwd: worktree.path })).stdout.trim();
      });
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }

    const totalAdditions = files.reduce((sum, file) => sum + file.additions, 0);
    const totalDeletions = files.reduce((sum, file) => sum + file.deletions, 0);
    const goalId = run.goal_id ?? task.goal_id;
    const createdAt = nowIso();

    this.db.transaction(() => {
      this.db.prepare("DELETE FROM changes WHERE task_id = ? AND status = 'pending'").run(run.task_id);
      const insert = this.db.prepare(
        `INSERT INTO changes
          (id, task_id, goal_id, run_id, base_commit, head_commit, file_path, old_path,
           change_type, additions, deletions, size_bytes, is_large, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 'pending', ?)`
      );
      for (const file of files) {
        insert.run(
          newId('chg'),
          run.task_id,
          goalId,
          run.id,
          worktree.base_commit,
          headCommit,
          file.path,
          file.oldPath ?? null,
          file.changeType,
          file.additions,
          file.deletions,
          createdAt
        );
      }
      appendStateEvent(this.db, 'task_state_events', {
        aggregateId: run.task_id,
        eventType: 'change.updated',
        actorType: 'SYSTEM',
        actorId: 'change-service',
        payload: {
          taskId: run.task_id,
          runId: run.id,
          summary: {
            totalFiles: files.length,
            totalAdditions,
            totalDeletions,
          },
        },
      });
    });

    await this.syncWorktreeState(run.task_id, worktree);
    return {
      taskId: run.task_id,
      runId: run.id,
      worktreeId: worktree.id,
      baseCommit: worktree.base_commit,
      headCommit,
      commit,
      totalFiles: files.length,
      totalAdditions,
      totalDeletions,
      files,
    };
  }

  async getChangeFile(taskId: string, filePath: string): Promise<ChangeFileDto> {
    const safePath = assertSafeRelativePath(filePath);
    const worktree = this.getWorktree(taskId, true)!;
    this.assertWorktreePathExists(worktree);
    await this.withGitErrors(taskId, '检查索引锁', () => this.assertNoIndexLock(worktree.path));

    const git = await this.getGit();
    const [summary, diff] = await this.withGitErrors(taskId, '读取单文件 diff', async () => {
      const summary = await git.diffSummary(worktree.path, { base: worktree.base_commit });
      const entry = summary.files.find((file) => file.path === safePath);
      if (!entry) throw notFound('变更文件', safePath);
      const diff = await git.diffFile(worktree.path, {
        path: safePath,
        base: worktree.base_commit,
        maxBytes: this.maxDiffBytes,
        maxLines: this.maxDiffLines,
      });
      return [summary, diff] as const;
    });

    const entry = summary.files.find((file) => file.path === safePath)!;
    return this.toChangeFileDto(taskId, worktree.id, worktree.base_commit, entry, diff);
  }

  async revertChange(taskId: string, input: RevertChangeInput): Promise<RevertChangeResult> {
    const worktree = this.getWorktree(taskId, true)!;
    this.assertRevertAllowed(worktree);

    const filePath = input.filePath === undefined ? undefined : assertSafeRelativePath(input.filePath);
    if (filePath === undefined && input.all !== true) {
      throw validationFailed([
        { field: 'filePath', rule: 'required|all', message: '必须指定 filePath 或 all: true' },
      ]);
    }

    this.reverting.add(worktree.id);
    try {
      await this.withGitErrors(taskId, '检查索引锁', () => this.assertNoIndexLock(worktree.path));

      const git = await this.getGit();
      const summary = await this.withGitErrors(taskId, '读取变更', () =>
        git.diffSummary(worktree.path, { base: worktree.base_commit })
      );
      const targets = filePath
        ? summary.files.filter((file) => file.path === filePath)
        : summary.files;
      if (filePath && targets.length === 0) throw notFound('变更文件', filePath);
      if (targets.length === 0) {
        const state = await this.syncWorktreeState(taskId, worktree);
        return {
          taskId,
          worktreeId: worktree.id,
          branch: worktree.branch,
          baseCommit: worktree.base_commit,
          reverted: [],
          committed: false,
          commit: null,
          headCommit: state.headCommit,
        };
      }

      const restore: string[] = [];
      const remove: string[] = [];
      for (const target of targets) {
        if (target.status === 'A') {
          remove.push(target.path);
        } else if (target.status === 'R') {
          if (target.oldPath) restore.push(target.oldPath);
          remove.push(target.path);
        } else if (target.status === 'C') {
          remove.push(target.path);
        } else {
          restore.push(target.path);
        }
      }

      const touchedPaths = [...new Set(targets.flatMap((t) => (t.oldPath ? [t.path, t.oldPath] : [t.path])))];
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-change-index-'));
      const tempIndex = path.join(tempDir, 'index');
      const tempEnv = { GIT_INDEX_FILE: tempIndex };
      let committed = false;
      let commit: string | null = null;
      try {
        await this.withGitErrors(taskId, '撤销变更', async () => {
          if (restore.length > 0) {
            await runGit(['restore', `--source=${worktree.base_commit}`, '--worktree', '--', ...restore], {
              cwd: worktree.path,
            });
          }
          for (const filePath of remove) {
            fs.rmSync(path.join(worktree.path, filePath), { recursive: true, force: true });
          }
        });

        await this.withGitErrors(taskId, '生成临时索引', async () => {
          await runGit(['read-tree', 'HEAD'], { cwd: worktree.path, env: tempEnv });
          await runGit(['add', '-A', '--', ...touchedPaths], { cwd: worktree.path, env: tempEnv });
          const tree = (await runGit(['write-tree'], { cwd: worktree.path, env: tempEnv })).stdout.trim();
          const headTree = (await runGit(['rev-parse', 'HEAD^{tree}'], { cwd: worktree.path })).stdout.trim();
          if (tree !== headTree) {
            const label = filePath ? ` ${filePath}` : ' all changes';
            commit = (
              await runGit(['commit-tree', tree, '-p', 'HEAD', '-m', `nexus: revert ${taskId}${label}`], {
                cwd: worktree.path,
              })
            ).stdout.trim();
            await runGit(['update-ref', 'HEAD', commit], { cwd: worktree.path });
            committed = true;
          }
          await runGit(['reset', '--mixed', 'HEAD', '--', ...touchedPaths], { cwd: worktree.path });
        });
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }

      const remaining = await this.withGitErrors(taskId, '校验撤销结果', () =>
        git.diffSummary(worktree.path, { base: worktree.base_commit, paths: touchedPaths })
      );
      if (remaining.totalFiles > 0) {
        throw new DomainError(ApiStatusCode.CONFLICT, '撤销后仍检测到文件差异，已停止提交', undefined, {
          reason: 'revert-incomplete',
          remaining: remaining.files.map((file) => file.path),
        });
      }

      const state = await this.syncWorktreeState(taskId, worktree);
      return {
        taskId,
        worktreeId: worktree.id,
        branch: worktree.branch,
        baseCommit: worktree.base_commit,
        reverted: targets.map(asChangeFile),
        committed,
        commit: committed ? state.headCommit : null,
        headCommit: state.headCommit,
      };
    } finally {
      this.reverting.delete(worktree.id);
    }
  }

  private async syncWorktreeState(
    taskId: string,
    worktree: WorktreeRow
  ): Promise<{ headCommit: string | null; dirty: boolean }> {
    const git = await this.getGit();
    const [headCommit, dirty] = await this.withGitErrors(taskId, '同步 worktree 状态', () =>
      Promise.all([git.head(worktree.path), git.dirty(worktree.path)])
    );
    this.db
      .prepare(
        'UPDATE worktrees SET head_commit = ?, dirty = ?, version = version + 1, updated_at = ? WHERE id = ?'
      )
      .run(headCommit, dirty ? 1 : 0, nowIso(), worktree.id);
    return { headCommit, dirty };
  }

  private async withGitErrors<T>(taskId: string, action: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof DomainError) throw err;
      if (err instanceof GitIndexLockError) throw indexLockError(err.stderr || err.message);
      if (err instanceof GitError) {
        throw new DomainError(ApiStatusCode.CONFLICT, `${action}失败：${err.message}`, undefined, {
          reason: 'git-error',
          taskId,
          gitCode: err.code,
        });
      }
      throw err;
    }
  }

  private toChangeFileDto(
    taskId: string,
    worktreeId: string,
    baseCommit: string,
    entry: {
      path: string;
      oldPath?: string;
      status: DiffFileStatus;
    },
    diff: DiffFileResult
  ): ChangeFileDto {
    return {
      taskId,
      worktreeId,
      baseCommit,
      path: entry.path,
      ...(entry.oldPath !== undefined ? { oldPath: entry.oldPath } : {}),
      changeType: CHANGE_TYPE_BY_GIT_STATUS[entry.status],
      additions: diff.additions,
      deletions: diff.deletions,
      binary: diff.binary,
      truncated: diff.binary ? false : diff.truncated,
      patch: diff.binary ? BINARY_CHANGED_MARKER : diff.patch,
    };
  }
}

export function createChangeService(options: ChangeServiceOptions): ChangeService {
  return new ChangeService(options);
}
