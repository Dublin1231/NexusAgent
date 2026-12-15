import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  List,
  ChevronRight,
  ChevronDown,
  FileText,
  FileCode2,
  MessageSquareText,
  Folder,
  PlayCircle,
  Gauge,
  GitFork,
  Cpu,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Circle,
  X,
  Copy,
  Check,
  ShieldAlert,
  FileDiff,
} from 'lucide-react';
import {
  useBudgetStore,
  useEvidenceStore,
  useGoalsStore,
  usePlatformStores,
  useRunsStore,
  useSettingsStore,
  useUiStore,
} from '../../stores';
import {
  Conversation,
  CustomerReplyDraftData,
  NavigateTarget,
  TaskNode,
} from '../../types/platform';
import {
  buildGoalContextData,
  GoalOutputItem,
  GoalSubAgentItem,
  groupSubAgentsByStatus,
} from '../../utils/sidebarHelpers';
import { AgentIcon } from '../common/AgentIcon';
import { safeCopyText } from '../../utils/clipboard';
import { useGoalSearch, type GoalSearchItem } from '../../hooks/useGoalSearch';

interface GoalContextPopoverProps {
  goal: Conversation;
  onSelectOutput?: (item: GoalOutputItem) => void;
  subAgents?: GoalSubAgentItem[];
  changesSummary?: { fileCount: number; additions: number; deletions: number };
  onOpenSubAgents?: () => void;
  onOpenChanges?: () => void;
}

const renderTaskStatusIcon = (status: TaskNode['status']) => {
  switch (status) {
    case '已完成':
      return <CheckCircle2 className="w-3.5 h-3.5 text-[var(--color-success)] shrink-0" />;
    case '进行中':
      return <Clock className="w-3.5 h-3.5 text-sky-500 dark:text-sky-400 shrink-0" />;
    case '待审批':
      return <AlertTriangle className="w-3.5 h-3.5 text-[var(--color-warning)] shrink-0" />;
    case '已阻塞':
      return <AlertTriangle className="w-3.5 h-3.5 text-[var(--color-danger)] shrink-0" />;
    default:
      return <Circle className="w-3.5 h-3.5 text-[var(--color-text-muted)] shrink-0" />;
  }
};

const renderOutputIcon = (kind: GoalOutputItem['kind']) => {
  switch (kind) {
    case 'diff':
      return <FileCode2 className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />;
    case 'draft':
      return <MessageSquareText className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />;
    default:
      return <FileText className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />;
  }
};

const SEARCH_KIND_LABEL: Record<GoalSearchItem['kind'], string> = {
  output: '消息',
  file: '存证',
  task: '任务',
};

const searchJumpTarget = (item: GoalSearchItem): NavigateTarget | null => {
  if (item.kind === 'task') return { module: 'tasks', focus: { type: 'task', id: item.refId } };
  if (item.kind === 'file') return { module: 'files', focus: { type: 'evidence', id: item.refId } };
  return null;
};

