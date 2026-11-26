import type { ApprovalItem, Conversation, EvidenceFile, ProjectItem, TaskNode } from '../../types/platform';
import { apiCall } from './http';
import { normalizeTask } from './tasksApi';
import { normalizeEvidence } from './evidenceApi';

export interface RealSnapshot {
  projects: ProjectItem[];
  conversations: Conversation[];
  tasks: TaskNode[];
  approvals: ApprovalItem[];
  evidenceFiles: EvidenceFile[];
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
    };
  },
};
