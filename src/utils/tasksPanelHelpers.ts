import { AgentRun, Conversation, EvidenceFile, TaskNode } from '../types/platform';
import type { TaskCommitsResult, TaskStateAction } from '../services/api/tasksApi';

export type TasksPanelTabKind =
  | 'task'
  | 'newtab'
  | 'filter_all'
  | 'filter_blocked'
  | 'filter_in_progress'
  | 'dependency_graph';

export interface TasksPanelTab {
  id: string;
  kind: TasksPanelTabKind;
  title: string;
  taskId?: string;
}

export interface TasksPanelState {
  tabs: TasksPanelTab[];
  activeTabId: string | null;
}

export type TaskDetailSegment = 'detail' | 'deliverables' | 'commits' | 'logs';

export interface TaskDerivedDeliverable {
  id: string;
  name: string;
  type: string;
  status: string;
  additions?: number;
  deletions?: number;
  size: string;
  evidenceId?: string;
  isDemoFallback?: boolean;
}

export interface TaskDerivedCommit {
  id: string;
  hash: string;
  branch: string;
  message: string;
  author: string;
  timestamp: string;
  evidenceId?: string;
}

export interface TaskDerivedLog {
  id: string;
  author: string;
  time: string;
  content: string;
  status?: 'success' | 'running' | 'warning' | 'info';
  runId?: string;
}

export interface TaskProgressInfo {
  stepsDone: number;
  elapsedMs: number | null;
}

export interface TaskProgressRun {
  id: string;
  durationMs: number | null;
}

export interface TaskProgressStep {
  status: string;
}

export interface TaskStateActionDescriptor {
  action: TaskStateAction;
  label: string;
}

export interface TaskDependencyLayers {
  layers: TaskNode[][];
  cycleTaskIds: string[];
}

export function getTaskStateAction(
  task: Pick<TaskNode, 'status'>
): TaskStateActionDescriptor | null {
  switch (task.status) {
    case '待开始':
    case '进行中':
      return { action: 'cancel', label: '取消任务' };
    case '已阻塞':
    case '已完成':
      return { action: 'retry', label: '重试' };
    case '待审批':
      return { action: 'accept', label: '确认验收' };
    default:
      return null;
  }
}

