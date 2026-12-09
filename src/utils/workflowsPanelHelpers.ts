import { WorkflowItem } from '../types/platform';

/** real 模式编排页预览横幅文案（S-03） */
export const REAL_MODE_PREVIEW_BANNER_TEXT = '可浏览模板，暂不可运行';

/**
 * 编排页是否只允许浏览模板：
 * real 数据模式禁止启动运行；?dev=1 开发者模式保持完整能力。
 */
export function isWorkflowPreviewOnly(isRealMode: boolean, devSpecsVisible: boolean): boolean {
  return isRealMode && !devSpecsVisible;
}

export type WorkflowsPanelTabKind =
  | 'workflow'
  | 'newtab'
  | 'filter_preset'
  | 'filter_mine'
  | 'filter_running'
  | 'filter_alert';

export interface WorkflowsPanelTab {
  id: string;
  kind: WorkflowsPanelTabKind;
  title: string;
  workflowId?: string;
}

export interface WorkflowsPanelState {
  tabs: WorkflowsPanelTab[];
  activeTabId: string | null;
}

const SINGLETON_WORKFLOWS_TAB_KINDS = new Set<WorkflowsPanelTabKind>([
  'filter_preset',
  'filter_mine',
  'filter_running',
  'filter_alert',
]);

// 进程内内存缓存：切换页面再回到编排页时保留已打开标签（页面刷新后清空）
let memoryWorkflowsPanelState: WorkflowsPanelState = {
  tabs: [],
  activeTabId: null,
};

export function getMemoryWorkflowsPanelState(): WorkflowsPanelState {
  return memoryWorkflowsPanelState;
}

export function setMemoryWorkflowsPanelState(next: WorkflowsPanelState): void {
  memoryWorkflowsPanelState = next;
}

/**
 * 打开或激活编排右侧面板标签：
 * - 同一个 workflowId 重复打开仅激活，不重复新建
 * - 快捷筛选列表标签（预置流水线 / 我创建的 / 运行中 / 异常告警）按单例去重
 * - 支持 replaceTabId 将当前「新标签页」原地替换为目标标签
 */
export function openWorkflowsPanelTab(
  state: WorkflowsPanelState,
  tab: WorkflowsPanelTab,
  options?: { replaceTabId?: string }
): WorkflowsPanelState {
  const replaceTabId = options?.replaceTabId;

  const existingIdx = SINGLETON_WORKFLOWS_TAB_KINDS.has(tab.kind)
    ? state.tabs.findIndex((t) => t.kind === tab.kind)
    : tab.kind === 'workflow'
    ? state.tabs.findIndex(
        (t) =>
          t.kind === 'workflow' &&
          (t.id === tab.id || (Boolean(tab.workflowId) && t.workflowId === tab.workflowId))
      )
    : -1;

  if (existingIdx !== -1) {
    const existing = state.tabs[existingIdx];
    const merged: WorkflowsPanelTab = {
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
 * 关闭编排右侧面板标签，并激活相邻标签
 */
export function closeWorkflowsPanelTab(
  state: WorkflowsPanelState,
  tabId: string
): WorkflowsPanelState {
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
 * 编排新标签页搜索：匹配模板名称、描述、分类、创建者及节点标题/类型
 */
export function searchWorkflowsItems(workflows: WorkflowItem[], query: string): WorkflowItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return workflows.filter((wf) => {
    if (
      wf.id.toLowerCase().includes(q) ||
      wf.name.toLowerCase().includes(q) ||
      wf.description.toLowerCase().includes(q) ||
      wf.category.toLowerCase().includes(q) ||
      wf.creator.toLowerCase().includes(q)
    ) {
      return true;
    }
    return wf.nodes.some(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        n.type.toLowerCase().includes(q) ||
        n.summary.toLowerCase().includes(q)
    );
  });
}

/**
 * 按筛选标签类型过滤编排模板
 */
export function filterWorkflowsByKind(
  workflows: WorkflowItem[],
  kind: 'filter_preset' | 'filter_mine' | 'filter_running' | 'filter_alert'
): WorkflowItem[] {
  if (kind === 'filter_preset') return workflows.filter((w) => w.isPreset);
  if (kind === 'filter_mine') return workflows.filter((w) => w.status === '草稿' || !w.isPreset);
  if (kind === 'filter_running') {
    return workflows.filter((w) => w.status === '运行中' || w.lastRunStatus === '运行中');
  }
  return workflows.filter((w) => w.lastRunStatus === '失败' || w.status === '已停用');
}
