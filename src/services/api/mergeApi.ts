import type { ApprovalItem } from '../../types/platform';
import { apiCall, enc, readLocalToken, type RealApiError } from './http';

export type MergeConflictOption = 'agent' | 'manual' | 'abandon';
export type MergeStrategy = 'merge' | 'squash';

export interface MergeApproval extends ApprovalItem {
  revision?: number;
  version?: number;
  decisionComment?: string | null;
  decidedBy?: string | null;
  decidedAt?: string | null;
  actionKind?: string | null;
  commandText?: string | null;
}

export interface MergeDto {
  id: string;
  taskId: string;
  approvalId: string | null;
  targetBranch: string;
  sourceBranch: string | null;
  strategy: MergeStrategy;
  status: string;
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

export interface MergeDiffSummary {
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  files: unknown[];
}

export interface HookEntry {
  source: string;
  path: string;
  command: string;
}

export interface HookIssue {
  source: string;
  path: string;
  message: string;
}

export interface HookInspection {
  entries: HookEntry[];
  issues: HookIssue[];
  highRisk: boolean;
}

export interface MergePrecheck {
  worktreeDirty: boolean;
  targetDirty: boolean;
  rebased: boolean;
  targetBranch: string;
  targetHead: string;
  sourceBranch: string;
  sourceHead: string;
  diff: MergeDiffSummary | null;
  diffError: string | null;
  hooks: HookInspection;
}

export interface MergeRequestResult {
  mergeId: string;
  approvalId: string;
  approval: MergeApproval;
  merge: MergeDto;
  precheck?: MergePrecheck;
  replayed?: boolean;
}

export interface MergeResolutionResult {
  mergeId: string;
  taskId: string;
  option: MergeConflictOption;
  status: string;
  taskStatus: string;
  worktreePath: string;
  replayed: boolean;
  message: string;
}

export interface MergeApiError extends RealApiError {
  extra?: Record<string, unknown>;
}

export interface MergeConfirmPlan {
  requiresConfirmation: true;
  taskId: string;
}

export const MERGE_CONFLICT_OPTIONS: ReadonlyArray<{
  id: MergeConflictOption;
  label: string;
  description: string;
}> = [
  {
    id: 'agent',
    label: '让 Agent 解决',
    description: '在同一个 worktree 新开运行，把目标分支合入当前分支并解决冲突',
  },
  {
    id: 'manual',
    label: '我自己处理',
    description: '保留 worktree，手动解决冲突后重新申请合并',
  },
  {
    id: 'abandon',
    label: '放弃合并',
    description: '结束本次合并，worktree 与源分支保留',
  },
];

const ENVELOPE_KEYS = new Set([
  'code',
  'message',
  'data',
  'traceId',
  'timestamp',
  'revision',
  'errors',
]);

export function extractErrorExtra(
  payload: Record<string, unknown> | null | undefined
): Record<string, unknown> | undefined {
  if (!payload) return undefined;
  const entries = Object.entries(payload).filter(([key]) => !ENVELOPE_KEYS.has(key));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function planMergeRequest(
  isRealMode: boolean,
  taskId?: string | null
): MergeConfirmPlan | null {
  return isRealMode && taskId ? { requiresConfirmation: true, taskId } : null;
}

export function mergeConflictOption(id: MergeConflictOption) {
  return MERGE_CONFLICT_OPTIONS.find((option) => option.id === id)!;
}

async function requestMergeWithExtra(taskId: string): Promise<MergeRequestResult> {
  const token = readLocalToken();
  const response = await fetch(`/api/v1/tasks/${enc(taskId)}/merge-request`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(token ? { 'x-nexus-local-token': token } : {}),
    },
    body: JSON.stringify({}),
  });

  let payload: any = null;
  try {
    payload = await response.json();
  } catch {
    throw {
      status: response.status,
      message: `服务响应格式异常 (HTTP ${response.status})`,
    } as MergeApiError;
  }

  if (!response.ok || payload?.code !== 0) {
    const extra = extractErrorExtra(payload);
    throw {
      status: response.status,
      code: payload?.code,
      message: payload?.message || `请求失败 (${response.status})`,
      ...(extra ? { extra } : {}),
    } as MergeApiError;
  }
  return payload.data as MergeRequestResult;
}

export const mergeApi = {
  requestMerge(taskId: string) {
    return requestMergeWithExtra(taskId);
  },

  resolveConflict(taskId: string, input: { mergeId: string; option: MergeConflictOption }) {
    return apiCall<MergeResolutionResult>(
      'POST',
      `/api/v1/tasks/${enc(taskId)}/merge-conflict/resolve`,
      input
    );
  },
};
