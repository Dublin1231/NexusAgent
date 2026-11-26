import type { TaskNode } from '../../types/platform';
import { apiCall, enc } from './http';

/** 后端未采集的字段为 null；界面只做占位展示（“—” / 0），不代表真实数值 */
const dash = (v: unknown) => (typeof v === 'string' && v ? v : '—');
const num = (v: unknown) => (typeof v === 'number' ? v : 0);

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

/** 与后端状态机一致的“下一步”（已阻塞不能直接到已完成） */
export function nextTaskStatus(s: TaskNode['status']): TaskNode['status'] {
  switch (s) {
    case '待开始':
      return '进行中';
    case '进行中':
      return '待审批';
    case '待审批':
      return '已完成';
    case '已阻塞':
      return '进行中';
    default:
      return '进行中';
  }
}

export const tasksApi = {
  patchTaskStatus(taskId: string, status: TaskNode['status'], expectedVersion: number) {
    return apiCall('PATCH', `/api/v1/tasks/${enc(taskId)}/status`, { status, expectedVersion });
  },
};
