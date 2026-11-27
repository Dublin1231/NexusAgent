import fs from 'node:fs';
import path from 'node:path';
import type { SqlDatabase } from '../db/driver';
import { appendStateEvent } from '../events/stateEvents';
import type { GitService } from '../git';
import {
  cleanupWorktreeAcl,
  type CleanupTargetResult,
  type Win32AclRunner,
} from '../process/aclCleanup';
import {
  WorktreeAclCleanupFailedError,
  WorktreePrecheckError,
} from './errors';
import { assertPathInsideRoot } from './naming';

/** 架构 §6.1：失败按 1s / 5s / 30s 退避重试，最多 5 次 */
export const DEFAULT_REMOVE_RETRY_DELAYS_MS = [1_000, 5_000, 30_000, 30_000, 30_000] as const;

export interface WorktreeAclReport {
  before: CleanupTargetResult[];
  after: CleanupTargetResult[];
  skippedNonWindows: boolean;
}

export interface WorktreeAclInjectOptions {
  targetSids?: string[];
  baselineSids?: string[];
  dataDir?: string;
  runId?: string;
  runner?: Win32AclRunner;
  env?: Record<string, string | undefined>;
}

export interface RemoveWorktreeInternalOptions {
  db: SqlDatabase;
  git: GitService;
  rootDir: string;
  mainRepoPath: string;
  worktree: {
    id: string;
    task_id: string;
    path: string;
    branch: string;
    base_ref: string;
    base_commit: string;
    status: string;
    removal_attempts: number;
    updated_at?: string;
  };
  /** 显式确认放弃未合并提交；默认 false */
  discardUnmerged?: boolean;
  /** 比较未合并提交的基线引用（默认取 worktree.base_ref 或 base_commit） */
  compareBaseRef?: string;
  actorType?: 'USER' | 'AGENT' | 'SYSTEM';
  actorId?: string | null;
  retryDelaysMs?: readonly number[];
  /** 可注入 rmSync（用于测试原生删除遇 EPERM/EBUSY） */
  rmSyncFn?: typeof fs.rmSync;
  acl?: WorktreeAclInjectOptions;
  /** 测试可注入自定义平台，默认 process.platform */
  platform?: NodeJS.Platform;
  now?: () => Date;
}

export interface RemoveWorktreeOutcome {
  worktreeId: string;
  path: string;
  branch: string;
  branchPreserved: true;
  status: 'removed' | 'removing';
  attempts: number;
  nextRetryAt: string | null;
  usedNativeFallback: boolean;
  pruned: boolean;
  acl: WorktreeAclReport;
}

const RETRYABLE_NATIVE_REMOVE_CODES = new Set(['EPERM', 'EBUSY']);

function isRetryableNativeRemoveError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' && RETRYABLE_NATIVE_REMOVE_CODES.has(code);
}