export function formatElapsedMs(elapsedMs: number | null): string {
  if (elapsedMs === null || !Number.isFinite(elapsedMs) || elapsedMs < 0) return '未接入';
  if (elapsedMs < 1000) return `${Math.round(elapsedMs)} 毫秒`;
  const totalSeconds = Math.floor(elapsedMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [
    hours > 0 ? `${hours} 小时` : '',
    minutes > 0 ? `${minutes} 分` : '',
    seconds > 0 || (hours === 0 && minutes === 0) ? `${seconds} 秒` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function buildTaskProgress(
  runs: TaskProgressRun[],
  stepsByRun: Record<string, TaskProgressStep[]>
): TaskProgressInfo | null {
  if (runs.length === 0) return null;
  let stepsDone = 0;
  let elapsedMs = 0;
  let hasElapsed = true;
  for (const run of runs) {
    stepsDone += (stepsByRun[run.id] ?? []).filter(
      (step) => step.status === 'completed'
    ).length;
    if (run.durationMs === null) {
      hasElapsed = false;
    } else {
      elapsedMs += run.durationMs;
    }
  }
  return { stepsDone, elapsedMs: hasElapsed ? elapsedMs : null };
}

export function formatTaskProgress(progress: TaskProgressInfo | null): string {
  if (!progress) return '进度未接入';
  return `已完成 ${progress.stepsDone} 步 · 用时 ${formatElapsedMs(progress.elapsedMs)}`;
}

export function formatTaskCommitsBoundary(
  commits: Pick<TaskCommitsResult, 'historyBounded' | 'boundaryReason'> | null
): string | null {
  if (!commits || commits.historyBounded !== false) return null;
  const reason =
    commits.boundaryReason === 'base_commit_missing'
      ? '缺少起始提交'
      : commits.boundaryReason === 'head_commit_missing'
      ? '缺少最新提交'
      : commits.boundaryReason === 'worktree_unavailable'
      ? '工作树不可用'
      : '边界信息缺失';
  return `提交历史未收敛：${reason}（${commits.boundaryReason ?? 'unknown'}）`;
}

export function buildTaskDependencyLayers(tasks: TaskNode[]): TaskDependencyLayers {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const remaining = new Set(tasks.map((task) => task.id));
  const layers: TaskNode[][] = [];

  while (remaining.size > 0) {
    const layer = tasks.filter(
      (task) =>
        remaining.has(task.id) &&
        task.dependencies.every(
          (dependencyId) => !byId.has(dependencyId) || !remaining.has(dependencyId)
        )
    );
    if (layer.length === 0) {
      return { layers, cycleTaskIds: tasks.filter((task) => remaining.has(task.id)).map((task) => task.id) };
    }
    layers.push(layer);
    for (const task of layer) remaining.delete(task.id);
  }

  return { layers, cycleTaskIds: [] };
}

const SINGLETON_TASKS_TAB_KINDS = new Set<TasksPanelTabKind>([
  'filter_all',
  'filter_blocked',
  'filter_in_progress',
  'dependency_graph',
]);

// 进程内内存缓存：切换页面再回到任务页时保留已打开标签（页面刷新后清空）
let memoryTasksPanelState: TasksPanelState = {
  tabs: [],
  activeTabId: null,
};

export function getMemoryTasksPanelState(): TasksPanelState {
  return memoryTasksPanelState;
}

export function setMemoryTasksPanelState(next: TasksPanelState): void {
  memoryTasksPanelState = next;
}

/**
 * 打开或激活任务右侧面板标签：
 * - 同一个 taskId 重复打开仅激活，不重复新增标签
 * - 单例列表/依赖图标签（全部任务 / 已阻塞 / 进行中 / 依赖图）不重复新建
 * - 支持 replaceTabId 将当前「新标签页」原地替换为目标标签
 */
export function openTasksPanelTab(
  state: TasksPanelState,
  tab: TasksPanelTab,
  options?: { replaceTabId?: string }
): TasksPanelState {
  const replaceTabId = options?.replaceTabId;

  const existingIdx = SINGLETON_TASKS_TAB_KINDS.has(tab.kind)
    ? state.tabs.findIndex((t) => t.kind === tab.kind)
    : tab.kind === 'task'
    ? state.tabs.findIndex(
        (t) =>
          t.kind === 'task' &&
          (t.id === tab.id || (Boolean(tab.taskId) && t.taskId === tab.taskId))
      )
    : -1;

  if (existingIdx !== -1) {
    const existing = state.tabs[existingIdx];
    const merged: TasksPanelTab = {
      ...existing,
      title: tab.title || existing.title,
    };
    const nextTabs = state.tabs
      .map((t, idx) => (idx === existingIdx ? merged : t))
      .filter((t) => !(replaceTabId && replaceTabId !== merged.id && t.id === replaceTabId));

    return {
      tabs: nextTabs,
      activeTabId: merged.id,
    };
  }

  if (replaceTabId) {
    const replaceIdx = state.tabs.findIndex((t) => t.id === replaceTabId);
    if (replaceIdx !== -1) {
      const nextTabs = state.tabs.map((t, idx) => (idx === replaceIdx ? tab : t));
      return {
        tabs: nextTabs,
        activeTabId: tab.id,
      };
    }
  }

  return {
    tabs: [...state.tabs, tab],
    activeTabId: tab.id,
  };
}

/**
 * 关闭任务右侧面板标签，激活左侧相邻标签（或右侧首项）
 */
export function closeTasksPanelTab(state: TasksPanelState, tabId: string): TasksPanelState {
  const idx = state.tabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return state;

  const nextTabs = state.tabs.filter((t) => t.id !== tabId);
  let nextActive = state.activeTabId;
  if (state.activeTabId === tabId) {
    if (nextTabs.length === 0) {
      nextActive = null;
    } else {
      const adjacentIndex = idx > 0 ? idx - 1 : 0;
      nextActive = nextTabs[adjacentIndex]?.id || null;
    }
  }

  return {
    tabs: nextTabs,
    activeTabId: nextActive,
  };
}

/**
 * 任务新标签页搜索：匹配任务编号、标题、执行者、分支与状态
 */
export function searchTasksItems(tasks: TaskNode[], query: string): TaskNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return tasks.filter(
    (t) =>
      t.number.toLowerCase().includes(q) ||
      t.title.toLowerCase().includes(q) ||
      t.ownerName.toLowerCase().includes(q) ||
      t.branch.toLowerCase().includes(q) ||
      t.status.toLowerCase().includes(q)
  );
}

/**
 * 从真实 evidenceFiles 与会话消息 fileDiffs 派生任务交付物列表（杜绝组件内硬编码文件名和 +24/-2）
 */
export function deriveTaskDeliverables(
  task: TaskNode,
  evidenceFiles: EvidenceFile[],
  conversations: Conversation[] = []
): TaskDerivedDeliverable[] {
  const matchedEvidence = evidenceFiles.filter((ef) => ef.taskId === task.id);
  const items: TaskDerivedDeliverable[] = matchedEvidence.map((ef) => ({
    id: `ev:${ef.id}`,
    name: ef.name,
    type: ef.type,
    status: ef.status,
    additions: ef.additions,
    deletions: ef.deletions,
    size: ef.size,
    evidenceId: ef.id,
  }));

  // 补充同一分支会话中已记录的真实代码变更（去重）
  const seenNames = new Set(items.map((i) => i.name.toLowerCase()));
  for (const conv of conversations) {
    for (const msg of conv.messages) {
      for (const diff of msg.fileDiffs || []) {
        if (diff.branch !== task.branch) continue;
        const baseName = diff.filePath.split('/').pop() || diff.filePath;
        if (seenNames.has(baseName.toLowerCase()) || seenNames.has(diff.filePath.toLowerCase())) {
          continue;
        }
        seenNames.add(diff.filePath.toLowerCase());
        items.push({
          id: `diff:${diff.id}`,
          name: diff.filePath,
          type: '代码Diff',
          status: task.status === '已完成' ? '已核验' : '待归档',
          additions: diff.additions,
          deletions: diff.deletions,
          size: `${diff.lines.length} 行变更`,
        });
      }
    }
  }

  return items;
}

/**
 * 从任务自身 latestCommitHash 与关联存证记录派生提交历史（无硬编码哈希）
 */
export function deriveTaskCommits(
  task: TaskNode,
  evidenceFiles: EvidenceFile[]
): TaskDerivedCommit[] {
  const commits: TaskDerivedCommit[] = [];
  const seenHashes = new Set<string>();

  if (task.latestCommitHash && task.latestCommitHash !== '-') {
    seenHashes.add(task.latestCommitHash);
    commits.push({
      id: `task-head:${task.id}`,
      hash: task.latestCommitHash,
      branch: task.branch,
      message: task.latestCommitMsg || `${task.number} ${task.title}（最新提交）`,
      author: task.ownerName,
      timestamp: task.latestCommitTime || '近期',
    });
  }

  for (const ef of evidenceFiles) {
    if (ef.taskId !== task.id) continue;
    const h = (ef.commit || '').trim();
    if (!h || h === '-' || seenHashes.has(h)) continue;
    seenHashes.add(h);
    commits.push({
      id: `ev-commit:${ef.id}`,
      hash: h,
      branch: ef.branch || task.branch,
      message: `交付存证：${ef.name}`,
      author: ef.submitter,
      timestamp: ef.updatedAt,
      evidenceId: ef.id,
    });
  }

  return commits;
}

/**
 * 从关联 AgentRun 步骤、任务阻塞备注与证据链节点派生任务执行记录（无硬编码假讨论）
 */
export function deriveTaskLogs(
  task: TaskNode,
  runs: AgentRun[],
  evidenceFiles: EvidenceFile[]
): TaskDerivedLog[] {
  const logs: TaskDerivedLog[] = [];

  if (task.notes) {
    logs.push({
      id: `notes:${task.id}`,
      author: task.ownerName,
      time: task.latestCommitTime || task.startedAt || '当前',
      content: task.status === '已阻塞' ? `阻塞说明：${task.notes}` : `执行备注：${task.notes}`,
      status: task.status === '已阻塞' ? 'warning' : 'info',
    });
  }

  const relatedRuns = runs.filter(
    (r) => r.taskId === task.id || r.branch === task.branch
  );

  for (const run of relatedRuns) {
    for (const step of run.steps) {
      logs.push({
        id: `run:${run.id}:${step.id}`,
        author: run.agentName,
        time: step.timestamp,
        content: `${step.title}${step.description ? ` — ${step.description}` : ''}`,
        status:
          step.status === 'completed'
            ? 'success'
            : step.status === 'failed'
            ? 'warning'
            : step.status === 'running'
            ? 'running'
            : 'info',
        runId: run.id,
      });
    }
  }

  for (const ef of evidenceFiles) {
    if (ef.taskId !== task.id) continue;
    for (const step of ef.chain) {
      if (step.timestamp === '-') continue;
      logs.push({
        id: `chain:${ef.id}:${step.id}`,
        author: ef.submitter,
        time: step.timestamp,
        content: `[${ef.name}] ${step.title}：${step.description}`,
        status: 'info',
      });
    }
  }

  if (logs.length === 0 && task.nextStep) {
    logs.push({
      id: `next:${task.id}`,
      author: task.ownerName,
      time: task.startedAt || '待开始',
      content: `下一步计划：${task.nextStep}`,
      status: 'info',
    });
  }

  return logs;
}
