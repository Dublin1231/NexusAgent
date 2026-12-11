import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileArchive,
  FileCode2,
  FileDiff,
  FileText,
  FolderPlus,
  ListTree,
  MessageSquarePlus,
  MessageSquareText,
  MoreHorizontal,
  Plus,
  Printer,
  ShieldAlert,
  Terminal,
  WrapText,
  X,
} from 'lucide-react';
import { useEvidenceStore, useGoalsStore, useSettingsStore, useUiStore } from '../../stores';
import { AgentRun, EvidenceFile, TaskNode } from '../../types/platform';
import {
  GoalChangeFileItem,
  GoalOutputItem,
  GoalSubAgentItem,
  NewTabSearchResult,
  RightPanelTab,
  RightPanelTabKind,
  SubAgentStatus,
  filterGoalChanges,
  sanitizeDownloadFilename,
  summarizeGoalChanges,
} from '../../utils/sidebarHelpers';
import { MarkdownView } from '../common/MarkdownView';
import { TabbedRightPanel, TabbedRightPanelTabItem } from '../common/TabbedRightPanel';
import { DirectFileDiffGroup } from './DirectThreadComponents';
import {
  DeleteEvidenceConfirmDialog,
  EvidenceDetailTabView,
  renderEvidenceTypeIcon,
} from './EvidencePanelViews';
import {
  ChangesTabView,
  NewTabView,
  ReadOnlyLogsTabView,
  SideChatTabView,
  SubAgentsTabView,
  TasksTabView,
} from './RightPanelTabViews';
import { safeCopyText } from '../../utils/clipboard';

export interface GoalOutputPanelProps {
  goalId: string;
  goalTitle: string;
  outputs: GoalOutputItem[];
  tasks: TaskNode[];
  runs: AgentRun[];
  subAgents: GoalSubAgentItem[];
  changes: GoalChangeFileItem[];
  revertedChangeIds: string[];
  tabs: RightPanelTab[];
  activeTabId: string | null;
  width: number;
  maxSplitWidth?: number;
  isDrawerMode: boolean;
  isFullWidth: boolean;
  onWidthChange: (nextWidth: number) => void;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onAddNewTab: () => void;
  onOpenOutput: (output: GoalOutputItem, replaceTabId?: string) => void;
  onOpenTasksTab: (focusTaskId?: string, replaceTabId?: string) => void;
  onOpenSubAgentsTab: (replaceTabId?: string) => void;
  onOpenChangesTab: (
    filterSubAgentId?: string,
    replaceTabId?: string,
    focus?: { focusFileId?: string; focusFilePath?: string }
  ) => void;
  onClearChangesSubAgentFilter: () => void;
  onOpenSideChatTab: (replaceTabId?: string) => void;
  onOpenTerminalTab: (replaceTabId?: string) => void;
  onUpdateSubAgentStatus: (subAgentId: string, nextStatus: SubAgentStatus) => void;
  onRequestRevertChanges: (fileIds: string[], label: string) => void;
  onToggleFullWidth: () => void;
  onClosePanel: () => void;
}

type GoalPanelShellTab = TabbedRightPanelTabItem & {
  raw: RightPanelTab;
};

const renderOutputFileIcon = (item: GoalOutputItem, className = 'w-3.5 h-3.5') => {
  if (item.kind === 'diff') {
    return <FileCode2 className={`${className} text-[var(--color-text-secondary)] shrink-0`} />;
  }
  if (item.kind === 'draft') {
    return (
      <MessageSquareText className={`${className} text-[var(--color-text-secondary)] shrink-0`} />
    );
  }
  if (item.kind === 'archive' || item.isNonPreviewable) {
    return <FileArchive className={`${className} text-[var(--color-text-secondary)] shrink-0`} />;
  }
  return <FileText className={`${className} text-[var(--color-text-secondary)] shrink-0`} />;
};

function triggerBlobDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const GoalOutputPanel: React.FC<GoalOutputPanelProps> = ({
  goalId,
  goalTitle,
  outputs,
  tasks,
  runs,
  subAgents,
  changes,
  revertedChangeIds,
  tabs,
  activeTabId,
  width,
  maxSplitWidth,
  isDrawerMode,
  isFullWidth,
  onWidthChange,
  onSelectTab,
  onCloseTab,
  onAddNewTab,
  onOpenOutput,
  onOpenTasksTab,
  onOpenSubAgentsTab,
  onOpenChangesTab,
  onClearChangesSubAgentFilter,
  onOpenSideChatTab,
  onOpenTerminalTab,
  onUpdateSubAgentStatus,
  onRequestRevertChanges,
  onToggleFullWidth,
  onClosePanel,
}) => {
  const {
    evidenceFiles,
    registerOutputEvidence,
    verifyEvidence,
    deleteEvidenceFile,
  } = useEvidenceStore((s) => ({
    evidenceFiles: s.evidenceFiles,
    registerOutputEvidence: s.registerOutputEvidence,
    verifyEvidence: s.verifyEvidence,
    deleteEvidenceFile: s.deleteEvidenceFile,
  }));
  const { conversations, resolveBlockerTask } = useGoalsStore((s) => ({
    conversations: s.conversations,
    resolveBlockerTask: s.resolveBlockerTask,
  }));
  const { navigateTo, navigateToEntity, addToast } = useUiStore((s) => ({
    navigateTo: s.navigateTo,
    navigateToEntity: s.navigateToEntity,
    addToast: s.addToast,
  }));
  const { isRealDataMode, devSpecsVisible } = useSettingsStore((s) => ({
    isRealDataMode: s.isRealDataMode,
    devSpecsVisible: s.devSpecsVisible,
  }));
  const visibleTabs =
    isRealDataMode && !devSpecsVisible
      ? tabs.filter((tab) => tab.kind !== 'sidechat')
      : tabs;

  const [viewMode, setViewMode] = useState<'preview' | 'source'>('preview');
  const [sourceWrap, setSourceWrap] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState<boolean>(false);
  const [addedEvidenceMap, setAddedEvidenceMap] = useState<Record<string, string>>({});
  const [fullscreenEvidence, setFullscreenEvidence] = useState<EvidenceFile | null>(null);
  const [deleteTargetEvidence, setDeleteTargetEvidence] = useState<{
    file: EvidenceFile;
    tabId: string;
  } | null>(null);

  const moreMenuRef = useRef<HTMLDivElement>(null);

  const outputById = useMemo(() => {
    const map = new Map<string, GoalOutputItem>();
    for (const o of outputs) map.set(o.id, o);
    return map;
  }, [outputs]);

  const evidenceById = useMemo(() => {
    const map = new Map<string, EvidenceFile>();
    for (const ef of evidenceFiles) map.set(ef.id, ef);
    return map;
  }, [evidenceFiles]);

  const activeTab = useMemo(
    () =>
      (activeTabId ? visibleTabs.find((t) => t.id === activeTabId) : undefined) ||
      visibleTabs[0] ||
      null,
    [visibleTabs, activeTabId]
  );

  const activeOutputItem =
    activeTab?.kind === 'output' && activeTab.outputId
      ? outputById.get(activeTab.outputId) || null
      : null;

  const openKinds = useMemo(
    () => new Set<RightPanelTabKind>(visibleTabs.map((t) => t.kind)),
    [visibleTabs]
  );

  const activeChangesSummary = useMemo(() => {
    const activeFiles = filterGoalChanges({
      changes,
      scope: 'all_goal',
      revertedIds: revertedChangeIds,
    });
    return summarizeGoalChanges(activeFiles);
  }, [changes, revertedChangeIds]);

  const goalTasks = useMemo(() => {
    const changeTaskIds = new Set(
      changes
        .map((change) => change.taskId)
        .filter((taskId): taskId is string => Boolean(taskId))
    );
    const scoped = tasks.filter(
      (task) => task.goalId === goalId || changeTaskIds.has(task.id)
    );
    return scoped;
  }, [tasks, changes, goalId]);

  // Reset transient toolbar state when switching tabs
  useEffect(() => {
    setCopied(false);
    setMoreMenuOpen(false);
  }, [activeTab?.id]);

  // Close menus on outside click
  useEffect(() => {
    if (!moreMenuOpen) return;
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (moreMenuRef.current && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [moreMenuOpen]);

  const handleEscape = useCallback(() => {
    if (moreMenuOpen) {
      setMoreMenuOpen(false);
      return true;
    }
    return false;
  }, [moreMenuOpen]);

  const shellTabs = useMemo<GoalPanelShellTab[]>(() => {
    const renderTabIcon = (tab: RightPanelTab) => {
      switch (tab.kind) {
        case 'tasks':
          return <ListTree className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />;
        case 'subagents':
          return <Bot className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />;
        case 'changes':
          return <FileDiff className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />;
        case 'newtab':
          return <Plus className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />;
        case 'sidechat':
          return (
            <MessageSquarePlus className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />
          );
        case 'terminal':
          return <Terminal className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />;
        case 'evidence': {
          const ef = tab.evidenceId ? evidenceById.get(tab.evidenceId) : undefined;
          return ef ? (
            renderEvidenceTypeIcon(ef.type, 'w-3.5 h-3.5')
          ) : (
            <FileText className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />
          );
        }
        case 'output':
        default: {
          const out = tab.outputId ? outputById.get(tab.outputId) : undefined;
          return out ? (
            renderOutputFileIcon(out, 'w-3.5 h-3.5')
          ) : (
            <FileText className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />
          );
        }
      }
    };

    const getTabButtonTestId = (tab: RightPanelTab): string => {
      if (tab.kind === 'tasks') return 'panel-tab-tasks';
      if (tab.kind === 'subagents') return 'panel-tab-subagents';
      if (tab.kind === 'changes') return 'panel-tab-changes';
      if (tab.kind === 'evidence' && tab.evidenceId) {
        return `chat-panel-tab-evidence-${tab.evidenceId}`;
      }
      return 'right-panel-tab';
    };

    return visibleTabs.map((tab) => ({
      id: tab.id,
      kind: tab.kind,
      title: tab.title,
      testId: getTabButtonTestId(tab),
      icon: renderTabIcon(tab),
      middleEllipsisTitle: tab.kind === 'evidence',
      badge:
        tab.kind === 'changes' && activeChangesSummary.fileCount > 0 ? (
          <span className="font-mono text-[11px] tabular-nums flex items-center gap-0.5 shrink-0">
            <span className="text-[var(--color-success)]">
              +{activeChangesSummary.additions}
            </span>
            <span className="text-[var(--color-danger)]">
              -{activeChangesSummary.deletions}
            </span>
          </span>
        ) : undefined,
      raw: tab,
    }));
  }, [visibleTabs, outputById, evidenceById, activeChangesSummary]);

  // Output document handlers
  const rawSourceText = activeOutputItem?.content || activeOutputItem?.draft?.draftText || '';

  const handleCopy = async () => {
    if (!activeOutputItem) return;
    const text = rawSourceText || activeOutputItem.title;
    const ok = await safeCopyText(text);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleDownloadMd = () => {
    if (!activeOutputItem || !activeOutputItem.isMarkdown) return;
    setMoreMenuOpen(false);
    const filename = sanitizeDownloadFilename(activeOutputItem.title, '.md');
    triggerBlobDownload(filename, rawSourceText, 'text/markdown;charset=utf-8');
    addToast('已开始下载', filename);
  };

  const handleDownloadBinary = () => {
    if (!activeOutputItem) return;
    if (isRealDataMode && !activeOutputItem.content) return;
    const filename = sanitizeDownloadFilename(activeOutputItem.title);
    const content =
      activeOutputItem.content ||
      `演示文件：${activeOutputItem.title} (${activeOutputItem.fileSize || '1.0 MB'})`;
    triggerBlobDownload(filename, content, 'application/octet-stream');
    addToast('已开始下载', filename);
  };

  const handleAddToProject = () => {
    if (!activeOutputItem) return;
    setMoreMenuOpen(false);
    const result = registerOutputEvidence({
      name: activeOutputItem.title,
      type: activeOutputItem.evidenceType,
      taskTitle: activeOutputItem.subtitle || goalTitle,
      content: rawSourceText,
      existingEvidenceId:
        addedEvidenceMap[activeOutputItem.id] || activeOutputItem.evidenceId,
    });
    if (result.evidenceId) {
      setAddedEvidenceMap((prev) => ({ ...prev, [activeOutputItem.id]: result.evidenceId }));
    }
  };

  const handlePrintPdf = () => {
    setMoreMenuOpen(false);
    window.setTimeout(() => {
      window.print();
    }, 60);
  };

  const handleViewInEvidence = () => {
    if (!activeOutputItem) return;
    setMoreMenuOpen(false);
    const targetId = addedEvidenceMap[activeOutputItem.id] || activeOutputItem.evidenceId;
    navigateTo({
      module: 'files',
      focus: targetId ? { type: 'evidence', id: targetId } : undefined,
    });
  };

  // New Tab search / card actions (replace current newtab in-place if inside a newtab tab)
  const replaceTargetId = activeTab?.kind === 'newtab' ? activeTab.id : undefined;

  const handleNewTabSearchSelect = (res: NewTabSearchResult) => {
    if (res.kind === 'output' && res.outputId) {
      const matched = outputById.get(res.outputId);
      if (matched) onOpenOutput(matched, replaceTargetId);
      return;
    }
    if (res.kind === 'file') {
      onOpenChangesTab(undefined, replaceTargetId, {
        focusFileId: res.changeFileId,
        focusFilePath: res.subtitle,
      });
      return;
    }
    if (res.kind === 'task') {
      onOpenTasksTab(res.taskId, replaceTargetId);
      return;
    }
    if (res.kind === 'subagent') {
      onOpenSubAgentsTab(replaceTargetId);
    }
  };

  const handleNewTabCardClick = (
    cardId: 'tasks' | 'subagents' | 'changes' | 'sidechat' | 'terminal'
  ) => {
    if (cardId === 'tasks') onOpenTasksTab(undefined, replaceTargetId);
    else if (cardId === 'subagents') onOpenSubAgentsTab(replaceTargetId);
    else if (cardId === 'changes') onOpenChangesTab(undefined, replaceTargetId);
    else if (cardId === 'sidechat') onOpenSideChatTab(replaceTargetId);
    else if (cardId === 'terminal') onOpenTerminalTab(replaceTargetId);
  };

  return (
    <TabbedRightPanel<GoalPanelShellTab>
      contextKey={`goal:${goalId}`}
      ariaLabel="目标右侧标签面板"
      panelTestId="right-output-panel"
      tabs={shellTabs}
      activeTabId={activeTabId}
      width={width}
      maxSplitWidth={maxSplitWidth}
      isDrawerMode={isDrawerMode}
      isFullWidth={isFullWidth}
      onWidthChange={onWidthChange}
      onSelectTab={onSelectTab}
      onCloseTab={onCloseTab}
      onAddNewTab={onAddNewTab}
      onToggleFullWidth={onToggleFullWidth}
      onClosePanel={onClosePanel}
      onEscape={handleEscape}
      renderContent={(shellTab) => {
        const currentTab = shellTab?.raw || null;
        if (!currentTab || currentTab.kind === 'newtab') {
          return (
            <NewTabView
              outputs={outputs}
              changes={changes}
              tasks={tasks}
              subAgents={subAgents}
              openKinds={openKinds}
              onSelectSearchResult={handleNewTabSearchSelect}
              onOpenOutput={(item) => onOpenOutput(item, replaceTargetId)}
              onOpenCard={handleNewTabCardClick}
            />
          );
        }

        if (currentTab.kind === 'tasks') {
          return (
            <TasksTabView
              tasks={tasks}
              focusTaskId={currentTab.focusTaskId}
              onNavigateTasks={(taskId) => navigateToEntity('tasks', taskId)}
              onResolveBlocker={resolveBlockerTask}
              onToast={addToast}
            />
          );
        }

        if (currentTab.kind === 'subagents') {
          return (
            <SubAgentsTabView
              subAgents={subAgents}
              onOpenTask={(taskId) => onOpenTasksTab(taskId)}
              onViewSubAgentChanges={(saId) => onOpenChangesTab(saId)}
              onUpdateStatus={onUpdateSubAgentStatus}
            />
          );
        }

        if (currentTab.kind === 'changes') {
          return (
            <ChangesTabView
              changes={changes}
              tasks={goalTasks}
              revertedIds={revertedChangeIds}
              filterSubAgentId={currentTab.filterSubAgentId}
              focusFileId={currentTab.focusChangeFileId}
              focusFilePath={currentTab.focusChangeFilePath}
              focusChangeSeq={currentTab.focusChangeSeq}
              subAgents={subAgents}
              onClearSubAgentFilter={onClearChangesSubAgentFilter}
              onRequestRevert={onRequestRevertChanges}
              onToast={addToast}
            />
          );
        }

        if (currentTab.kind === 'sidechat') {
          return <SideChatTabView goalTitle={goalTitle} />;
        }

        if (currentTab.kind === 'terminal') {
          return <ReadOnlyLogsTabView runs={runs} onOpenRunsPage={() => navigateToEntity('runs')} />;
        }

        if (currentTab.kind === 'evidence') {
          const targetEvidence = currentTab.evidenceId
            ? evidenceById.get(currentTab.evidenceId) || null
            : null;
          if (!targetEvidence) {
            return (
              <NewTabView
                outputs={outputs}
                changes={changes}
                tasks={tasks}
                subAgents={subAgents}
                openKinds={openKinds}
                onSelectSearchResult={handleNewTabSearchSelect}
                onOpenOutput={(item) => onOpenOutput(item, replaceTargetId)}
                onOpenCard={handleNewTabCardClick}
              />
            );
          }

          return (
            <>
              <EvidenceDetailTabView
                file={targetEvidence}
                conversations={conversations}
                onVerifyLock={(ef) => {
                  verifyEvidence(ef.id, '已核验', undefined, true);
                  if (!isRealDataMode) {
                    addToast('已锁定（演示数据）', `${ef.name} 已完成本地演示核验锁定`);
                  }
                }}
                onSupplementEvidence={(ef) => {
                  verifyEvidence(ef.id, '待归档', '已补登执行日志凭据，待最终核验锁定', true);
                  if (!isRealDataMode) {
                    addToast('已补登存证（演示数据）', `${ef.name} 状态已更新为待归档`);
                  }
                }}
                onArchiveEvidence={(ef) => {
                  verifyEvidence(ef.id, '已核验', '已归档至工作区存证库', true);
                  if (!isRealDataMode) {
                    addToast('已归档（演示数据）', ef.name);
                  }
                }}
                onRequestDelete={(ef) =>
                  setDeleteTargetEvidence({ file: ef, tabId: currentTab.id })
                }
                onOpenFullscreen={(ef) => setFullscreenEvidence(ef)}
                onNavigateTask={(taskId) => navigateToEntity('tasks', taskId)}
                onViewInEvidencePage={(ef) => navigateToEntity('files', ef.id)}
                onToast={addToast}
              />
              <DeleteEvidenceConfirmDialog
                file={deleteTargetEvidence?.file || null}
                onCancel={() => setDeleteTargetEvidence(null)}
                onConfirm={(ef) => {
                  const tabIdToClose = deleteTargetEvidence?.tabId;
                  setDeleteTargetEvidence(null);
                  deleteEvidenceFile(ef.id);
                  if (tabIdToClose) onCloseTab(tabIdToClose);
                }}
              />
              {fullscreenEvidence && (
                <div
                  className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
                  onClick={() => setFullscreenEvidence(null)}
                >
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="w-full max-w-[820px] max-h-[85vh] rounded-[14px] bg-[var(--color-surface)] border border-[var(--color-border)] shadow-2xl flex flex-col overflow-hidden"
                  >
                    <div className="h-12 px-4 border-b border-[var(--color-border)] flex items-center justify-between gap-2 shrink-0">
                      <span className="text-[13.5px] font-semibold text-[var(--color-text)] truncate">
                        {fullscreenEvidence.name}
                      </span>
                      <button
                        type="button"
                        onClick={() => setFullscreenEvidence(null)}
                        aria-label="关闭全屏预览"
                        className="w-7 h-7 rounded-[7px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="flex-1 overflow-y-auto p-5 select-text">
                      <MarkdownView
                        content={
                          fullscreenEvidence.previewContent &&
                          fullscreenEvidence.previewContent !== 'SCREENSHOT_PREVIEW'
                            ? fullscreenEvidence.previewContent
                            : `// ${fullscreenEvidence.name}\n// SHA-256: ${fullscreenEvidence.hash}`
                        }
                        hideToolbar
                        plain
                        className="[&>div]:p-0"
                      />
                    </div>
                  </div>
                </div>
              )}
            </>
          );
        }

        if (!activeOutputItem) {
          return (
            <NewTabView
              outputs={outputs}
              changes={changes}
              tasks={tasks}
              subAgents={subAgents}
              openKinds={openKinds}
              onSelectSearchResult={handleNewTabSearchSelect}
              onOpenOutput={(item) => onOpenOutput(item, replaceTargetId)}
              onOpenCard={handleNewTabCardClick}
            />
          );
        }

        return (
          <>
            {/* Row 2: Output File Header & Toolbar */}
            <div className="h-11 px-4 border-b border-[var(--color-border)] bg-[var(--color-surface)] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1.5 min-w-0">
                {renderOutputFileIcon(activeOutputItem, 'w-3.5 h-3.5')}
                <span
                  title={activeOutputItem.title}
                  data-testid="right-panel-active-title"
                  className="text-[13px] font-medium text-[var(--color-text)] truncate"
                >
                  {activeOutputItem.title}
                </span>
                <span className="text-[11.5px] text-[var(--color-text-muted)] font-mono shrink-0">
                  · {activeOutputItem.tag}
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {!activeOutputItem.isNonPreviewable && (
                  <div
                    role="group"
                    aria-label="切换预览与源码"
                    className="inline-flex items-center p-0.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-panel)]"
                  >
                    <button
                      type="button"
                      onClick={() => setViewMode('preview')}
                      title="预览"
                      aria-label="预览模式"
                      aria-pressed={viewMode === 'preview'}
                      data-testid="right-panel-mode-preview"
                      className={`h-6 w-7 rounded-[6px] flex items-center justify-center transition-colors cursor-pointer ${
                        viewMode === 'preview'
                          ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                          : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                      }`}
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('source')}
                      title="源码"
                      aria-label="源码模式"
                      aria-pressed={viewMode === 'source'}
                      data-testid="right-panel-mode-source"
                      className={`h-6 w-7 rounded-[6px] flex items-center justify-center transition-colors cursor-pointer ${
                        viewMode === 'source'
                          ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                          : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                      }`}
                    >
                      <Code2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {!activeOutputItem.isNonPreviewable && (
                  <button
                    type="button"
                    onClick={handleCopy}
                    data-testid="right-panel-copy-btn"
                    className={`h-7 px-2.5 rounded-[7px] text-[12px] font-medium flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                      copied
                        ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
                        : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                    }`}
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>复制</span>
                      </>
                    )}
                  </button>
                )}

                <div className="relative" ref={moreMenuRef}>
                  <button
                    type="button"
                    onClick={() => setMoreMenuOpen((v) => !v)}
                    title="更多操作"
                    aria-label="更多操作"
                    aria-expanded={moreMenuOpen}
                    data-testid="right-panel-more-btn"
                    className={`w-7 h-7 rounded-[7px] flex items-center justify-center transition-colors cursor-pointer ${
                      moreMenuOpen
                        ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
                        : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                    }`}
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </button>

                  {moreMenuOpen && (
                    <div
                      role="menu"
                      aria-label="文档更多操作"
                      data-testid="right-panel-more-menu"
                      className="absolute right-0 top-full mt-1.5 w-[168px] rounded-[12px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] py-1.5 z-40"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!activeOutputItem.isMarkdown}
                        onClick={handleDownloadMd}
                        data-testid="right-panel-action-download-md"
                        className={`w-full px-3 py-1.5 text-left text-[12.5px] flex items-center gap-2 transition-colors ${
                          activeOutputItem.isMarkdown
                            ? 'text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer'
                            : 'text-[var(--color-text-muted)] opacity-50 cursor-not-allowed'
                        }`}
                      >
                        <Download className="w-3.5 h-3.5 shrink-0" />
                        <span>下载为 MD</span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={handleAddToProject}
                        data-testid="right-panel-action-add-project"
                        className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 transition-colors cursor-pointer"
                      >
                        <FolderPlus className="w-3.5 h-3.5 shrink-0" />
                        <span>添加到项目</span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={handlePrintPdf}
                        data-testid="right-panel-action-print-pdf"
                        className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 transition-colors cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5 shrink-0" />
                        <span>打印为 PDF</span>
                      </button>

                      <div className="my-1 border-t border-[var(--color-border)]" />

                      <button
                        type="button"
                        role="menuitem"
                        onClick={handleViewInEvidence}
                        data-testid="right-panel-action-open-evidence"
                        className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 transition-colors cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                        <span>在存证页查看</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Output Content Area */}
            <div
              data-print-document-root="true"
              data-testid="right-panel-content"
              data-view-mode={activeOutputItem.isNonPreviewable ? 'file' : viewMode}
              className="flex-1 min-h-0 overflow-y-auto px-5 py-5 bg-[var(--color-surface)] select-text"
            >
              {activeOutputItem.isNonPreviewable ? (
                <div
                  data-testid="right-panel-binary-card"
                  className="max-w-[360px] mx-auto mt-10 p-6 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-panel)]/50 text-center space-y-3"
                >
                  <div className="w-11 h-11 mx-auto rounded-[12px] bg-[var(--color-surface)] border border-[var(--color-border)] flex items-center justify-center">
                    {renderOutputFileIcon(activeOutputItem, 'w-5 h-5')}
                  </div>
                  <div className="space-y-1">
                    <div className="text-[13.5px] font-semibold text-[var(--color-text)] break-all">
                      {activeOutputItem.title}
                    </div>
                    <div className="text-[12px] text-[var(--color-text-secondary)] font-mono">
                      {activeOutputItem.tag}
                      {activeOutputItem.fileSize ? ` · ${activeOutputItem.fileSize}` : ''}
                    </div>
                  </div>
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={handleDownloadBinary}
                      data-testid="right-panel-binary-download-btn"
                      disabled={isRealDataMode && !activeOutputItem.content}
                      title={
                        isRealDataMode && !activeOutputItem.content
                          ? '暂无可下载内容'
                          : undefined
                      }
                      className="h-8 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>下载</span>
                    </button>
                  </div>
                </div>
              ) : viewMode === 'source' ? (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-[11.5px] text-[var(--color-text-muted)]">
                    <span className="font-mono">
                      {rawSourceText.split('\n').length} 行 · {rawSourceText.length} 字符
                    </span>
                    <button
                      type="button"
                      onClick={() => setSourceWrap((w) => !w)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
                    >
                      <WrapText className="w-3.5 h-3.5" />
                      <span>{sourceWrap ? '自动换行：开' : '自动换行：关'}</span>
                    </button>
                  </div>
                  <pre
                    data-testid="right-panel-source-pre"
                    className={`p-3.5 rounded-[10px] bg-[var(--color-panel)] border border-[var(--color-border)] font-mono text-[12.5px] leading-[1.65] text-[var(--color-text)] overflow-x-auto ${
                      sourceWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                    }`}
                  >
                    {rawSourceText}
                  </pre>
                </div>
              ) : activeOutputItem.kind === 'diff' && activeOutputItem.fileDiff ? (
                <div data-testid="right-panel-diff-view">
                  <DirectFileDiffGroup fileDiffs={[activeOutputItem.fileDiff]} defaultExpanded />
                </div>
              ) : activeOutputItem.kind === 'draft' && activeOutputItem.draft ? (
                <div data-testid="right-panel-draft-view" className="space-y-4 max-w-[680px]">
                  {activeOutputItem.draft.sensitiveMatches.length > 0 && (
                    <div className="px-3 py-2 rounded-[10px] bg-[var(--color-warning-bg)] text-[var(--color-warning)] text-[12px] flex items-center gap-2">
                      <ShieldAlert className="w-4 h-4 shrink-0" />
                      <span>
                        包含需人工确认内容（{activeOutputItem.draft.sensitiveMatches.join('、')}
                        ），请核实后再手动回复客户。
                      </span>
                    </div>
                  )}

                  <div>
                    <div className="text-[11.5px] font-medium text-[var(--color-text-muted)] mb-1">
                      客户原话
                    </div>
                    <div className="p-3 rounded-[10px] bg-[var(--color-panel)] border border-[var(--color-border)] text-[12.5px] text-[var(--color-text-secondary)] leading-relaxed">
                      {activeOutputItem.draft.customerMessage}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11.5px] font-medium text-[var(--color-text-muted)] mb-1">
                      建议回复草稿
                    </div>
                    <div className="p-3.5 rounded-[10px] bg-[var(--color-surface)] border border-[var(--color-border)] text-[13.5px] text-[var(--color-text)] whitespace-pre-wrap leading-relaxed">
                      {activeOutputItem.draft.draftText}
                    </div>
                  </div>

                  {activeOutputItem.draft.references.length > 0 && (
                    <div>
                      <div className="text-[11.5px] font-medium text-[var(--color-text-muted)] mb-1.5">
                        参考依据
                      </div>
                      <div className="space-y-1.5">
                        {activeOutputItem.draft.references.map((ref, idx) => (
                          <div
                            key={idx}
                            className="px-3 py-2 rounded-[8px] bg-[var(--color-panel)] text-[12px]"
                          >
                            <div className="font-medium text-[var(--color-text)]">{ref.title}</div>
                            <div className="text-[var(--color-text-secondary)] mt-0.5">
                              {ref.snippet}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="pt-2 border-t border-[var(--color-border)] text-[11.5px] text-[var(--color-text-muted)]">
                    为保证对外沟通安全，本平台仅生成可复制草稿，不提供自动发送功能。
                  </div>
                </div>
              ) : activeOutputItem.isMarkdown ? (
                <div data-testid="right-panel-markdown-view" className="max-w-[720px]">
                  <MarkdownView
                    content={rawSourceText}
                    hideToolbar
                    plain
                    className="[&>div]:p-0"
                  />
                </div>
              ) : (
                <pre
                  data-testid="right-panel-plain-view"
                  className="p-3.5 rounded-[10px] bg-[var(--color-panel)] border border-[var(--color-border)] font-mono text-[12.5px] leading-[1.65] text-[var(--color-text)] whitespace-pre-wrap break-words"
                >
                  {rawSourceText}
                </pre>
              )}
            </div>
          </>
        );
      }}
    />
  );
};
