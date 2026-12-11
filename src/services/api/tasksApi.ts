import type { TaskNode } from '../../types/platform';
import { apiCall, enc } from './http';

/** 后端未采集的字段为 null；界面只做占位展示（“—” / 0），不代表真实数值 */
const dash = (v: unknown) => (typeof v === 'string' && v ? v : '—');
const num = (v: unknown) => (typeof v === 'number' ? v : 0);

export type TaskStateAction = 'cancel' | 'retry' | 'accept';

export interface TaskDetailDto extends TaskNode {
  goalId: string | null;
  projectId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  worktree: {
    id: string;
    path: string;
    branch: string;
    headCommit: string | null;
    status: string;
    dirty: boolean;
  } | null;
}

export interface TaskCommitDto {
  hash: string;
  shortHash: string;
  authorName: string;
  authorEmail: string;
  authoredAt: string;
  subject: string;
  body: string;
}

export interface TaskCommitsResult {
  items: TaskCommitDto[];
  worktree: TaskDetailDto['worktree'];
  baseCommit?: string | null;
  headCommit?: string | null;
  historyBounded?: boolean;
  boundaryReason?: 'base_commit_missing' | 'head_commit_missing' | 'worktree_unavailable';
}

export interface TaskDeliverableDto {
  id: string;
  name: string;
  type: string;
  status: string;
  branch: string;
  commit: string;
  runId: string | null;
  sizeBytes: number | null;
  sha256: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface TaskDeliverablesQuery {
  page?: number;
  pageSize?: number;
  sort?: 'updatedAt' | 'createdAt' | 'status' | 'name';
  order?: 'asc' | 'desc';
}

export interface TaskDeliverablesResult {
  items: TaskDeliverableDto[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export function normalizeTask(t: any): TaskNode {
  return {
    ...t,
    startedAt: dash(t.startedAt),
    duration: dash(t.duration),
    fileCount: num(t.fileCount),
    primaryFile: dash(t.primaryFile),
    additions: num(t.additions),
    deletions: num(t.deletions),
    latestCommitMsg: dash(t.latestCommitMsg),
    latestCommitHash: dash(t.latestCommitHash),
    latestCommitTime: dash(t.latestCommitTime),
    goalId: t.goalId ?? null,
  };
}

export const tasksApi = {
  getTask(taskId: string) {
    return apiCall<any>('GET', `/api/v1/tasks/${enc(taskId)}`).then(
      (task) => normalizeTask(task) as TaskDetailDto
    );
  },

  getTaskCommits(taskId: string, limit = 50) {
    return apiCall<TaskCommitsResult>(
      'GET',
      `/api/v1/tasks/${enc(taskId)}/commits?limit=${encodeURIComponent(String(limit))}`
    );
  },

  getTaskDeliverables(
    taskId: string,
    query: TaskDeliverablesQuery = {}
  ) {
    const params = new URLSearchParams({
      page: String(query.page ?? 1),
      pageSize: String(query.pageSize ?? 20),
      sort: query.sort ?? 'updatedAt',
      order: query.order ?? 'desc',
    });
    return apiCall<TaskDeliverablesResult>(
      'GET',
      `/api/v1/tasks/${enc(taskId)}/deliverables?${params.toString()}`
    );
  },

  applyTaskState(
    taskId: string,
    action: TaskStateAction,
    expectedVersion: number,
    note?: string
  ) {
    return apiCall<TaskDetailDto>('PATCH', `/api/v1/tasks/${enc(taskId)}/state`, {
      action,
      ...(note ? { note } : {}),
      expectedVersion,
    });
  },
};
