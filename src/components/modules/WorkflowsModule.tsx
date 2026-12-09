import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Plus,
  Search,
  GitFork,
  FileText,
  User,
  Users,
  Clock,
  AlertTriangle,
  History,
  Folder,
  ChevronDown,
  Upload,
  Sparkles,
  Play,
  Eye,
  CheckCircle2,
  Terminal,
  Zap,
  Box,
  Maximize2,
  Map,
  X,
  ChevronRight,
  Trash2,
  Save,
  ArrowLeft,
  Loader2,
  Copy,
  PanelRight,
} from 'lucide-react';
import { usePlatformStores, useRunsStore, useSettingsStore, useUiStore } from '../../stores';
import { PageShell } from '../layout/PageShell';
import { EmptyState } from '../common/StateViews';
import { WorkflowItem, WorkflowNode } from '../../types/platform';
import { MarkdownView } from '../common/MarkdownView';
import { CustomSelect } from '../common/CustomSelect';
import {
  TabbedRightPanel,
  TabbedRightPanelTabItem,
  useRightPanelSplitLayout,
} from '../common/TabbedRightPanel';
import { safeCopyText } from '../../utils/clipboard';
import {
  RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH,
  RightPanelPrefs,
  clampRightPanelWidth,
  readRightPanelPrefs,
  writeRightPanelPrefs,
} from '../../utils/sidebarHelpers';
import {
  REAL_MODE_PREVIEW_BANNER_TEXT,
  WorkflowsPanelState,
  WorkflowsPanelTab,
  closeWorkflowsPanelTab,
  filterWorkflowsByKind,
  getMemoryWorkflowsPanelState,
  isWorkflowPreviewOnly,
  openWorkflowsPanelTab,
  setMemoryWorkflowsPanelState,
} from '../../utils/workflowsPanelHelpers';
import {
  WorkflowDetailTabView,
  WorkflowsFilteredListTabView,
  WorkflowsNewTabView,
  renderWorkflowTabIcon,
} from './WorkflowsPanelViews';

type WorkflowsShellTab = TabbedRightPanelTabItem & {
  raw: WorkflowsPanelTab;
};