function normalizeCompare(p: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function computeNextRetryDelayMs(
  attempts: number,
  delays: readonly number[] = DEFAULT_REMOVE_RETRY_DELAYS_MS
): number {
  if (delays.length === 0) return 0;
  if (attempts <= 0) return 0;
  const idx = Math.min(attempts - 1, delays.length - 1);
  return Math.max(0, delays[idx]);
}

function runAclHook(
  stage: 'before' | 'after',
  opts: RemoveWorktreeInternalOptions
): { results: CleanupTargetResult[]; skippedNonWindows: boolean } {
  const platform = opts.platform ?? process.platform;
  if (platform !== 'win32' && !opts.acl?.runner) {
    return {
      skippedNonWindows: true,
      results: [
        {
          targetPath: opts.worktree.path,
          status: 'skipped_non_windows',
          removedCount: 0,
          removedSids: [],
          skippedMappedSids: [],
          verified: false,
        },
      ],
    };
  }

  try {
    const results = cleanupWorktreeAcl({
      worktreePath: opts.worktree.path,
      mainRepoPath: opts.mainRepoPath,
      targetSids: opts.acl?.targetSids,
      baselineSids: opts.acl?.baselineSids,
      dataDir: opts.acl?.dataDir,
      runId: opts.acl?.runId,
      runner: opts.acl?.runner,
      env: opts.acl?.env,
    });
    return { results, skippedNonWindows: false };
  } catch (err) {
    throw new WorktreeAclCleanupFailedError(
      `worktree 回收${stage === 'before' ? '前' : '后'} ACL 清理失败：${(err as Error).message}`,
      stage,
      [],
      err
    );
  }
}

function recordLastError(db: SqlDatabase, id: string, message: string, nowIso: string): void {
  db.prepare('UPDATE worktrees SET last_error = ?, updated_at = ? WHERE id = ?').run(message, nowIso, id);
}

/**
 * 架构 §6.1 删除预检：
 * 1. 路径必须位于 rootDir 内，且不得等于主仓库根目录；
 * 2. 存在未提交改动 → 40920（reason='dirty'）；
 * 3. 存在未合并提交 → 40920（reason='unmerged_commits'），除非 discardUnmerged=true。
 */
export async function precheckWorktreeRemoval(opts: {
  git: GitService;
  rootDir: string;
  mainRepoPath: string;
  worktreePath: string;
  branch: string;
  compareBaseRef: string;
  discardUnmerged?: boolean;
  platform?: NodeJS.Platform;
}): Promise<void> {
  const safePath = assertPathInsideRoot(opts.worktreePath, opts.rootDir);
  if (normalizeCompare(safePath, opts.platform) === normalizeCompare(opts.mainRepoPath, opts.platform)) {
    throw new WorktreePrecheckError('dirty', `禁止删除主仓库目录：${safePath}`, { path: safePath });
  }

  if (fs.existsSync(safePath) && (await opts.git.isRepo(safePath))) {
    const isDirty = await opts.git.dirty(safePath);
    if (isDirty) {
      throw new WorktreePrecheckError('dirty', `worktree 存在未提交改动，拒绝删除：${safePath}`, {
        path: safePath,
      });
    }
  }

  if (!opts.discardUnmerged && (await opts.git.branchExists(opts.mainRepoPath, opts.branch))) {
    const { hasUnmerged, aheadCount } = await opts.git.hasUnmergedCommits(
      opts.mainRepoPath,
      opts.branch,
      opts.compareBaseRef
    );
    if (hasUnmerged) {
      throw new WorktreePrecheckError(
        'unmerged_commits',
        `分支 ${opts.branch} 相对 ${opts.compareBaseRef} 仍有 ${aheadCount} 个未合并提交，请确认放弃后再删除`,
        { branch: opts.branch, baseRef: opts.compareBaseRef, aheadCount }
      );
    }
  }
}

/**
 * 单步执行 worktree 删除（不阻塞 sleep 重试）：
 * - 首次 `git worktree remove` 失败时，在事务内置 `removing` 并写 `worktree.removing` 事件后立即返回；
 * - 后续由调度器按 `DEFAULT_REMOVE_RETRY_DELAYS_MS` 逐轮推进，用尽后走原生 `rmSync` + `git worktree prune`；
 * - 原生兜底删除遇到 `EPERM`/`EBUSY` 时不抛错，保持 `removing` 并记录 `last_error`；
 * - 前后 ACL 衔接不变，分支始终保留。
 */
export async function removeWorktreeWithBackoff(
  opts: RemoveWorktreeInternalOptions
): Promise<RemoveWorktreeOutcome> {
  const { db, git, rootDir, mainRepoPath, worktree } = opts;
  const now = opts.now ?? (() => new Date());
  const actorType = opts.actorType ?? 'SYSTEM';
  const actorId = opts.actorId ?? 'worktree-service';
  const delays = opts.retryDelaysMs ?? DEFAULT_REMOVE_RETRY_DELAYS_MS;
  const rmSyncFn = opts.rmSyncFn ?? fs.rmSync;
  const platform = opts.platform ?? process.platform;
  const compareBase = opts.compareBaseRef || worktree.base_ref || worktree.base_commit;
  const isRetry = worktree.status === 'removing';

  const safePath = assertPathInsideRoot(worktree.path, rootDir);
  if (normalizeCompare(safePath, platform) === normalizeCompare(mainRepoPath, platform)) {
    throw new WorktreePrecheckError('dirty', `禁止删除主仓库目录：${safePath}`, { path: safePath });
  }

  if (!isRetry) {
    await precheckWorktreeRemoval({
      git,
      rootDir,
      mainRepoPath,
      worktreePath: safePath,
      branch: worktree.branch,
      compareBaseRef: compareBase,
      discardUnmerged: opts.discardUnmerged,
      platform,
    });
  }

  // 回收前 ACL 清理；失败不删备份、不假装成功
  let beforeAcl: { results: CleanupTargetResult[]; skippedNonWindows: boolean };
  try {
    beforeAcl = runAclHook('before', opts);
  } catch (err) {
    recordLastError(db, worktree.id, (err as Error).message, now().toISOString());
    throw err;
  }

  let attempts = Number(worktree.removal_attempts ?? 0);
  let usedNativeFallback = false;
  let pruned = false;

  const persistRemoving = (errMsg: string, nextAttempts: number, nextRetryAt: string) => {
    const ts = now().toISOString();
    if (!isRetry) {
      db.transaction(() => {
        db.prepare(
          `UPDATE worktrees SET status = 'removing', removal_attempts = ?, last_error = ?, version = version + 1, updated_at = ? WHERE id = ?`
        ).run(nextAttempts, errMsg, ts, worktree.id);
        appendStateEvent(db, 'worktree_state_events', {
          aggregateId: worktree.id,
          eventType: 'worktree.removing',
          actorType,
          actorId,
          payload: { path: safePath, attempts: nextAttempts, nextRetryAt, error: errMsg },
        });
      });
    } else {
      db.prepare('UPDATE worktrees SET removal_attempts = ?, last_error = ?, updated_at = ? WHERE id = ?').run(
        nextAttempts,
        errMsg,
        ts,
        worktree.id
      );
    }
  };

  if (fs.existsSync(safePath)) {
    const retriesExhausted = isRetry && attempts > delays.length;

    if (!retriesExhausted) {
      try {
        await git.worktreeRemove(mainRepoPath, safePath);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        attempts += 1;

        if (!isRetry || attempts <= delays.length) {
          const delayMs = computeNextRetryDelayMs(attempts, delays);
          const nextRetryAt = new Date(now().getTime() + delayMs).toISOString();
          persistRemoving(errMsg, attempts, nextRetryAt);
          return {
            worktreeId: worktree.id,
            path: safePath,
            branch: worktree.branch,
            branchPreserved: true,
            status: 'removing',
            attempts,
            nextRetryAt,
            usedNativeFallback: false,
            pruned: false,
            acl: {
              before: beforeAcl.results,
              after: [],
              skippedNonWindows: beforeAcl.skippedNonWindows,
            },
          };
        }
        // 已用尽全部退避次数（1 次初始 + delays.length 次重试），本轮直接落入原生删除兜底
      }
    }

    if (fs.existsSync(safePath)) {
      usedNativeFallback = true;
      try {
        const verifiedPath = assertPathInsideRoot(safePath, rootDir);
        rmSyncFn(verifiedPath, { recursive: true, force: true });
      } catch (nativeErr) {
        if (isRetryableNativeRemoveError(nativeErr)) {
          const msg = nativeErr instanceof Error ? nativeErr.message : String(nativeErr);
          const delayMs = delays.length > 0 ? delays[delays.length - 1] : 30_000;
          const nextRetryAt = new Date(now().getTime() + delayMs).toISOString();
          const recordedAttempts = retriesExhausted ? attempts + 1 : attempts;
          persistRemoving(msg, recordedAttempts, nextRetryAt);
          return {
            worktreeId: worktree.id,
            path: safePath,
            branch: worktree.branch,
            branchPreserved: true,
            status: 'removing',
            attempts: recordedAttempts,
            nextRetryAt,
            usedNativeFallback: true,
            pruned: false,
            acl: {
              before: beforeAcl.results,
              after: [],
              skippedNonWindows: beforeAcl.skippedNonWindows,
            },
          };
        }
        throw nativeErr;
      }
    }
  }

  await git.worktreePrune(mainRepoPath);
  pruned = true;

  // 回收后 ACL 清理（清理主仓库 .git/worktrees/<name> 等残余）
  let afterAcl: { results: CleanupTargetResult[]; skippedNonWindows: boolean };
  try {
    afterAcl = runAclHook('after', opts);
  } catch (err) {
    recordLastError(db, worktree.id, (err as Error).message, now().toISOString());
    throw err;
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE worktrees SET status = 'removed', dirty = 0, removal_attempts = ?, last_error = NULL, version = version + 1, updated_at = ? WHERE id = ?`
    ).run(attempts, now().toISOString(), worktree.id);
    appendStateEvent(db, 'worktree_state_events', {
      aggregateId: worktree.id,
      eventType: 'worktree.removed',
      actorType,
      actorId,
      payload: {
        path: safePath,
        branch: worktree.branch,
        branchPreserved: true,
        attempts,
        usedNativeFallback,
      },
    });
  });

  return {
    worktreeId: worktree.id,
    path: safePath,
    branch: worktree.branch,
    branchPreserved: true,
    status: 'removed',
    attempts,
    nextRetryAt: null,
    usedNativeFallback,
    pruned,
    acl: {
      before: beforeAcl.results,
      after: afterAcl.results,
      skippedNonWindows: beforeAcl.skippedNonWindows && afterAcl.skippedNonWindows,
    },
  };
}
