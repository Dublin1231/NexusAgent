import type { AgentRun, RunStep } from '../types/platform';
import type {
  RunEventDto,
  RunListItemDto,
  RunLogChunkDto,
  RunStepItemDto,
} from '../services/api/runsApi';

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

export interface RunStepViewModel extends RunStep {
  seq: number;
  kind: string;
  sourceSequence: number | null;
  detail: Record<string, unknown>;
  durationMs: number | null;
  rawEvent?: RunEventDto;
  rawEventLoading?: boolean;
  rawEventError?: string | null;
}

export interface RunLogViewModel extends RunLogChunkDto {}

export interface RunSteerCapability {
  loaded: boolean;
  status: 'verified' | 'unverified' | 'unknown';
  note: string | null;
}

export interface RunViewModel extends AgentRun {
  adapterId: string;
  outcome: RunListItemDto['outcome'];
  failureReason: string | null;
  commit: string;
  priority?: number;
  exitCode?: number | null;
  willExecuteCommand?: boolean | null;
  endedAt?: string | null;
  version?: number;
  totalTokens?: number | null;
  durationMs?: number | null;
  cwd?: string | null;
  queuePosition: number | null;
  usageSource: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  steps: RunStepViewModel[];
  stepsLoaded: boolean;
  stepsLoading: boolean;
  stepsHasMore: boolean;
  stepsNextAfterSeq: number;
  stepsQuery: string;
  logs: RunLogViewModel[];
  logsLoaded: boolean;
  logsLoading: boolean;
  logsNextAfterSeq: number;
  steerCapability: RunSteerCapability;
}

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
export function searchRunsItems<T extends AgentRun>(runs: T[], query: string): T[] {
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
export function filterRunsByKind<T extends AgentRun>(
  runs: T[],
  kind: 'filter_running' | 'filter_action_needed' | 'filter_completed' | 'filter_history'
): T[] {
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

function formatTime(value: string | null): string {
  if (!value) return '—';
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(timestamp);
}

function formatDuration(durationMs: number | null): string {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) return '—';
  const totalSeconds = Math.floor(durationMs / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m${String(seconds).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${String(minutes % 60).padStart(2, '0')}m`;
}

function formatTokens(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

function formatCost(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `¥ ${value.toFixed(4)}`;
}

function stepCategory(kind: string): RunStep['category'] {
  if (kind === 'message') return '初始化';
  if (kind === 'file_change') return '代码检索';
  if (kind === 'tool' || kind === 'command') return '环境构建';
  return '发布准备';
}

function detailText(detail: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = detail[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}

export function toRunStepViewModel(step: RunStepItemDto): RunStepViewModel {
  const description =
    detailText(step.detail, ['description', 'summary', 'message', 'text']) ??
    (step.itemId ? `原始条目 ${step.itemId}` : step.kind);
  const outputSummary = detailText(step.detail, ['summary', 'resultSummary', 'outputSummary']);
  return {
    id: `step-${step.seq}`,
    seq: step.seq,
    kind: step.kind,
    timestamp: formatTime(step.startedAt),
    title: step.title,
    description,
    category: stepCategory(step.kind),
    status:
      step.status === 'completed' || step.status === 'failed' ? step.status : 'running',
    duration: formatDuration(step.durationMs),
    command: step.command ?? undefined,
    outputSummary: outputSummary ?? undefined,
    sourceSequence: step.sourceSequence,
    detail: step.detail,
    durationMs: step.durationMs,
  };
}

export function toRunViewModel(item: RunListItemDto): RunViewModel {
  const combinedTokens =
    item.inputTokens === null && item.outputTokens === null
      ? null
      : (item.inputTokens ?? 0) + (item.outputTokens ?? 0);
  return {
    id: item.id,
    title: item.taskTitle || item.id,
    status: item.status,
    taskId: item.taskId,
    taskTitle: item.taskTitle || '—',
    agentId: item.adapterId,
    agentName: item.executorName ?? item.adapterId,
    workdir: item.cwd ?? '—',
    branch: item.branch ?? '—',
    model: item.model ?? '—',
    startedAt: formatTime(item.startedAt ?? item.queuedAt),
    duration: formatDuration(item.durationMs),
    cost: formatCost(item.costRmb),
    contextUsage: '—',
    tokens: formatTokens(item.totalTokens ?? combinedTokens),
    toolCallCount: 0,
    currentStepTitle: '—',
    steps: [],
    adapterId: item.adapterId,
    outcome: item.outcome,
    failureReason: item.failureReason,
    commit: item.commit,
    queuePosition: item.queuePosition,
    usageSource: item.usageSource,
    inputTokens: item.inputTokens,
    outputTokens: item.outputTokens,
    stepsLoaded: false,
    stepsLoading: false,
    stepsHasMore: false,
    stepsNextAfterSeq: 0,
    stepsQuery: '',
    logs: [],
    logsLoaded: false,
    logsLoading: false,
    logsNextAfterSeq: 0,
    steerCapability: { loaded: false, status: 'unknown', note: null },
  };
}

export function getUsageSourceLabel(source: string | null | undefined): string {
  if (source === 'gateway') return '网关回执';
  if (source === 'agent_event') return 'Agent 事件';
  if (source === 'estimate') return '估算';
  return '未采集';
}

export function getQueueLabel(run: Pick<RunViewModel, 'status' | 'queuePosition'>): string | null {
  if (run.status !== '等待中' || run.queuePosition === null) return null;
  return `排队中 · 第 ${run.queuePosition} 位`;
}

export function formatRawRunEvent(event: RunEventDto): string {
  return JSON.stringify(
    {
      sequence: event.sequence,
      type: event.type,
      receivedAt: event.receivedAt,
      payload: event.payload,
    },
    null,
    2
  );
}

export interface VirtualStepWindow {
  start: number;
  end: number;
  offsetTop: number;
  totalHeight: number;
}

export function computeVirtualStepWindow(input: {
  scrollTop: number;
  viewportHeight: number;
  rowHeights: number[];
  overscan?: number;
}): VirtualStepWindow {
  const { scrollTop, viewportHeight, rowHeights } = input;
  const overscan = Math.max(0, input.overscan ?? 2);
  const totalHeight = rowHeights.reduce((sum, height) => sum + height, 0);
  if (rowHeights.length === 0) {
    return { start: 0, end: 0, offsetTop: 0, totalHeight: 0 };
  }

  const safeScrollTop = Math.max(0, scrollTop);
  const viewportBottom = safeScrollTop + Math.max(0, viewportHeight);
  let firstVisible = 0;
  let firstVisibleTop = 0;
  while (
    firstVisible < rowHeights.length &&
    firstVisibleTop + rowHeights[firstVisible] < safeScrollTop
  ) {
    firstVisibleTop += rowHeights[firstVisible];
    firstVisible += 1;
  }

  if (firstVisible >= rowHeights.length) {
    firstVisible = rowHeights.length - 1;
    firstVisibleTop = totalHeight - rowHeights[firstVisible];
  }

  let lastVisible = firstVisible;
  let cursor = firstVisibleTop;
  while (lastVisible < rowHeights.length && cursor < viewportBottom) {
    cursor += rowHeights[lastVisible];
    lastVisible += 1;
  }

  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(rowHeights.length, Math.max(lastVisible, start + 1) + overscan);
  const offsetTop = rowHeights.slice(0, start).reduce((sum, height) => sum + height, 0);
  return { start, end, offsetTop, totalHeight };
}
