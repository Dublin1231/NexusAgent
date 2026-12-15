import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Plus,
  Search,
  ClipboardList,
  User,
  Clock,
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  FileText,
  MoreHorizontal,
  Paperclip,
  AtSign,
  Send,
  X,
  ArrowRight,
  PanelRight,
  Zap,
} from 'lucide-react';
import {
  useBudgetStore,
  useEvidenceStore,
  useGoalsStore,
  useRunsStore,
  useSettingsStore,
  useUiStore,
  usePlatformStores,
} from '../../stores';
import { PageShell } from '../layout/PageShell';
import { EmptyState } from '../common/StateViews';
import { CustomSelect } from '../common/CustomSelect';
import { TaskNode } from '../../types/platform';
import { MarkdownView } from '../common/MarkdownView';
import {
  TabbedRightPanel,
  TabbedRightPanelTabItem,
  useRightPanelSplitLayout,
} from '../common/TabbedRightPanel';
import {
  RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH,
  RightPanelPrefs,
  clampRightPanelWidth,
  readRightPanelPrefs,
  writeRightPanelPrefs,
} from '../../utils/sidebarHelpers';
import { getTaskContextualAction } from '../../utils/workbenchHelpers';
import {
  TasksPanelState,
  TasksPanelTab,
  closeTasksPanelTab,
  getMemoryTasksPanelState,
  getTaskStateAction,
  openTasksPanelTab,
  setMemoryTasksPanelState,
} from '../../utils/tasksPanelHelpers';
import {
  TaskDetailTabView,
  TasksDependencyGraphTabView,
  TasksFilteredListTabView,
  TasksNewTabView,
  renderTaskStatusBadge,
  renderTaskTabIcon,
} from './TasksPanelViews';

type TasksShellTab = TabbedRightPanelTabItem & {
  raw: TasksPanelTab;
};

