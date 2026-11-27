import type { CleanupTargetResult } from '../process/aclCleanup';

export type WorktreePrecheckReason = 'dirty' | 'unmerged_commits';

export class WorktreeError extends Error {
  constructor(
    public readonly code: number | string,
    message: string,
    public readonly extra?: Record<string, unknown>,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'WorktreeError';
  }
}

/** 架构 §3.1 / §6.1：worktree 删除预检失败（40920），用 reason 区分脏工作区或未合并提交 */
export class WorktreePrecheckError extends WorktreeError {
  override readonly code = 40920 as const;

  constructor(
    public readonly reason: WorktreePrecheckReason,
    message: string,
    extra?: Record<string, unknown>
  ) {
    super(40920, message, { reason, ...extra });
    this.name = 'WorktreePrecheckError';
  }
}

/** 路径安全校验失败（.. 穿越、符号链接逃逸、越出 worktree 根目录） */
export class WorktreePathSecurityError extends WorktreeError {
  constructor(message: string, public readonly targetPath: string, public readonly rootDir: string) {
    super('WORKTREE_PATH_OUTSIDE_ROOT', message, { targetPath, rootDir });
    this.name = 'WorktreePathSecurityError';
  }
}

/** worktree 创建失败；调用方应将关联 run 置失败或待人工处理，绝不退回主检出执行 */
export class WorktreeCreationError extends WorktreeError {
  constructor(
    message: string,
    public readonly worktreeId: string,
    public readonly worktreePath: string,
    public readonly branch: string,
    cause?: unknown
  ) {
    super(
      'WORKTREE_CREATE_FAILED',
      message,
      { worktreeId, worktreePath, branch, fallbackToMainAllowed: false },
      { cause }
    );
    this.name = 'WorktreeCreationError';
  }
}

export class WorktreeNotFoundError extends WorktreeError {
  constructor(idOrTaskId: string) {
    super(40400, `worktree 不存在：${idOrTaskId}`);
    this.name = 'WorktreeNotFoundError';
  }
}

export class WorktreeStateConflictError extends WorktreeError {
  constructor(message: string, extra?: Record<string, unknown>) {
    super(40003, message, extra);
    this.name = 'WorktreeStateConflictError';
  }
}

export class WorktreeAclCleanupFailedError extends WorktreeError {
  constructor(
    message: string,
    public readonly stage: 'before' | 'after',
    public readonly partialResults: CleanupTargetResult[],
    cause?: unknown
  ) {
    super('WORKTREE_ACL_CLEANUP_FAILED', message, { stage, partialResults }, { cause });
    this.name = 'WorktreeAclCleanupFailedError';
  }
}
