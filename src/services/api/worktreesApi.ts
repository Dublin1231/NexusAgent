import { apiCall, enc, type RealApiError } from './http';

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

export interface WorktreeListQuery {
  projectId?: string;
  status?: WorktreeStatus;
}

export interface WorktreeListResult {
  items: WorktreeDto[];
  total: number;
}

export interface AutoCleanItem {
  worktreeId: string;
  taskId: string;
  path: string;
  action: 'removed' | 'removing' | 'skipped';
  reason: string;
}

export interface WorktreeCleanupResult {
  retentionDays: number;
  items: AutoCleanItem[];
  total: number;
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
}

export interface WorktreeErrorView {
  code: number | undefined;
  message: string;
  reason: 'dirty' | 'unmerged_commits' | null;
}

export function buildWorktreeListPath(query: WorktreeListQuery = {}): string {
  const params = new URLSearchParams();
  if (query.projectId) params.set('projectId', query.projectId);
  if (query.status) params.set('status', query.status);
  const search = params.toString();
  return `/api/v1/worktrees${search ? `?${search}` : ''}`;
}

/**
 * 40920 的 `reason` 字段不在 apiCall 的 RealApiError 契约里；
 * 这里保留后端 message 原文，并从预检文案补充 reason 提示。
 */
export function describeWorktreeError(error: RealApiError): WorktreeErrorView {
  const reason =
    error.code === 40920
      ? error.message.includes('未提交改动')
        ? 'dirty'
        : error.message.includes('未合并提交')
          ? 'unmerged_commits'
          : null
      : null;
  return {
    code: error.code,
    message: error.message,
    reason,
  };
}

export const worktreesApi = {
  list(query: WorktreeListQuery = {}): Promise<WorktreeListResult> {
    return apiCall<WorktreeListResult>('GET', buildWorktreeListPath(query));
  },

  cleanup(): Promise<WorktreeCleanupResult> {
    return apiCall<WorktreeCleanupResult>('POST', '/api/v1/worktrees/cleanup');
  },

  remove(id: string): Promise<RemoveWorktreeOutcome> {
    return apiCall<RemoveWorktreeOutcome>('DELETE', `/api/v1/worktrees/${enc(id)}`);
  },
};
