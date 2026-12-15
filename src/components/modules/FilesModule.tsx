import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Code2,
  FileText,
  Image as ImageIcon,
  PanelRight,
  PlayCircle,
  Plus,
  Search,
  Shield,
  Trash2,
  X,
} from 'lucide-react';
import {
  useEvidenceStore,
  useGoalsStore,
  usePlatformStores,
  useSettingsStore,
  useUiStore,
} from '../../stores';
import { PageShell } from '../layout/PageShell';
import { EmptyState } from '../common/StateViews';
import { EvidenceFile } from '../../types/platform';
import { MarkdownView } from '../common/MarkdownView';
import { MiddleEllipsisText } from '../common/MiddleEllipsisText';
import { CustomSelect } from '../common/CustomSelect';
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
import {
  EvidencePanelState,
  EvidencePanelTab,
  EvidencePanelTabKind,
  closeEvidenceTab,
  getMemoryEvidencePanelState,
  openEvidenceTab,
  pruneDeletedEvidenceTab,
  setMemoryEvidencePanelState,
} from '../../utils/evidencePanelHelpers';
import {
  DeleteEvidenceConfirmDialog,
  EvidenceChainOverviewTabView,
  EvidenceDetailTabView,
  EvidenceFilteredListTabView,
  EvidenceNewTabView,
  renderEvidenceTypeIcon,
} from './EvidencePanelViews';

type EvidenceShellTab = TabbedRightPanelTabItem & {
  raw: EvidencePanelTab;
};