export const GoalContextPopover: React.FC<GoalContextPopoverProps> = ({
  goal,
  onSelectOutput,
  subAgents = [],
  changesSummary,
  onOpenSubAgents,
  onOpenChanges,
}) => {
  const { currentProject, tasks } = useGoalsStore((s) => ({
    currentProject: s.currentProject,
    tasks: s.tasks,
  }));
  const evidenceFiles = useEvidenceStore((s) => s.evidenceFiles);
  const { runs, workflows } = useRunsStore((s) => ({
    runs: s.runs,
    workflows: s.workflows,
  }));
  const { executors, modelProviders, activeProviderId, selectedModel } = useSettingsStore((s) => ({
    executors: s.executors,
    modelProviders: s.modelProviders,
    activeProviderId: s.activeProviderId,
    selectedModel: s.selectedModel,
  }));
  const dailyUsedRmb = useBudgetStore((s) => s.dailyUsedRmb);
  const { navigateTo, addToast } = useUiStore((s) => ({
    navigateTo: s.navigateTo,
    addToast: s.addToast,
  }));
  const goalsApiBacked = usePlatformStores().apiBackedStores.goalsStore;

  const [open, setOpen] = useState(false);
  const [progressExpanded, setProgressExpanded] = useState(true);
  const [previewDraft, setPreviewDraft] = useState<CustomerReplyDraftData | null>(null);
  const [copiedDraft, setCopiedDraft] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const goalSearch = useGoalSearch(goal.id);

  useEffect(() => {
    setSearchInput('');
  }, [goal.id]);

  const contextData = useMemo(
    () =>
      buildGoalContextData({
        goal,
        project: currentProject,
        tasks,
        evidenceFiles,
        runs,
        workflows,
        executors,
        modelProviders,
        activeProviderId,
        selectedModel,
        dailyUsedRmb,
        isRealMode: goalsApiBacked,
      }),
    [
      goal,
      currentProject,
      tasks,
      evidenceFiles,
      runs,
      workflows,
      executors,
      modelProviders,
      activeProviderId,
      selectedModel,
      dailyUsedRmb,
      goalsApiBacked,
    ]
  );

  useEffect(() => {
    if (!open && !previewDraft) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (open && rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (previewDraft) {
          setPreviewDraft(null);
        } else if (open) {
          setOpen(false);
        }
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, previewDraft]);

  const handleJump = (target: NavigateTarget) => {
    setOpen(false);
    navigateTo(target);
  };

  const handleOutputClick = (item: GoalOutputItem) => {
    if (onSelectOutput) {
      setOpen(false);
      onSelectOutput(item);
      return;
    }
    if (item.kind === 'draft' && item.draft) {
      setOpen(false);
      setPreviewDraft(item.draft);
      setCopiedDraft(false);
      return;
    }
    if (item.evidenceId) {
      handleJump({
        module: 'files',
        focus: { type: 'evidence', id: item.evidenceId },
      });
    } else {
      handleJump({ module: 'files' });
    }
  };

  const handleCopyDraft = async () => {
    if (!previewDraft) return;
    const ok = await safeCopyText(previewDraft.draftText);
    if (ok) {
      setCopiedDraft(true);
      addToast('已复制回复草稿', '请自行核对后再粘贴到外部沟通渠道');
      window.setTimeout(() => setCopiedDraft(false), 1800);
    }
  };

  const primaryExecutor = contextData.used.executors[0];
  const extraExecutorCount = Math.max(0, contextData.used.executors.length - 1);
  const primaryModelSource = contextData.used.modelSources[0];

  return (
    <>
      <div className="relative flex items-center" ref={rootRef}>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          title="本次目标（进度、输出与已使用资源）"
          aria-label="本次目标"
          aria-expanded={open}
          aria-haspopup="dialog"
          data-testid="goal-context-popover-btn"
          className={`h-8 w-8 rounded-[8px] flex items-center justify-center transition-colors cursor-pointer ${
            open
              ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)] ring-1 ring-[var(--color-focus-border)]'
              : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
          }`}
        >
          <List className="w-[17px] h-[17px] stroke-[1.8]" />
        </button>

        {open && (
          <div
            role="dialog"
            aria-label="本次目标详情"
            data-testid="goal-context-popover"
            className="absolute right-0 top-full mt-2 w-[340px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-88px)] overflow-y-auto rounded-[16px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] z-50 text-[13px] whitespace-normal select-none"
          >
            {/* Section 1: 进度 */}
            <div className="p-3.5" data-testid="goal-popover-section-progress">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setProgressExpanded((v) => !v)}
                  aria-expanded={progressExpanded}
                  className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--color-text)] hover:opacity-80 transition-opacity cursor-pointer rounded-[6px] py-0.5"
                >
                  <span>进度</span>
                  {contextData.progress.totalCount > 0 && (
                    <span className="text-[11.5px] font-mono font-normal text-[var(--color-text-muted)]">
                      {contextData.progress.completedCount}/{contextData.progress.totalCount}
                    </span>
                  )}
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-[var(--color-text-muted)] transition-transform duration-150 ${
                      progressExpanded ? '' : '-rotate-90'
                    }`}
                  />
                </button>

                <button
                  type="button"
                  onClick={() => handleJump({ module: 'tasks' })}
                  title="查看任务视图"
                  aria-label="跳转到任务页面"
                  data-testid="goal-popover-progress-jump"
                  className="h-6 px-1.5 rounded-[6px] flex items-center gap-0.5 text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                >
                  <span>全部</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {progressExpanded && (
                <div className="mt-2 space-y-0.5">
                  {contextData.progress.items.length === 0 ? (
                    <div
                      data-testid="goal-popover-progress-empty"
                      className="px-2 py-1.5 text-[12px] text-[var(--color-text-muted)]"
                    >
                      当前为独立推进，还没有拆分任务
                    </div>
                  ) : (
                    contextData.progress.items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() =>
                          handleJump({
                            module: 'tasks',
                            focus: { type: 'task', id: item.id },
                          })
                        }
                        data-testid="goal-popover-task-item"
                        data-task-id={item.id}
                        className="w-full px-2 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer group"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          {renderTaskStatusIcon(item.status)}
                          <span className="text-[12.5px] text-[var(--color-text)] truncate">
                            {item.number} {item.title}
                          </span>
                        </span>
                        <span className="text-[11px] text-[var(--color-text-muted)] group-hover:text-[var(--color-text-secondary)] shrink-0 truncate max-w-[84px]">
                          {item.ownerName}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Section 2: 输出 */}
            <div
              className="p-3.5 border-t border-[var(--color-border)]"
              data-testid="goal-popover-section-outputs"
            >
              <div className="flex items-center justify-between mb-2">
                <span className="text-[13px] font-semibold text-[var(--color-text)]">输出</span>
                {contextData.outputs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleJump({ module: 'files' })}
                    className="text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
                  >
                    存证库
                  </button>
                )}
              </div>

              {contextData.outputs.length === 0 ? (
                <div
                  data-testid="goal-popover-outputs-empty"
                  className="px-2 py-1.5 text-[12px] text-[var(--color-text-muted)]"
                >
                  还没有输出
                </div>
              ) : (
                <div className="space-y-0.5">
                  {contextData.outputs.slice(0, 6).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleOutputClick(item)}
                      data-testid="goal-popover-output-item"
                      data-output-kind={item.kind}
                      className="w-full px-2 py-1.5 rounded-[8px] flex items-center justify-between gap-2.5 text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        {renderOutputIcon(item.kind)}
                        <span className="text-[12.5px] text-[var(--color-text)] truncate">
                          {item.title}
                        </span>
                      </span>
                      <span className="text-[11px] font-mono text-[var(--color-text-muted)] uppercase shrink-0">
                        {item.tag}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Section 2.5: 子智能体与变更摘要 */}
            {goalsApiBacked && (
              <div className="p-3.5 border-t border-[var(--color-border)]" data-testid="goal-popover-section-search">
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="text-[13px] font-semibold text-[var(--color-text)]">目标内搜索</span>
                  {goalSearch.state.status === 'success' && (
                    <span
                      className="text-[11px] font-mono text-[var(--color-text-muted)] shrink-0"
                      data-testid="goal-popover-search-total"
                    >
                      {goalSearch.state.total} 条
                    </span>
                  )}
                </div>
                <form
                  className="flex items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void goalSearch.search(searchInput);
                  }}
                >
                  <input
                    type="search"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="搜索消息、存证与任务"
                    aria-label="目标内搜索关键词"
                    maxLength={200}
                    data-testid="goal-popover-search-input"
                    className="min-w-0 flex-1 h-7 px-2 rounded-[6px] bg-[var(--color-surface-muted)] border border-[var(--color-border)] text-[12.5px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] select-text focus:outline-none focus:border-[var(--color-focus-border)]"
                  />
                  <button
                    type="submit"
                    disabled={goalSearch.state.status === 'loading'}
                    data-testid="goal-popover-search-submit"
                    className="h-7 px-2 rounded-[6px] bg-[var(--color-surface-muted)] border border-[var(--color-border)] text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shrink-0"
                  >
                    搜索
                  </button>
                </form>

                {goalSearch.state.status === 'loading' && (
                  <div
                    className="mt-2 px-2 py-1.5 text-[12px] text-[var(--color-text-muted)]"
                    data-testid="goal-popover-search-loading"
                  >
                    正在搜索…
                  </div>
                )}

                {goalSearch.state.status === 'error' && (
                  <div
                    className="mt-2 px-2 py-1.5 text-[12px] text-[var(--color-danger)] break-words"
                    data-testid="goal-popover-search-error"
                  >
                    {goalSearch.state.error}
                  </div>
                )}

                {goalSearch.state.status === 'success' && goalSearch.state.items.length === 0 && (
                  <div
                    className="mt-2 px-2 py-1.5 text-[12px] text-[var(--color-text-muted)]"
                    data-testid="goal-popover-search-empty"
                  >
                    没有匹配结果
                  </div>
                )}

                {goalSearch.state.items.length > 0 && (
                  <div className="mt-2 space-y-0.5">
                    {goalSearch.state.items.map((item) => {
                      const target = searchJumpTarget(item);
                      const content = (
                        <>
                          <span className="shrink-0 px-1 py-0.5 rounded-[4px] bg-[var(--color-surface-muted)] text-[10px] text-[var(--color-text-secondary)]">
                            {SEARCH_KIND_LABEL[item.kind]}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-[12.5px] text-[var(--color-text)] truncate">
                              {item.title || item.snippet}
                            </span>
                            <span className="block text-[11px] text-[var(--color-text-muted)] truncate">
                              {item.snippet}
                            </span>
                          </span>
                          {target && (
                            <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)] shrink-0" />
                          )}
                        </>
                      );
                      const itemClass = 'w-full px-2 py-1.5 rounded-[8px] flex items-center gap-2 text-left';
                      return target ? (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleJump(target)}
                          data-testid="goal-popover-search-item"
                          data-search-kind={item.kind}
                          className={`${itemClass} hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer`}
                        >
                          {content}
                        </button>
                      ) : (
                        <div
                          key={item.id}
                          data-testid="goal-popover-search-item"
                          data-search-kind={item.kind}
                          className={itemClass}
                        >
                          {content}
                        </div>
                      );
                    })}
                  </div>
                )}

                {goalSearch.state.status === 'success' && goalSearch.state.hasMore && (
                  <div
                    className="mt-1.5 px-2 text-[11px] text-[var(--color-text-muted)]"
                    data-testid="goal-popover-search-more"
                  >
                    共 {goalSearch.state.total} 条，仅显示前 {goalSearch.state.items.length} 条
                  </div>
                )}
              </div>
            )}

            {(subAgents.length > 0 || (changesSummary && changesSummary.fileCount > 0)) && (
              <div className="p-3.5 border-t border-[var(--color-border)] space-y-2.5">
                {subAgents.length > 0 && (() => {
                  const grouped = groupSubAgentsByStatus(subAgents);
                  const previewIcons = subAgents.slice(0, 3);
                  const parts: string[] = [];
                  if (grouped.completed.length > 0) parts.push(`${grouped.completed.length} 完成`);
                  if (grouped.active.length > 0) parts.push(`${grouped.active.length} 运行中`);
                  if (grouped.failed.length > 0) parts.push(`${grouped.failed.length} 失败`);
                  return (
                    <div data-testid="goal-popover-section-subagents">
                      <div className="text-[13px] font-semibold text-[var(--color-text)] mb-1">
                        子智能体
                      </div>
                      <button
                        type="button"
                        data-testid="goal-popover-subagents-btn"
                        onClick={() => {
                          setOpen(false);
                          onOpenSubAgents?.();
                        }}
                        className="w-full px-2 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span className="flex items-center -space-x-1 shrink-0">
                            {previewIcons.map((sa) => (
                              <span
                                key={sa.id}
                                className="inline-flex rounded-full ring-1 ring-[var(--color-surface-elevated)]"
                              >
                                <AgentIcon id={sa.providerId} size={16} />
                              </span>
                            ))}
                          </span>
                          <span className="text-[12.5px] text-[var(--color-text-secondary)] truncate">
                            {parts.join(' / ') || `${subAgents.length} 个子智能体`}
                          </span>
                        </span>
                        <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)] shrink-0" />
                      </button>
                    </div>
                  );
                })()}

                {changesSummary && changesSummary.fileCount > 0 && (
                  <div data-testid="goal-popover-section-changes">
                    <div className="text-[13px] font-semibold text-[var(--color-text)] mb-1">
                      变更
                    </div>
                    <button
                      type="button"
                      data-testid="goal-popover-changes-btn"
                      onClick={() => {
                        setOpen(false);
                        onOpenChanges?.();
                      }}
                      className="w-full px-2 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <FileDiff className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
                        <span className="text-[12.5px] text-[var(--color-text)]">
                          {changesSummary.fileCount} 个文件
                        </span>
                        <span className="font-mono text-[12px] tabular-nums flex items-center gap-1">
                          <span className="text-[var(--color-success)]">
                            +{changesSummary.additions}
                          </span>
                          <span className="text-[var(--color-danger)]">
                            -{changesSummary.deletions}
                          </span>
                        </span>
                      </span>
                      <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)] shrink-0" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Section 3: 本次使用 */}
            <div
              className="p-3.5 border-t border-[var(--color-border)]"
              data-testid="goal-popover-section-used"
            >
              <div className="text-[13px] font-semibold text-[var(--color-text)] mb-2">
                本次使用
              </div>

              <div className="space-y-0.5">
                {/* 1. 执行者 */}
                <button
                  type="button"
                  onClick={() =>
                    handleJump({
                      module: 'settings',
                      focus: { type: 'settingsTab', id: 'executors' },
                    })
                  }
                  data-testid="goal-popover-used-executors"
                  className="w-full px-2 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-secondary)] shrink-0">
                    <Cpu className="w-4 h-4 shrink-0" />
                    <span>执行者</span>
                  </span>
                  <span className="flex items-center gap-1.5 min-w-0">
                    {primaryExecutor ? (
                      <>
                        <AgentIcon id={primaryExecutor.providerId} size={16} />
                        <span className="text-[12px] text-[var(--color-text)] truncate max-w-[140px]">
                          {primaryExecutor.name}
                        </span>
                        {extraExecutorCount > 0 && (
                          <span className="text-[11px] font-mono text-[var(--color-text-muted)] shrink-0">
                            +{extraExecutorCount}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-[12px] text-[var(--color-text-muted)]">未指定</span>
                    )}
                  </span>
                </button>

                {/* 2. 模型来源 */}
                <button
                  type="button"
                  onClick={() =>
                    handleJump({
                      module: 'settings',
                      focus: { type: 'settingsTab', id: 'model-sources' },
                    })
                  }
                  data-testid="goal-popover-used-model-source"
                  className="w-full px-2 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-secondary)] shrink-0">
                    {primaryModelSource ? (
                      <AgentIcon id={primaryModelSource.id} size={16} />
                    ) : (
                      <Cpu className="w-4 h-4 shrink-0" />
                    )}
                    <span>模型来源</span>
                  </span>
                  <span className="text-[12px] text-[var(--color-text)] truncate max-w-[175px]">
                    {primaryModelSource
                      ? `${primaryModelSource.name} · ${primaryModelSource.sourceLabel}`
                      : '未配置来源'}
                  </span>
                </button>

                {/* 3. 文件与项目 */}
                <button
                  type="button"
                  onClick={() => handleJump({ module: 'files' })}
                  data-testid="goal-popover-used-project"
                  className="w-full px-2 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-secondary)] shrink-0">
                    <Folder className="w-4 h-4 shrink-0" />
                    <span>文件与项目</span>
                  </span>
                  <span className="text-[12px] text-[var(--color-text)] truncate max-w-[175px]">
                    {contextData.used.project.name}
                    {contextData.used.project.fileCount > 0
                      ? ` · ${contextData.used.project.fileCount} 项`
                      : ''}
                  </span>
                </button>

                {/* 4. 运行记录 */}
                <button
                  type="button"
                  onClick={() =>
                    handleJump({
                      module: 'runs',
                      focus: contextData.used.runs.primaryRunId
                        ? { type: 'run', id: contextData.used.runs.primaryRunId }
                        : undefined,
                    })
                  }
                  data-testid="goal-popover-used-runs"
                  className="w-full px-2 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-secondary)] shrink-0">
                    <PlayCircle className="w-4 h-4 shrink-0" />
                    <span>运行记录</span>
                  </span>
                  <span className="text-[12px] text-[var(--color-text)] font-mono tabular-nums truncate">
                    {contextData.used.runs.count > 0
                      ? `${contextData.used.runs.count} 次运行`
                      : '暂无运行'}
                  </span>
                </button>

                {/* 5. 用量 */}
                <button
                  type="button"
                  onClick={() =>
                    handleJump({
                      module: 'runs',
                      focus: contextData.used.usage.primaryRunId
                        ? {
                            type: 'run',
                            id: contextData.used.usage.primaryRunId,
                            subTab: 'usage',
                          }
                        : undefined,
                    })
                  }
                  data-testid="goal-popover-used-usage"
                  className="w-full px-2 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-secondary)] shrink-0">
                    <Gauge className="w-4 h-4 shrink-0" />
                    <span>用量</span>
                  </span>
                  <span className="text-[12px] text-[var(--color-text)] font-mono tabular-nums truncate">
                    {contextData.used.usage.costRmbText} · {contextData.used.usage.tokenText}
                  </span>
                </button>

                {/* 6. 工作流（仅当该目标使用了工作流时展示） */}
                {contextData.used.workflow && (
                  <button
                    type="button"
                    onClick={() =>
                      handleJump({
                        module: 'workflows',
                        focus: { type: 'workflow', id: contextData.used.workflow!.id },
                      })
                    }
                    data-testid="goal-popover-used-workflow"
                    className="w-full px-2 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-secondary)] shrink-0">
                      <GitFork className="w-4 h-4 shrink-0" />
                      <span>工作流</span>
                    </span>
                    <span className="text-[12px] text-[var(--color-text)] truncate max-w-[175px]">
                      {contextData.used.workflow.name}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Customer Reply Draft Preview Modal (Draft Only — NEVER renders a Send button) */}
      {previewDraft && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="客户回复草稿预览"
          data-testid="goal-draft-preview-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[1px] p-4"
          onClick={() => setPreviewDraft(null)}
        >
          <div
            className="w-full max-w-[560px] rounded-[16px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-[var(--color-border)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <MessageSquareText className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
                <span className="text-[14px] font-semibold text-[var(--color-text)] truncate">
                  客户回复草稿 · 预览
                </span>
                <span className="text-[11px] font-mono text-[var(--color-text-muted)] shrink-0">
                  仅草稿
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleCopyDraft}
                  className="h-7.5 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  {copiedDraft ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[var(--color-success)]" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                      <span>复制草稿</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewDraft(null)}
                  aria-label="关闭草稿预览"
                  className="w-7.5 h-7.5 rounded-[7px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto">
              {previewDraft.sensitiveMatches.length > 0 && (
                <div className="px-3 py-2 rounded-[10px] bg-[var(--color-warning-bg)] text-[var(--color-warning)] text-[12px] flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span>
                    包含需人工确认内容（{previewDraft.sensitiveMatches.join('、')}），请核实后再手动回复客户。
                  </span>
                </div>
              )}

              <div>
                <div className="text-[11.5px] font-medium text-[var(--color-text-muted)] mb-1">
                  客户原话
                </div>
                <div className="p-3 rounded-[10px] bg-[var(--color-panel)] border border-[var(--color-border)] text-[12.5px] text-[var(--color-text-secondary)] leading-relaxed">
                  {previewDraft.customerMessage}
                </div>
              </div>

              <div>
                <div className="text-[11.5px] font-medium text-[var(--color-text-muted)] mb-1">
                  建议回复内容
                </div>
                <div className="p-3.5 rounded-[10px] bg-[var(--color-surface)] border border-[var(--color-border)] text-[13px] text-[var(--color-text)] whitespace-pre-wrap leading-relaxed">
                  {previewDraft.draftText}
                </div>
              </div>

              {previewDraft.references.length > 0 && (
                <div>
                  <div className="text-[11.5px] font-medium text-[var(--color-text-muted)] mb-1">
                    参考依据
                  </div>
                  <div className="space-y-1.5">
                    {previewDraft.references.map((ref, idx) => (
                      <div
                        key={idx}
                        className="px-3 py-2 rounded-[8px] bg-[var(--color-panel)] text-[12px]"
                      >
                        <div className="font-medium text-[var(--color-text)]">{ref.title}</div>
                        <div className="text-[var(--color-text-secondary)] mt-0.5">{ref.snippet}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="pt-2 border-t border-[var(--color-border)] text-[11.5px] text-[var(--color-text-muted)]">
                为保证对外沟通安全，本平台仅生成可复制草稿，不提供自动发送功能。
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
