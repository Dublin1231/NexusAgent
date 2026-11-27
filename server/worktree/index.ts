export {
  WorktreeAclCleanupFailedError,
  WorktreeCreationError,
  WorktreeError,
  WorktreeNotFoundError,
  WorktreePathSecurityError,
  WorktreePrecheckError,
  WorktreeStateConflictError,
  type WorktreePrecheckReason,
} from './errors';

export {
  MAX_BRANCH_NAME_LENGTH,
  assertPathInsideRoot,
  buildBaseBranchName,
  buildWorktreePath,
  resolveDefaultWorktreesRoot,
  resolveUniqueBranchName,
  sanitizeSegment,
} from './naming';

export {
  DEFAULT_REMOVE_RETRY_DELAYS_MS,
  computeNextRetryDelayMs,
  precheckWorktreeRemoval,
  removeWorktreeWithBackoff,
  type RemoveWorktreeOutcome,
  type WorktreeAclInjectOptions,
  type WorktreeAclReport,
} from './removal';

export {
  WorktreeRemovalScheduler,
  type WorktreeRemovalSchedulerOptions,
} from './scheduler';

export {
  WorktreeService,
  createWorktreeService,
  type AutoCleanItem,
  type AutoCleanOptions,
  type EnsureWorktreeInput,
  type EnsureWorktreeResult,
  type OrphanedDiskWorktree,
  type RecoverWorktreeErrorItem,
  type RecoverWorktreesOptions,
  type RecoverWorktreesReport,
  type RemoveWorktreeOptions,
  type WorktreeDto,
  type WorktreeServiceOptions,
  type WorktreeStatus,
} from './worktreeService';