export const TasksModule: React.FC = () => {
  const {
    tasks,
    conversations,
    activeTaskId,
    setActiveTaskId,
    createTaskFromInput,
    resolveBlockerTask,
    advanceTaskStatus,
    applyTaskAction,
    autoSimulateAllTasks,
  } = useGoalsStore((s) => ({
    tasks: s.tasks,
    conversations: s.conversations,
    activeTaskId: s.activeTaskId,
    setActiveTaskId: s.setActiveTaskId,
    createTaskFromInput: s.createTaskFromInput,
    resolveBlockerTask: s.resolveBlockerTask,
    advanceTaskStatus: s.advanceTaskStatus,
    applyTaskAction: s.applyTaskAction,
    autoSimulateAllTasks: s.autoSimulateAllTasks,
  }));
  const evidenceFiles = useEvidenceStore((s) => s.evidenceFiles);
  const runs = useRunsStore((s) => s.runs);
  const { devSpecsVisible, executors, isRealDataMode } = useSettingsStore((s) => ({
    devSpecsVisible: s.devSpecsVisible,
    executors: s.executors,
    isRealDataMode: s.isRealDataMode,
  }));
  const { goalsStore: goalsApiBacked, runsStore: runsApiBacked } =
    usePlatformStores().apiBackedStores;
  const isBudgetPaused = useBudgetStore((s) => s.isBudgetPaused);
  const { navigateToEntity, navigationFocus, clearNavigationFocus, addToast } = useUiStore((s) => ({
    navigateToEntity: s.navigateToEntity,
    navigationFocus: s.navigationFocus,
    clearNavigationFocus: s.clearNavigationFocus,
    addToast: s.addToast,
  }));

  const [highlightedTaskId, setHighlightedTaskId] = useState<string | null>(null);

  const [sidebarFilter, setSidebarFilter] = useState<'all' | 'mine' | 'approval' | 'blocked' | 'done'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [ownerFilter, setOwnerFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [viewMode, setViewMode] = useState<'list' | 'flow' | 'horizontal'>('list');
  const [zoom, setZoom] = useState(100);
  const [taskInput, setTaskInput] = useState('');
  const [fullTaskModal, setFullTaskModal] = useState<TaskNode | null>(null);
  const [openRowMenuId, setOpenRowMenuId] = useState<string | null>(null);
  const [panelMoreMenuOpen, setPanelMoreMenuOpen] = useState(false);

  // 与对话页、存证页共用同一套右侧面板偏好（宽度 & 开关状态）
  const [rightPanelPrefs, setRightPanelPrefs] = useState<RightPanelPrefs>(() =>
    readRightPanelPrefs()
  );
  const [rightPanelFullWidth, setRightPanelFullWidth] = useState<boolean>(false);

  // 任务页已打开标签保存在进程内存：模块切换保留，刷新后重置
  const [panelState, setPanelState] = useState<TasksPanelState>(() =>
    getMemoryTasksPanelState()
  );
  const newTabCounterRef = useRef<number>(1);

  // 分栏容器宽度监测（并排优先：先缩窄面板，必要时折叠左栏，<760px 才切抽屉）
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const {
    panelWidth: resolvedRightPanelWidth,
    leftSidebarOpen,
    onLeftSidebarOpenChange,
    isDrawerMode: isRightPanelDrawer,
    maxSplitWidth,
  } = useRightPanelSplitLayout(splitContainerRef, rightPanelPrefs.width, {
    minMainWidth: RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH,
    leftListWidth: 248,
    isPanelOpen: rightPanelPrefs.open,
  });

  // 任务列表表格容器宽度监测（A1 自适应列裁剪，标题保持单行不折行）
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const [tableContainerWidth, setTableContainerWidth] = useState<number>(920);

  useEffect(() => {
    writeRightPanelPrefs(rightPanelPrefs);
  }, [rightPanelPrefs]);

  useEffect(() => {
    setMemoryTasksPanelState(panelState);
  }, [panelState]);

  useEffect(() => {
    if (isRightPanelDrawer) {
      setRightPanelFullWidth(false);
    }
  }, [isRightPanelDrawer]);

  useEffect(() => {
    const el = tableContainerRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setTableContainerWidth(w);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setTableContainerWidth(entry.contentRect.width);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [rightPanelPrefs.open, rightPanelFullWidth, viewMode]);

  const hideBranchCol = tableContainerWidth < 740;
  const hideDiffCol = tableContainerWidth < 580;
  const hideOwnerCol = tableContainerWidth < 460;

  const taskById = useMemo(() => {
    const map = new Map<string, TaskNode>();
    for (const t of tasks) map.set(t.id, t);
    return map;
  }, [tasks]);

  const activePanelTab = useMemo(() => {
    if (!panelState.tabs.length) return null;
    return (
      (panelState.activeTabId
        ? panelState.tabs.find((t) => t.id === panelState.activeTabId)
        : undefined) ||
      panelState.tabs[0] ||
      null
    );
  }, [panelState]);

  const openTaskTab = useCallback(
    (task: TaskNode, replaceTabId?: string, preserveHighlight = false) => {
      if (!preserveHighlight) {
        setHighlightedTaskId(null);
      }
      setActiveTaskId(task.id);
      setPanelState((prev) =>
        openTasksPanelTab(
          prev,
          {
            id: `task:${task.id}`,
            kind: 'task',
            title: `${task.number} ${task.title}`,
            taskId: task.id,
          },
          replaceTabId ? { replaceTabId } : undefined
        )
      );
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    },
    [setActiveTaskId]
  );

  const openQuickViewTab = useCallback(
    (
      kind: 'filter_all' | 'filter_blocked' | 'filter_in_progress' | 'dependency_graph',
      replaceTabId?: string
    ) => {
      const titleMap: Record<typeof kind, string> = {
        filter_all: '全部任务',
        filter_blocked: '已阻塞',
        filter_in_progress: '进行中',
        dependency_graph: '依赖图',
      };
      setPanelState((prev) =>
        openTasksPanelTab(
          prev,
          {
            id: kind,
            kind,
            title: titleMap[kind],
          },
          replaceTabId ? { replaceTabId } : undefined
        )
      );
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    },
    []
  );

  const handleAddNewTab = useCallback(() => {
    const seq = newTabCounterRef.current++;
    const tabId = `tasks-newtab-${seq}`;
    setPanelState((prev) =>
      openTasksPanelTab(prev, {
        id: tabId,
        kind: 'newtab',
        title: '新标签页',
      })
    );
    setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
  }, []);

  const handleToggleRightPanel = useCallback(() => {
    setRightPanelPrefs((prev) => {
      const nextOpen = !prev.open;
      if (nextOpen && panelState.tabs.length === 0) {
        const seq = newTabCounterRef.current++;
        setPanelState((ps) =>
          ps.tabs.length > 0
            ? ps
            : openTasksPanelTab(ps, {
                id: `tasks-newtab-${seq}`,
                kind: 'newtab',
                title: '新标签页',
              })
        );
      }
      if (!nextOpen) {
        setRightPanelFullWidth(false);
      }
      return { ...prev, open: nextOpen };
    });
  }, [panelState.tabs.length]);

  const handleClosePanel = useCallback(() => {
    setRightPanelFullWidth(false);
    setRightPanelPrefs((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);

  const handleSelectPanelTab = useCallback(
    (tabId: string) => {
      setPanelState((prev) => ({ ...prev, activeTabId: tabId }));
      const target = panelState.tabs.find((t) => t.id === tabId);
      if (target?.kind === 'task' && target.taskId) {
        setActiveTaskId(target.taskId);
      }
    },
    [panelState.tabs, setActiveTaskId]
  );

  const handleClosePanelTab = useCallback((tabId: string) => {
    setPanelState((prev) => {
      const next = closeTasksPanelTab(prev, tabId);
      if (next.tabs.length === 0) {
        setRightPanelFullWidth(false);
      }
      return next;
    });
  }, []);

  const handleWidthChange = useCallback((nextWidth: number) => {
    setRightPanelPrefs((prev) => ({
      ...prev,
      width: clampRightPanelWidth(nextWidth),
    }));
  }, []);

  const selectedTask =
    (activePanelTab?.kind === 'task' && activePanelTab.taskId
      ? taskById.get(activePanelTab.taskId)
      : undefined) ||
    tasks.find((t) => t.id === activeTaskId) ||
    tasks[0];

  useEffect(() => {
    if (navigationFocus?.type !== 'task' || !navigationFocus.id) return;
    const targetId = navigationFocus.id;
    const targetTask = tasks.find((t) => t.id === targetId);
    setSidebarFilter('all');
    setOwnerFilter('all');
    setStatusFilter('all');
    setSearchQuery('');
    if (targetTask) {
      openTaskTab(targetTask, undefined, true);
    } else {
      setActiveTaskId(targetId);
    }
    setHighlightedTaskId(targetId);
    clearNavigationFocus();

    const scrollTimer = window.setTimeout(() => {
      const row = document.querySelector(`[data-task-id="${targetId}"]`);
      if (row && typeof (row as HTMLElement).scrollIntoView === 'function') {
        (row as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 80);
    const clearTimer = window.setTimeout(() => {
      setHighlightedTaskId((curr) => (curr === targetId ? null : curr));
    }, 2400);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [navigationFocus, tasks, openTaskTab, setActiveTaskId, clearNavigationFocus]);
  const dynamicExecutors = Array.from(
    new Set([
      ...executors.map((e) => e.name),
      ...tasks.map((t) => t.ownerName).filter(Boolean),
    ])
  );

  const primaryExecutorNames = new Set(executors.slice(0, 2).map((e) => e.name));
  const allCount = tasks.length;
  const mineCount = tasks.filter((t) => primaryExecutorNames.has(t.ownerName)).length;
  const approvalCount = tasks.filter((t) => t.status === '待审批').length;
  const blockedCount = tasks.filter((t) => t.status === '已阻塞').length;
  const doneCount = tasks.filter((t) => t.status === '已完成').length;

  const matchesFilters = (t: TaskNode) => {
    if (sidebarFilter === 'mine' && !primaryExecutorNames.has(t.ownerName)) return false;
    if (sidebarFilter === 'approval' && t.status !== '待审批') return false;
    if (sidebarFilter === 'blocked' && t.status !== '已阻塞') return false;
    if (sidebarFilter === 'done' && t.status !== '已完成') return false;
    if (ownerFilter !== 'all' && t.ownerName !== ownerFilter) return false;
    if (statusFilter !== 'all' && t.status !== statusFilter) return false;
    if (
      searchQuery.trim() &&
      !t.number.toLowerCase().includes(searchQuery.toLowerCase()) &&
      !t.title.toLowerCase().includes(searchQuery.toLowerCase()) &&
      !t.ownerName.toLowerCase().includes(searchQuery.toLowerCase()) &&
      !t.branch.toLowerCase().includes(searchQuery.toLowerCase())
    ) {
      return false;
    }
    return true;
  };

  const filteredTasks = tasks.filter(matchesFilters);

  const renderStatusBadge = renderTaskStatusBadge;

  const renderFlowCard = (t: TaskNode) => {
    const isSelected = Boolean(
      rightPanelPrefs.open && activePanelTab?.kind === 'task' && activePanelTab.taskId === t.id
    );
    const isDone = t.status === '已完成';

    return (
      <motion.div
        key={t.id}
        layout
        whileHover={{ y: -2 }}
        onClick={() => openTaskTab(t)}
        className={`p-3.5 sm:p-4 rounded-[12px] bg-[var(--color-surface)] transition-all cursor-pointer relative group ${
          isSelected
            ? 'border-2 border-[var(--color-text)] shadow-xs'
            : 'border border-[var(--color-border)] hover:border-[var(--color-text-secondary)]'
        }`}
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-1.5 min-w-0">
            {isDone ? (
              <CheckCircle2 className="w-4 h-4 text-[var(--color-success)] shrink-0" />
            ) : (
              <span className="w-3.5 h-3.5 rounded-full border-2 border-[var(--color-text-secondary)] inline-block shrink-0" />
            )}
            <span className="font-semibold text-[13.5px] text-[var(--color-text)] truncate">
              {t.number} {t.title}
            </span>
            <div className="shrink-0">{renderStatusBadge(t.status)}</div>
            {t.status === '进行中' && (
              <span className="text-[11.5px] text-[var(--color-text-secondary)] font-mono tabular-nums shrink-0">
                {t.progress}%
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[11.5px] text-[var(--color-text-secondary)] font-mono tabular-nums hidden sm:inline">
              {t.status === '待开始' ? t.startedAt : t.duration}
            </span>
            {/* Quick Interactive Status Action */}
            {(() => {
              const ctxAction = getTaskContextualAction(t);
              return (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handlePrimaryTaskAction(t);
                  }}
                  className="px-2 py-0.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-bg)] hover:bg-[var(--color-surface-hover)] text-[11px] font-medium text-[var(--color-text)] flex items-center gap-1 cursor-pointer transition-colors opacity-90 group-hover:opacity-100"
                >
                  <ArrowRight className="w-3 h-3 text-[var(--color-text-secondary)]" />
                  <span>{ctxAction.primaryLabel}</span>
                </button>
              );
            })()}
          </div>
        </div>

        {/* Metadata row */}
        <div className="flex items-center gap-3 sm:gap-4 text-[12px] text-[var(--color-text-secondary)] mb-2.5">
          <span className="inline-flex items-center gap-1 shrink-0">
            <User className="w-3.5 h-3.5" />
            {t.ownerName}
          </span>
          <span className="inline-flex items-center gap-1 font-mono truncate min-w-0">
            <GitBranch className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{t.branch}</span>
          </span>
          {t.status === '进行中' && (
            <div className="flex-1 max-w-[80px] sm:max-w-[100px] h-1.5 rounded-full bg-[var(--color-surface-muted)] overflow-hidden shrink-0">
              <motion.div
                className="h-full bg-[var(--color-text)] rounded-full"
                initial={{ width: 0 }}
                animate={{ width: `${t.progress}%` }}
                transition={{ duration: 0.5, ease: 'easeOut' }}
              />
            </div>
          )}
        </div>

        {/* Deliverable / File Diff summary row */}
        <div className="pt-2 border-t border-[var(--color-border)]/70 flex items-center justify-between text-[11.5px] sm:text-[12px]">
          <div className="flex items-center gap-1.5 text-[var(--color-text)] min-w-0">
            <FileText className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />
            <span className="font-medium truncate">{t.primaryFile}</span>
            <span className="text-[var(--color-text-secondary)] shrink-0">({t.fileCount} 文件)</span>
          </div>
          <div className="font-mono tabular-nums space-x-1.5 shrink-0">
            <span className="text-[var(--color-success)]">+{t.additions}</span>
            <span className="text-[var(--color-danger)]">-{t.deletions}</span>
          </div>
        </div>
      </motion.div>
    );
  };

  const handlePrimaryTaskAction = (t: TaskNode) => {
    if (goalsApiBacked) {
      const stateAction = getTaskStateAction(t);
      if (stateAction) {
        void applyTaskAction(t.id, stateAction.action, t.version);
      } else {
        openTaskTab(t);
      }
      return;
    }
    const action = getTaskContextualAction(t);
    if (action.primaryKind === 'unblock') {
      resolveBlockerTask(t.id);
    } else if (action.primaryKind === 'approve') {
      navigateToEntity('inbox');
    } else if (action.primaryKind === 'evidence') {
      navigateToEntity('files', 'ev-5');
    } else {
      advanceTaskStatus(t.id);
    }
  };

  const handleSecondaryTaskAction = (
    t: TaskNode,
    actionId: 'review' | 'detail' | 'reopen'
  ) => {
    setOpenRowMenuId(null);
    if (actionId === 'detail') {
      openTaskTab(t);
    } else if (!goalsApiBacked && actionId === 'review') {
      advanceTaskStatus(t.id);
    } else if (!goalsApiBacked && actionId === 'reopen') {
      advanceTaskStatus(t.id, '进行中');
    }
  };

  const leftSidebarNode = (
    <div className="flex flex-col h-full select-none">
      <div className="p-3 border-b border-[var(--color-border)] shrink-0">
        <button
          type="button"
          onClick={() => {
            if (goalsApiBacked) {
              addToast('新建任务未接入', '真实模式尚未接入任务创建入口', 'warning');
              return;
            }
            if (isBudgetPaused) {
              addToast('今日预算已达上限', '请先调整每日预算或等待明日重置', 'warning');
              return;
            }
            createTaskFromInput('新阶段任务探索与实现');
          }}
          disabled={isBudgetPaused || goalsApiBacked}
          title={isRealDataMode ? '新建任务未接入' : undefined}
          className="w-full h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-text)] text-[12.5px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
        >
          <Plus className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
          <span>新建任务</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-3 space-y-1">
        <div className="px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-text-secondary)]">
          任务视图
        </div>
        {[
          { id: 'all', label: '全部任务', count: allCount, icon: ClipboardList },
          { id: 'mine', label: '我的任务', count: mineCount, icon: User },
          {
            id: 'approval',
            label: '任务待审批',
            count: approvalCount,
            icon: Clock,
            tooltip:
              '仅统计处于「待审批」状态的任务；顶栏「待我决策」汇总高危审批、阻塞任务、待干预运行、草稿编排与待归档存证',
          },
          { id: 'blocked', label: '已阻塞', count: blockedCount, icon: AlertTriangle },
          { id: 'done', label: '已完成', count: doneCount, icon: CheckCircle2 },
        ].map((item) => {
          const Icon = item.icon;
          const active = sidebarFilter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              title={item.tooltip}
              data-testid={`tasks-sidebar-${item.id}`}
              onClick={() => setSidebarFilter(item.id as typeof sidebarFilter)}
              className={`w-full px-2.5 py-1.5 rounded-[8px] flex items-center justify-between text-[13px] transition-colors cursor-pointer ${
                active
                  ? 'bg-[var(--color-surface-muted)] font-medium text-[var(--color-text)]'
                  : 'text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <Icon className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
                <span className="truncate">{item.label}</span>
              </div>
              <span className="text-[12px] text-[var(--color-text-secondary)] font-mono tabular-nums">
                {item.count}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );

  const shellTabs: TasksShellTab[] = useMemo(
    () =>
      panelState.tabs.map((tab) => {
        const liveTask = tab.taskId ? taskById.get(tab.taskId) : undefined;
        return {
          id: tab.id,
          kind: tab.kind,
          title: liveTask ? `${liveTask.number} ${liveTask.title}` : tab.title,
          testId:
            tab.kind === 'task' && tab.taskId
              ? `tasks-panel-tab-${tab.taskId}`
              : `tasks-panel-tab-${tab.kind}`,
          icon: renderTaskTabIcon(tab.kind, liveTask?.status),
          raw: tab,
        };
      }),
    [panelState.tabs, taskById]
  );

  const showRightPanel = rightPanelPrefs.open;

  return (
    <>
      <PageShell
        title="任务"
        leftWidthClass="w-[248px]"
        leftSidebar={leftSidebarNode}
        leftSidebarOpen={leftSidebarOpen}
        onLeftSidebarOpenChange={onLeftSidebarOpenChange}
        topBarLeft={
          <div className="flex items-center gap-3">
            <h1 className="text-[14px] font-semibold text-[var(--color-text)] whitespace-nowrap">
              任务
            </h1>
            <div className="flex items-center p-0.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-bg)]">
              {(
                [
                  { id: 'list', label: '列表' },
                  { id: 'flow', label: '纵向拓扑' },
                  { id: 'horizontal', label: '横向流水线' },
                ] as const
              ).map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setViewMode(v.id)}
                  className={`px-2.5 py-0.5 rounded-[5px] text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    viewMode === v.id
                      ? 'bg-[var(--color-surface)] text-[var(--color-text)]'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                  }`}
                >
                  {v.label}
                </button>
              ))}
            </div>
          </div>
        }
        topBarRight={
          <div className="flex items-center gap-1.5">
            {viewMode !== 'list' && (
              <div className="flex items-center rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[11.5px] font-mono tabular-nums">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(70, z - 10))}
                  className="px-2 py-0.5 hover:bg-[var(--color-surface-hover)] cursor-pointer"
                  aria-label="缩小画布"
                >
                  -
                </button>
                <span className="px-1.5 py-0.5 border-x border-[var(--color-border)]">{zoom}%</span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(130, z + 10))}
                  className="px-2 py-0.5 hover:bg-[var(--color-surface-hover)] cursor-pointer"
                  aria-label="放大画布"
                >
                  +
                </button>
              </div>
            )}
            {devSpecsVisible && !goalsApiBacked && (
              <button
                type="button"
                onClick={autoSimulateAllTasks}
                className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                title="开发者模拟：自动将拓扑流水线所有节点流转完毕"
              >
                <Zap className="w-3 h-3" />
                <span>模拟全流转</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleToggleRightPanel}
              title={showRightPanel ? '收起右侧任务面板' : '打开右侧任务面板'}
              aria-label={showRightPanel ? '收起右侧任务面板' : '打开右侧任务面板'}
              aria-pressed={showRightPanel}
              data-testid="right-panel-toggle-btn"
              className={`w-7 h-7 rounded-[7px] flex items-center justify-center transition-colors cursor-pointer ${
                showRightPanel
                  ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
              }`}
            >
              <PanelRight className="w-4 h-4" />
            </button>
          </div>
        }
      >
        <div
          ref={splitContainerRef}
          className="flex-1 flex min-w-0 min-h-0 overflow-hidden bg-[var(--color-surface)]"
        >
          {!(showRightPanel && rightPanelFullWidth && !isRightPanelDrawer) && (
            <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[var(--color-surface)]">
              <div className="flex-1 overflow-y-auto px-4 md:px-7 py-5">
                <div className="max-w-[960px] w-full mx-auto space-y-4">
              {/* Filter Bar */}
              <div className="flex items-center justify-between gap-2.5 flex-wrap">
                <div className="relative flex-1 min-w-[200px] max-w-[340px]">
                  <Search className="w-4 h-4 text-[var(--color-text-secondary)] absolute left-3 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索任务编号、标题或分支..."
                    className="w-full h-9 pl-9 pr-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-secondary)] focus:outline-none focus:border-[var(--color-text)]"
                  />
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <CustomSelect
                    ariaLabel="按执行者筛选"
                    size="md"
                    value={ownerFilter}
                    options={[
                      { value: 'all', label: '所有执行者' },
                      ...dynamicExecutors.map((name) => ({ value: name, label: name })),
                    ]}
                    onChange={(val) => setOwnerFilter(val)}
                  />

                  <CustomSelect
                    ariaLabel="按任务状态筛选"
                    size="md"
                    value={statusFilter}
                    options={[
                      { value: 'all', label: '全部状态' },
                      { value: '已完成', label: '已完成' },
                      { value: '进行中', label: '进行中' },
                      { value: '已阻塞', label: '已阻塞' },
                      { value: '待审批', label: '待审批' },
                      { value: '待开始', label: '待开始' },
                    ]}
                    onChange={(val) => setStatusFilter(val)}
                  />
                </div>
              </div>

              {/* Empty state or List / Flow / Horizontal Views */}
              {filteredTasks.length === 0 ? (
                <EmptyState
                  title="暂无匹配任务"
                  description="未找到符合当前筛选条件的任务记录，可清除筛选或直接新建任务。"
                  actionLabel="重置筛选"
                  onAction={() => {
                    setSidebarFilter('all');
                    setSearchQuery('');
                    setOwnerFilter('all');
                    setStatusFilter('all');
                  }}
                />
              ) : isRealDataMode && viewMode !== 'list' ? (
                <div
                  className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden min-h-[360px]"
                  style={{ transform: `scale(${zoom / 100})` }}
                >
                  <TasksDependencyGraphTabView
                    tasks={filteredTasks}
                    isRealMode
                    embedded
                    onOpenTask={(task) => openTaskTab(task)}
                  />
                </div>
              ) : viewMode === 'flow' ? (
                <div
                  className="space-y-4 transition-transform origin-top"
                  style={{ transform: `scale(${zoom / 100})` }}
                >
                  {/* Sequential Top Nodes (task-1, task-2) */}
                  {filteredTasks
                    .filter((t) => !t.parallelGroup && ['task-1', 'task-2'].includes(t.id))
                    .map((t, idx) => (
                      <React.Fragment key={t.id}>
                        <div className="max-w-[440px] mx-auto">{renderFlowCard(t)}</div>
                        {idx < 1 && (
                          <div className="flex flex-col items-center py-0.5">
                            <div className="h-6 w-[2px] bg-[var(--color-border)] relative overflow-hidden">
                              <motion.div
                                className="w-full h-2.5 bg-[var(--color-text)] rounded-full"
                                    animate={{ y: [-10, 24] }}
                                    transition={{ duration: 1.2, repeat: Infinity, ease: 'linear' }}
                                  />
                                </div>
                              </div>
                            )}
                          </React.Fragment>
                        ))}

                      {/* Parallel Split Connector with Animated Pulsing Data Flow */}
                      <div className="flex flex-col items-center py-1">
                        <div className="h-3.5 w-[2px] bg-[var(--color-border)] relative overflow-hidden">
                          <motion.div
                            className="w-full h-2 bg-[var(--color-text)] rounded-full"
                            animate={{ y: [-8, 14] }}
                            transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                          />
                        </div>
                        <div className="w-[320px] sm:w-[460px] h-3.5 relative">
                          <svg
                            className="w-full h-full overflow-visible"
                            viewBox="0 0 460 14"
                            fill="none"
                            preserveAspectRatio="none"
                          >
                            {/* Animated left branch dashed flow with distinct gaps */}
                            <motion.path
                              d="M 230 1 L 1 1 L 1 14"
                              stroke="var(--color-text-secondary)"
                              strokeWidth="1.75"
                              strokeDasharray="5 7"
                              animate={{ strokeDashoffset: [0, -24] }}
                              transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                            />
                            {/* Animated right branch dashed flow with distinct gaps */}
                            <motion.path
                              d="M 230 1 L 459 1 L 459 14"
                              stroke="var(--color-text-secondary)"
                              strokeWidth="1.75"
                              strokeDasharray="5 7"
                              animate={{ strokeDashoffset: [0, -24] }}
                              transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                            />
                          </svg>
                        </div>
                      </div>

                      {/* Parallel Step 3 Nodes - Always horizontal 2-column layout */}
                      <div className="grid grid-cols-2 gap-3.5 max-w-[680px] mx-auto w-full">
                        {filteredTasks
                          .filter((t) => t.parallelGroup === 'step-3')
                          .map((t) => renderFlowCard(t))}
                      </div>

                      {/* Parallel Merge Connector */}
                      <div className="flex flex-col items-center py-1">
                        <div className="w-[320px] sm:w-[460px] h-3.5 relative">
                          <svg
                            className="w-full h-full overflow-visible"
                            viewBox="0 0 460 14"
                            fill="none"
                            preserveAspectRatio="none"
                          >
                            {/* Animated left merge dashed flow with distinct gaps */}
                            <motion.path
                              d="M 1 0 L 1 13 L 230 13"
                              stroke="var(--color-text-secondary)"
                              strokeWidth="1.75"
                              strokeDasharray="5 7"
                              animate={{ strokeDashoffset: [0, -24] }}
                              transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                            />
                            {/* Animated right merge dashed flow with distinct gaps */}
                            <motion.path
                              d="M 459 0 L 459 13 L 230 13"
                              stroke="var(--color-text-secondary)"
                              strokeWidth="1.75"
                              strokeDasharray="5 7"
                              animate={{ strokeDashoffset: [0, -24] }}
                              transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                            />
                          </svg>
                        </div>
                        <div className="h-3.5 w-[2px] bg-[var(--color-border)] relative overflow-hidden">
                          <motion.div
                            className="w-full h-2 bg-[var(--color-text)] rounded-full"
                            animate={{ y: [-8, 14] }}
                            transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                          />
                        </div>
                      </div>

                      {/* Remaining Downstream Nodes */}
                      {filteredTasks
                        .filter(
                          (t) =>
                            !t.parallelGroup && !['task-1', 'task-2'].includes(t.id)
                        )
                        .map((t, idx, arr) => (
                          <React.Fragment key={t.id}>
                            <div className="max-w-[440px] mx-auto">{renderFlowCard(t)}</div>
                            {idx < arr.length - 1 && (
                              <div className="flex flex-col items-center py-0.5">
                                <div className="h-6 w-[2px] bg-[var(--color-border)] relative overflow-hidden">
                                  <motion.div
                                    className="w-full h-2.5 bg-[var(--color-text)] rounded-full"
                                    animate={{ y: [-10, 24] }}
                                    transition={{ duration: 1.2, repeat: Infinity, ease: 'linear' }}
                                  />
                                </div>
                              </div>
                            )}
                          </React.Fragment>
                        ))}
                    </div>
                  ) : viewMode === 'horizontal' ? (
                    /* Horizontal Pipeline View */
                    <div className="overflow-x-auto pb-6 pt-2">
                      <div className="inline-flex items-center min-w-max gap-3 py-4 px-2">
                        {/* Step 1 */}
                        {filteredTasks
                          .filter((t) => t.id === 'task-1')
                          .map((t) => (
                            <div key={t.id} className="w-[280px] shrink-0">
                              {renderFlowCard(t)}
                            </div>
                          ))}

                        {/* Arrow 1 -> 2 */}
                        <div className="flex items-center px-1 shrink-0">
                          <div className="w-8 h-[2px] bg-[var(--color-border)] relative overflow-hidden">
                            <motion.div
                              className="h-full w-3 bg-[var(--color-text)] rounded-full"
                              animate={{ x: [-8, 32] }}
                              transition={{ duration: 1.2, repeat: Infinity, ease: 'linear' }}
                            />
                          </div>
                          <ArrowRight className="w-3.5 h-3.5 text-[var(--color-text-secondary)] -ml-1" />
                        </div>

                        {/* Step 2 */}
                        {filteredTasks
                          .filter((t) => t.id === 'task-2')
                          .map((t) => (
                            <div key={t.id} className="w-[280px] shrink-0">
                              {renderFlowCard(t)}
                            </div>
                          ))}

                        {/* Branch Split Bracket */}
                        <div className="flex items-center px-1 shrink-0">
                          <div className="w-6 h-[2px] bg-[var(--color-border)]" />
                          <div className="w-3 h-24 relative -ml-[1px]">
                            <svg
                              className="w-full h-full overflow-visible"
                              viewBox="0 0 12 96"
                              fill="none"
                              preserveAspectRatio="none"
                            >
                              <motion.path
                                d="M 0 48 L 11 48 L 11 1 L 0 1"
                                stroke="var(--color-text-secondary)"
                                strokeWidth="1.75"
                                strokeDasharray="5 7"
                                animate={{ strokeDashoffset: [0, -24] }}
                                transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                              />
                              <motion.path
                                d="M 0 48 L 11 48 L 11 95 L 0 95"
                                stroke="var(--color-text-secondary)"
                                strokeWidth="1.75"
                                strokeDasharray="5 7"
                                animate={{ strokeDashoffset: [0, -24] }}
                                transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                              />
                            </svg>
                          </div>
                        </div>

                        {/* Parallel Step 3 (FE & BE stacked within Stage 3 column) */}
                        <div className="w-[300px] shrink-0 space-y-3 flex flex-col justify-center">
                          <div className="text-[11px] font-mono text-[var(--color-text-secondary)] flex items-center gap-1.5 pl-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-success)]" />
                            <span>并行协作分支 (Step 3)</span>
                          </div>
                          {filteredTasks
                            .filter((t) => t.parallelGroup === 'step-3')
                            .map((t) => (
                              <div key={t.id} className="w-full">
                                {renderFlowCard(t)}
                              </div>
                            ))}
                        </div>

                        {/* Branch Merge Bracket */}
                        <div className="flex items-center px-1 shrink-0">
                          <div className="w-3 h-24 relative">
                            <svg
                              className="w-full h-full overflow-visible"
                              viewBox="0 0 12 96"
                              fill="none"
                              preserveAspectRatio="none"
                            >
                              <motion.path
                                d="M 12 1 L 1 1 L 1 48 L 12 48"
                                stroke="var(--color-text-secondary)"
                                strokeWidth="1.75"
                                strokeDasharray="5 7"
                                animate={{ strokeDashoffset: [0, -24] }}
                                transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                              />
                              <motion.path
                                d="M 12 95 L 1 95 L 1 48 L 12 48"
                                stroke="var(--color-text-secondary)"
                                strokeWidth="1.75"
                                strokeDasharray="5 7"
                                animate={{ strokeDashoffset: [0, -24] }}
                                transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                              />
                            </svg>
                          </div>
                          <div className="w-6 h-[2px] bg-[var(--color-border)] -ml-[1px]" />
                          <ArrowRight className="w-3.5 h-3.5 text-[var(--color-text-secondary)] -ml-1" />
                        </div>

                        {/* Step 4 */}
                        {filteredTasks
                          .filter((t) => t.id === 'task-4')
                          .map((t) => (
                            <div key={t.id} className="w-[280px] shrink-0">
                              {renderFlowCard(t)}
                            </div>
                          ))}

                        {/* Arrow 4 -> 5 */}
                        <div className="flex items-center px-1 shrink-0">
                          <div className="w-8 h-[2px] bg-[var(--color-border)] relative overflow-hidden">
                            <motion.div
                              className="h-full w-3 bg-[var(--color-text)] rounded-full"
                              animate={{ x: [-8, 32] }}
                              transition={{ duration: 1.2, repeat: Infinity, ease: 'linear' }}
                            />
                          </div>
                          <ArrowRight className="w-3.5 h-3.5 text-[var(--color-text-secondary)] -ml-1" />
                        </div>

                        {/* Step 5 */}
                        {filteredTasks
                          .filter((t) => t.id === 'task-5')
                          .map((t) => (
                            <div key={t.id} className="w-[280px] shrink-0">
                              {renderFlowCard(t)}
                            </div>
                          ))}
                      </div>
                    </div>
                  ) : (
                    /* List View Table (Container-width adaptive, single-line title truncation) */
                    <div
                      ref={tableContainerRef}
                      data-testid="tasks-list-table-container"
                      className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden"
                    >
                      <table className="w-full table-fixed text-left border-collapse text-[13px]">
                        <colgroup>
                          <col />
                          <col className="w-[92px]" />
                          {!hideOwnerCol && <col className="w-[108px]" />}
                          {!hideBranchCol && <col className="w-[144px]" />}
                          {!hideDiffCol && <col className="w-[96px]" />}
                          <col className="w-[128px]" />
                        </colgroup>
                        <thead>
                          <tr className="border-b border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text-secondary)] text-[12px]">
                            <th className="py-2.5 pl-4 pr-3 font-medium whitespace-nowrap">任务</th>
                            <th className="py-2.5 px-2.5 font-medium whitespace-nowrap">状态</th>
                            {!hideOwnerCol && (
                              <th className="py-2.5 px-2.5 font-medium whitespace-nowrap">执行者</th>
                            )}
                            {!hideBranchCol && (
                              <th className="py-2.5 px-2.5 font-medium whitespace-nowrap">分支</th>
                            )}
                            {!hideDiffCol && (
                              <th className="py-2.5 px-2.5 font-medium text-right whitespace-nowrap">
                                变更
                              </th>
                            )}
                            <th className="py-2.5 pl-2 pr-4 font-medium text-right whitespace-nowrap">
                              操作
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--color-border)]">
                          {filteredTasks.map((t) => {
                            const action = getTaskContextualAction(t);
                            const stateAction = getTaskStateAction(t);
                            const primaryLabel = goalsApiBacked
                              ? stateAction?.label ?? '无可用操作'
                              : action.primaryLabel;
                            const secondaryActions = goalsApiBacked
                              ? [{ id: 'detail' as const, label: '查看详情' }]
                              : action.secondaryActions;
                            const isMenuOpen = openRowMenuId === t.id;
                            const isFocused = t.id === highlightedTaskId;
                            const isActiveInPanel = Boolean(
                              showRightPanel &&
                                activePanelTab?.kind === 'task' &&
                                activePanelTab.taskId === t.id
                            );
                            return (
                              <tr
                                key={t.id}
                                data-task-id={t.id}
                                data-testid={`tasks-row-${t.id}`}
                                data-focus-highlighted={isFocused ? 'true' : undefined}
                                onClick={() => openTaskTab(t)}
                                className={`hover:bg-[var(--color-surface-hover)] cursor-pointer transition-colors ${
                                  isFocused
                                    ? 'focus-target-highlight bg-[var(--color-surface-hover)]'
                                    : isActiveInPanel
                                    ? 'bg-[var(--color-surface-muted)]'
                                    : ''
                                }`}
                              >
                                <td className="py-3 pl-4 pr-3 font-medium text-[var(--color-text)] min-w-0">
                                  <div className="flex items-center gap-2 min-w-0" title={`${t.number} ${t.title}`}>
                                    <span className="font-mono text-[12px] text-[var(--color-text-secondary)] shrink-0">
                                      {t.number}
                                    </span>
                                    <span className="truncate">{t.title}</span>
                                  </div>
                                  <div
                                    className="mt-0.5 text-[11px] font-normal text-[var(--color-text-secondary)]"
                                    data-testid={`tasks-list-progress-${t.id}`}
                                  >
                                    {goalsApiBacked ? '进度未接入' : `进度 ${t.progress}%`}
                                  </div>
                                </td>
                                <td className="py-3 px-2.5 whitespace-nowrap">
                                  {renderStatusBadge(t.status)}
                                </td>
                                {!hideOwnerCol && (
                                  <td className="py-3 px-2.5 text-[var(--color-text-secondary)] truncate">
                                    {t.ownerName}
                                  </td>
                                )}
                                {!hideBranchCol && (
                                  <td
                                    className="py-3 px-2.5 font-mono text-[12px] text-[var(--color-text-secondary)] truncate"
                                    title={t.branch}
                                  >
                                    {t.branch}
                                  </td>
                                )}
                                {!hideDiffCol && (
                                  <td className="py-3 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                                    <span className="text-[var(--color-success)]">+{t.additions}</span>{' '}
                                    <span className="text-[var(--color-danger)]">-{t.deletions}</span>
                                  </td>
                                )}
                                <td
                                  className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap relative"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <div className="inline-flex items-center justify-end gap-1">
                                    <button
                                      type="button"
                                      onClick={() => handlePrimaryTaskAction(t)}
                                      disabled={goalsApiBacked && !stateAction}
                                      className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                                    >
                                      {primaryLabel}
                                    </button>
                                    <button
                                      type="button"
                                      aria-label={`更多操作 ${t.number}`}
                                      onClick={() =>
                                        setOpenRowMenuId(isMenuOpen ? null : t.id)
                                      }
                                      className="h-7 w-7 rounded-[7px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer shrink-0"
                                    >
                                      <MoreHorizontal className="w-4 h-4" />
                                    </button>
                                  </div>
                                  {isMenuOpen && (
                                    <div className="absolute right-4 top-10 z-30 w-32 rounded-[9px] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-lg py-1 text-left">
                                      {secondaryActions.map((sec) => (
                                        <button
                                          key={sec.id}
                                          type="button"
                                          onClick={() => handleSecondaryTaskAction(t, sec.id)}
                                          className="w-full px-3 py-1.5 text-[12px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] text-left cursor-pointer"
                                        >
                                          {sec.label}
                                        </button>
                                      ))}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>

              {/* Flex Bottom Quick-Create Bar (Non-overlapping) */}
              <div className="shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-4 md:px-7 py-3">
                <div className="max-w-[720px] mx-auto space-y-2">
                  {isBudgetPaused && (
                    <div className="px-3 py-1.5 rounded-[8px] border border-[var(--color-danger)]/25 bg-[var(--color-danger-bg)] text-[12px] text-[var(--color-danger)]">
                      今日预算已达上限，已暂停创建与派发新任务。
                    </div>
                  )}
                  <div className="h-11 px-3 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-bg)] flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => addToast('附加上下文', '可将已有需求文档附加到当前新任务')}
                      title="附加附件"
                      aria-label="附加附件"
                      className="w-7 h-7 rounded-[6px] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer shrink-0"
                    >
                      <Paperclip className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setTaskInput((prev) => `${prev}@Codex `)}
                      title="指派执行者"
                      aria-label="指派执行者"
                      className="w-7 h-7 rounded-[6px] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer shrink-0"
                    >
                      <AtSign className="w-4 h-4" />
                    </button>
                    <input
                      type="text"
                      value={taskInput}
                      disabled={isBudgetPaused || goalsApiBacked}
                      onChange={(e) => setTaskInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (
                          e.key === 'Enter' &&
                          taskInput.trim() &&
                          !isBudgetPaused &&
                          !goalsApiBacked
                        ) {
                          createTaskFromInput(taskInput);
                          setTaskInput('');
                        }
                      }}
                      placeholder={
                        isRealDataMode
                          ? '真实模式新建任务未接入'
                          : '输入新任务目标并按回车创建...'
                      }
                      className="flex-1 min-w-0 bg-transparent text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-secondary)] focus:outline-none disabled:opacity-50"
                    />
                    <button
                      type="button"
                      disabled={isBudgetPaused || goalsApiBacked || !taskInput.trim()}
                      onClick={() => {
                        if (taskInput.trim() && !isBudgetPaused && !goalsApiBacked) {
                          createTaskFromInput(taskInput);
                          setTaskInput('');
                        }
                      }}
                      title="创建任务"
                      aria-label="创建任务"
                      className="w-7 h-7 rounded-full bg-[var(--color-text)] text-[var(--color-surface)] flex items-center justify-center hover:opacity-90 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0"
                    >
                      <Send className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {showRightPanel && (
            <TabbedRightPanel<TasksShellTab>
              contextKey="tasks"
              ariaLabel="任务详情面板"
              panelTestId="tasks-panel"
              tabs={shellTabs}
              activeTabId={panelState.activeTabId}
              width={resolvedRightPanelWidth}
              maxSplitWidth={maxSplitWidth}
              isDrawerMode={isRightPanelDrawer}
              isFullWidth={rightPanelFullWidth}
              onWidthChange={handleWidthChange}
              onSelectTab={handleSelectPanelTab}
              onCloseTab={handleClosePanelTab}
              onAddNewTab={handleAddNewTab}
              onToggleFullWidth={() => setRightPanelFullWidth((v) => !v)}
              onClosePanel={handleClosePanel}
              onEscape={() => {
                if (panelMoreMenuOpen) {
                  setPanelMoreMenuOpen(false);
                  return true;
                }
                return false;
              }}
              renderContent={(tab) => {
                if (!tab || tab.raw.kind === 'newtab') {
                  return (
                    <TasksNewTabView
                      tasks={tasks}
                      onOpenTask={(t) => openTaskTab(t, tab?.id)}
                      onOpenQuickKind={(kind) => openQuickViewTab(kind, tab?.id)}
                    />
                  );
                }
                if (tab.raw.kind === 'task') {
                  const target = tab.raw.taskId ? taskById.get(tab.raw.taskId) : undefined;
                  if (!target) {
                    return (
                      <div className="flex-1 flex items-center justify-center p-6 text-[13px] text-[var(--color-text-muted)]">
                        该任务记录不存在或已被移除
                      </div>
                    );
                  }
                  return (
                    <TaskDetailTabView
                      task={target}
                      evidenceFiles={evidenceFiles}
                      runs={runs}
                      conversations={conversations}
                      devSpecsVisible={devSpecsVisible}
                      onPrimaryAction={handlePrimaryTaskAction}
                      onResolveBlocker={resolveBlockerTask}
                      onTaskStateAction={applyTaskAction}
                      onAdvanceStatus={advanceTaskStatus}
                      onOpenFullModal={(t) => setFullTaskModal(t)}
                      onNavigateToEntity={navigateToEntity}
                      onNotify={addToast}
                      moreMenuOpen={panelMoreMenuOpen}
                      setMoreMenuOpen={setPanelMoreMenuOpen}
                    />
                  );
                }
                if (
                  tab.raw.kind === 'filter_all' ||
                  tab.raw.kind === 'filter_blocked' ||
                  tab.raw.kind === 'filter_in_progress'
                ) {
                  return (
                    <TasksFilteredListTabView
                      kind={tab.raw.kind}
                      tasks={tasks}
                      onOpenTask={(t) => openTaskTab(t)}
                      onPrimaryAction={handlePrimaryTaskAction}
                    />
                  );
                }
                return (
                  <TasksDependencyGraphTabView
                    tasks={tasks}
                    isRealMode={isRealDataMode}
                    onOpenTask={(t) => openTaskTab(t)}
                    onSwitchToFlowView={() => setViewMode('flow')}
                  />
                );
              }}
            />
          )}
        </div>
      </PageShell>

      {/* Full Task Detail Modal */}
      {fullTaskModal && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-6">
          <div className="w-full max-w-[680px] rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-xl">
            <div className="flex items-center justify-between pb-4 border-b border-[var(--color-border)]">
              <div className="flex items-center gap-2.5">
                <h3 className="text-[20px] font-semibold text-[var(--color-text)]">
                  {fullTaskModal.number} {fullTaskModal.title}
                </h3>
                {renderStatusBadge(fullTaskModal.status)}
              </div>
              <button
                onClick={() => setFullTaskModal(null)}
                className="text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="py-5 space-y-4 text-[14px]">
              <div>
                <div className="font-semibold text-[13px] text-[var(--color-text-secondary)] mb-1.5">
                  任务详细规格说明书 (Markdown)
                </div>
                <MarkdownView
                  content={fullTaskModal.description}
                  maxHeight="220px"
                  showToggle={true}
                />
              </div>

              <div className="grid grid-cols-2 gap-3 p-4 rounded-[10px] bg-[var(--color-bg)] border border-[var(--color-border)] text-[13px]">
                <div>执行者: <span className="font-medium text-[var(--color-text)]">{fullTaskModal.ownerName}</span></div>
                <div>开发分支: <code className="font-mono text-xs">{fullTaskModal.branch}</code></div>
                <div>最新Commit: <code className="font-mono text-xs">{fullTaskModal.latestCommitHash}</code></div>
                <div>
                  进度:{' '}
                  <span className="font-mono font-medium">
                    {goalsApiBacked ? '进度未接入' : `${fullTaskModal.progress}%`}
                  </span>
                </div>
              </div>

              <div>
                <div className="font-semibold mb-1">下一步流转目标与产出要求:</div>
                <p className="text-[13px] text-[var(--color-text-secondary)]">
                  {fullTaskModal.nextStep}
                </p>
              </div>
            </div>

            <div className="pt-4 border-t border-[var(--color-border)] flex items-center justify-end gap-2.5">
              <button
                onClick={() => {
                  const id = fullTaskModal.id;
                  setFullTaskModal(null);
                  navigateToEntity(
                    'runs',
                    goalsApiBacked && runsApiBacked
                      ? undefined
                      : id === 'task-3b'
                      ? 'run-2'
                      : 'run-1'
                  );
                }}
                className="px-4 py-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[13px] font-medium cursor-pointer"
              >
                查看运行中心
              </button>
              <button
                onClick={() => {
                  setFullTaskModal(null);
                  navigateToEntity('files', goalsApiBacked ? undefined : 'ev-2');
                }}
                className="px-4 py-2 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium hover:opacity-90 cursor-pointer"
              >
                前往证据中心
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