export const WorkflowsModule: React.FC = () => {
  const {
    workflows,
    activeWorkflowId,
    setActiveWorkflowId,
    workflowSubView,
    setWorkflowSubView,
    createWorkflowDraft,
    updateWorkflowNode,
    deleteWorkflowNode,
    addWorkflowNode,
  } = useRunsStore((s) => ({
    workflows: s.workflows,
    activeWorkflowId: s.activeWorkflowId,
    setActiveWorkflowId: s.setActiveWorkflowId,
    workflowSubView: s.workflowSubView,
    setWorkflowSubView: s.setWorkflowSubView,
    createWorkflowDraft: s.createWorkflowDraft,
    updateWorkflowNode: s.updateWorkflowNode,
    deleteWorkflowNode: s.deleteWorkflowNode,
    addWorkflowNode: s.addWorkflowNode,
  }));
  const devSpecsVisible = useSettingsStore((s) => s.devSpecsVisible);
  const { isRealMode } = usePlatformStores();
  const previewOnly = isWorkflowPreviewOnly(isRealMode, devSpecsVisible);
  const {
    setCreateWorkflowModal,
    setConfirmDialog,
    addToast,
    navigationFocus,
    clearNavigationFocus,
  } = useUiStore((s) => ({
    setCreateWorkflowModal: s.setCreateWorkflowModal,
    setConfirmDialog: s.setConfirmDialog,
    addToast: s.addToast,
    navigationFocus: s.navigationFocus,
    clearNavigationFocus: s.clearNavigationFocus,
  }));

  const [centerTab, setCenterTab] = useState<'preset' | 'mine' | 'shared'>('preset');
  const [sidebarCatalog, setSidebarCatalog] = useState<'all' | 'preset' | 'mine' | 'shared'>('preset');
  const [searchQuery, setSearchQuery] = useState('');
  const [editorSearchQuery, setEditorSearchQuery] = useState('');
  const [editorTab, setEditorTab] = useState<'edit' | 'runs' | 'versions' | 'settings'>('edit');
  const [selectedNodeId, setSelectedNodeId] = useState<string>('wn-3');
  const [canvasBranchMode, setCanvasBranchMode] = useState<'linear' | 'branch'>('linear');
  const [canvasZoom, setCanvasZoom] = useState<number>(100);
  const [consoleTab, setConsoleTab] = useState<'logs' | 'vars' | 'spec'>('logs');
  const [consoleOpen, setConsoleOpen] = useState<boolean>(false);
  const [editorInspectorOpen, setEditorInspectorOpen] = useState<boolean>(false);
  const [panelMoreMenuOpen, setPanelMoreMenuOpen] = useState<boolean>(false);
  const [createMenuOpen, setCreateMenuOpen] = useState<boolean>(false);
  const createMenuRef = useRef<HTMLDivElement>(null);
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(false);
  const [isTestRunning, setIsTestRunning] = useState<boolean>(false);
  const [activeSimNodeId, setActiveSimNodeId] = useState<string | null>(null);
  const [testLogs, setTestLogs] = useState<string[]>([
    '[10:24:01] 准备执行集成测试套件...',
    '[10:24:01] > npm run test:integration',
    '[10:24:09] 自动化回归完成，全量通过 (32/32)',
  ]);

  // 与对话页、存证页、任务页、运行页共用同一套右侧面板偏好（宽度 & 开关状态）
  const [rightPanelPrefs, setRightPanelPrefs] = useState<RightPanelPrefs>(() =>
    readRightPanelPrefs()
  );
  const [rightPanelFullWidth, setRightPanelFullWidth] = useState<boolean>(false);

  // 编排中心已打开标签保存在进程内存：模块切换保留，刷新后重置
  const [panelState, setPanelState] = useState<WorkflowsPanelState>(() =>
    getMemoryWorkflowsPanelState()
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
    isPanelOpen: rightPanelPrefs.open && workflowSubView === 'center',
  });

  // 模板列表容器宽度监测：避免右侧面板分栏开启时卡片被 200px 缩略图挤压
  const listContainerRef = useRef<HTMLDivElement>(null);
  const [listContainerWidth, setListContainerWidth] = useState<number>(820);

  useEffect(() => {
    writeRightPanelPrefs(rightPanelPrefs);
  }, [rightPanelPrefs]);

  useEffect(() => {
    setMemoryWorkflowsPanelState(panelState);
  }, [panelState]);

  useEffect(() => {
    if (isRightPanelDrawer) {
      setRightPanelFullWidth(false);
    }
  }, [isRightPanelDrawer]);

  useEffect(() => {
    if (workflowSubView !== 'center') return;
    const el = listContainerRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setListContainerWidth(w);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setListContainerWidth(entry.contentRect.width);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [workflowSubView, rightPanelPrefs.open, rightPanelFullWidth]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (createMenuRef.current && !createMenuRef.current.contains(e.target as Node)) {
        setCreateMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const workflowById = useMemo(() => {
    const map = new globalThis.Map<string, WorkflowItem>();
    for (const w of workflows) map.set(w.id, w);
    return map;
  }, [workflows]);

  const currentWf = workflows.find((w) => w.id === activeWorkflowId) || workflows[0];

  const openWorkflowTab = useCallback(
    (wf: WorkflowItem, replaceTabId?: string) => {
      setActiveWorkflowId(wf.id);
      setPanelState((prev) =>
        openWorkflowsPanelTab(
          prev,
          {
            id: `workflow:${wf.id}`,
            kind: 'workflow',
            title: wf.name,
            workflowId: wf.id,
          },
          replaceTabId ? { replaceTabId } : undefined
        )
      );
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    },
    [setActiveWorkflowId]
  );

  const openQuickViewTab = useCallback(
    (
      kind: 'filter_preset' | 'filter_mine' | 'filter_running' | 'filter_alert',
      replaceTabId?: string
    ) => {
      const titleMap: Record<typeof kind, string> = {
        filter_preset: '预置流水线',
        filter_mine: '我创建的',
        filter_running: '运行中',
        filter_alert: '异常告警',
      };
      setPanelState((prev) =>
        openWorkflowsPanelTab(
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
    const tabId = `workflows-newtab-${seq}`;
    setPanelState((prev) =>
      openWorkflowsPanelTab(prev, {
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
            : openWorkflowsPanelTab(ps, {
                id: `workflows-newtab-${seq}`,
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
      if (target?.kind === 'workflow' && target.workflowId) {
        setActiveWorkflowId(target.workflowId);
      }
    },
    [panelState.tabs, setActiveWorkflowId]
  );

  const handleClosePanelTab = useCallback((tabId: string) => {
    setPanelState((prev) => {
      const next = closeWorkflowsPanelTab(prev, tabId);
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

  const shellTabs = useMemo<WorkflowsShellTab[]>(
    () =>
      panelState.tabs.map((tab) => {
        const wf = tab.workflowId ? workflowById.get(tab.workflowId) : undefined;
        return {
          id: tab.id,
          kind: tab.kind,
          title: wf ? wf.name : tab.title,
          testId:
            tab.kind === 'workflow' && tab.workflowId
              ? `workflows-panel-tab-${tab.workflowId}`
              : `workflows-panel-tab-${tab.kind}`,
          icon: renderWorkflowTabIcon(tab.kind),
          raw: tab,
        };
      }),
    [panelState.tabs, workflowById]
  );

  useEffect(() => {
    if (navigationFocus?.type !== 'workflow' || !navigationFocus.id) return;
    const targetWf = workflows.find((w) => w.id === navigationFocus.id);
    setActiveWorkflowId(navigationFocus.id);
    if (targetWf) {
      openWorkflowTab(targetWf);
    }
    clearNavigationFocus();
  }, [navigationFocus, workflows, openWorkflowTab, setActiveWorkflowId, clearNavigationFocus]);

  const selectedNode =
    currentWf.nodes.find((n) => n.id === selectedNodeId) || currentWf.nodes[2] || currentWf.nodes[0];

  const filteredWorkflows = workflows.filter((wf) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      wf.name.toLowerCase().includes(q) ||
      wf.description.toLowerCase().includes(q) ||
      wf.category.toLowerCase().includes(q)
    );
  });

  const filteredEditorWorkflows = workflows.filter((wf) => {
    const q = editorSearchQuery.trim().toLowerCase();
    if (!q) return true;
    return wf.name.toLowerCase().includes(q);
  });

  const previewOnlyBanner = previewOnly ? (
    <div
      data-testid="workflows-preview-banner"
      className="px-4 md:px-6 py-2 border-b border-[var(--color-border)] bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] text-[12.5px] flex items-center gap-2 shrink-0"
    >
      <Eye className="w-3.5 h-3.5 shrink-0" />
      <span>{REAL_MODE_PREVIEW_BANNER_TEXT}</span>
    </div>
  ) : null;

  const handleRunTest = (singleStepTitle?: string) => {
    setConsoleOpen(true);
    setConsoleTab('logs');
    setIsTestRunning(true);
    const targetLabel = singleStepTitle || '全流程端到端试运行';
    
    // Sequential stepping through nodes
    const nowStr = new Date().toTimeString().split(' ')[0];
    setTestLogs([
      `[${nowStr}] ${previewOnly ? '启动流水线试运行' : '启动流水线仿真'}: ${currentWf.name}`,
      `[${nowStr}] 目标: ${targetLabel}`,
    ]);

    if (currentWf.nodes.length > 0) {
      setActiveSimNodeId(currentWf.nodes[0].id);
      setSelectedNodeId(currentWf.nodes[0].id);
      
      currentWf.nodes.forEach((node, idx) => {
        setTimeout(() => {
          setActiveSimNodeId(node.id);
          setSelectedNodeId(node.id);
          setTestLogs((prev) => [
            ...prev,
            `[${new Date().toTimeString().split(' ')[0]}] 执行节点 [${idx + 1}/${currentWf.nodes.length}] ${node.title} (${node.type})...`,
            node.command ? `> ${node.command}` : `✓ 规则断言条件成立`,
          ]);

          if (idx === currentWf.nodes.length - 1) {
            setTimeout(() => {
              setActiveSimNodeId(null);
              setIsTestRunning(false);
              setTestLogs((prev) => [
                ...prev,
                `[${new Date().toTimeString().split(' ')[0]}] ✓ 全流程端到端流水线试运行成功，所有节点退出码为 0`,
              ]);
              addToast('工作流试运行成功', `${currentWf.name} 全部节点执行完毕并写入存证`);
            }, 600);
          }
        }, idx * 700);
      });
    } else {
      setIsTestRunning(false);
    }
  };

  const renderNodeIcon = (type: WorkflowNode['type']) => {
    switch (type) {
      case '触发器':
        return <Zap className="w-4 h-4 text-[var(--color-text)]" />;
      case '分支判断':
        return <GitFork className="w-4 h-4 text-[var(--color-text)]" />;
      case '脚本执行':
        return <Terminal className="w-4 h-4 text-[var(--color-text)]" />;
      case '人工审批':
        return <User className="w-4 h-4 text-[var(--color-text)]" />;
      default:
        return <Box className="w-4 h-4 text-[var(--color-text)]" />;
    }
  };

  // ============================================================================
  // VIEW 1: WORKFLOW EDITOR
  // ============================================================================
  if (workflowSubView === 'editor') {
    const editorSidebar = (
      <div className="h-full flex flex-col select-none">
        <div className="px-3 pt-3 pb-2 flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-[var(--color-text)] truncate">
            工作流列表
          </span>
          <button
            type="button"
            onClick={() => setWorkflowSubView('center')}
            className="text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] flex items-center gap-1 cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回</span>
          </button>
        </div>

        <div className="px-3 space-y-2 mb-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[var(--color-text-secondary)] absolute left-2.5 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={editorSearchQuery}
              onChange={(e) => setEditorSearchQuery(e.target.value)}
              placeholder="筛选工作流..."
              className="w-full h-8 pl-8 pr-2.5 rounded-[8px] bg-[var(--color-surface)] border border-[var(--color-border)] text-[12.5px] text-[var(--color-text)] placeholder:text-[var(--color-text-secondary)] focus:outline-none focus:border-[var(--color-text-secondary)]"
            />
          </div>
          <button
            type="button"
            onClick={() => setCreateWorkflowModal('choose')}
            className="w-full h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-text)] text-[12.5px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
            <span>新建工作流</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-2 pb-4 space-y-4">
          <div>
            <div className="px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-text-secondary)]">
              我的工作流
            </div>
            <div className="space-y-0.5 mt-0.5">
              {filteredEditorWorkflows.length === 0 ? (
                <div className="px-2.5 py-3 text-[12px] text-[var(--color-text-secondary)]">
                  无匹配流水线
                </div>
              ) : (
                filteredEditorWorkflows.map((item) => {
                  const active = currentWf.id === item.id;
                  return (
                    <button
                      type="button"
                      key={item.id}
                      onClick={() => setActiveWorkflowId(item.id)}
                      className={`w-full px-2.5 py-1.5 rounded-[8px] flex items-center justify-between text-[13px] transition-colors cursor-pointer ${
                        active
                          ? 'bg-[var(--color-surface-muted)] font-medium text-[var(--color-text)]'
                          : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{item.name}</span>
                      </div>
                      {item.status === '已发布' && (
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-success)] shrink-0" />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {devSpecsVisible && (
            <div className="pt-2 border-t border-[var(--color-border)]">
              <div className="px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-text-secondary)]">
                团队共享库
              </div>
              <div className="space-y-0.5 mt-0.5">
                {['CI/CD 自动化模版', '安全审计流水线', '端到端 E2E 模版'].map((sharedName) => (
                  <button
                    type="button"
                    key={sharedName}
                    onClick={() => addToast('共享模板', sharedName)}
                    className="w-full px-2.5 py-1.5 rounded-[8px] flex items-center gap-2 text-[13px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                  >
                    <Box className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{sharedName}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    );

    const nodeInspectorPanel = selectedNode ? (
      <div className="p-4 space-y-4">
        <div className="flex items-center gap-3 pb-3 border-b border-[var(--color-border)]">
          <div className="w-9 h-9 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] flex items-center justify-center shrink-0">
            {renderNodeIcon(selectedNode.type)}
          </div>
          <div className="min-w-0">
            <div className="text-[11.5px] text-[var(--color-text-secondary)]">{selectedNode.type}</div>
            <div className="font-semibold text-[14px] text-[var(--color-text)] truncate">
              {selectedNode.title}
            </div>
          </div>
        </div>
        <p className="text-[12.5px] text-[var(--color-text-secondary)]">{selectedNode.summary}</p>

        <div className="space-y-3.5 pt-1">
          <div>
            <label className="block text-[12.5px] font-medium text-[var(--color-text)] mb-1">
              节点名称
            </label>
            <div className="relative">
              <input
                type="text"
                value={selectedNode.title}
                onChange={(e) =>
                  updateWorkflowNode(currentWf.id, selectedNode.id, {
                    title: e.target.value,
                  })
                }
                className="w-full h-9 pl-3 pr-12 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[13px] text-[var(--color-text)] focus:outline-none focus:border-[var(--color-text)]"
              />
              <span className="absolute right-3 top-2 text-[11px] text-[var(--color-text-secondary)] font-mono tabular-nums">
                {selectedNode.title.length}/50
              </span>
            </div>
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[var(--color-text)] mb-1">
              执行指令 (Shell)
            </label>
            <textarea
              rows={3}
              value={selectedNode.command ?? 'npm run test:integration'}
              onChange={(e) =>
                updateWorkflowNode(currentWf.id, selectedNode.id, {
                  command: e.target.value,
                })
              }
              className="w-full p-2.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] font-mono text-[12px] text-[var(--color-text)] focus:outline-none focus:border-[var(--color-text)]"
            />
            <div className="text-right text-[11px] text-[var(--color-text-secondary)] font-mono tabular-nums mt-0.5">
              {(selectedNode.command ?? 'npm run test:integration').length} / 500
            </div>
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-[var(--color-text)] mb-1">
              超时时间
            </label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                value={selectedNode.timeoutMinutes ?? 15}
                onChange={(e) =>
                  updateWorkflowNode(currentWf.id, selectedNode.id, {
                    timeoutMinutes: Number(e.target.value),
                  })
                }
                className="flex-1 h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] font-mono text-[13px] text-[var(--color-text)] focus:outline-none"
              />
              <CustomSelect
                ariaLabel="时间单位"
                size="md"
                defaultValue="分钟"
                className="w-24"
                options={[
                  { value: '分钟', label: '分钟' },
                  { value: '秒', label: '秒' },
                ]}
              />
            </div>
          </div>

          <div className="pt-1 flex items-start justify-between gap-3">
            <div>
              <div className="text-[12.5px] font-medium text-[var(--color-text)]">
                失败时终止流水线
              </div>
              <div className="text-[11.5px] text-[var(--color-text-secondary)] mt-0.5">
                脚本异常时停止下游节点并告警
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={selectedNode.stopOnFailure ?? true}
              onClick={() =>
                updateWorkflowNode(currentWf.id, selectedNode.id, {
                  stopOnFailure: !(selectedNode.stopOnFailure ?? true),
                })
              }
              className={`w-10 h-6 rounded-full p-0.5 transition-colors cursor-pointer shrink-0 ${
                selectedNode.stopOnFailure ?? true
                  ? 'bg-[var(--color-text)] dark:bg-[var(--color-success)]'
                  : 'bg-[var(--color-border)]'
              }`}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-[var(--color-surface)] transition-transform ${
                  selectedNode.stopOnFailure ?? true ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="pt-2 border-t border-[var(--color-border)]">
            <button
              type="button"
              onClick={() => setAdvancedOpen((o) => !o)}
              className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--color-text)] hover:opacity-80 cursor-pointer"
            >
              <ChevronRight
                className={`w-4 h-4 transition-transform ${advancedOpen ? 'rotate-90' : ''}`}
              />
              <span>高级执行参数</span>
            </button>

            {advancedOpen && (
              <div className="mt-3 space-y-2.5 text-[12px]">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--color-text-secondary)]">沙箱隔离目录</span>
                  <span className="font-mono">/workspace</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--color-text-secondary)]">重试策略</span>
                  <span>失败重试 1 次</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--color-text-secondary)]">自动存证哈希</span>
                  <span className="text-[var(--color-success)]">已启用</span>
                </div>
                <div className="pt-2 flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="workflow-step-debug-btn"
                    disabled={previewOnly}
                    onClick={() => handleRunTest(selectedNode.title)}
                    className="flex-1 h-8 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12px] font-medium flex items-center justify-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <Play className="w-3 h-3" />
                    <span>单步调试</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteWorkflowNode(currentWf.id, selectedNode.id)}
                    className="px-3 h-8 rounded-[8px] border border-[var(--color-border)] text-[12px] font-medium text-[var(--color-danger)] hover:bg-[var(--color-danger-bg)] flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>删除节点</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    ) : null;

    return (
      <PageShell
        title="工作流编排"
        leftWidthClass="w-[248px]"
        leftSidebar={editorSidebar}
        topBarLeft={
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setWorkflowSubView('center')}
              className="h-7 px-2 rounded-[6px] border border-[var(--color-border)] text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-1 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-3 h-3" />
              <span className="hidden sm:inline">列表</span>
            </button>
            <span className="text-[13.5px] font-semibold text-[var(--color-text)] truncate">
              {currentWf.name}
            </span>
            <span
              className={`hidden sm:inline-flex items-center gap-1 text-[11.5px] px-2 py-0.5 rounded-[5px] shrink-0 ${
                currentWf.status === '已发布'
                  ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
                  : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]'
              }`}
            >
              {currentWf.status}
            </span>
          </div>
        }
        topBarRight={
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setCreateWorkflowModal('ai')}
              className="hidden md:inline-flex h-8 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] items-center gap-1 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>AI 生成</span>
            </button>
            <button
              type="button"
              onClick={() => addToast('草稿已保存', '当前画布拓扑结构已写入本地快照')}
              className="hidden sm:inline-flex h-8 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] items-center gap-1 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>保存草稿</span>
            </button>
            <button
              type="button"
              data-testid="workflow-run-btn"
              disabled={previewOnly}
              onClick={() => handleRunTest()}
              className="h-8 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Play className="w-3 h-3 fill-current" />
              <span>试运行</span>
            </button>
            <button
              type="button"
              onClick={() =>
                setConfirmDialog({
                  type: 'publish_workflow',
                  targetId: currentWf.id,
                  title: currentWf.name,
                  version: 'v1.4',
                  changesCount: 5,
                })
              }
              className="h-8 px-3 rounded-[7px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
            >
              发布
            </button>
          </div>
        }
        rightPanel={nodeInspectorPanel}
        rightPanelOpen={Boolean(selectedNode) && editorInspectorOpen}
        onToggleRightPanel={() => setEditorInspectorOpen((o) => !o)}
        rightPanelTitle="节点属性配置"
      >
        {previewOnlyBanner}
        <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden bg-[var(--color-surface)]">
          {/* Sub-tabs Bar */}
          <div className="px-4 md:px-6 border-b border-[var(--color-border)] bg-[var(--color-surface)] flex items-center justify-between gap-4 shrink-0 overflow-x-auto">
            <div className="flex items-center gap-5 text-[13px] shrink-0">
              {[
                { id: 'edit', label: '编辑画布' },
                { id: 'runs', label: '运行记录' },
                { id: 'versions', label: '版本历史' },
                { id: 'settings', label: '流程设置' },
              ].map((t) => (
                <button
                  type="button"
                  key={t.id}
                  onClick={() => setEditorTab(t.id as typeof editorTab)}
                  className={`py-2.5 font-medium border-b-2 -mb-[1px] cursor-pointer whitespace-nowrap ${
                    editorTab === t.id
                      ? 'border-[var(--color-text)] text-[var(--color-text)]'
                      : 'border-transparent text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            {editorTab === 'edit' && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setConsoleOpen((o) => !o)}
                  className="h-7 px-2.5 rounded-[6px] border border-[var(--color-border)] text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                >
                  {consoleOpen ? '收起控制台' : '展开控制台'}
                </button>
              </div>
            )}
          </div>

          {/* Editor Body: Canvas + Bottom Console */}
          {editorTab === 'edit' ? (
            <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
              {/* Infinite Dot-Grid Canvas */}
              <div className="flex-1 relative canvas-grid bg-[var(--color-bg)] overflow-auto flex items-center justify-center p-6 md:p-8">
                  {/* Top-Left Canvas Controls */}
                  <div className="absolute top-4 left-5 flex items-center gap-1.5 z-10">
                    <button
                      onClick={() => setCanvasZoom((z) => Math.min(125, z + 10))}
                      title="放大"
                      className="w-8 h-8 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text)] cursor-pointer"
                    >
                      +
                    </button>
                    <button
                      onClick={() => setCanvasZoom((z) => Math.max(75, z - 10))}
                      title="缩小"
                      className="w-8 h-8 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text)] cursor-pointer"
                    >
                      -
                    </button>
                    <button
                      onClick={() => setCanvasZoom(100)}
                      title="适应画布"
                      className="w-8 h-8 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() =>
                        setCanvasBranchMode((m) => (m === 'linear' ? 'branch' : 'linear'))
                      }
                      title="切换布局模式"
                      className="h-8 px-2.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center gap-1.5 text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
                    >
                      <Map className="w-3.5 h-3.5" />
                      <span>{canvasBranchMode === 'linear' ? '横向链式' : '条件分支'}</span>
                    </button>
                  </div>

                  {/* Horizontal Nodes Chain */}
                  {canvasBranchMode === 'linear' ? (
                    <div
                      className="flex items-center gap-2 transition-transform"
                      style={{ transform: `scale(${canvasZoom / 100})` }}
                    >
                      {currentWf.nodes.map((node, index) => {
                        const isSelected = node.id === selectedNode?.id;
                        const isSimulatingNode = activeSimNodeId === node.id;

                        return (
                          <React.Fragment key={node.id}>
                            <motion.div
                              layout
                              whileHover={{ y: -3, scale: 1.02 }}
                              whileTap={{ scale: 0.98 }}
                              onClick={() => {
                                setSelectedNodeId(node.id);
                                setEditorInspectorOpen(true);
                              }}
                              className={`w-[156px] min-h-[148px] p-4 rounded-[12px] bg-[var(--color-surface)] flex flex-col justify-between transition-all cursor-pointer select-none relative ${
                                isSimulatingNode
                                  ? 'border-2 border-emerald-500 shadow-md ring-2 ring-emerald-500/20'
                                  : isSelected
                                  ? 'border-2 border-[var(--color-text)] shadow-xs'
                                  : 'border border-[var(--color-border)] hover:border-[var(--color-text-secondary)]'
                              }`}
                            >
                              {isSimulatingNode && (
                                <span className="absolute -top-2.5 -right-2 px-1.5 py-0.5 rounded-[4px] bg-emerald-600 text-white text-[10px] font-medium flex items-center gap-1 shadow-xs animate-pulse">
                                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                  <span>运行中</span>
                                </span>
                              )}
                              <div className="w-7 h-7 rounded-[6px] bg-[var(--color-bg)] border border-[var(--color-border)] flex items-center justify-center mb-3">
                                {renderNodeIcon(node.type)}
                              </div>
                              <div>
                                <div className="text-[11.5px] text-[var(--color-text-secondary)] mb-0.5">
                                  {node.type}
                                </div>
                                <div className="font-semibold text-[14px] text-[var(--color-text)] mb-1">
                                  {node.title}
                                </div>
                                <div className="text-[11.5px] leading-[16px] text-[var(--color-text-secondary)] line-clamp-2">
                                  {node.summary}
                                </div>
                              </div>
                            </motion.div>

                            {index < currentWf.nodes.length - 1 && (
                              <div className="flex items-center text-[var(--color-text-secondary)] px-1">
                                <div className="w-6 h-[2px] bg-[var(--color-border)] relative overflow-hidden">
                                  {isTestRunning && (
                                    <motion.div
                                      className="w-2.5 h-full bg-emerald-500"
                                      animate={{ x: [-10, 24] }}
                                      transition={{ duration: 0.8, repeat: Infinity, ease: 'linear' }}
                                    />
                                  )}
                                </div>
                                <ChevronRight className="w-3.5 h-3.5 -ml-1 text-[var(--color-text-secondary)]" />
                              </div>
                            )}
                          </React.Fragment>
                        );
                      })}

                      {/* Add Node Button on Canvas */}
                      <button
                        onClick={() => addWorkflowNode(currentWf.id)}
                        title="追加新节点"
                        className="ml-2 w-8 h-8 rounded-full border border-dashed border-[var(--color-text-secondary)] bg-[var(--color-surface)] hover:border-[var(--color-text)] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    /* Vertical Branching Flow */
                    <div
                      className="flex flex-col items-center space-y-2 py-4 transition-transform"
                      style={{ transform: `scale(${canvasZoom / 100})` }}
                    >
                      {currentWf.nodes.slice(0, 3).map((node) => {
                        const isSelected = node.id === selectedNode?.id;
                        return (
                          <React.Fragment key={node.id}>
                            <div
                              onClick={() => setSelectedNodeId(node.id)}
                              className={`w-[280px] p-3.5 rounded-[12px] bg-[var(--color-surface)] flex items-center gap-3 cursor-pointer ${
                                isSelected
                                  ? 'border-2 border-[var(--color-text)]'
                                  : 'border border-[var(--color-border)]'
                              }`}
                            >
                              <div className="w-8 h-8 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] flex items-center justify-center shrink-0">
                                {renderNodeIcon(node.type)}
                              </div>
                              <div>
                                <div className="text-[11px] font-medium text-[var(--color-success)]">
                                  {node.type}
                                </div>
                                <div className="font-semibold text-[13.5px] text-[var(--color-text)]">
                                  {node.title}
                                </div>
                                <div className="text-[11.5px] text-[var(--color-text-secondary)]">
                                  {node.summary}
                                </div>
                              </div>
                            </div>
                            <div className="text-[var(--color-text-secondary)] text-[12px]">↓</div>
                          </React.Fragment>
                        );
                      })}

                      {/* Branch Condition */}
                      <div className="flex gap-8 pt-1">
                        <div className="flex flex-col items-center space-y-2">
                          <span className="px-2 py-0.5 rounded bg-[var(--color-success-bg)] text-[11px] font-medium text-[var(--color-success)]">
                            测试全量通过
                          </span>
                          <div className="w-[220px] p-3 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                            <div className="text-[11px] text-[var(--color-warning)]">人工审批</div>
                            <div className="font-semibold text-[13px]">双人会签放行</div>
                            <div className="text-[11.5px] text-[var(--color-text-secondary)]">
                              等待安全负责人审核
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col items-center space-y-2">
                          <span className="px-2 py-0.5 rounded bg-[var(--color-danger-bg)] text-[11px] font-medium text-[var(--color-danger)]">
                            测试断言失败
                          </span>
                          <div className="w-[220px] p-3 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                            <div className="text-[11px] text-[var(--color-danger)]">自动阻断</div>
                            <div className="font-semibold text-[13px]">发送告警并驳回</div>
                            <div className="text-[11.5px] text-[var(--color-text-secondary)]">
                              通知相关责任智能体
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Bottom Test Run Console */}
                {consoleOpen && (
                  <div className="h-[195px] shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] flex flex-col">
                    <div className="h-10 px-5 border-b border-[var(--color-border)] flex items-center justify-between">
                      <div className="flex items-center gap-6 text-[13px]">
                        <button
                          onClick={() => setConsoleTab('logs')}
                          className={`py-2.5 font-medium border-b-2 -mb-[1px] cursor-pointer ${
                            consoleTab === 'logs'
                              ? 'border-[var(--color-text)] text-[var(--color-text)]'
                              : 'border-transparent text-[var(--color-text-secondary)]'
                          }`}
                        >
                          试运行日志
                        </button>
                        <button
                          onClick={() => setConsoleTab('vars')}
                          className={`py-2.5 font-medium border-b-2 -mb-[1px] cursor-pointer ${
                            consoleTab === 'vars'
                              ? 'border-[var(--color-text)] text-[var(--color-text)]'
                              : 'border-transparent text-[var(--color-text-secondary)]'
                          }`}
                        >
                          上下文变量
                        </button>
                        <button
                          onClick={() => setConsoleTab('spec')}
                          className={`py-2.5 font-medium border-b-2 -mb-[1px] cursor-pointer ${
                            consoleTab === 'spec'
                              ? 'border-[var(--color-text)] text-[var(--color-text)]'
                              : 'border-transparent text-[var(--color-text-secondary)]'
                          }`}
                        >
                          流水线规约 (Markdown / YAML)
                        </button>
                      </div>
                      <div className="flex items-center gap-2 text-[var(--color-text-secondary)]">
                        <button
                          type="button"
                          onClick={async () => {
                            const logsStr = testLogs.join('\n');
                            const ok = await safeCopyText(logsStr);
                            addToast(
                              ok ? '流水线日志已复制' : '复制受限',
                              ok ? '已复制全部执行记录' : '请手动选择日志文本复制',
                              ok ? 'success' : 'warning'
                            );
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] border border-[var(--color-border)] hover:bg-[var(--color-surface-hover)] text-[var(--color-text)] transition-colors cursor-pointer"
                          title="复制日志"
                        >
                          <Copy className="w-3 h-3" />
                          <span>复制日志</span>
                        </button>
                        <button
                          onClick={() => setConsoleOpen(false)}
                          aria-label="关闭控制台"
                          className="hover:text-[var(--color-text)] cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="flex-1 p-4 overflow-y-auto font-mono text-[12.5px] space-y-1.5">
                      {consoleTab === 'logs' && (
                        <>
                          {testLogs.map((line, i) => (
                            <div key={i} className="text-[var(--color-text)]">
                              {line}
                            </div>
                          ))}
                          <div className="pt-2 flex items-center gap-2 font-sans text-[13px] font-medium text-[var(--color-success)]">
                            <CheckCircle2 className="w-4 h-4" />
                            <span>
                              {isTestRunning ? '执行中...' : '测试套件全部执行通过 (8.4s)'}
                            </span>
                          </div>
                        </>
                      )}
                      {consoleTab === 'vars' && (
                        <div className="text-[12px] text-[var(--color-text-secondary)] space-y-1">
                          <div>branch: &quot;work/integration&quot;</div>
                          <div>commit: &quot;f6e7d8c&quot;</div>
                          <div>exitCode: 0</div>
                          <div>passedTests: 32</div>
                          <div>evidenceRef: &quot;ev-4&quot;</div>
                        </div>
                      )}
                      {consoleTab === 'spec' && (
                        <div className="font-sans">
                          <MarkdownView
                            content={`\`\`\`yaml
name: ${currentWf.name}
version: 2.4.0
trigger:
  on: [push, pull_request]
  branches: [main, release/*]

jobs:
  validate:
    runs-on: ubuntu-latest-sandboxed
    steps:
      - name: 代码变更与依赖探测
        run: pnpm audit && pnpm check-types
      - name: 单元测试覆盖率
        run: pnpm test:coverage --threshold=85
      - name: Playwright E2E 渲染回测
        run: npx playwright test --reporter=json
      - name: 人工双签审批门禁
        needs: [validate]
        type: manual_approval
        approvers: ["@系统架构师", "@安全审核员"]
\`\`\``}
                            maxHeight="130px"
                            showToggle={false}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
          ) : (
            /* Run History / Version History / Settings Sub-tabs */
            <div className="flex-1 p-4 md:p-8 overflow-y-auto bg-[var(--color-bg)]">
              <div className="max-w-[780px] mx-auto rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 md:p-6 space-y-4">
                <h3 className="text-[16px] font-semibold text-[var(--color-text)]">
                  {editorTab === 'runs'
                    ? '历史执行流水明细'
                    : editorTab === 'versions'
                    ? '发布版本变更记录'
                    : '工作流全局设置'}
                </h3>
                <div className="divide-y divide-[var(--color-border)] text-[13px]">
                  {[
                    { ver: 'v1.4 (草稿)', time: '2026-10-10 14:24', status: '试运行通过 (32/32)', duration: '8.4s' },
                    { ver: 'v1.3 (生产发布)', time: '2026-10-08 18:10', status: '发布成功', duration: '4m18s' },
                    { ver: 'v1.2 (历史归档)', time: '2026-10-02 11:05', status: '发布成功', duration: '4m32s' },
                  ].map((row, idx) => (
                    <div key={idx} className="py-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-[var(--color-text)]">{row.ver}</div>
                        <div className="text-[12px] text-[var(--color-text-secondary)] font-mono">
                          {row.time}
                        </div>
                      </div>
                      <div className="flex items-center gap-4 font-mono text-[12px]">
                        <span className="text-[var(--color-success)]">{row.status}</span>
                        <span className="text-[var(--color-text-secondary)]">{row.duration}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </PageShell>
    );
  }

  // ============================================================================
  // VIEW 2: WORKFLOW CENTER
  // ============================================================================
  const centerSidebar = (
    <div className="h-full flex flex-col select-none">
      <div className="px-2 pt-3 pb-4 flex-1 overflow-y-auto space-y-5">
        <div>
          <div className="px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-text-secondary)]">
            编排目录
          </div>
          <div className="space-y-0.5 mt-0.5">
            {[
              { id: 'all' as const, label: '全部工作流', count: workflows.length, icon: GitFork },
              {
                id: 'preset' as const,
                label: '预置流水线',
                count: filterWorkflowsByKind(workflows, 'filter_preset').length,
                icon: FileText,
              },
              {
                id: 'mine' as const,
                label: '我创建的',
                count: filterWorkflowsByKind(workflows, 'filter_mine').length,
                icon: User,
              },
              ...(devSpecsVisible
                ? [{ id: 'shared' as const, label: '团队共享', count: workflows.filter((w) => w.status === '已发布').length, icon: Users }]
                : []),
            ].map((item) => {
              const Icon = item.icon;
              const active = sidebarCatalog === item.id;
              return (
                <button
                  type="button"
                  key={item.id}
                  onClick={() => {
                    setSidebarCatalog(item.id);
                    if (item.id === 'preset' || item.id === 'mine' || item.id === 'shared') {
                      setCenterTab(item.id);
                    }
                  }}
                  className={`w-full px-2.5 py-1.5 rounded-[8px] flex items-center justify-between text-[13px] transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--color-surface-muted)] font-medium text-[var(--color-text)]'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Icon className="w-3.5 h-3.5" />
                    <span>{item.label}</span>
                  </div>
                  <span className="text-[11.5px] font-mono tabular-nums">{item.count}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setWorkflowSubView('editor')}
              className="w-full px-2.5 py-1.5 rounded-[8px] flex items-center justify-between text-[13px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
            >
              <div className="flex items-center gap-2">
                <Folder className="w-3.5 h-3.5" />
                <span>打开画布编辑器</span>
              </div>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="pt-2 border-t border-[var(--color-border)]">
          <div className="px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-text-secondary)]">
            流水线状态
          </div>
          <div className="space-y-0.5 mt-0.5">
            {[
              {
                label: '运行中',
                count: filterWorkflowsByKind(workflows, 'filter_running').length,
                icon: Clock,
                onClick: () => openQuickViewTab('filter_running'),
              },
              {
                label: '等待触发',
                count: workflows.filter((w) => w.status === '已发布' && w.lastRunStatus !== '运行中').length,
                icon: Clock,
                onClick: () => setWorkflowSubView('editor'),
              },
              {
                label: '异常告警',
                count: filterWorkflowsByKind(workflows, 'filter_alert').length,
                icon: AlertTriangle,
                onClick: () => openQuickViewTab('filter_alert'),
              },
              {
                label: '历史执行',
                count: workflows.reduce((acc, w) => acc + w.usageCount, 0),
                icon: History,
                onClick: () => setWorkflowSubView('editor'),
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  type="button"
                  key={item.label}
                  onClick={item.onClick}
                  className="w-full px-2.5 py-1.5 rounded-[8px] flex items-center justify-between text-[13px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    <Icon className="w-3.5 h-3.5" />
                    <span>{item.label}</span>
                  </div>
                  <span className="text-[11.5px] font-mono tabular-nums">{item.count}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );

  const showRightPanel = rightPanelPrefs.open;
  const isCompactCard = listContainerWidth < 680;

  return (
    <PageShell
      title="编排"
      leftWidthClass="w-[248px]"
      leftSidebar={centerSidebar}
      leftSidebarOpen={leftSidebarOpen}
      onLeftSidebarOpenChange={onLeftSidebarOpenChange}
      topBarLeft={
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-[13.5px] font-semibold text-[var(--color-text)] shrink-0">
            编排
          </span>
          <div className="hidden sm:flex items-center p-0.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-bg)]">
            {[
              { id: 'preset', label: '官方预置' },
              { id: 'mine', label: '我创建的' },
              ...(devSpecsVisible ? [{ id: 'shared', label: '团队共享' }] : []),
            ].map((t) => (
              <button
                type="button"
                key={t.id}
                onClick={() => setCenterTab(t.id as typeof centerTab)}
                className={`px-2.5 py-0.5 rounded-[5px] text-[12px] font-medium cursor-pointer ${
                  centerTab === t.id
                    ? 'bg-[var(--color-surface)] text-[var(--color-text)]'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      }
      topBarRight={
        <div className="flex items-center gap-1.5">
          <div className="relative" ref={createMenuRef}>
            <button
              type="button"
              onClick={() => setCreateMenuOpen((o) => !o)}
              className="h-8 px-3 rounded-[7px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建</span>
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
            </button>
            {createMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-48 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-lg py-1 z-30">
                <button
                  type="button"
                  onClick={() => {
                    setCreateMenuOpen(false);
                    setWorkflowSubView('editor');
                  }}
                  className="w-full px-3 py-2 text-left text-[13px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                  <span>从零新建</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreateMenuOpen(false);
                    setCreateWorkflowModal('ai');
                  }}
                  className="w-full px-3 py-2 text-left text-[13px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                  <span>AI 生成流水线</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreateMenuOpen(false);
                    addToast('工作流导入', '支持从本地 YAML / JSON 导入流水线定义');
                  }}
                  className="w-full px-3 py-2 text-left text-[13px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                  <span>导入流程</span>
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={handleToggleRightPanel}
            aria-label={showRightPanel ? '收起模板详情面板' : '展开模板详情面板'}
            title={showRightPanel ? '收起模板详情面板' : '展开模板详情面板'}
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
      {previewOnlyBanner}
      <div
        ref={splitContainerRef}
        className="flex-1 flex min-w-0 min-h-0 overflow-hidden bg-[var(--color-surface)]"
      >
        {!(showRightPanel && rightPanelFullWidth && !isRightPanelDrawer) && (
          <div
            ref={listContainerRef}
            className="flex-1 min-w-0 overflow-y-auto px-4 md:px-7 py-5 md:py-6 bg-[var(--color-surface)]"
          >
            <div className="max-w-[820px] mx-auto space-y-5">
              {/* Header & Filter Bar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <h1 className="text-[22px] md:text-[24px] leading-[32px] font-semibold text-[var(--color-text)]">
                    工作流中心
                  </h1>
                  <p className="text-[13px] text-[var(--color-text-secondary)] mt-0.5">
                    预置标准软件工程研发与多智能体自动化作业流水线模板
                  </p>
                </div>
                <div className="relative w-full sm:w-[240px] shrink-0">
                  <Search className="w-4 h-4 text-[var(--color-text-secondary)] absolute left-3 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索预置模板..."
                    className="w-full h-9 pl-9 pr-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-secondary)] focus:outline-none focus:border-[var(--color-text-secondary)]"
                  />
                </div>
              </div>

              {/* Workflow Cards */}
              {filteredWorkflows.length === 0 ? (
                <EmptyState
                  icon={<GitFork className="w-5 h-5 text-[var(--color-text-secondary)]" />}
                  title="未找到匹配的工作流模板"
                  description="尝试清空搜索关键词或从零创建新的自动化流水线"
                  actionLabel="清除筛选"
                  onAction={() => setSearchQuery('')}
                />
              ) : (
                <div className="space-y-3">
                  {filteredWorkflows.map((wf) => {
                    const isSelected = wf.id === currentWf.id;
                    return (
                      <div
                        key={wf.id}
                        data-testid={`workflow-card-${wf.id}`}
                        onClick={() => openWorkflowTab(wf)}
                        className={`p-4 rounded-[12px] bg-[var(--color-surface)] flex justify-between gap-4 transition-all cursor-pointer ${
                          isCompactCard ? 'flex-col' : 'flex-row items-center'
                        } ${
                          isSelected
                            ? 'border-2 border-[var(--color-text)]'
                            : 'border border-[var(--color-border)] hover:border-[var(--color-text-secondary)]'
                        }`}
                      >
                        {/* Mini Node Preview */}
                        <div
                          className={`${
                            isCompactCard ? 'w-full' : 'w-[192px]'
                          } h-[64px] rounded-[10px] bg-[var(--color-bg)] border border-[var(--color-border)] px-3 flex items-center justify-center gap-1.5 shrink-0`}
                        >
                          <span className="w-7 h-7 rounded-full bg-[var(--color-success-bg)] text-[var(--color-success)] flex items-center justify-center">
                            <GitFork className="w-3.5 h-3.5" />
                          </span>
                          <span className="text-[var(--color-text-secondary)] text-[11px]">→</span>
                          <span className="w-7 h-7 rounded-[6px] bg-[var(--color-surface)] border border-[var(--color-border)] flex items-center justify-center">
                            <Terminal className="w-3.5 h-3.5" />
                          </span>
                          <span className="text-[var(--color-text-secondary)] text-[11px]">→</span>
                          <span className="w-7 h-7 rounded-full bg-[var(--color-warning-bg)] text-[var(--color-warning)] flex items-center justify-center">
                            <User className="w-3.5 h-3.5" />
                          </span>
                          <span className="text-[var(--color-text-secondary)] text-[11px]">→</span>
                          <span className="w-7 h-7 rounded-full bg-[var(--color-success-bg)] text-[var(--color-success)] flex items-center justify-center">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          </span>
                        </div>

                        {/* Middle Info */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1 flex-wrap">
                            <span className="font-semibold text-[15px] text-[var(--color-text)]">
                              {wf.name}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-[var(--color-surface-muted)] text-[11.5px] font-medium text-[var(--color-text-secondary)]">
                              {wf.category}
                            </span>
                          </div>
                          <p className="text-[13px] text-[var(--color-text-secondary)] line-clamp-2 mb-2">
                            {wf.description}
                          </p>
                          <div className="flex flex-wrap items-center gap-2.5 text-[12px] text-[var(--color-text-secondary)] font-mono tabular-nums">
                            <span>{wf.nodeCount} 节点</span>
                            <span>|</span>
                            <span>{wf.approvalCount} 人工审批</span>
                            <span>|</span>
                            <span>{wf.branchCount} 条件分支</span>
                          </div>
                        </div>

                        {/* Right Usage Stats */}
                        <div
                          className={`flex justify-between gap-2 shrink-0 ${
                            isCompactCard ? 'flex-row items-center' : 'flex-col items-end'
                          }`}
                        >
                          <div className={isCompactCard ? '' : 'text-right'}>
                            <div className="text-[13px] font-medium text-[var(--color-text)] tabular-nums">
                              累计使用 {wf.usageCount} 次
                            </div>
                            <div className="text-[11.5px] text-[var(--color-text-secondary)] font-mono">
                              更新于 {wf.updatedAt}
                            </div>
                          </div>
                          <button
                            type="button"
                            data-testid={`workflow-open-canvas-${wf.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveWorkflowId(wf.id);
                              setWorkflowSubView('editor');
                            }}
                            className="px-2.5 py-1 rounded-[6px] border border-[var(--color-border)] text-[12px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer whitespace-nowrap"
                          >
                            配置画布
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Shared Tabbed Right Panel (Workflows Center Context) */}
        {showRightPanel && (
          <TabbedRightPanel
            contextKey="workflows"
            ariaLabel="模板详情面板"
            panelTestId="workflows-panel"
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
                  <WorkflowsNewTabView
                    workflows={workflows}
                    onOpenWorkflow={(wf) =>
                      openWorkflowTab(wf, activeShellTab?.id)
                    }
                    onOpenQuickKind={(kind) =>
                      openQuickViewTab(kind, activeShellTab?.id)
                    }
                  />
                );
              }

              if (
                activeShellTab.raw.kind === 'filter_preset' ||
                activeShellTab.raw.kind === 'filter_mine' ||
                activeShellTab.raw.kind === 'filter_running' ||
                activeShellTab.raw.kind === 'filter_alert'
              ) {
                return (
                  <WorkflowsFilteredListTabView
                    kind={activeShellTab.raw.kind}
                    workflows={workflows}
                    onOpenWorkflow={(wf) => openWorkflowTab(wf)}
                    onCreateFromTemplate={(wf) =>
                      createWorkflowDraft(
                        `${wf.name} (副本)`,
                        wf.description,
                        wf.id,
                        false
                      )
                    }
                  />
                );
              }

              const wf = activeShellTab.raw.workflowId
                ? workflowById.get(activeShellTab.raw.workflowId)
                : undefined;

              if (!wf) {
                return (
                  <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-[12.5px] text-[var(--color-text-muted)]">
                    <div>该工作流模板已不存在或已被移除</div>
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
                <WorkflowDetailTabView
                  workflow={wf}
                  onCreateFromTemplate={(item) =>
                    createWorkflowDraft(
                      `${item.name} (副本)`,
                      item.description,
                      item.id,
                      false
                    )
                  }
                  onOpenCanvasEditor={(item) => {
                    setActiveWorkflowId(item.id);
                    setWorkflowSubView('editor');
                  }}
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
  );
};
