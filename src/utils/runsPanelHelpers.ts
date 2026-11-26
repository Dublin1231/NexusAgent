import { AgentRun } from '../types/platform';

export type RunsPanelTabKind =
  | 'run'
  | 'newtab'
  | 'filter_running'
  | 'filter_action_needed'
  | 'filter_completed'
  | 'filter_history';

export interface RunsPanelTab {
  id: string;
  kind: RunsPanelTabKind;
  title: string;
  runId?: string;
  initialSegment?: RunDetailSegment;
}

export interface RunsPanelState {
  tabs: RunsPanelTab[];
  activeTabId: string | null;
}

export type RunDetailSegment = 'overview' | 'logs' | 'tools' | 'resources';

const SINGLETON_RUNS_TAB_KINDS = new Set<RunsPanelTabKind>([
  'filter_running',
  'filter_action_needed',
  'filter_completed',
  'filter_history',
]);

// 进程内内存缓存：切换页面再回到运行页时保留已打开标签（页面刷新后清空）
let memoryRunsPanelState: RunsPanelState = {
  tabs: [],
  activeTabId: null,
};

export function getMemoryRunsPanelState(): RunsPanelState {
  return memoryRunsPanelState;
}

export function setMemoryRunsPanelState(next: RunsPanelState): void {
  memoryRunsPanelState = next;
}

/**
 * 打开或激活运行右侧面板标签：
 * - 同一个 runId 重复打开仅切换激活，不重复新建
 * - 状态筛选列表标签（运行中 / 待人工干预 / 已完成 / 历史日志）按单例去重
 * - 支持 replaceTabId 将当前「新标签页」原地替换为目标标签
 */
export function openRunsPanelTab(
  state: RunsPanelState,
  tab: RunsPanelTab,
  options?: { replaceTabId?: string }
): RunsPanelState {
  const replaceTabId = options?.replaceTabId;

  const existingIdx = SINGLETON_RUNS_TAB_KINDS.has(tab.kind)
    ? state.tabs.findIndex((t) => t.kind === tab.kind)
    : tab.kind === 'run'
    ? state.tabs.findIndex(
        (t) =>
          t.kind === 'run' &&
          (t.id === tab.id || (Boolean(tab.runId) && t.runId === tab.runId))
      )
    : -1;

  if (existingIdx !== -1) {
    const existing = state.tabs[existingIdx];
    const merged: RunsPanelTab = {
      ...existing,
      title: tab.title || existing.title,
      initialSegment: tab.initialSegment ?? existing.initialSegment,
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
 * 关闭运行右侧面板标签，并激活相邻标签
 */
export function closeRunsPanelTab(state: RunsPanelState, tabId: string): RunsPanelState {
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
 * 运行新标签页搜索：匹配运行标题、ID、执行者、分支、任务名、步骤标题与命令
 */
export function searchRunsItems(runs: AgentRun[], query: string): AgentRun[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return runs.filter((r) => {
    if (
      r.id.toLowerCase().includes(q) ||
      r.title.toLowerCase().includes(q) ||
      r.agentName.toLowerCase().includes(q) ||
      r.branch.toLowerCase().includes(q) ||
      r.taskTitle.toLowerCase().includes(q) ||
      r.currentStepTitle.toLowerCase().includes(q) ||
      r.status.toLowerCase().includes(q)
    ) {
      return true;
    }
    return r.steps.some(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        (s.command || '').toLowerCase().includes(q) ||
        (s.outputSummary || '').toLowerCase().includes(q)
    );
  });
}

/**
 * 按筛选标签类型过滤运行实例
 */
export function filterRunsByKind(
  runs: AgentRun[],
  kind: 'filter_running' | 'filter_action_needed' | 'filter_completed' | 'filter_history'
): AgentRun[] {
  if (kind === 'filter_running') return runs.filter((r) => r.status === '运行中');
  if (kind === 'filter_action_needed') return runs.filter((r) => r.status === '待人工干预');
  if (kind === 'filter_completed') return runs.filter((r) => r.status === '已完成');
  return runs;
}

/**
 * 从真实 run.steps 格式化可复制的沙箱日志文本（避免硬编码伪造日志）
 */
export function formatRunLogLines(run: AgentRun): string {
  if (run.steps.length === 0) {
    return `[${run.startedAt}] [INFO] ${run.title} (${run.status}) - 暂无执行步骤日志`;
  }
  return run.steps
    .map((step) => {
      const cmdPart = step.command ? ` $ ${step.command}` : '';
      const summaryPart = step.outputSummary ? ` · ${step.outputSummary}` : '';
      return `[${step.timestamp}] [${step.category}] ${step.title}${cmdPart}${summaryPart}`;
    })
    .join('\n');
}
