import type { ApprovalItem, Conversation, EvidenceFile, ProjectItem, TaskNode } from '../../types/platform';
import { apiCall } from './http';
import { normalizeTask } from './tasksApi';
import { normalizeEvidence } from './evidenceApi';

/** 后端 RunDto 的只读快照；bootstrap 只带活跃运行（等待中/运行中/待人工干预） */
export interface RealRunSnapshot {
  id: string;
  taskId: string;
  goalId: string | null;
  adapterId: string;
  status: '运行中' | '等待中' | '待人工干预' | '已完成' | '已终止';
  outcome: 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'interrupted' | 'start_failed' | null;
  failureReason: string | null;
  commit: string;
  priority: number;
  exitCode: number | null;
  model: string | null;
  totalTokens: number | null;
  durationMs: number | null;
  cwd: string | null;
  willExecuteCommand: boolean | null;
  queuedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  version: number;
  queuePosition: number | null;
  branch: string | null;
}

export interface RealSnapshot {
  projects: ProjectItem[];
  conversations: Conversation[];
  tasks: TaskNode[];
  approvals: ApprovalItem[];
  evidenceFiles: EvidenceFile[];
  runs: RealRunSnapshot[];
}

export const bootstrapApi = {
  async bootstrap(): Promise<RealSnapshot> {
    const d = await apiCall<any>('GET', '/api/v1/bootstrap');
    return {
      projects: d.projects ?? [],
      conversations: d.conversations ?? [],
      tasks: (d.tasks ?? []).map(normalizeTask),
      approvals: d.approvals ?? [],
      evidenceFiles: (d.evidenceFiles ?? []).map(normalizeEvidence),
      runs: d.runs ?? [],
    };
  },
};
