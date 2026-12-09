import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Search,
  Clock,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Copy,
  FileText,
  ChevronRight,
  ChevronDown,
  Paperclip,
  AtSign,
  Send,
  Pause,
  Play,
  Terminal,
  X,
  Activity,
  PanelRight,
} from 'lucide-react';
import { useBudgetStore, useRunsStore, useSettingsStore, useUiStore } from '../../stores';
import { PageShell } from '../layout/PageShell';
import { EmptyState } from '../common/StateViews';
import { CustomSelect } from '../common/CustomSelect';
import {
  TabbedRightPanel,
  TabbedRightPanelTabItem,
  useRightPanelSplitLayout,
} from '../common/TabbedRightPanel';
import { AgentRun } from '../../types/platform';
import { safeCopyText } from '../../utils/clipboard';
import {
  RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH,
  RightPanelPrefs,
  clampRightPanelWidth,
  readRightPanelPrefs,
  writeRightPanelPrefs,
} from '../../utils/sidebarHelpers';
import {
  RunDetailSegment,
  RunsPanelState,
  RunsPanelTab,
  closeRunsPanelTab,
  getMemoryRunsPanelState,
  openRunsPanelTab,
  setMemoryRunsPanelState,
} from '../../utils/runsPanelHelpers';
import {
  RunDetailTabView,
  RunsFilteredListTabView,
  RunsNewTabView,
  renderRunTabIcon,
} from './RunsPanelViews';

type RunsShellTab = TabbedRightPanelTabItem & {
  raw: RunsPanelTab;
};

