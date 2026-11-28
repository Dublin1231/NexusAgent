import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SqlDatabase } from '../db/driver';
import { appendStateEvent } from '../events/stateEvents';
import { createGitService, type GitService, type ResolvedBaseRef } from '../git';
import { newId, nowIso } from '../ids';
import {
  WorktreeCreationError,
  WorktreeNotFoundError,
  WorktreeStateConflictError,
} from './errors';
import {
  assertPathInsideRoot,
  buildWorktreePath,
  resolveDefaultWorktreesRoot,
  resolveUniqueBranchName,
} from './naming';
import {
  DEFAULT_REMOVE_RETRY_DELAYS_MS,
  computeNextRetryDelayMs,
  removeWorktreeWithBackoff,
  type RemoveWorktreeOutcome,
  type WorktreeAclInjectOptions,
} from './removal';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CAPABILITIES_PATH = path.resolve(MODULE_DIR, '../agents/capabilities.json');

export type WorktreeStatus =
  | 'creating'
  | 'ready'
  | 'in_use'
  | 'merged'
  | 'removing'
  | 'removed'
  | 'orphaned'
  | 'failed';

export interface WorktreeDto {
  id: string;
  taskId: string;
  goalId: string | null;
  projectId: string;
  path: string;
  branch: string;
  baseRef: string;
  baseCommit: string;
  headCommit: string | null;
  status: WorktreeStatus;
  dirty: boolean;
  removalAttempts: number;
  lastError: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorktreeServiceOptions {
  db: SqlDatabase;
  git?: GitService;
  /** 可注入根目录，测试必须传 os.tmpdir() 下路径，禁止写入真实 %LOCALAPPDATA% */
  rootDir?: string;
  retryDelaysMs?: readonly number[];
  rmSyncFn?: typeof fs.rmSync;
  platform?: NodeJS.Platform;
  now?: () => Date;
  capabilitiesPath?: string;
  supportsResume?: (adapterId: string) => boolean;
}

export interface EnsureWorktreeInput {
  projectId: string;
  projectSlug: string;
  repoPath: string;
  taskId: string;
  taskShort: string;
  branchSlug?: string;
  goalId?: string | null;
  preferredBaseRef?: string;
  projectBaseRef?: string;
  actorType?: 'USER' | 'AGENT' | 'SYSTEM';
  actorId?: string | null;
}

export interface EnsureWorktreeResult {
  worktree: WorktreeDto;
  reused: boolean;
}

export interface RemoveWorktreeOptions {
  id?: string;
  taskId?: string;
  repoPath: string;
  discardUnmerged?: boolean;
  compareBaseRef?: string;
  actorType?: 'USER' | 'AGENT' | 'SYSTEM';
  actorId?: string | null;
  acl?: WorktreeAclInjectOptions;
}

export interface OrphanedDiskWorktree {
  repoPath: string;
  path: string;
  branch: string | null;
  head: string | null;
}

export interface RecoverWorktreesOptions {
  /** projectId -> 主仓库绝对路径；若未传则从 projects 表读取 directory_path */
  repoPathsByProjectId?: Record<string, string>;
  /** 可选额外扫描的主仓库路径（用于发现库外孤儿目录） */
  extraRepoPaths?: string[];
  acl?: WorktreeAclInjectOptions;
}

export interface RecoverWorktreeErrorItem {
  stage: 'creating' | 'repo_scan' | 'active_check';
  projectId?: string;
  worktreeId?: string;
  repoPath?: string;
  error: string;
}

export interface RecoverWorktreesReport {
  removedFromRemoving: string[];
  pendingRemoving: string[];
  recoveredReadyFromCreating: string[];
  markedFailedFromCreating: string[];
  markedOrphanedRows: string[];
  orphanedDiskWorktrees: OrphanedDiskWorktree[];
  errors: RecoverWorktreeErrorItem[];
}

export interface AutoCleanOptions {
  retentionDays?: number;
  repoPathsByProjectId?: Record<string, string>;
  acl?: WorktreeAclInjectOptions;
}

export interface AutoCleanItem {
  worktreeId: string;
  taskId: string;
  path: string;
  action: 'removed' | 'removing' | 'skipped';
  reason: string;
}

interface WorktreeRow {
  id: string;
  task_id: string;
  goal_id: string | null;
  project_id: string;
  path: string;
  branch: string;
  base_ref: string;
  base_commit: string;
  head_commit: string | null;
  status: WorktreeStatus;
  dirty: number;
  removal_attempts: number;
  last_error: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

function toDto(r: WorktreeRow): WorktreeDto {
  return {
    id: r.id,
    taskId: r.task_id,
    goalId: r.goal_id,
    projectId: r.project_id,
    path: r.path,
    branch: r.branch,
    baseRef: r.base_ref,
    baseCommit: r.base_commit,
    headCommit: r.head_commit,
    status: r.status,
    dirty: Number(r.dirty) === 1,
    removalAttempts: Number(r.removal_attempts),
    lastError: r.last_error,
    version: Number(r.version),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function normalizeCompare(p: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function loadDefaultResumeChecker(capabilitiesPath: string): (adapterId: string) => boolean {
  let parsed: Record<string, { capabilities?: { resume?: { status?: string }; supportsNativeResume?: boolean } }> = {};
  try {
    if (fs.existsSync(capabilitiesPath)) {
      parsed = JSON.parse(fs.readFileSync(capabilitiesPath, 'utf8'));
    }
  } catch {
    parsed = {};
  }
  const alias: Record<string, string> = {
    codex: 'codex-cli',
    'codex-cli': 'codex-cli',
    claude: 'claude-code',
    'claude-code': 'claude-code',
  };

  return (adapterId: string) => {
    const key = alias[adapterId] ?? adapterId;
    const caps = parsed[key]?.capabilities;
    if (!caps) return false;
    // BE-311：收紧为严格要求 supportsNativeResume === true，不再仅靠 resume.status 放行
    if (caps.supportsNativeResume !== true) return false;
    return caps.resume?.status === 'verified';
  };
}

export class WorktreeService {
  readonly db: SqlDatabase;
  readonly rootDir: string;
  private gitInstance: GitService | null;
  readonly configuredRetryDelaysMs?: readonly number[];
  private readonly rmSyncFn?: typeof fs.rmSync;
  private readonly platform: NodeJS.Platform;
  private readonly now: () => Date;
  private readonly supportsResume: (adapterId: string) => boolean;
  private readonly inFlightRemovals = new Set<string>();
  private readonly removingListeners = new Set<(worktreeId: string, nextRetryAtMs: number) => void>();

  constructor(options: WorktreeServiceOptions) {
    this.db = options.db;
    this.gitInstance = options.git ?? null;
    this.platform = options.platform ?? process.platform;
    this.rootDir = path.resolve(options.rootDir ?? resolveDefaultWorktreesRoot(process.env, this.platform));
    this.configuredRetryDelaysMs = options.retryDelaysMs;
    this.rmSyncFn = options.rmSyncFn;
    this.now = options.now ?? (() => new Date());
    this.supportsResume =
      options.supportsResume ?? loadDefaultResumeChecker(options.capabilitiesPath ?? DEFAULT_CAPABILITIES_PATH);
  }

  onRemoving(listener: (worktreeId: string, nextRetryAtMs: number) => void): () => void {
    this.removingListeners.add(listener);
    return () => this.removingListeners.delete(listener);
  }

  private emitRemoving(worktreeId: string, nextRetryAt: string | null): void {
    if (!nextRetryAt) return;
    const ms = Date.parse(nextRetryAt);
    const targetMs = Number.isFinite(ms) ? ms : this.now().getTime();
    for (const listener of this.removingListeners) {
      listener(worktreeId, targetMs);
    }
  }

  private async getGit(): Promise<GitService> {
    if (!this.gitInstance) {
      this.gitInstance = await createGitService();
    }
    return this.gitInstance;
  }

  getById(id: string): WorktreeDto | null {
    const row = this.db.prepare('SELECT * FROM worktrees WHERE id = ?').get<WorktreeRow>(id);
    return row ? toDto(row) : null;
  }

  getByTaskId(taskId: string): WorktreeDto | null {
    const row = this.db.prepare('SELECT * FROM worktrees WHERE task_id = ?').get<WorktreeRow>(taskId);
    return row ? toDto(row) : null;
  }

  /**
   * 解析基线分支（§6.1）：显式指定 > 项目设置 > 自动探测（origin/HEAD → origin/main → origin/master → main → master）。
   */
  async resolveBase(
    repoPath: string,
    opts: { preferredBaseRef?: string; projectBaseRef?: string } = {}
  ): Promise<ResolvedBaseRef> {
    const git = await this.getGit();
    const chosen = opts.preferredBaseRef?.trim() || opts.projectBaseRef?.trim() || undefined;
    return git.resolveBaseRef(repoPath, chosen);
  }

  /**
   * 为任务创建或复用独立 worktree（§3.2 三段式 + §6.1）：
   * - ready / in_use / merged 且目录存在 → 直接复用同一路径与分支；
   * - ready / in_use 但目录丢失 → 不静默新建，置 orphaned 并报错交崩溃恢复/人工处理；
   * - removed / failed / orphaned 重建 → 更新同一 task_id 行（尊重 task_id UNIQUE）；
   * - 创建失败 → 置 failed 并清理半成品，绝不退回主检出执行。
   */
  async ensureForTask(input: EnsureWorktreeInput): Promise<EnsureWorktreeResult> {
    const git = await this.getGit();
    const actorType = input.actorType ?? 'SYSTEM';
    const actorId = input.actorId ?? 'worktree-service';
    const existing = this.db.prepare('SELECT * FROM worktrees WHERE task_id = ?').get<WorktreeRow>(input.taskId);

    if (existing) {
      if (existing.status === 'ready' || existing.status === 'in_use' || existing.status === 'merged') {
        if (fs.existsSync(existing.path) && (await git.isRepo(existing.path))) {
          return { worktree: toDto(existing), reused: true };
        }
        this.db.transaction(() => {
          this.db
            .prepare(
              `UPDATE worktrees SET status = 'orphaned', last_error = ?, version = version + 1, updated_at = ? WHERE id = ?`
            )
            .run('worktree 目录在磁盘上丢失', this.now().toISOString(), existing.id);
          appendStateEvent(this.db, 'worktree_state_events', {
            aggregateId: existing.id,
            eventType: 'worktree.orphaned',
            actorType,
            actorId,
            payload: { path: existing.path, reason: 'missing_on_disk' },
          });
        });
        throw new WorktreeStateConflictError(
          `任务 ${input.taskId} 的 worktree 目录已丢失（${existing.path}），请先执行恢复处理，禁止静默新建`,
          { worktreeId: existing.id, path: existing.path, status: 'orphaned' }
        );
      }

      if (existing.status === 'creating' || existing.status === 'removing') {
        throw new WorktreeStateConflictError(
          `任务 ${input.taskId} 的 worktree 当前处于 ${existing.status} 状态，需先完成恢复或删除`,
          { worktreeId: existing.id, status: existing.status }
        );
      }
    }

    const base = await this.resolveBase(input.repoPath, {
      preferredBaseRef: input.preferredBaseRef,
      projectBaseRef: input.projectBaseRef,
    });

    const targetPath = buildWorktreePath({
      rootDir: this.rootDir,
      projectId: input.projectId,
      projectSlug: input.projectSlug,
      taskId: input.taskId,
      taskShort: input.taskShort,
    });
    if (normalizeCompare(targetPath, this.platform) === normalizeCompare(input.repoPath, this.platform)) {
      throw new WorktreeCreationError('禁止把主仓库目录作为任务 worktree', existing?.id ?? '', targetPath, '');
    }

    const branch = await resolveUniqueBranchName(
      input.taskShort,
      input.branchSlug ?? input.taskShort,
      async (candidate) => {
        if (await git.branchExists(input.repoPath, candidate)) return true;
        const usedInDb = this.db
          .prepare("SELECT 1 FROM worktrees WHERE branch = ? AND status NOT IN ('removed', 'failed')")
          .get(candidate);
        return Boolean(usedInDb);
      }
    );

    // 第 1 段：事务内写 creating（若该 task_id 已有 removed/failed/orphaned 行，则复用该行更新）
    const worktreeId = existing?.id ?? newId('wt');
    const ts = this.now().toISOString();
    this.db.transaction(() => {
      if (existing) {
        this.db
          .prepare(
            `UPDATE worktrees
             SET goal_id = ?, project_id = ?, path = ?, branch = ?, base_ref = ?, base_commit = ?,
                 head_commit = NULL, status = 'creating', dirty = 0, removal_attempts = 0, last_error = NULL,
                 version = version + 1, updated_at = ?
             WHERE id = ?`
          )
          .run(
            input.goalId ?? null,
            input.projectId,
            targetPath,
            branch,
            base.ref,
            base.commit,
            ts,
            worktreeId
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO worktrees (
               id, task_id, goal_id, project_id, path, branch, base_ref, base_commit,
               head_commit, status, dirty, removal_attempts, last_error, version, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'creating', 0, 0, NULL, 1, ?, ?)`
          )
          .run(worktreeId, input.taskId, input.goalId ?? null, input.projectId, targetPath, branch, base.ref, base.commit, ts, ts);
      }

      appendStateEvent(this.db, 'worktree_state_events', {
        aggregateId: worktreeId,
        eventType: 'worktree.creating',
        actorType,
        actorId,
        payload: {
          taskId: input.taskId,
          path: targetPath,
          branch,
          baseRef: base.ref,
          baseCommit: base.commit,
          recreated: Boolean(existing),
        },
      });
    });

    // 第 2 段：事务外执行 git worktree add
    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      await git.worktreeAdd(input.repoPath, {
        path: targetPath,
        branch,
        baseCommit: base.commit,
      });
    } catch (err) {
      this.cleanupPartialDirectory(targetPath);
      await git.worktreePrune(input.repoPath).catch(() => {});
      const errMsg = err instanceof Error ? err.message : String(err);

      this.db.transaction(() => {
        this.db
          .prepare(`UPDATE worktrees SET status = 'failed', last_error = ?, version = version + 1, updated_at = ? WHERE id = ?`)
          .run(errMsg, this.now().toISOString(), worktreeId);
        appendStateEvent(this.db, 'worktree_state_events', {
          aggregateId: worktreeId,
          eventType: 'worktree.failed',
          actorType,
          actorId,
          payload: { path: targetPath, branch, error: errMsg },
        });
      });

      throw new WorktreeCreationError(
        `创建 worktree 失败（严禁退回主检出执行，请将运行置失败或待人工处理）：${errMsg}`,
        worktreeId,
        targetPath,
        branch,
        err
      );
    }

    // 第 3 段：新事务置 ready
    const headCommit = (await git.head(targetPath)) ?? base.commit;
    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE worktrees SET status = 'ready', head_commit = ?, last_error = NULL, version = version + 1, updated_at = ? WHERE id = ?`
        )
        .run(headCommit, this.now().toISOString(), worktreeId);
      appendStateEvent(this.db, 'worktree_state_events', {
        aggregateId: worktreeId,
        eventType: 'worktree.ready',
        actorType,
        actorId,
        payload: { path: targetPath, branch, headCommit },
      });
    });

    return {
      worktree: this.getById(worktreeId)!,
      reused: false,
    };
  }

  private cleanupPartialDirectory(targetPath: string): void {
    try {
      const safe = assertPathInsideRoot(targetPath, this.rootDir);
      if (fs.existsSync(safe)) {
        fs.rmSync(safe, { recursive: true, force: true });
      }
    } catch {
      /* 若路径校验不通过，绝不触碰任何外部目录 */
    }
  }

  private buildRemovingOutcome(row: WorktreeRow): RemoveWorktreeOutcome {
    const delays = this.configuredRetryDelaysMs ?? DEFAULT_REMOVE_RETRY_DELAYS_MS;
    const attempts = Number(row.removal_attempts ?? 0);
    const delayMs = computeNextRetryDelayMs(attempts, delays);
    const updatedMs = Date.parse(row.updated_at);
    const baseMs = Number.isFinite(updatedMs) ? updatedMs : this.now().getTime();
    return {
      worktreeId: row.id,
      path: row.path,
      branch: row.branch,
      branchPreserved: true,
      status: 'removing',
      attempts,
      nextRetryAt: new Date(baseMs + delayMs).toISOString(),
      usedNativeFallback: false,
      pruned: false,
      acl: {
        before: [],
        after: [],
        skippedNonWindows: this.platform !== 'win32',
      },
    };
  }

  /**
   * 删除 worktree（带预检、ACL 衔接、进程内互斥、立即返回 removing 交后台调度器重试，分支保留）。
   */
  async remove(options: RemoveWorktreeOptions): Promise<RemoveWorktreeOutcome> {
    const row = options.id
      ? this.db.prepare('SELECT * FROM worktrees WHERE id = ?').get<WorktreeRow>(options.id)
      : options.taskId
        ? this.db.prepare('SELECT * FROM worktrees WHERE task_id = ?').get<WorktreeRow>(options.taskId)
        : undefined;
    if (!row) {
      throw new WorktreeNotFoundError(options.id ?? options.taskId ?? '(empty)');
    }

    if (this.inFlightRemovals.has(row.id) || row.status === 'removing') {
      return this.buildRemovingOutcome(row);
    }

    this.inFlightRemovals.add(row.id);
    try {
      const git = await this.getGit();
      const fresh = this.db.prepare('SELECT * FROM worktrees WHERE id = ?').get<WorktreeRow>(row.id);
      if (!fresh) {
        throw new WorktreeNotFoundError(row.id);
      }
      if (fresh.status === 'removing') {
        return this.buildRemovingOutcome(fresh);
      }

      const outcome = await removeWorktreeWithBackoff({
        db: this.db,
        git,
        rootDir: this.rootDir,
        mainRepoPath: options.repoPath,
        worktree: fresh,
        discardUnmerged: options.discardUnmerged,
        compareBaseRef: options.compareBaseRef,
        actorType: options.actorType,
        actorId: options.actorId,
        retryDelaysMs: this.configuredRetryDelaysMs,
        rmSyncFn: this.rmSyncFn,
        acl: options.acl,
        platform: this.platform,
        now: this.now,
      });
      if (outcome.status === 'removing') {
        this.emitRemoving(outcome.worktreeId, outcome.nextRetryAt);
      }
      return outcome;
    } finally {
      this.inFlightRemovals.delete(row.id);
    }
  }

  /**
   * 由后台调度器调用：对处于 `removing` 状态的 worktree 执行单次退避重试或原生兜底删除（进程内互斥）。
   */
  async processScheduledRemoval(
    worktreeId: string,
    options: { repoPath: string; acl?: WorktreeAclInjectOptions }
  ): Promise<RemoveWorktreeOutcome | null> {
    const row = this.db.prepare('SELECT * FROM worktrees WHERE id = ?').get<WorktreeRow>(worktreeId);
    if (!row || row.status !== 'removing') {
      return null;
    }
    if (this.inFlightRemovals.has(row.id)) {
      return this.buildRemovingOutcome(row);
    }

    this.inFlightRemovals.add(row.id);
    try {
      const git = await this.getGit();
      const fresh = this.db.prepare('SELECT * FROM worktrees WHERE id = ?').get<WorktreeRow>(row.id);
      if (!fresh || fresh.status !== 'removing') {
        return null;
      }

      return await removeWorktreeWithBackoff({
        db: this.db,
        git,
        rootDir: this.rootDir,
        mainRepoPath: options.repoPath,
        worktree: fresh,
        discardUnmerged: true,
        actorType: 'SYSTEM',
        actorId: 'worktree-removal-scheduler',
        retryDelaysMs: this.configuredRetryDelaysMs,
        rmSyncFn: this.rmSyncFn,
        acl: options.acl,
        platform: this.platform,
        now: this.now,
      });
    } finally {
      this.inFlightRemovals.delete(row.id);
    }
  }

  /**
   * 崩溃恢复（§6.1 / §7.3）：
   * 1. removing → 登记进 pendingRemoving，交给 WorktreeRemovalScheduler 继续退避重试；
   * 2. creating → 目录有效则补登记为 ready，无效则清半成品并置 failed；
   * 3. 用 git worktree list --porcelain 与库对账：
   *    - 库中 ready/in_use 但磁盘丢失 → 标 orphaned；
   *    - 磁盘有但库中无记录 → 作为 orphanedDiskWorktrees 返回（不往 worktrees 表插无 task_id 行）。
   */
  async recover(options: RecoverWorktreesOptions = {}): Promise<RecoverWorktreesReport> {
    const git = await this.getGit();
    const report: RecoverWorktreesReport = {
      removedFromRemoving: [],
      pendingRemoving: [],
      recoveredReadyFromCreating: [],
      markedFailedFromCreating: [],
      markedOrphanedRows: [],
      orphanedDiskWorktrees: [],
      errors: [],
    };

    const resolveRepoPath = (projectId: string): string | null => {
      if (options.repoPathsByProjectId?.[projectId]) {
        return options.repoPathsByProjectId[projectId];
      }
      const p = this.db.prepare('SELECT directory_path FROM projects WHERE id = ?').get<{ directory_path: string }>(projectId);
      return p?.directory_path ?? null;
    };

    // 1. 盘点 removing（不阻塞同步删，交给后台 WorktreeRemovalScheduler 继续推进）
    const removingRows = this.db
      .prepare("SELECT id FROM worktrees WHERE status = 'removing' ORDER BY updated_at ASC, id ASC")
      .all<{ id: string }>();
    for (const row of removingRows) {
      report.pendingRemoving.push(row.id);
    }

    // 2. 处理中断的 creating（单项目/仓库异常时记录并继续处理下一个）
    const creatingRows = this.db.prepare("SELECT * FROM worktrees WHERE status = 'creating'").all<WorktreeRow>();
    for (const row of creatingRows) {
      const repoPath = resolveRepoPath(row.project_id);
      try {
        let registered = false;
        if (repoPath && fs.existsSync(repoPath) && (await git.isRepo(repoPath))) {
          const list = await git.worktreeList(repoPath);
          registered = list.some(
            (item) => normalizeCompare(item.path, this.platform) === normalizeCompare(row.path, this.platform)
          );
        }

        if (registered && fs.existsSync(row.path) && (await git.isRepo(row.path))) {
          const headCommit = (await git.head(row.path)) ?? row.base_commit;
          this.db.transaction(() => {
            this.db
              .prepare(
                `UPDATE worktrees SET status = 'ready', head_commit = ?, last_error = NULL, version = version + 1, updated_at = ? WHERE id = ?`
              )
              .run(headCommit, this.now().toISOString(), row.id);
            appendStateEvent(this.db, 'worktree_state_events', {
              aggregateId: row.id,
              eventType: 'worktree.ready',
              actorType: 'SYSTEM',
              actorId: 'reconcile-worktree',
              payload: { recoveredFrom: 'creating', path: row.path, headCommit },
            });
          });
          report.recoveredReadyFromCreating.push(row.id);
        } else {
          this.cleanupPartialDirectory(row.path);
          if (repoPath && fs.existsSync(repoPath)) {
            await git.worktreePrune(repoPath).catch(() => {});
          }
          this.db.transaction(() => {
            this.db
              .prepare(
                `UPDATE worktrees SET status = 'failed', last_error = ?, version = version + 1, updated_at = ? WHERE id = ?`
              )
              .run('创建过程崩溃且目录不存在或未完成登记', this.now().toISOString(), row.id);
            appendStateEvent(this.db, 'worktree_state_events', {
              aggregateId: row.id,
              eventType: 'worktree.failed',
              actorType: 'SYSTEM',
              actorId: 'reconcile-worktree',
              payload: { recoveredFrom: 'creating', path: row.path },
            });
          });
          report.markedFailedFromCreating.push(row.id);
        }
      } catch (err) {
        report.errors.push({
          stage: 'creating',
          projectId: row.project_id,
          worktreeId: row.id,
          repoPath: repoPath ?? undefined,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 3. 库内外对账（removing 仍在等待调度器删除，不应被误判为库外孤儿目录；单个仓库异常单独隔离）
    const activeRows = this.db
      .prepare("SELECT * FROM worktrees WHERE status IN ('ready', 'in_use', 'merged', 'removing')")
      .all<WorktreeRow>();
    const activeByNormPath = new Map<string, WorktreeRow>();
    for (const r of activeRows) {
      activeByNormPath.set(normalizeCompare(r.path, this.platform), r);
    }

    const repoPaths = new Set<string>();
    for (const p of Object.values(options.repoPathsByProjectId ?? {})) repoPaths.add(p);
    for (const p of options.extraRepoPaths ?? []) repoPaths.add(p);
    const dbProjects = this.db
      .prepare('SELECT id, directory_path, is_git FROM projects WHERE is_git = 1')
      .all<{ id: string; directory_path: string; is_git: number }>();
    const projectIdByNormRepo = new Map<string, string>();
    for (const p of dbProjects) {
      repoPaths.add(p.directory_path);
      projectIdByNormRepo.set(normalizeCompare(p.directory_path, this.platform), p.id);
    }

    const diskKnownPaths = new Set<string>();
    const seenOrphanPaths = new Set<string>();
    const scannedRepoPaths = new Set<string>();

    for (const repoPath of repoPaths) {
      if (!repoPath) continue;
      const normMain = normalizeCompare(repoPath, this.platform);
      const projectId = projectIdByNormRepo.get(normMain);
      try {
        if (!fs.existsSync(repoPath)) {
          report.errors.push({ stage: 'repo_scan', projectId, repoPath, error: `项目目录不存在：${repoPath}` });
          continue;
        }
        if (!(await git.isRepo(repoPath))) {
          report.errors.push({ stage: 'repo_scan', projectId, repoPath, error: `目录不是 git 仓库：${repoPath}` });
          continue;
        }
        const entries = await git.worktreeList(repoPath);
        scannedRepoPaths.add(normMain);

        for (const entry of entries) {
          const normEntry = normalizeCompare(entry.path, this.platform);
          diskKnownPaths.add(normEntry);
          if (normEntry === normMain) continue;
          if (!activeByNormPath.has(normEntry) && !seenOrphanPaths.has(normEntry)) {
            seenOrphanPaths.add(normEntry);
            report.orphanedDiskWorktrees.push({
              repoPath,
              path: entry.path,
              branch: entry.branch,
              head: entry.head,
            });
          }
        }
      } catch (err) {
        report.errors.push({
          stage: 'repo_scan',
          projectId,
          repoPath,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 库内 ready / in_use 但磁盘丢失 → 标 orphaned（所属仓库扫描失败时不按 diskKnownPaths 误判）
    for (const row of activeRows) {
      if (row.status === 'merged' || row.status === 'removing') continue;
      const normPath = normalizeCompare(row.path, this.platform);
      let existsOnDisk = false;
      try {
        existsOnDisk = fs.existsSync(row.path) && (await git.isRepo(row.path));
      } catch (err) {
        report.errors.push({
          stage: 'active_check',
          projectId: row.project_id,
          worktreeId: row.id,
          repoPath: row.path,
          error: err instanceof Error ? err.message : String(err),
        });
        continue;
      }

      const repoPath = resolveRepoPath(row.project_id);
      const normRepo = repoPath ? normalizeCompare(repoPath, this.platform) : null;
      const repoScannedOk = normRepo ? scannedRepoPaths.has(normRepo) : diskKnownPaths.size > 0;
      if (!existsOnDisk || (repoScannedOk && diskKnownPaths.size > 0 && !diskKnownPaths.has(normPath))) {
        this.db.transaction(() => {
          this.db
            .prepare(
              `UPDATE worktrees SET status = 'orphaned', last_error = ?, version = version + 1, updated_at = ? WHERE id = ?`
            )
            .run('启动对账发现 worktree 在磁盘或 git 注册中缺失', this.now().toISOString(), row.id);
          appendStateEvent(this.db, 'worktree_state_events', {
            aggregateId: row.id,
            eventType: 'worktree.orphaned',
            actorType: 'SYSTEM',
            actorId: 'reconcile-worktree',
            payload: { path: row.path },
          });
        });
        report.markedOrphanedRows.push(row.id);
      }
    }

    return report;
  }

  /**
   * 判定 worktree 是否存在满足 S-13 的可续接中断运行（架构 §7.3 / §6.1）：
   * - runs.session_ref 存在；
   * - 适配器支持原生续接（capabilities.json resume=verified）；
   * - worktree 非 removed 状态且为该运行独占（无其他运行正在占用或共享该 worktree）。
   */
  hasResumableInterruptedRun(worktreeId: string): boolean {
    const wt = this.db.prepare('SELECT id, status FROM worktrees WHERE id = ?').get<{ id: string; status: string }>(worktreeId);
    if (!wt || wt.status === 'removed') return false;

    const runs = this.db
      .prepare('SELECT id, adapter_id, status, outcome, session_ref FROM runs WHERE worktree_id = ?')
      .all<{ id: string; adapter_id: string; status: string; outcome: string | null; session_ref: string | null }>(
        worktreeId
      );

    if (runs.length !== 1) {
      // 非独占（多个 run 共用同一 worktree 或无绑定 run）不做文件级恢复
      return false;
    }

    const r = runs[0];
    if (!r.session_ref || !r.session_ref.trim()) return false;
    if (r.status !== '已终止' || r.outcome !== 'interrupted') return false;
    return this.supportsResume(r.adapter_id);
  }

  /**
   * 自动清理（§6.1）：
   * - 只清理 status='merged' 且合并后满 N 天（默认 7 天）的目录，分支保留；
   * - 合并时间只认 `merges.finished_at`（且 `merges.status = 'succeeded'`），缺少合并记录一律跳过；
   * - 存在 S-13 可续接中断运行的 worktree 一律跳过并写明原因。
   */
  async autoCleanMerged(options: AutoCleanOptions = {}): Promise<AutoCleanItem[]> {
    const retentionDays = options.retentionDays ?? 7;
    const cutoffMs = this.now().getTime() - retentionDays * 86_400_000;
    await this.getGit();

    const rows = this.db.prepare("SELECT * FROM worktrees WHERE status = 'merged'").all<WorktreeRow>();
    const results: AutoCleanItem[] = [];

    for (const row of rows) {
      if (this.hasResumableInterruptedRun(row.id)) {
        results.push({
          worktreeId: row.id,
          taskId: row.task_id,
          path: row.path,
          action: 'skipped',
          reason: '存在可续接的中断运行（S-13），保留 worktree',
        });
        continue;
      }

      const mergeRow = this.db
        .prepare(
          `SELECT finished_at FROM merges
           WHERE task_id = ? AND status = 'succeeded' AND finished_at IS NOT NULL
           ORDER BY finished_at DESC LIMIT 1`
        )
        .get<{ finished_at: string }>(row.task_id);

      if (!mergeRow) {
        results.push({
          worktreeId: row.id,
          taskId: row.task_id,
          path: row.path,
          action: 'skipped',
          reason: '缺少合并记录',
        });
        continue;
      }

      const finishedMs = Date.parse(mergeRow.finished_at);
      if (!Number.isFinite(finishedMs) || finishedMs > cutoffMs) {
        results.push({
          worktreeId: row.id,
          taskId: row.task_id,
          path: row.path,
          action: 'skipped',
          reason: `合并后未满 ${retentionDays} 天`,
        });
        continue;
      }

      const repoPath =
        options.repoPathsByProjectId?.[row.project_id] ??
        this.db
          .prepare('SELECT directory_path FROM projects WHERE id = ?')
          .get<{ directory_path: string }>(row.project_id)?.directory_path;

      if (!repoPath) {
        results.push({
          worktreeId: row.id,
          taskId: row.task_id,
          path: row.path,
          action: 'skipped',
          reason: '缺少关联项目仓库路径',
        });
        continue;
      }

      try {
        const outcome = await this.remove({
          id: row.id,
          repoPath,
          discardUnmerged: true,
          actorType: 'SYSTEM',
          actorId: 'auto-clean-worktree',
          acl: options.acl,
        });

        results.push({
          worktreeId: row.id,
          taskId: row.task_id,
          path: row.path,
          action: outcome.status === 'removing' ? 'removing' : 'removed',
          reason:
            outcome.status === 'removing'
              ? `已合并超过 ${retentionDays} 天，已进入后台重试删除队列`
              : `已合并超过 ${retentionDays} 天，已删除目录并保留分支`,
        });
      } catch (err) {
        results.push({
          worktreeId: row.id,
          taskId: row.task_id,
          path: row.path,
          action: 'skipped',
          reason: `自动清理失败已跳过：${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    return results;
  }
}

export function createWorktreeService(options: WorktreeServiceOptions): WorktreeService {
  return new WorktreeService(options);
}

export { nowIso };