export const FilesModule: React.FC = () => {
  const {
    evidenceFiles,
    activeEvidenceId,
    setActiveEvidenceId,
    refreshEvidenceList,
    refreshArchivedEvidence,
    verifyEvidence,
    addEvidenceFile,
    deleteEvidenceFile,
  } = useEvidenceStore((s) => ({
    evidenceFiles: s.evidenceFiles,
    activeEvidenceId: s.activeEvidenceId,
    setActiveEvidenceId: s.setActiveEvidenceId,
    refreshEvidenceList: s.refreshEvidenceList,
    refreshArchivedEvidence: s.refreshArchivedEvidence,
    verifyEvidence: s.verifyEvidence,
    addEvidenceFile: s.addEvidenceFile,
    deleteEvidenceFile: s.deleteEvidenceFile,
  }));
  const conversations = useGoalsStore((s) => s.conversations);
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);
  const evidenceApiBacked = usePlatformStores().apiBackedStores.evidenceStore;

  useEffect(() => {
    if (!evidenceApiBacked) return;
    void refreshEvidenceList();
    void refreshArchivedEvidence();
  }, [evidenceApiBacked, refreshEvidenceList, refreshArchivedEvidence]);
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

  const [highlightedEvidenceId, setHighlightedEvidenceId] = useState<string | null>(null);
  const [sidebarView, setSidebarView] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [groupMode, setGroupMode] = useState<'time' | 'task'>('task');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [previewModalFile, setPreviewModalFile] = useState<EvidenceFile | null>(null);
  const [deleteTargetFile, setDeleteTargetFile] = useState<EvidenceFile | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  // 与对话页共用同一份右侧面板偏好（宽度 & 开关状态）
  const [rightPanelPrefs, setRightPanelPrefs] = useState<RightPanelPrefs>(() =>
    readRightPanelPrefs()
  );
  const [rightPanelFullWidth, setRightPanelFullWidth] = useState<boolean>(false);

  // 存证页打开的标签保存在进程内存：页面切换保留，刷新后清空
  const [panelState, setPanelState] = useState<EvidencePanelState>(() =>
    getMemoryEvidencePanelState()
  );
  const newTabCounterRef = useRef<number>(1);

  // 分栏容器监测（并排优先：先缩窄面板，必要时折叠左栏，<760px 才切抽屉）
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

  // 表格容器自身实际宽度监测（A1：≥760px 全部列；560–760px 隐藏归属任务；<560px 只保留文件+状态）
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const [tableContainerWidth, setTableContainerWidth] = useState<number>(920);

  useEffect(() => {
    writeRightPanelPrefs(rightPanelPrefs);
  }, [rightPanelPrefs]);

  useEffect(() => {
    setMemoryEvidencePanelState(panelState);
  }, [panelState]);

  useEffect(() => {
    if (isRightPanelDrawer) {
      setRightPanelFullWidth(false);
    }
  }, [isRightPanelDrawer]);

  useEffect(() => {
    const el = tableContainerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setTableContainerWidth(w);
    };
    updateWidth();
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
  }, [rightPanelPrefs.open, rightPanelFullWidth]);

  // A1: Container-width column rules
  // >= 760px: all columns
  // 560–760px: hide「归属任务」
  // < 560px: keep only「存证文件 + 状态」, move「类型」&「更新时间」into filename subtitle
  const hideTaskCol = tableContainerWidth < 760;
  const compactTwoCol = tableContainerWidth < 560;

  const evidenceById = useMemo(() => {
    const map = new Map<string, EvidenceFile>();
    for (const ef of evidenceFiles) map.set(ef.id, ef);
    return map;
  }, [evidenceFiles]);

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

  const openEvidenceFileTab = useCallback(
    (file: EvidenceFile, replaceTabId?: string, preserveHighlight = false) => {
      if (!preserveHighlight) {
        setHighlightedEvidenceId(null);
      }
      setActiveEvidenceId(file.id);
      setPanelState((prev) =>
        openEvidenceTab(
          prev,
          {
            id: `evidence:${file.id}`,
            kind: 'evidence',
            title: file.name,
            evidenceId: file.id,
          },
          { replaceTabId }
        )
      );
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    },
    [setActiveEvidenceId]
  );

  const openSpecialTab = useCallback(
    (kind: 'filter_pending' | 'filter_missing' | 'chain_overview', replaceTabId?: string) => {
      const titleMap: Record<typeof kind, string> = {
        filter_pending: '待归档',
        filter_missing: '存证缺失',
        chain_overview: '证据链总览',
      };
      setPanelState((prev) =>
        openEvidenceTab(
          prev,
          {
            id: kind,
            kind,
            title: titleMap[kind],
          },
          { replaceTabId }
        )
      );
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    },
    []
  );

  const handleAddNewTab = useCallback(() => {
    const seq = newTabCounterRef.current++;
    setPanelState((prev) =>
      openEvidenceTab(prev, {
        id: `newtab-${seq}`,
        kind: 'newtab',
        title: '新标签页',
      })
    );
    setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
  }, []);

  const handleSelectPanelTab = useCallback(
    (tabId: string) => {
      setPanelState((prev) => {
        const found = prev.tabs.find((t) => t.id === tabId);
        if (found?.kind === 'evidence' && found.evidenceId) {
          setActiveEvidenceId(found.evidenceId);
        }
        return { ...prev, activeTabId: tabId };
      });
    },
    [setActiveEvidenceId]
  );

  const handleClosePanelTab = useCallback((tabId: string) => {
    setPanelState((prev) => closeEvidenceTab(prev, tabId));
  }, []);

  const handleToggleRightPanel = useCallback(() => {
    setRightPanelPrefs((prev) => {
      const nextOpen = !prev.open;
      if (!nextOpen) {
        setRightPanelFullWidth(false);
      }
      return { ...prev, open: nextOpen };
    });
  }, []);

  const handleRightPanelWidthChange = useCallback((nextWidth: number) => {
    setRightPanelPrefs((prev) => ({
      ...prev,
      width: clampRightPanelWidth(nextWidth),
    }));
  }, []);

  // 从对话页「在存证页查看」或跨页跳转定位到具体存证时，自动展开右侧面板并打开该存证标签
  useEffect(() => {
    if (navigationFocus?.type !== 'evidence' || !navigationFocus.id) return;
    const targetId = navigationFocus.id;
    const targetFile = evidenceFiles.find((f) => f.id === targetId);
    setSidebarView('all');
    setTypeFilter('all');
    setStatusFilter('all');
    setSearchQuery('');
    setActiveEvidenceId(targetId);
    setHighlightedEvidenceId(targetId);
    if (targetFile) {
      openEvidenceFileTab(targetFile, undefined, true);
    } else {
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    }
    clearNavigationFocus();

    const scrollTimer = window.setTimeout(() => {
      const row = document.querySelector(`[data-evidence-id="${targetId}"]`);
      if (row && typeof (row as HTMLElement).scrollIntoView === 'function') {
        (row as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 80);
    const clearTimer = window.setTimeout(() => {
      setHighlightedEvidenceId((curr) => (curr === targetId ? null : curr));
    }, 2400);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [navigationFocus, evidenceFiles, setActiveEvidenceId, openEvidenceFileTab, clearNavigationFocus]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = evidenceFiles.filter((f) => {
      if (sidebarView === 'pending_archive' && f.status !== '待归档') return false;
      if (sidebarView === 'missing' && f.status !== '存证缺失' && f.status !== '驳回') return false;
      if (sidebarView === 'verified' && f.status !== '已核验') return false;
      if (
        ['设计稿', '代码Diff', '测试日志', '运行报告', '截屏存证', '客户回复'].includes(
          sidebarView
        ) &&
        f.type !== sidebarView
      ) {
        return false;
      }
      if (typeFilter !== 'all' && f.type !== typeFilter) return false;
      if (statusFilter !== 'all' && f.status !== statusFilter) return false;
      if (
        q &&
        !f.name.toLowerCase().includes(q) &&
        !f.hash.toLowerCase().includes(q) &&
        !f.taskTitle.toLowerCase().includes(q) &&
        !f.submitter.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
    if (groupMode === 'time') {
      return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    return list;
  }, [evidenceFiles, sidebarView, typeFilter, statusFilter, searchQuery, groupMode]);

  const taskGroups = useMemo(() => {
    if (groupMode === 'time') {
      return filteredFiles.length > 0 ? ['按更新时间倒序'] : [];
    }
    return Array.from(new Set(filteredFiles.map((f) => f.taskGroup)));
  }, [filteredFiles, groupMode]);

  // Flat visible rows order (matches visual rendering order for ArrowUp/ArrowDown keyboard nav)
  const visibleRowsOrder = useMemo(() => {
    if (groupMode === 'time') {
      return collapsedGroups['按更新时间倒序'] ? [] : filteredFiles;
    }
    const ordered: EvidenceFile[] = [];
    for (const g of taskGroups) {
      if (collapsedGroups[g]) continue;
      for (const item of filteredFiles) {
        if (item.taskGroup === g) ordered.push(item);
      }
    }
    return ordered;
  }, [groupMode, taskGroups, filteredFiles, collapsedGroups]);

  const activeSelectedEvidenceId =
    rightPanelPrefs.open && activePanelTab?.kind === 'evidence' && activePanelTab.evidenceId
      ? activePanelTab.evidenceId
      : activeEvidenceId;

  // Keyboard ArrowUp / ArrowDown row navigation synced to right panel tab
  const handleTableKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (visibleRowsOrder.length === 0) return;

    e.preventDefault();
    const currIdx = visibleRowsOrder.findIndex((f) => f.id === activeSelectedEvidenceId);
    const nextIdx =
      e.key === 'ArrowDown'
        ? currIdx < 0
          ? 0
          : (currIdx + 1) % visibleRowsOrder.length
        : currIdx <= 0
        ? visibleRowsOrder.length - 1
        : currIdx - 1;
    const nextFile = visibleRowsOrder[nextIdx];
    if (nextFile) {
      openEvidenceFileTab(nextFile);
    }
  };

  const handleRegisterNewEvidence = () => {
    const newId = addEvidenceFile('压测报告#192.log', '测试日志', '3. 后端流式服务与事件存储');
    if (newId) {
      window.setTimeout(() => {
        setActiveEvidenceId(newId);
      }, 0);
    }
  };

  const handleVerifyLock = useCallback(
    (file: EvidenceFile) => {
      verifyEvidence(file.id, '已核验', undefined, true);
      if (!isRealDataMode) {
        addToast('已锁定（演示数据）', `${file.name} 已完成本地演示核验锁定`);
      }
    },
    [verifyEvidence, addToast, isRealDataMode]
  );

  const handleSupplementEvidence = useCallback(
    (file: EvidenceFile) => {
      verifyEvidence(file.id, '待归档', '已补登执行日志凭据，待最终核验锁定', true);
      if (!isRealDataMode) {
        addToast('已补登存证（演示数据）', `${file.name} 状态已更新为待归档`);
      }
    },
    [verifyEvidence, addToast, isRealDataMode]
  );

  const handleArchiveEvidence = useCallback(
    (file: EvidenceFile) => {
      verifyEvidence(file.id, '已核验', '已归档至工作区存证库', true);
      if (!isRealDataMode) {
        addToast('已归档（演示数据）', file.name);
      }
    },
    [verifyEvidence, addToast, isRealDataMode]
  );

  const handleConfirmDelete = useCallback(
    (file: EvidenceFile) => {
      setDeleteTargetFile(null);
      deleteEvidenceFile(file.id);
      setPanelState((prev) => pruneDeletedEvidenceTab(prev, file.id));
    },
    [deleteEvidenceFile]
  );

  const renderStatusPill = (status: EvidenceFile['status']) => {
    if (status === '已核验') {
      return (
        <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--color-success)] whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{status}</span>
        </span>
      );
    }
    if (status === '待归档' || status === '存证中') {
      return (
        <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--color-warning)] whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          <span>{status}</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--color-danger)] whitespace-nowrap">
        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
        <span>{status}</span>
      </span>
    );
  };

  const openTabKinds = useMemo(
    () => new Set<EvidencePanelTabKind>(panelState.tabs.map((t) => t.kind)),
    [panelState.tabs]
  );

  const shellTabs = useMemo<EvidenceShellTab[]>(() => {
    return panelState.tabs.map((tab) => {
      let icon: React.ReactNode;
      if (tab.kind === 'evidence' && tab.evidenceId) {
        const ef = evidenceById.get(tab.evidenceId);
        icon = ef ? (
          renderEvidenceTypeIcon(ef.type, 'w-3.5 h-3.5')
        ) : (
          <FileText className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />
        );
      } else if (tab.kind === 'filter_pending') {
        icon = <Clock className="w-3.5 h-3.5 text-[var(--color-warning)] shrink-0" />;
      } else if (tab.kind === 'filter_missing') {
        icon = <AlertCircle className="w-3.5 h-3.5 text-[var(--color-danger)] shrink-0" />;
      } else if (tab.kind === 'chain_overview') {
        icon = <Shield className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />;
      } else {
        icon = <Plus className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />;
      }

      return {
        id: tab.id,
        kind: tab.kind,
        title: tab.title,
        testId:
          tab.kind === 'evidence' && tab.evidenceId
            ? `files-panel-tab-${tab.evidenceId}`
            : `files-panel-tab-${tab.id}`,
        icon,
        middleEllipsisTitle: tab.kind === 'evidence',
        raw: tab,
      };
    });
  }, [panelState.tabs, evidenceById]);

  const leftSidebarNode = (
    <div className="flex flex-col h-full select-none">
      {!isRealDataMode && (
        <div className="p-3 border-b border-[var(--color-border)] shrink-0">
          <button
            type="button"
            data-testid="files-register-evidence-btn"
            onClick={handleRegisterNewEvidence}
            className="w-full h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-text)] text-[12.5px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
            <span>登记存证</span>
          </button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-2 py-3 space-y-5">
        <div>
          <div className="px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-text-secondary)]">
            存证状态
          </div>
          <div className="space-y-0.5 mt-0.5">
            {[
              { id: 'all', label: '全部存证', count: evidenceFiles.length, icon: FileText },
              {
                id: 'pending_archive',
                label: '待归档',
                count: evidenceFiles.filter((f) => f.status === '待归档').length,
                icon: Clock,
              },
              {
                id: 'missing',
                label: '存证缺失',
                count: evidenceFiles.filter(
                  (f) => f.status === '存证缺失' || f.status === '驳回'
                ).length,
                icon: AlertCircle,
              },
              {
                id: 'verified',
                label: '已核验锁定',
                count: evidenceFiles.filter((f) => f.status === '已核验').length,
                icon: CheckCircle2,
              },
            ].map((item) => {
              const Icon = item.icon;
              const active = sidebarView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSidebarView(item.id)}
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
            交付物类型
          </div>
          <div className="space-y-0.5 mt-0.5">
            {[
              { id: '设计稿', label: '需求与设计稿', icon: FileText },
              { id: '代码Diff', label: '代码变更 Diff', icon: Code2 },
              { id: '测试日志', label: '单元与回归日志', icon: PlayCircle },
              { id: '截屏存证', label: 'UI 视觉截屏', icon: ImageIcon },
              { id: '运行报告', label: '安全合规报告', icon: ClipboardCheck },
              { id: '客户回复', label: '客户回复存证', icon: FileText },
            ].map((item) => {
              const Icon = item.icon;
              const active = sidebarView === item.id;
              const count = evidenceFiles.filter((f) => f.type === item.id).length;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSidebarView(item.id)}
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
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );

  const replaceTargetId = activePanelTab?.kind === 'newtab' ? activePanelTab.id : undefined;

  return (
    <>
      <PageShell
        title="存证"
        leftWidthClass="w-[248px]"
        leftSidebar={leftSidebarNode}
        leftSidebarOpen={leftSidebarOpen}
        onLeftSidebarOpenChange={onLeftSidebarOpenChange}
        topBarLeft={
          <div className="flex items-center gap-3">
            <h1 className="text-[14px] font-semibold text-[var(--color-text)] whitespace-nowrap">
              存证
            </h1>
            <div className="flex items-center p-0.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-bg)]">
              <button
                type="button"
                onClick={() => setGroupMode('time')}
                className={`px-2.5 py-0.5 rounded-[5px] text-[12px] font-medium cursor-pointer whitespace-nowrap ${
                  groupMode === 'time'
                    ? 'bg-[var(--color-surface)] text-[var(--color-text)]'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                }`}
              >
                按时间
              </button>
              <button
                type="button"
                onClick={() => setGroupMode('task')}
                className={`px-2.5 py-0.5 rounded-[5px] text-[12px] font-medium cursor-pointer whitespace-nowrap ${
                  groupMode === 'task'
                    ? 'bg-[var(--color-surface)] text-[var(--color-text)]'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                }`}
              >
                按任务组
              </button>
            </div>
          </div>
        }
        topBarRight={
          <div className="flex items-center gap-1.5">
            {!isRealDataMode && (
              <button
                type="button"
                data-testid="files-batch-cleanup-btn"
                onClick={() => {
                  const unverifiedCount = evidenceFiles.filter((f) => f.status !== '已核验').length;
                  setConfirmDialog({
                    type: 'delete_files',
                    title: `批量清理 ${unverifiedCount} 项未锁定存证文件`,
                  });
                }}
                className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-danger)] flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>批量清理</span>
              </button>
            )}

            <button
              type="button"
              data-testid="right-panel-toggle-btn"
              onClick={handleToggleRightPanel}
              aria-pressed={rightPanelPrefs.open}
              aria-label="显示/隐藏右侧标签面板"
              title="显示/隐藏右侧标签面板"
              className={`h-8 w-8 rounded-[8px] flex items-center justify-center transition-colors cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-[var(--color-text)] focus-visible:outline-offset-2 ${
                rightPanelPrefs.open
                  ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
              }`}
            >
              <PanelRight className="w-[17px] h-[17px]" />
            </button>
          </div>
        }
      >
        <div ref={splitContainerRef} className="flex-1 flex min-w-0 min-h-0 overflow-hidden">
          {/* Center Adaptive Evidence Table */}
          <div
            ref={tableContainerRef}
            tabIndex={0}
            onKeyDown={handleTableKeyDown}
            data-testid="files-main-list"
            data-table-width={Math.round(tableContainerWidth)}
            className={`flex-1 overflow-y-auto px-4 md:px-6 py-5 bg-[var(--color-surface)] min-w-0 focus:outline-none ${
              rightPanelPrefs.open && rightPanelFullWidth && !isRightPanelDrawer ? 'hidden' : ''
            }`}
          >
            <div className="max-w-[960px] w-full mx-auto space-y-4">
              {/* Filter Bar */}
              <div className="flex items-center justify-between gap-2.5 flex-wrap">
                <div className="relative flex-1 min-w-[180px] max-w-[340px]">
                  <Search className="w-4 h-4 text-[var(--color-text-secondary)] absolute left-3 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索存证文件、哈希或关联任务..."
                    className="w-full h-9 pl-9 pr-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-secondary)] focus:outline-none focus:border-[var(--color-text)]"
                  />
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <CustomSelect
                    ariaLabel="按交付物类型筛选"
                    size="md"
                    value={typeFilter}
                    options={[
                      { value: 'all', label: '全部交付物类型' },
                      { value: '设计稿', label: '设计稿' },
                      { value: '代码Diff', label: '代码Diff' },
                      { value: '测试日志', label: '测试日志' },
                      { value: '截屏存证', label: '截屏存证' },
                      { value: '运行报告', label: '运行报告' },
                      { value: '客户回复', label: '客户回复' },
                    ]}
                    onChange={(val) => setTypeFilter(val)}
                  />

                  <CustomSelect
                    ariaLabel="按存证核验状态筛选"
                    size="md"
                    value={statusFilter}
                    options={[
                      { value: 'all', label: '全部核验状态' },
                      { value: '已核验', label: '已核验' },
                      { value: '待归档', label: '待归档' },
                      { value: '存证缺失', label: '存证缺失' },
                      { value: '驳回', label: '驳回' },
                    ]}
                    onChange={(val) => setStatusFilter(val)}
                  />
                </div>
              </div>

              {/* Grouped Tables or EmptyState */}
              {taskGroups.length === 0 ? (
                <EmptyState
                  title="暂无匹配存证"
                  description="未找到符合当前过滤条件的交付物，可清除筛选或登记新存证。"
                  actionLabel="重置筛选"
                  onAction={() => {
                    setSidebarView('all');
                    setTypeFilter('all');
                    setStatusFilter('all');
                    setSearchQuery('');
                  }}
                />
              ) : (
                <div className="space-y-4">
                  {taskGroups.map((groupName) => {
                    const groupItems =
                      groupMode === 'time'
                        ? filteredFiles
                        : filteredFiles.filter((f) => f.taskGroup === groupName);
                    const completeness =
                      groupMode === 'time'
                        ? `${groupItems.length} 项`
                        : groupItems[0]?.taskGroupCompleteness || `${groupItems.length} 项`;
                    const isCollapsed = collapsedGroups[groupName] ?? false;

                    return (
                      <div
                        key={groupName}
                        className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedGroups((prev) => ({
                              ...prev,
                              [groupName]: !isCollapsed,
                            }))
                          }
                          className="w-full px-4 py-2.5 bg-[var(--color-bg)] border-b border-[var(--color-border)] flex items-center justify-between cursor-pointer text-left"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <ChevronRight
                              className={`w-4 h-4 text-[var(--color-text-secondary)] transition-transform shrink-0 ${
                                !isCollapsed ? 'rotate-90' : ''
                              }`}
                            />
                            <span className="font-semibold text-[13.5px] text-[var(--color-text)] truncate">
                              {groupName}
                            </span>
                          </div>
                          <span className="text-[12px] text-[var(--color-text-secondary)] font-mono tabular-nums shrink-0 ml-2">
                            {completeness}
                          </span>
                        </button>

                        {!isCollapsed && (
                          <div className="overflow-hidden">
                            <table
                              data-testid="files-evidence-table"
                              className="w-full text-left border-collapse text-[13px] table-fixed"
                            >
                              <colgroup>
                                <col />
                                {!compactTwoCol && <col className="w-[78px]" />}
                                {!hideTaskCol && <col className="w-[136px]" />}
                                {!compactTwoCol && <col className="w-[88px]" />}
                                {!compactTwoCol && <col className="w-[92px]" />}
                                <col className="w-[100px]" />
                              </colgroup>
                              <thead>
                                <tr className="border-b border-[var(--color-border)] text-[12px] text-[var(--color-text-secondary)]">
                                  <th className="py-2 px-4 font-medium whitespace-nowrap truncate">
                                    存证文件
                                  </th>
                                  {!compactTwoCol && (
                                    <th className="py-2 px-2 font-medium whitespace-nowrap">
                                      类型
                                    </th>
                                  )}
                                  {!hideTaskCol && (
                                    <th className="py-2 px-2.5 font-medium whitespace-nowrap">
                                      归属任务
                                    </th>
                                  )}
                                  {!compactTwoCol && (
                                    <th className="py-2 px-2.5 font-medium whitespace-nowrap">
                                      提交者
                                    </th>
                                  )}
                                  {!compactTwoCol && (
                                    <th className="py-2 px-2.5 font-medium whitespace-nowrap">
                                      更新时间
                                    </th>
                                  )}
                                  <th className="py-2 pr-4 pl-2 font-medium text-right whitespace-nowrap">
                                    状态
                                  </th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[var(--color-border)]">
                                {groupItems.map((file) => {
                                  const isSelected =
                                    rightPanelPrefs.open && file.id === activeSelectedEvidenceId;
                                  const isFocused = file.id === highlightedEvidenceId;
                                  return (
                                    <tr
                                      key={file.id}
                                      data-evidence-id={file.id}
                                      data-selected={isSelected ? 'true' : undefined}
                                      data-focus-highlighted={isFocused ? 'true' : undefined}
                                      onClick={() => openEvidenceFileTab(file)}
                                      className={`transition-colors cursor-pointer ${
                                        isFocused
                                          ? 'focus-target-highlight bg-[var(--color-surface-hover)]'
                                          : isSelected
                                          ? 'bg-[#F1F2EE] dark:bg-[#232523]'
                                          : 'hover:bg-[var(--color-surface-hover)]'
                                      }`}
                                    >
                                      <td className="py-2.5 px-4 min-w-0">
                                        <div className="flex items-center gap-2.5 min-w-0">
                                          {renderEvidenceTypeIcon(file.type, 'w-4 h-4')}
                                          <div className="min-w-0 flex-1">
                                            <div className="font-semibold text-[var(--color-text)] min-w-0">
                                              <MiddleEllipsisText
                                                text={file.name}
                                                maxChars={compactTwoCol ? 22 : hideTaskCol ? 16 : 20}
                                              />
                                            </div>
                                            <div className="text-[11.5px] text-[var(--color-text-secondary)] font-mono tabular-nums truncate flex items-center gap-1.5 mt-0.5">
                                              {compactTwoCol && (
                                                <span
                                                  data-testid="files-row-type-badge"
                                                  className="inline-block px-1.5 py-0 rounded bg-[var(--color-surface-muted)] font-sans text-[10.5px] text-[var(--color-text-secondary)] whitespace-nowrap shrink-0"
                                                >
                                                  {file.type}
                                                </span>
                                              )}
                                              <span className="truncate">
                                                {file.additions !== undefined ? (
                                                  <>
                                                    <span className="text-[var(--color-success)]">
                                                      +{file.additions}
                                                    </span>{' '}
                                                    <span className="text-[var(--color-danger)]">
                                                      -{file.deletions}
                                                    </span>{' '}
                                                    <span>({file.fileCount} 文件)</span>
                                                  </>
                                                ) : (
                                                  <>
                                                    {file.size}
                                                    {file.dimensions ? ` · ${file.dimensions}` : ''}
                                                  </>
                                                )}
                                                {compactTwoCol && (
                                                  <span className="ml-1.5 text-[var(--color-text-muted)]">
                                                    · {file.updatedAt}
                                                  </span>
                                                )}
                                              </span>
                                            </div>
                                          </div>
                                        </div>
                                      </td>
                                      {!compactTwoCol && (
                                        <td className="py-2.5 px-2 whitespace-nowrap">
                                          <span
                                            data-testid="files-row-type-badge"
                                            className="inline-block px-2 py-0.5 rounded bg-[var(--color-surface-muted)] text-[11.5px] text-[var(--color-text-secondary)] whitespace-nowrap"
                                          >
                                            {file.type}
                                          </span>
                                        </td>
                                      )}
                                      {!hideTaskCol && (
                                        <td className="py-2.5 px-2.5 min-w-0">
                                          <span
                                            title={file.taskTitle}
                                            className="block truncate text-[var(--color-text)]"
                                          >
                                            {file.taskTitle}
                                          </span>
                                        </td>
                                      )}
                                      {!compactTwoCol && (
                                        <td className="py-2.5 px-2.5 text-[var(--color-text-secondary)] whitespace-nowrap min-w-0">
                                          <span className="block truncate">{file.submitter}</span>
                                        </td>
                                      )}
                                      {!compactTwoCol && (
                                        <td
                                          data-testid="files-row-updated-at"
                                          className="py-2.5 px-2.5 font-mono text-[12px] text-[var(--color-text-secondary)] tabular-nums whitespace-nowrap"
                                        >
                                          {file.updatedAt}
                                        </td>
                                      )}
                                      <td className="py-2.5 pr-4 pl-2 text-right whitespace-nowrap">
                                        {renderStatusPill(file.status)}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Missing Evidence Alert Banner */}
              <div className="p-3.5 rounded-[12px] border border-[#F2DEC0] dark:border-[#4A3820] bg-[#FDF6EA] dark:bg-[#2A2115] flex items-center justify-between gap-3 flex-wrap text-[13px]">
                <div className="flex items-center gap-2 text-[var(--color-text)]">
                  <AlertCircle className="w-4 h-4 text-[var(--color-warning)] shrink-0" />
                  <span>
                    <strong className="font-semibold text-[var(--color-warning)]">
                      检测到存证缺失：
                    </strong>{' '}
                    集成联调测试报告缺少断网重连用例的执行日志凭证。
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const missingFile = evidenceFiles.find((f) => f.id === 'ev-6');
                    if (missingFile) {
                      openEvidenceFileTab(missingFile);
                    } else {
                      openSpecialTab('filter_missing');
                    }
                    addToast('已定位至缺失存证', '可在此处补齐重放测试凭据');
                  }}
                  className="px-3 py-1 rounded-[6px] border border-[#E6C99E] dark:border-[#5C4628] text-[12px] font-medium text-[var(--color-warning)] hover:bg-[var(--color-warning-bg)] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <span>立即补齐存证</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Shared Tabbed Right Panel (exact same shell as Chat page) */}
          {rightPanelPrefs.open && (
            <TabbedRightPanel<EvidenceShellTab>
              contextKey="evidence"
              ariaLabel="存证右侧标签面板"
              panelTestId="files-panel"
              tabs={shellTabs}
              activeTabId={panelState.activeTabId}
              width={resolvedRightPanelWidth}
              maxSplitWidth={maxSplitWidth}
              isDrawerMode={isRightPanelDrawer}
              isFullWidth={rightPanelFullWidth}
              onWidthChange={handleRightPanelWidthChange}
              onSelectTab={handleSelectPanelTab}
              onCloseTab={handleClosePanelTab}
              onAddNewTab={handleAddNewTab}
              onToggleFullWidth={() => setRightPanelFullWidth((v) => !v)}
              onClosePanel={() => {
                setRightPanelFullWidth(false);
                setRightPanelPrefs((prev) => ({ ...prev, open: false }));
              }}
              renderContent={(shellTab) => {
                const current = shellTab?.raw || null;
                if (!current || current.kind === 'newtab') {
                  return (
                    <EvidenceNewTabView
                      evidenceFiles={evidenceFiles}
                      openKinds={openTabKinds}
                      onOpenEvidence={(ef) => openEvidenceFileTab(ef, replaceTargetId)}
                      onOpenCard={(card) => openSpecialTab(card, replaceTargetId)}
                    />
                  );
                }

                if (current.kind === 'filter_pending') {
                  return (
                    <EvidenceFilteredListTabView
                      title="待归档存证"
                      emptyText="当前没有待归档的存证文件"
                      items={evidenceFiles.filter((f) => f.status === '待归档')}
                      onOpenEvidence={(ef) => openEvidenceFileTab(ef)}
                    />
                  );
                }

                if (current.kind === 'filter_missing') {
                  return (
                    <EvidenceFilteredListTabView
                      title="存证缺失与驳回"
                      emptyText="当前没有缺失或被驳回的存证文件"
                      items={evidenceFiles.filter(
                        (f) => f.status === '存证缺失' || f.status === '驳回'
                      )}
                      onOpenEvidence={(ef) => openEvidenceFileTab(ef)}
                    />
                  );
                }

                if (current.kind === 'chain_overview') {
                  return (
                    <EvidenceChainOverviewTabView
                      evidenceFiles={evidenceFiles}
                      onOpenEvidenceById={(id) => {
                        const target = evidenceById.get(id);
                        if (target) openEvidenceFileTab(target);
                      }}
                    />
                  );
                }

                const activeFile = current.evidenceId
                  ? evidenceById.get(current.evidenceId) || null
                  : null;
                if (!activeFile) {
                  return (
                    <EvidenceNewTabView
                      evidenceFiles={evidenceFiles}
                      openKinds={openTabKinds}
                      onOpenEvidence={(ef) => openEvidenceFileTab(ef, replaceTargetId)}
                      onOpenCard={(card) => openSpecialTab(card, replaceTargetId)}
                    />
                  );
                }

                return (
                  <EvidenceDetailTabView
                    file={activeFile}
                    conversations={conversations}
                    onVerifyLock={handleVerifyLock}
                    onSupplementEvidence={handleSupplementEvidence}
                    onArchiveEvidence={handleArchiveEvidence}
                    onRequestDelete={(ef) => setDeleteTargetFile(ef)}
                    onOpenFullscreen={(ef) => setPreviewModalFile(ef)}
                    onNavigateTask={(taskId) => navigateToEntity('tasks', taskId)}
                    onToast={addToast}
                  />
                );
              }}
            />
          )}
        </div>
      </PageShell>

      {/* Fullscreen Reading Modal */}
      {previewModalFile && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="存证全屏阅读"
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-6"
          onClick={() => setPreviewModalFile(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[740px] rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-xl"
          >
            <div className="flex items-center justify-between pb-3 border-b border-[var(--color-border)] gap-3">
              <div className="min-w-0">
                <h3 className="text-[17px] font-semibold text-[var(--color-text)] truncate">
                  {previewModalFile.name}
                </h3>
                <div className="text-[12px] text-[var(--color-text-secondary)] font-mono truncate mt-0.5">
                  分支: {previewModalFile.branch} · Commit: {previewModalFile.commit} · SHA-256:{' '}
                  {previewModalFile.hash.slice(0, 12)}…
                </div>
              </div>
              <button
                type="button"
                aria-label="关闭全屏阅读"
                onClick={() => setPreviewModalFile(null)}
                className="w-7 h-7 rounded-[7px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="my-4 max-h-[60vh] overflow-y-auto">
              <MarkdownView
                content={previewModalFile.previewContent || ''}
                showToggle={true}
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPreviewModalFile(null)}
                className="px-4 py-1.5 rounded-[8px] border border-[var(--color-border)] text-[13px] font-medium text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
              >
                关闭
              </button>
              {previewModalFile.status !== '已核验' && (
                <button
                  type="button"
                  onClick={() => {
                    handleVerifyLock(previewModalFile);
                    setPreviewModalFile(null);
                  }}
                  className="px-4 py-1.5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium hover:opacity-90 cursor-pointer"
                >
                  {isRealDataMode ? '核验锁定' : '核验锁定（演示）'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* In-App Delete Confirmation Dialog */}
      <DeleteEvidenceConfirmDialog
        file={deleteTargetFile}
        onCancel={() => setDeleteTargetFile(null)}
        onConfirm={handleConfirmDelete}
      />
    </>
  );
};