export const RunsModule: React.FC = () => {
  const {
    runs,
    activeRunId,
    setActiveRunId,
    togglePauseRun,
    sendRunInstruction,
    saveRunStepAsEvidence,
  } = useRunsStore((s) => ({
    runs: s.runs,
    activeRunId: s.activeRunId,
    setActiveRunId: s.setActiveRunId,
    togglePauseRun: s.togglePauseRun,
    sendRunInstruction: s.sendRunInstruction,
    saveRunStepAsEvidence: s.saveRunStepAsEvidence,
  }));
  const isBudgetPaused = useBudgetStore((s) => s.isBudgetPaused);
  const { devSpecsVisible, isRealDataMode, executors } = useSettingsStore((s) => ({
    devSpecsVisible: s.devSpecsVisible,
    isRealDataMode: s.isRealDataMode,
    executors: s.executors,
  }));
  const {
    navigateToEntity,
    navigationFocus,
    clearNavigationFocus,
    setConfirmDialog,
    addToast,
  } = useUiStore((s) => ({
    navigateToEntity: s.navigateToEntity,
    navigationFocus: s.navigationFocus,
    clearNavigationFocus: s.clearNavigationFocus,
    setConfirmDialog: s.setConfirmDialog,
    addToast: s.addToast,
  }));

  const [highlightedRunId, setHighlightedRunId] = useState<string | null>(null);

  const [sidebarView, setSidebarView] = useState<string>('all');
  const [modeToggle, setModeToggle] = useState<'realtime' | 'history'>('realtime');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [executorFilter, setExecutorFilter] = useState<string>('all');
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({ 'rs-5': true, 'rs-b2': true });
  const [steerInput, setSteerInput] = useState<string>('');
  const [terminalRun, setTerminalRun] = useState<AgentRun | null>(null);
  const [panelMoreMenuOpen, setPanelMoreMenuOpen] = useState<boolean>(false);
  const [isSimulating, setIsSimulating] = useState<boolean>(false);
  const [simSeconds, setSimSeconds] = useState<number>(14);
  const [simCpu, setSimCpu] = useState<number>(24);
  const [simMem, setSimMem] = useState<number>(218);

  // 与对话页、存证页、任务页共用同一套右侧面板偏好（宽度 & 开关状态）
  const [rightPanelPrefs, setRightPanelPrefs] = useState<RightPanelPrefs>(() =>
    readRightPanelPrefs()
  );
  const [rightPanelFullWidth, setRightPanelFullWidth] = useState<boolean>(false);

  // 运行页已打开标签保存在进程内存：模块切换保留，刷新后重置
  const [panelState, setPanelState] = useState<RunsPanelState>(() =>
    getMemoryRunsPanelState()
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

  useEffect(() => {
    writeRightPanelPrefs(rightPanelPrefs);
  }, [rightPanelPrefs]);

  useEffect(() => {
    setMemoryRunsPanelState(panelState);
  }, [panelState]);

  useEffect(() => {
    if (isRightPanelDrawer) {
      setRightPanelFullWidth(false);
    }
  }, [isRightPanelDrawer]);

  const runById = useMemo(() => {
    const map = new Map<string, AgentRun>();
    for (const r of runs) map.set(r.id, r);
    return map;
  }, [runs]);

  const dynamicRunExecutors = Array.from(
    new Set([
      ...executors.map((e) => e.name),
      ...runs.map((r) => r.agentName).filter(Boolean),
    ])
  );
  const visibleRuns =
    executorFilter === 'all' ? runs : runs.filter((r) => r.agentName === executorFilter);
  const selectedRun = visibleRuns.find((r) => r.id === activeRunId) || visibleRuns[0] || runs[0];

  const openRunTab = useCallback(
    (
      run: AgentRun,
      options?: {
        replaceTabId?: string;
        initialSegment?: RunDetailSegment;
        preserveHighlight?: boolean;
      }
    ) => {
      if (!options?.preserveHighlight) {
        setHighlightedRunId(null);
      }
      setActiveRunId(run.id);
      setPanelState((prev) =>
        openRunsPanelTab(
          prev,
          {
            id: `run:${run.id}`,
            kind: 'run',
            title: run.title,
            runId: run.id,
            initialSegment: options?.initialSegment,
          },
          options?.replaceTabId ? { replaceTabId: options.replaceTabId } : undefined
        )
      );
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    },
    [setActiveRunId]
  );

  const openQuickViewTab = useCallback(
    (
      kind: 'filter_running' | 'filter_action_needed' | 'filter_completed' | 'filter_history',
      replaceTabId?: string
    ) => {
      const titleMap: Record<typeof kind, string> = {
        filter_running: '运行中',
        filter_action_needed: '待人工干预',
        filter_completed: '已完成',
        filter_history: '历史日志',
      };
      setPanelState((prev) =>
        openRunsPanelTab(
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
    const tabId = `runs-newtab-${seq}`;
    setPanelState((prev) =>
      openRunsPanelTab(prev, {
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
            : openRunsPanelTab(ps, {
                id: `runs-newtab-${seq}`,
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
      if (target?.kind === 'run' && target.runId) {
        setActiveRunId(target.runId);
      }
    },
    [panelState.tabs, setActiveRunId]
  );

  const handleClosePanelTab = useCallback((tabId: string) => {
    setPanelState((prev) => {
      const next = closeRunsPanelTab(prev, tabId);
      if (next.tabs.length === 0) {
        setRightPanelFullWidth(false);
        setRightPanelPrefs((p) => (p.open ? { ...p, open: false } : p));
      }
      return next;
    });
  }, []);

  const handleWidthChange = useCallback(
    (nextWidth: number) => {
      const clamped = Math.min(maxSplitWidth, clampRightPanelWidth(nextWidth));
      setRightPanelPrefs((prev) => ({ ...prev, width: clamped }));
    },
    [maxSplitWidth]
  );

  const shellTabs = useMemo<RunsShellTab[]>(
    () =>
      panelState.tabs.map((tab) => {
        const run = tab.runId ? runById.get(tab.runId) : undefined;
        return {
          id: tab.id,
          kind: tab.kind,
          title: run ? run.title : tab.title,
          testId:
            tab.kind === 'run' && tab.runId
              ? `runs-panel-tab-${tab.runId}`
              : `runs-panel-tab-${tab.kind}`,
          icon: renderRunTabIcon(tab.kind, run?.status),
          raw: tab,
        };
      }),
    [panelState.tabs, runById]
  );

  useEffect(() => {
    if (navigationFocus?.type !== 'run' || !navigationFocus.id) return;
    const targetId = navigationFocus.id;
    setExecutorFilter('all');
    setActiveRunId(targetId);
    const targetRun = runs.find((r) => r.id === targetId);
    if (targetRun) {
      openRunTab(targetRun, {
        initialSegment: navigationFocus.subTab === 'usage' ? 'resources' : undefined,
        preserveHighlight: true,
      });
    }
    setHighlightedRunId(targetId);
    clearNavigationFocus();

    const scrollTimer = window.setTimeout(() => {
      const row = document.querySelector(`[data-run-id="${targetId}"]`);
      if (row && typeof (row as HTMLElement).scrollIntoView === 'function') {
        (row as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 80);
    const clearTimer = window.setTimeout(() => {
      setHighlightedRunId((curr) => (curr === targetId ? null : curr));
    }, 2400);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [navigationFocus, runs, openRunTab, setActiveRunId, clearNavigationFocus]);

  useEffect(() => {
    if (!isSimulating) return;
    const interval = setInterval(() => {
      setSimSeconds((s) => s + 1);
      // Realistic oscillations
      setSimCpu(Math.floor(18 + Math.random() * 20));
      setSimMem(Math.floor(215 + Math.random() * 30));
    }, 1000);
    return () => clearInterval(interval);
  }, [isSimulating]);

  const toggleSimulation = () => {
    if (!isSimulating) {
      setIsSimulating(true);
      addToast('沙箱实时仿真已启动', '监控指标与日志流正以真实频度更新');
    } else {
      setIsSimulating(false);
      addToast('沙箱仿真已暂停');
    }
  };

  const filteredSteps = selectedRun
    ? selectedRun.steps.filter(
        (s) =>
          !searchQuery.trim() ||
          s.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
          s.category.toLowerCase().includes(searchQuery.toLowerCase())
      )
    : [];

  const leftSidebarNode = (
    <div className="flex flex-col h-full select-none">
      <div className="p-3 border-b border-[var(--color-border)] shrink-0">
        <button
          type="button"
          disabled={isBudgetPaused || !selectedRun}
          onClick={() => {
            if (isBudgetPaused) {
              addToast('今日预算已达上限', '请调整每日预算后重试', 'warning');
              return;
            }
            if (selectedRun) sendRunInstruction(selectedRun.id, '自动执行代码全量构建');
          }}
          className="w-full h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-text)] text-[12.5px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
        >
          <Plus className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
          <span>发起新运行</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-3 space-y-5">
        <div>
          <div className="px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-text-secondary)]">
            运行状态
          </div>
          <div className="space-y-0.5 mt-0.5">
            {[
              { id: 'all', label: '全部运行', count: runs.length, icon: Activity, targetRun: runs[0]?.id },
              {
                id: 'running',
                label: '运行中',
                count: runs.filter((r) => r.status === '运行中').length,
                icon: Clock,
                targetRun: runs.find((r) => r.status === '运行中')?.id,
              },
              {
                id: 'action_needed',
                label: '待人工干预',
                count: runs.filter((r) => r.status === '待人工干预').length,
                icon: AlertCircle,
                targetRun: runs.find((r) => r.status === '待人工干预')?.id,
              },
              {
                id: 'completed',
                label: '已完成',
                count: runs.filter((r) => r.status === '已完成').length,
                icon: CheckCircle2,
                targetRun: runs.find((r) => r.status === '已完成')?.id,
              },
              {
                id: 'cancelled',
                label: '已终止',
                count: runs.filter((r) => r.status === '已终止').length,
                icon: XCircle,
                targetRun: runs.find((r) => r.status === '已终止')?.id,
              },
            ].map((item) => {
              const Icon = item.icon;
              const active = sidebarView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSidebarView(item.id);
                    if (item.targetRun) setActiveRunId(item.targetRun);
                  }}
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

        <div>
          <div className="px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-text-secondary)]">
            运行列表
          </div>
          <div className="space-y-0.5 mt-0.5">
            {runs.map((r) => {
              const active = r.id === selectedRun?.id;
              const isFocused = r.id === highlightedRunId;
              return (
                <button
                  key={r.id}
                  type="button"
                  data-run-id={r.id}
                  data-focus-highlighted={isFocused ? 'true' : undefined}
                  onClick={() => openRunTab(r)}
                  className={`w-full px-2.5 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left text-[12.5px] transition-colors cursor-pointer ${
                    isFocused
                      ? 'focus-target-highlight bg-[var(--color-surface-muted)] font-medium text-[var(--color-text)]'
                      : active
                      ? 'bg-[var(--color-surface-muted)] font-medium text-[var(--color-text)]'
                      : 'text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                  }`}
                >
                  <span className="truncate">{r.title}</span>
                  <span className="text-[11px] text-[var(--color-text-secondary)] shrink-0">
                    {r.status}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );

  const showRightPanel = rightPanelPrefs.open;

  return (
    <>
      <PageShell
        title="运行"
        leftWidthClass="w-[248px]"
        leftSidebar={leftSidebarNode}
        leftSidebarOpen={leftSidebarOpen}
        onLeftSidebarOpenChange={onLeftSidebarOpenChange}
        topBarLeft={
          <div className="flex items-center gap-3">
            <h1 className="text-[14px] font-semibold text-[var(--color-text)] whitespace-nowrap">
              运行
            </h1>
            <div className="flex items-center p-0.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-bg)]">
              <button
                type="button"
                onClick={() => setModeToggle('realtime')}
                className={`px-2.5 py-0.5 rounded-[5px] text-[12px] font-medium cursor-pointer whitespace-nowrap ${
                  modeToggle === 'realtime'
                    ? 'bg-[var(--color-surface)] text-[var(--color-text)]'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                }`}
              >
                实时流
              </button>
              <button
                type="button"
                onClick={() => setModeToggle('history')}
                className={`px-2.5 py-0.5 rounded-[5px] text-[12px] font-medium cursor-pointer whitespace-nowrap ${
                  modeToggle === 'history'
                    ? 'bg-[var(--color-surface)] text-[var(--color-text)]'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                }`}
              >
                历史日志
              </button>
            </div>
          </div>
        }
        topBarRight={
          <div className="flex items-center gap-1.5">
            {selectedRun && (
              <button
                type="button"
                onClick={() =>
                  setConfirmDialog({
                    type: 'terminate_run',
                    targetId: selectedRun.id,
                    title: selectedRun.title,
                  })
                }
                className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-danger)] cursor-pointer whitespace-nowrap"
              >
                终止运行
              </button>
            )}
            <button
              type="button"
              onClick={handleToggleRightPanel}
              aria-label={showRightPanel ? '收起运行详情面板' : '展开运行详情面板'}
              title={showRightPanel ? '收起运行详情面板' : '展开运行详情面板'}
              data-testid="right-panel-toggle-btn"
              className={`w-8 h-8 rounded-[8px] flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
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
                {!selectedRun ? (
                  <EmptyState title="暂无运行实例" description="在起始页下达任务后，沙箱执行轨迹将显示于此。" />
                ) : (
                  <div className="max-w-[840px] w-full mx-auto space-y-4">
                {/* Filter Bar */}
                <div className="flex items-center justify-between gap-2.5 flex-wrap">
                  <div className="relative flex-1 min-w-[200px] max-w-[340px]">
                    <Search className="w-4 h-4 text-[var(--color-text-secondary)] absolute left-3 top-2.5 pointer-events-none" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="搜索运行步骤或命令..."
                      className="w-full h-9 pl-9 pr-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-secondary)] focus:outline-none focus:border-[var(--color-text)]"
                    />
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <CustomSelect
                      ariaLabel="按执行者筛选"
                      size="md"
                      value={executorFilter}
                      options={[
                        { value: 'all', label: '所有执行者' },
                        ...dynamicRunExecutors.map((name) => ({ value: name, label: name })),
                      ]}
                      onChange={(val) => setExecutorFilter(val)}
                    />
                    <CustomSelect
                      ariaLabel="选择运行会话"
                      size="md"
                      value={selectedRun.id}
                      options={visibleRuns.map((r) => ({
                        value: r.id,
                        label: `${r.agentName}: ${r.title}`,
                      }))}
                      onChange={(val) => setActiveRunId(val)}
                    />
                  </div>
                </div>

                {/* Active Run Summary Card */}
                <div className="p-4 rounded-[12px] bg-[var(--color-bg)] border border-[var(--color-border)] flex items-center justify-between flex-wrap gap-4">
                  <div className="flex items-center gap-3 flex-wrap">
                    <h2 className="text-[15px] font-semibold text-[var(--color-text)]">
                      {selectedRun.title}
                    </h2>
                    <span
                      className={`inline-flex items-center gap-1 text-[12px] font-medium ${
                        selectedRun.status === '运行中'
                          ? 'text-[var(--color-success)]'
                          : selectedRun.status === '待人工干预'
                          ? 'text-[var(--color-danger)]'
                          : 'text-[var(--color-warning)]'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{selectedRun.status}</span>
                    </span>

                    {devSpecsVisible && (
                      <button
                        type="button"
                        onClick={toggleSimulation}
                        className={`px-2.5 py-1 rounded-[7px] text-[12px] font-medium flex items-center gap-1.5 transition-all cursor-pointer ${
                          isSimulating
                            ? 'bg-emerald-600 text-white'
                            : 'bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                        }`}
                      >
                        {isSimulating ? (
                          <>
                            <Pause className="w-3 h-3" />
                            <span>仿真中 (00:{simSeconds.toString().padStart(2, '0')})</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-3 h-3" />
                            <span>实时沙箱仿真</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-4 text-[12px] font-mono tabular-nums flex-wrap">
                    {isSimulating && (
                      <div className="flex items-center gap-2.5 px-2.5 py-1 rounded-[6px] bg-[var(--color-surface)] border border-[var(--color-border)] text-[11.5px]">
                        <span>CPU {simCpu}%</span>
                        <span>MEM {simMem}MB</span>
                      </div>
                    )}
                    <div>
                      <span className="text-[var(--color-text-secondary)] font-sans mr-1">耗时</span>
                      <span className="text-[var(--color-text)] font-medium">
                        {isSimulating ? `00:${simSeconds}s` : selectedRun.duration}
                      </span>
                    </div>
                    <div>
                      <span className="text-[var(--color-text-secondary)] font-sans mr-1">消耗</span>
                      <span className="text-[var(--color-text)] font-medium">{selectedRun.cost}</span>
                    </div>
                  </div>
                </div>

                {/* Execution Steps Timeline or EmptyState */}
                {filteredSteps.length === 0 ? (
                  <EmptyState
                    title="未找到匹配的运行步骤"
                    description="请尝试调整搜索词或切换其他运行实例。"
                    actionLabel="清除搜索"
                    onAction={() => setSearchQuery('')}
                  />
                ) : (
                  <div className="space-y-3">
                    {filteredSteps.map((step, idx, arr) => {
                      const isExpanded = expandedSteps[step.id] ?? step.expanded ?? false;
                      const hasCommand = Boolean(step.command);

                        return (
                          <div key={step.id} className="flex items-start gap-3">
                            {/* Timestamp */}
                            <div className="w-16 pt-3 text-[12px] font-mono text-[var(--color-text-secondary)] tabular-nums shrink-0">
                              {step.timestamp}
                            </div>

                            {/* Status Icon + Vertical Connector */}
                            <div className="flex flex-col items-center pt-3">
                              {step.status === 'completed' ? (
                                <CheckCircle2 className="w-4 h-4 text-[var(--color-success)] shrink-0" />
                              ) : step.status === 'failed' ? (
                                <XCircle className="w-4 h-4 text-[var(--color-danger)] shrink-0" />
                              ) : (
                                <span className="w-4 h-4 rounded-full border-2 border-[var(--color-text-secondary)] inline-block shrink-0" />
                              )}
                              {idx < arr.length - 1 && (
                                <div className="w-[1.5px] min-h-[28px] flex-1 bg-[var(--color-border)] my-1" />
                              )}
                            </div>

                            {/* Step Card */}
                            <div
                              data-testid={`run-step-card-${step.id}`}
                              className={`flex-1 min-w-0 rounded-[12px] border transition-colors ${
                                isExpanded && hasCommand
                                  ? 'border-[var(--color-border)] bg-[var(--color-surface)] p-4'
                                  : 'border-transparent hover:border-[var(--color-border)] hover:bg-[var(--color-bg)] px-3 py-2.5'
                              }`}
                            >
                              <div
                                onClick={() => {
                                  if (hasCommand) {
                                    setExpandedSteps((prev) => ({
                                      ...prev,
                                      [step.id]: !(prev[step.id] ?? step.expanded ?? false),
                                    }));
                                  }
                                  openRunTab(selectedRun);
                                }}
                                className="flex items-start justify-between gap-2.5 flex-wrap cursor-pointer"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="font-semibold text-[14px] text-[var(--color-text)] break-words">
                                    {step.title}
                                  </div>
                                  <div className="text-[12.5px] text-[var(--color-text-secondary)] mt-0.5 break-words">
                                    {step.description}
                                  </div>
                                </div>
                                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                                  <span className="px-2 py-0.5 rounded bg-[var(--color-surface-muted)] text-[11.5px] text-[var(--color-text-secondary)] whitespace-nowrap">
                                    {step.category}
                                  </span>
                                  {step.badge && (
                                    <span className="px-2 py-0.5 rounded bg-[var(--color-success-bg)] text-[11.5px] font-medium text-[var(--color-success)] font-mono whitespace-nowrap">
                                      {step.badge}
                                    </span>
                                  )}
                                  {step.additions !== undefined && (
                                    <span className="text-[12px] font-mono tabular-nums whitespace-nowrap">
                                      <span className="text-[var(--color-success)]">
                                        +{step.additions}
                                      </span>{' '}
                                      <span className="text-[var(--color-danger)]">
                                        -{step.deletions}
                                      </span>
                                    </span>
                                  )}
                                  <span className="text-[12px] font-mono text-[var(--color-text-secondary)] tabular-nums whitespace-nowrap">
                                    {step.duration}
                                  </span>
                                  {hasCommand && (
                                    <ChevronDown
                                      className={`w-4 h-4 text-[var(--color-text-secondary)] transition-transform shrink-0 ${
                                        isExpanded ? 'rotate-180' : ''
                                      }`}
                                    />
                                  )}
                                </div>
                              </div>

                                    {isExpanded && hasCommand && (
                                      <div className="mt-4 pt-3 border-t border-[var(--color-border)] space-y-3">
                                        <div className="flex items-center justify-between">
                                          <span className="text-[12px] font-medium text-[var(--color-text-secondary)]">
                                            沙箱执行命令与捕获日志
                                          </span>
                                          <div className="flex items-center gap-2">
                                            <button
                                              type="button"
                                              onClick={async () => {
                                                await safeCopyText(step.command || '');
                                                addToast('已复制命令', step.command);
                                              }}
                                              className="px-2.5 py-1 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-text)] flex items-center gap-1 cursor-pointer"
                                            >
                                              <Copy className="w-3 h-3" />
                                              <span>复制</span>
                                            </button>
                                      <button
                                        onClick={() =>
                                          saveRunStepAsEvidence(selectedRun.id, step.id)
                                        }
                                        className="px-2.5 py-1 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-text)] flex items-center gap-1 cursor-pointer"
                                      >
                                        <FileText className="w-3 h-3" />
                                        <span>保存为存证</span>
                                      </button>
                                    </div>
                                  </div>

                                  <div className="p-3.5 rounded-[10px] bg-[var(--color-bg)] border border-[var(--color-border)] font-mono text-[12.5px] leading-[20px]">
                                    <div className="flex items-center gap-3">
                                      <span className="text-[var(--color-text-secondary)] select-none">
                                        1
                                      </span>
                                      <span className="font-semibold text-[var(--color-text)]">
                                        {step.command}
                                      </span>
                                    </div>
                                    {step.commandOutput?.map((line, lIdx) => (
                                      <div key={lIdx} className="flex items-center gap-3">
                                        <span className="text-[var(--color-text-secondary)] select-none">
                                          {lIdx + 2}
                                        </span>
                                        <span
                                          className={
                                            line.includes('passed') || line.startsWith('✓')
                                              ? 'text-[var(--color-success)] font-medium'
                                              : line.includes('Error')
                                              ? 'text-[var(--color-danger)] font-medium'
                                              : 'text-[var(--color-text-secondary)]'
                                          }
                                        >
                                          {line}
                                        </span>
                                      </div>
                                    ))}
                                  </div>

                                  {step.outputSummary && (
                                    <div>
                                      <div className="text-[12px] font-medium text-[var(--color-text-secondary)] mb-1.5">
                                        执行结论摘要
                                      </div>
                                      <div className="px-3.5 py-2.5 rounded-[8px] border border-[#CBE8D6] dark:border-[#244B34] bg-[var(--color-success-bg)] flex items-center justify-between text-[13px]">
                                        <div className="flex items-center gap-2 text-[var(--color-text)]">
                                          <CheckCircle2 className="w-4 h-4 text-[var(--color-success)]" />
                                          <span>{step.outputSummary}</span>
                                        </div>
                                        <button
                                          type="button"
                                          onClick={() => setTerminalRun(selectedRun)}
                                          className="text-[12px] font-medium text-[var(--color-success)] hover:underline flex items-center gap-0.5 cursor-pointer shrink-0"
                                        >
                                          <span>
                                            {isRealDataMode ? '查看运行日志（只读）' : '查看沙箱终端（演示/只读）'}
                                          </span>
                                          <ChevronRight className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Flex Bottom Steer Bar */}
          {selectedRun && (
            <div className="shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-4 md:px-7 py-3">
              <div className="max-w-[720px] mx-auto space-y-2">
                {isBudgetPaused && (
                  <div className="px-3 py-1.5 rounded-[8px] border border-[var(--color-danger)]/25 bg-[var(--color-danger-bg)] text-[12px] text-[var(--color-danger)]">
                    今日预算已达上限，已暂停下发运行时干预指令。
                  </div>
                )}
                <div className="h-11 px-3 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-bg)] flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => addToast('附加上下文', '可输入运行时动态变量并推送给当前容器')}
                    title="附加参数"
                    aria-label="附加参数"
                    className="w-7 h-7 rounded-[6px] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer shrink-0"
                  >
                    <Paperclip className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setSteerInput((prev) => `${prev}@Codex `)}
                    title="指定执行者"
                    aria-label="指定执行者"
                    className="w-7 h-7 rounded-[6px] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer shrink-0"
                  >
                    <AtSign className="w-4 h-4" />
                  </button>
                  <input
                    type="text"
                    value={steerInput}
                    disabled={isBudgetPaused}
                    onChange={(e) => setSteerInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && steerInput.trim() && !isBudgetPaused) {
                        sendRunInstruction(selectedRun.id, steerInput);
                        setSteerInput('');
                      }
                    }}
                    placeholder="下发运行时干预指令 (steer)，调整执行路径..."
                    className="flex-1 min-w-0 bg-transparent text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-secondary)] focus:outline-none disabled:opacity-50"
                  />
                  <button
                    type="button"
                    disabled={isBudgetPaused || !steerInput.trim()}
                    onClick={() => {
                      if (steerInput.trim() && !isBudgetPaused) {
                        sendRunInstruction(selectedRun.id, steerInput);
                        setSteerInput('');
                      }
                    }}
                    title="下发干预指令"
                    aria-label="下发干预指令"
                    className="w-7 h-7 rounded-full bg-[var(--color-text)] text-[var(--color-surface)] flex items-center justify-center hover:opacity-90 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}
            </div>
          )}

          {/* Shared Tabbed Right Panel (Runs Context) */}
          {showRightPanel && (
            <TabbedRightPanel
              contextKey="runs"
              ariaLabel="运行详情面板"
              panelTestId="runs-panel"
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
              onToggleFullWidth={() => setRightPanelFullWidth((prev) => !prev)}
              onClosePanel={handleClosePanel}
              onEscape={() => {
                if (panelMoreMenuOpen) {
                  setPanelMoreMenuOpen(false);
                  return true;
                }
                return false;
              }}
              renderContent={(activeShellTab) => {
                if (!activeShellTab || activeShellTab.raw.kind === 'newtab') {
                  return (
                    <RunsNewTabView
                      runs={runs}
                      onOpenRun={(run) =>
                        openRunTab(run, { replaceTabId: activeShellTab?.id })
                      }
                      onOpenQuickKind={(kind) =>
                        openQuickViewTab(kind, activeShellTab?.id)
                      }
                    />
                  );
                }

                if (
                  activeShellTab.raw.kind === 'filter_running' ||
                  activeShellTab.raw.kind === 'filter_action_needed' ||
                  activeShellTab.raw.kind === 'filter_completed' ||
                  activeShellTab.raw.kind === 'filter_history'
                ) {
                  return (
                    <RunsFilteredListTabView
                      kind={activeShellTab.raw.kind}
                      runs={runs}
                      onOpenRun={(run) => openRunTab(run)}
                      onTogglePause={togglePauseRun}
                    />
                  );
                }

                const run = activeShellTab.raw.runId
                  ? runById.get(activeShellTab.raw.runId)
                  : undefined;

                if (!run) {
                  return (
                    <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-[12.5px] text-[var(--color-text-muted)]">
                      <div>该运行记录已不存在或已被移除</div>
                      <button
                        type="button"
                        onClick={() => handleClosePanelTab(activeShellTab.id)}
                        className="mt-3 h-7 px-3 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-text)] cursor-pointer"
                      >
                        关闭标签
                      </button>
                    </div>
                  );
                }

                return (
                  <RunDetailTabView
                    run={run}
                    initialSegment={activeShellTab.raw.initialSegment}
                    onTogglePause={togglePauseRun}
                    onOpenTerminal={(r) => setTerminalRun(r)}
                    onSaveAsEvidence={saveRunStepAsEvidence}
                    onRequestTerminate={(r) =>
                      setConfirmDialog({
                        type: 'terminate_run',
                        targetId: r.id,
                        title: r.title,
                      })
                    }
                    onNavigateToEntity={navigateToEntity}
                    onNotify={addToast}
                    moreMenuOpen={panelMoreMenuOpen}
                    setMoreMenuOpen={setPanelMoreMenuOpen}
                  />
                );
              }}
            />
          )}
        </div>
      </PageShell>

      {/* Sandbox Terminal Modal (演示 / 只读) */}
      {terminalRun && (
        <div
          className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-6"
          onClick={() => setTerminalRun(null)}
        >
          <div
            data-testid="runs-sandbox-terminal-modal"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[680px] rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--color-border)]">
              <div className="flex items-center gap-2 min-w-0">
                <Terminal className="w-4 h-4 text-[var(--color-text)] shrink-0" />
                <span className="font-semibold text-[14.5px] text-[var(--color-text)] truncate">
                  {isRealDataMode ? '运行日志' : '沙箱终端'}: {terminalRun.workdir} ({terminalRun.branch})
                </span>
                <span className="px-1.5 py-0.5 rounded bg-[var(--color-warning-bg)] text-[var(--color-warning)] text-[11px] font-medium shrink-0">
                  {isRealDataMode ? '只读' : '演示 / 只读'}
                </span>
              </div>
              <button
                type="button"
                aria-label="关闭沙箱终端"
                onClick={() => setTerminalRun(null)}
                className="text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="my-4 p-4 rounded-[10px] bg-[#141514] text-[#E8E9E4] font-mono text-[12px] leading-[20px] h-[260px] overflow-y-auto space-y-2">
              <div className="text-[#9CA3AF]">
                {isRealDataMode ? '# 只读回放（未连接真实 PTY / 容器终端）' : '# 演示环境只读回放（未连接真实 PTY / 容器终端）'}
              </div>
              <div>
                root@sandbox:{terminalRun.workdir}# git branch --show-current
              </div>
              <div className="text-[#38B26B]">{terminalRun.branch}</div>
              {terminalRun.steps.filter((s) => s.command || s.outputSummary).map((step) => (
                <div key={step.id} className="space-y-0.5">
                  <div>
                    root@sandbox:{terminalRun.workdir}# {step.command || step.title}
                  </div>
                  {step.commandOutput && step.commandOutput.length > 0 ? (
                    step.commandOutput.map((line, i) => (
                      <div
                        key={i}
                        className={
                          line.includes('passed') || line.startsWith('✓')
                            ? 'text-[#38B26B]'
                            : line.includes('Error')
                            ? 'text-[#F87171]'
                            : 'text-[#D1D5DB]'
                        }
                      >
                        {line}
                      </div>
                    ))
                  ) : step.outputSummary ? (
                    <div className="text-[#38B26B]">{step.outputSummary}</div>
                  ) : null}
                </div>
              ))}
              <div className="text-[#9CA3AF]">[只读回放结束 — 实时交互终端待后端 PTY 接入]</div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setTerminalRun(null)}
                className="px-4 py-2 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium cursor-pointer"
              >
                关闭终端
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
