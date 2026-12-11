import type { ModuleId } from '../../types/platform';
import { apiCall, enc } from './http';

export type InboxItemKind =
  | 'approval'
  | 'run_intervention'
  | 'run_resume'
  | 'blocked_task'
  | 'evidence_review';

export type InboxCategory = 'approval' | 'run' | 'task' | 'evidence';
export type InboxBlockKind = 'dependency' | 'credential' | 'network' | 'delete' | 'other';

export interface InboxItem {
  key: string;
  id: string;
  kind: InboxItemKind;
  category: InboxCategory;
  title: string;
  subtitle: string;
  requester: string;
  projectName: string;
  status: string;
  riskLevel: 'high' | 'normal';
  urgent: boolean;
  waitSince: string;
  waitingMinutes: number;
  waitText: string;
  goalId: string | null;
  taskId: string | null;
  runId: string | null;
  approvalId: string | null;
  evidenceId: string | null;
  blockKind: InboxBlockKind | null;
  actionKind: string | null;
  targetModule: ModuleId;
  targetId: string;
  actions: string[];
  canQuickDecide: boolean;
  canUnblock: boolean;
  canResume: boolean;
  resumeCwd: string | null;
  gateCode: number | null;
  gateMessage: string | null;
}

export interface InboxSnapshot {
  items: InboxItem[];
  count: number;
  counts: {
    approvals: number;
    runs: number;
    blockedTasks: number;
    evidence: number;
    resumableRuns: number;
  };
  generatedAt: string;
}

export interface UnblockedTaskResult<T = unknown> {
  task: T;
  blockKind: 'dependency';
  unblocked: true;
}

export const inboxApi = {
  getInbox() {
    return apiCall<InboxSnapshot>('GET', '/api/v1/inbox');
  },
  unblockTask<T = unknown>(taskId: string, note?: string) {
    return apiCall<UnblockedTaskResult<T>>('POST', `/api/v1/tasks/${enc(taskId)}/unblock`, {
      ...(note ? { note } : {}),
    });
  },
};
