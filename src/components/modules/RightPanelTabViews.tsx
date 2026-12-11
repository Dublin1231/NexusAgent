import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Columns2,
  Copy,
  FileCode2,
  FileCog,
  FileDiff,
  FileText,
  FolderOpen,
  GitMerge,
  HelpCircle,
  ListTree,
  Loader2,
  MessageSquarePlus,
  MoreHorizontal,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import { AgentRun, FileDiffItem, TaskNode } from '../../types/platform';
import { useSettingsStore } from '../../stores';
import {
  ChangeScope,
  ChangeSortMode,
  GoalChangeFileItem,
  GoalOutputItem,
  GoalSubAgentItem,
  NewTabSearchResult,
  RightPanelTabKind,
  SubAgentStatus,
  filterGoalChanges,
  groupSubAgentsByStatus,
  searchNewTabItems,
  sortGoalChanges,
  summarizeGoalChanges,
} from '../../utils/sidebarHelpers';
import { AgentIcon } from '../common/AgentIcon';
import { MiddleEllipsisText } from '../common/MiddleEllipsisText';
import { DirectFileDiffGroup } from './DirectThreadComponents';
import { safeCopyText } from '../../utils/clipboard';
import {
  CHANGE_TYPE_LABELS,
  changesApi,
  parseUnifiedDiff,
  planRevert,
  resolveChangesSource,
  toApiErrorInfo,
  toRealChangeRows,
  type ApiErrorInfo,
  type RealChangeRow,
  type TaskChanges,
} from '../../services/api/changesApi';
import {
  MERGE_CONFLICT_OPTIONS,
  mergeApi,
  planMergeRequest,
  type MergeApiError,
  type MergeConflictOption,
  type MergeRequestResult,
} from '../../services/api/mergeApi';

// ============================================================================
// 1. 「任务」标签视图（原最右侧「任务拓扑与协同流」原样迁入）
// ============================================================================

export interface TasksTabViewProps {
  tasks: TaskNode[];
  focusTaskId?: string;
  onNavigateTasks: (taskId?: string) => void;
  onResolveBlocker: (taskId: string) => void;
  onToast: (title: string, desc?: string) => void;
}

export const TasksTabView: React.FC<TasksTabViewProps> = ({
  tasks,
  focusTaskId,
  onNavigateTasks,
  onResolveBlocker,
  onToast,
}) => {
  const [decisionResolved, setDecisionResolved] = useState<string | null>(null);
  const [showDecisionModal, setShowDecisionModal] = useState<boolean>(false);

  const displayedTasks = tasks.slice(0, 4);
  const blockerTask = tasks.find((t) => t.status === '已阻塞');

  return (
    <div
      data-testid="panel-view-tasks"
      className="flex-1 flex flex-col min-h-0 min-w-0 overflow-y-auto bg-[var(--color-surface)]"
    >
      <div className="h-11 px-4 border-b border-[var(--color-border)] flex items-center justify-between gap-2 shrink-0">
        <h2 className="text-[13.5px] font-semibold text-[var(--color-text)] truncate">
          任务拓扑与协同流
        </h2>
        <button
          type="button"
          onClick={() => onNavigateTasks()}
          data-testid="tasks-tab-fullscreen-btn"
          className="px-2 py-1 rounded-[6px] text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer shrink-0"
        >
          全屏看板
        </button>
      </div>

      <div className="p-4 space-y-3 min-w-0">
        {displayedTasks.map((pt) => {
          const isFocused = Boolean(focusTaskId && focusTaskId === pt.id);
          return (
            <div
              key={pt.id}
              data-testid="panel-task-card"
              data-task-id={pt.id}
              onClick={() => onNavigateTasks(pt.id)}
              className={`p-3 rounded-[12px] surface-card hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer min-w-0 ${
                isFocused
                  ? 'ring-2 ring-[var(--color-focus-border)] bg-[var(--color-panel)]'
                  : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-1 min-w-0">
                <span className="font-semibold text-[13px] text-[var(--color-text)] truncate min-w-0">
                  {pt.number} {pt.title}
                </span>
                <span className="text-[11px] font-medium text-[var(--color-text-secondary)] shrink-0">
                  {pt.status}
                </span>
              </div>
              <div className="text-[11.5px] text-[var(--color-text-secondary)] flex items-center justify-between gap-2 font-mono tabular-nums min-w-0">
                <span className="truncate min-w-0">{pt.branch}</span>
                <span className="shrink-0">
                  <span className="text-[var(--color-success)]">+{pt.additions}</span>{' '}
                  <span className="text-[var(--color-danger)]">-{pt.deletions}</span>
                </span>
              </div>
            </div>
          );
        })}

        {blockerTask && (
          <div
            data-testid="panel-task-blocker-card"
            className="p-3 rounded-[12px] shadow-[inset_0_0_0_1px_rgba(181,118,28,0.28)] bg-[var(--color-warning-bg)] min-w-0"
          >
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[var(--color-warning)] font-semibold text-[12.5px] flex items-center gap-1 min-w-0">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">任务卡点</span>
              </span>
              <button
                type="button"
                data-testid="panel-task-resolve-blocker-btn"
                onClick={() => onResolveBlocker(blockerTask.id)}
                className="text-[11.5px] font-semibold text-[var(--color-warning)] hover:underline cursor-pointer shrink-0"
              >
                一键解除
              </button>
            </div>
            <div className="text-[12px] text-[var(--color-text)] break-words">
              {blockerTask.title}
            </div>
          </div>
        )}

        <div
          data-testid="panel-task-decision-card"
          className="p-3 rounded-[12px] surface-card min-w-0"
        >
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="font-semibold text-[12.5px] text-[var(--color-text)] flex items-center gap-1 min-w-0">
              <HelpCircle className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />
              <span className="truncate">待定技术决策</span>
            </span>
            <button
              type="button"
              data-testid="panel-task-decision-toggle-btn"
              onClick={() => setShowDecisionModal((s) => !s)}
              className="text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer shrink-0"
            >
              {showDecisionModal ? '收起' : '选择'}
            </button>
          </div>
          <p className="text-[12px] text-[var(--color-text-secondary)] break-words">
            {decisionResolved
              ? `已选择: ${decisionResolved}`
              : '测试报告缺少断网存证，是否允许先集成后补齐？'}
          </p>
          {showDecisionModal && (
            <div className="mt-2 pt-2 border-t border-[var(--color-border)] space-y-1.5">
              <button
                type="button"
                data-testid="panel-task-decision-opt-allow"
                onClick={() => {
                  setDecisionResolved('允许先合并集成，同步补测试');
                  setShowDecisionModal(false);
                  onToast('技术决策已记录');
                }}
                className="w-full p-2 text-left rounded-[7px] bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)] text-[12px] cursor-pointer"
              >
                允许先集成
              </button>
              <button
                type="button"
                data-testid="panel-task-decision-opt-block"
                onClick={() => {
                  setDecisionResolved('严格阻断，必须补齐存证方可继续');
                  setShowDecisionModal(false);
                  onToast('技术决策已记录');
                }}
                className="w-full p-2 text-left rounded-[7px] bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)] text-[12px] cursor-pointer"
              >
                严格阻断
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 2. 「子智能体」标签视图（参考图二）
// ============================================================================

export interface SubAgentsTabViewProps {
  subAgents: GoalSubAgentItem[];
  onOpenTask: (taskId?: string) => void;
  onViewSubAgentChanges: (subAgentId: string) => void;
  onUpdateStatus: (subAgentId: string, nextStatus: SubAgentStatus) => void;
}

export const SubAgentsTabView: React.FC<SubAgentsTabViewProps> = ({
  subAgents,
  onOpenTask,
  onViewSubAgentChanges,
  onUpdateStatus,
}) => {
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const grouped = useMemo(() => groupSubAgentsByStatus(subAgents), [subAgents]);

  const renderRow = (sa: GoalSubAgentItem) => {
    const isExpanded = expandedId === sa.id;
    const isRunning = sa.status === 'running';
    const isPaused = sa.status === 'paused';
    const isFailed = sa.status === 'failed' || sa.status === 'stopped';

    return (
      <div
        key={sa.id}
        data-testid="subagent-row"
        data-subagent-id={sa.id}
        data-subagent-status={sa.status}
        className="rounded-[10px] transition-colors"
      >
        <button
          type="button"
          onClick={() => setExpandedId((prev) => (prev === sa.id ? null : sa.id))}
          aria-expanded={isExpanded}
          className={`w-full px-2.5 py-2 rounded-[10px] flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer ${
            isExpanded
              ? 'bg-[var(--color-panel)]'
              : 'hover:bg-[var(--color-surface-hover)]'
          }`}
        >
          <span className="flex items-center gap-2.5 min-w-0">
            <AgentIcon id={sa.providerId} size={20} />
            <span className="text-[13.5px] font-medium text-[var(--color-text)] truncate">
              {sa.name}
            </span>
            {isRunning && (
              <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-success-bg)] text-[var(--color-success)] text-[10.5px] font-medium shrink-0">
                运行中
              </span>
            )}
            {isPaused && (
              <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-warning-bg)] text-[var(--color-warning)] text-[10.5px] font-medium shrink-0">
                已暂停
              </span>
            )}
            {isFailed && (
              <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-danger-bg)] text-[var(--color-danger)] text-[10.5px] font-medium shrink-0">
                {sa.status === 'stopped' ? '已停止' : '失败'}
              </span>
            )}
          </span>
          <span className="flex items-center gap-1.5 shrink-0">
            <span className="text-[12px] text-[var(--color-text-muted)] tabular-nums">
              {sa.relativeTime}
            </span>
            <ChevronRight
              className={`w-3.5 h-3.5 text-[var(--color-text-muted)] transition-transform duration-150 ${
                isExpanded ? 'rotate-90' : ''
              }`}
            />
          </span>
        </button>

        {isExpanded && (
          <div
            data-testid="subagent-detail"
            className="mx-2 mb-2 mt-1 p-3 rounded-[10px] bg-[var(--color-panel)] border border-[var(--color-border)] space-y-2.5 text-[12px]"
          >
            <div className="grid grid-cols-[64px_1fr] gap-y-1.5 gap-x-2">
              <span className="text-[var(--color-text-muted)]">所属任务</span>
              <button
                type="button"
                data-testid="subagent-jump-task-btn"
                onClick={() => onOpenTask(sa.taskId)}
                className="text-left text-[var(--color-text)] font-medium hover:underline truncate cursor-pointer"
              >
                {sa.taskNumber ? `${sa.taskNumber} ` : ''}
                {sa.taskTitle || '当前目标'}
              </button>

              <span className="text-[var(--color-text-muted)]">执行派发</span>
              <span className="text-[var(--color-text)] truncate">
                {sa.executorName} · <span className="font-mono text-[11.5px]">{sa.model}</span>
              </span>

              <span className="text-[var(--color-text-muted)]">耗时用量</span>
              <span className="text-[var(--color-text-secondary)] font-mono tabular-nums">
                {sa.duration} · {sa.tokenUsage} · {sa.costRmb}
              </span>
            </div>

            <div className="pt-2 border-t border-[var(--color-border)] text-[var(--color-text-secondary)] leading-relaxed">
              {sa.resultSummary}
            </div>

            <div className="pt-1 flex items-center justify-between gap-2 flex-wrap">
              <button
                type="button"
                data-testid="subagent-view-changes-btn"
                onClick={() => onViewSubAgentChanges(sa.id)}
                className="h-7 px-2.5 rounded-[7px] bg-[var(--color-surface)] border border-[var(--color-border)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <FileDiff className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                <span>
                  查看变更
                  {sa.changedFileIds.length > 0 ? ` (${sa.changedFileIds.length})` : ''}
                </span>
              </button>

              {(isRunning || isPaused) && !isRealDataMode && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="subagent-pause-btn"
                    onClick={() =>
                      onUpdateStatus(sa.id, isPaused ? 'running' : 'paused')
                    }
                    className="h-7 px-2.5 rounded-[7px] bg-[var(--color-surface)] border border-[var(--color-border)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-text)] inline-flex items-center gap-1 cursor-pointer"
                  >
                    {isPaused ? (
                      <>
                        <Play className="w-3 h-3" />
                        <span>继续</span>
                      </>
                    ) : (
                      <>
                        <Pause className="w-3 h-3" />
                        <span>暂停</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    data-testid="subagent-stop-btn"
                    onClick={() => onUpdateStatus(sa.id, 'stopped')}
                    className="h-7 px-2.5 rounded-[7px] bg-[var(--color-danger-bg)] text-[var(--color-danger)] hover:opacity-90 text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Square className="w-3 h-3" />
                    <span>停止</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      data-testid="panel-view-subagents"
      className="flex-1 overflow-y-auto px-4 py-4 space-y-5 bg-[var(--color-surface)]"
    >
      {/* 段一：已开启 */}
      <section data-testid="subagents-section-active" className="space-y-1.5">
        <div className="px-2 text-[12.5px] font-medium text-[var(--color-text-secondary)] flex items-center justify-between">
          <span>已开启 · {grouped.active.length}</span>
          {!isRealDataMode && (
            <span className="text-[11px] text-[var(--color-text-muted)]">演示状态</span>
          )}
        </div>
        {grouped.active.length === 0 ? (
          <div
            data-testid="subagents-active-empty"
            className="px-2 py-2 text-[13px] text-[var(--color-text-muted)]"
          >
            没有已开启的子智能体
          </div>
        ) : (
          <div className="space-y-0.5">{grouped.active.map(renderRow)}</div>
        )}
      </section>

      {/* 段二：完成 */}
      <section data-testid="subagents-section-completed" className="space-y-1.5">
        <div className="px-2 text-[12.5px] font-medium text-[var(--color-text-secondary)]">
          完成 · {grouped.completed.length}
        </div>
        {grouped.completed.length === 0 ? (
          <div className="px-2 py-2 text-[13px] text-[var(--color-text-muted)]">
            暂无已完成的子智能体
          </div>
        ) : (
          <div className="space-y-0.5">{grouped.completed.map(renderRow)}</div>
        )}
      </section>

      {/* 段三：失败 */}
      {grouped.failed.length > 0 && (
        <section data-testid="subagents-section-failed" className="space-y-1.5">
          <div className="px-2 text-[12.5px] font-medium text-[var(--color-danger)]">
            失败 · {grouped.failed.length}
          </div>
          <div className="space-y-0.5">{grouped.failed.map(renderRow)}</div>
        </section>
      )}
    </div>
  );
};

// ============================================================================
// 3. 「变更」标签视图（参考图三）
// ============================================================================

const renderFileTypeIcon = (filePath: string) => {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx') || lower.endsWith('.ts') || lower.endsWith('.js') || lower.endsWith('.mjs')) {
    return <FileCode2 className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />;
  }
  if (lower.endsWith('.md')) {
    return <FileText className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />;
  }
  if (lower.endsWith('.toml') || lower.endsWith('.json') || lower.endsWith('.yml')) {
    return <FileCog className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />;
  }
  return <FileText className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />;
};

const SCOPE_LABELS: Record<ChangeScope, string> = {
  last_turn: '上一轮',
  all_goal: '本目标全部',
  uncommitted: '未提交',
};

interface RealChangeDiffProps {
  taskId: string;
  filePath: string;
  branch: string;
}

const RealChangeDiff: React.FC<RealChangeDiffProps> = ({ taskId, filePath, branch }) => {
  const [diff, setDiff] = useState<FileDiffItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    if (!taskId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDiff(null);
    setTruncated(false);
    changesApi
      .getChangeFile(taskId, filePath)
      .then((detail) => {
        if (cancelled) return;
        if (detail.binary) {
          setError('二进制文件已变更，无法显示文本差异');
          setLoading(false);
          return;
        }
        setDiff(
          parseUnifiedDiff(filePath, detail.patch, {
            branch,
            additions: detail.additions,
            deletions: detail.deletions,
            id: `real-diff-${taskId}-${filePath}`,
          })
        );
        setTruncated(detail.truncated);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        const info = toApiErrorInfo(err);
        setError(info.code ? `错误码 ${info.code} · ${info.message}` : info.message);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, filePath, branch]);

  if (loading) {
    return (
      <div
        data-testid="changes-diff-loading"
        className="py-2 flex items-center gap-2 text-[12px] text-[var(--color-text-muted)]"
      >
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        正在读取单文件差异…
      </div>
    );
  }
  if (error) {
    return (
      <div
        data-testid="changes-diff-error"
        className="py-2 text-[12px] text-[var(--color-danger)] whitespace-pre-wrap"
      >
        {error}
      </div>
    );
  }
  if (!diff || diff.lines.length === 0) {
    return (
      <div data-testid="changes-diff-empty" className="py-2 text-[12px] text-[var(--color-text-secondary)]">
        该文件无文本差异（可能仅权限或模式变更）
      </div>
    );
  }

  return (
    <>
      {truncated && (
        <div
          data-testid="changes-diff-truncated"
          className="mb-2 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-[11.5px] text-[var(--color-text-secondary)]"
        >
          差异超过 1 MB 或 5000 行，已按后端上限截断
        </div>
      )}
      <DirectFileDiffGroup fileDiffs={[diff]} defaultExpanded hideHeaderSummary />
    </>
  );
};

export interface ChangesTabViewProps {
  changes: GoalChangeFileItem[];
  tasks?: TaskNode[];
  revertedIds: string[];
  filterSubAgentId?: string;
  focusFileId?: string;
  focusFilePath?: string;
  focusChangeSeq?: number;
  subAgents: GoalSubAgentItem[];
  onClearSubAgentFilter: () => void;
  onRequestRevert: (fileIds: string[], label: string) => void;
  onToast: (title: string, desc?: string) => void;
}

export const ChangesTabView: React.FC<ChangesTabViewProps> = ({
  changes,
  tasks = [],
  revertedIds,
  filterSubAgentId,
  focusFileId,
  focusFilePath,
  focusChangeSeq,
  subAgents,
  onClearSubAgentFilter,
  onRequestRevert,
  onToast,
}) => {
  const [scope, setScope] = useState<ChangeScope>('last_turn');
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [sortMode, setSortMode] = useState<ChangeSortMode>('path');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [highlightedFileId, setHighlightedFileId] = useState<string | null>(null);
  const [rowMenuId, setRowMenuId] = useState<string | null>(null);
  const scopeRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);

  const [realTaskId, setRealTaskId] = useState<string | null>(null);
  const [realData, setRealData] = useState<TaskChanges | null>(null);
  const [realLoading, setRealLoading] = useState(false);
  const [realError, setRealError] = useState<ApiErrorInfo | null>(null);
  const [realReloadSeq, setRealReloadSeq] = useState(0);
  const [realRevertTarget, setRealRevertTarget] = useState<{
    filePath?: string;
    label: string;
  } | null>(null);
  const [realRevertBusy, setRealRevertBusy] = useState(false);
  const [realRevertError, setRealRevertError] = useState<string | null>(null);
  const [mergeConfirmOpen, setMergeConfirmOpen] = useState(false);
  const [mergeBusy, setMergeBusy] = useState(false);
  const [mergeResult, setMergeResult] = useState<MergeRequestResult | null>(null);
  const [mergeError, setMergeError] = useState<MergeApiError | null>(null);
  const [conflictBusy, setConflictBusy] = useState<MergeConflictOption | null>(null);

  const source = resolveChangesSource(isRealDataMode, realTaskId);
  const activeTaskId = source.mode === 'real' ? source.taskId : null;

  const taskChoices = useMemo(() => {
    const seen = new Set<string>();
    const result: TaskNode[] = [];
    for (const task of tasks) {
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      result.push(task);
    }
    return result;
  }, [tasks]);

  const realRowsSource = useMemo<RealChangeRow[]>(
    () => (realData ? toRealChangeRows(realData) : []),
    [realData]
  );

  const realMetaById = useMemo(() => {
    const map = new Map<string, RealChangeRow>();
    for (const row of realRowsSource) map.set(row.id, row);
    return map;
  }, [realRowsSource]);

  const listChanges = useMemo<GoalChangeFileItem[]>(() => {
    if (source.mode === 'demo') return changes;
    return realRowsSource.map((row) => ({
      id: row.id,
      filePath: row.filePath,
      branch: row.branch,
      additions: row.additions,
      deletions: row.deletions,
      scopes: ['last_turn', 'all_goal', 'uncommitted'],
      taskId: realData?.taskId,
      diff: {
        id: `diff-${row.id}`,
        branch: row.branch,
        filePath: row.filePath,
        additions: row.additions,
        deletions: row.deletions,
        lines: [],
      },
    }));
  }, [source.mode, changes, realRowsSource, realData?.taskId]);

  useEffect(() => {
    if (!isRealDataMode) return;
    if (realTaskId && taskChoices.some((task) => task.id === realTaskId)) return;
    const fromChange = changes.find((change) => change.taskId)?.taskId ?? null;
    const next =
      fromChange && taskChoices.some((task) => task.id === fromChange)
        ? fromChange
        : taskChoices[0]?.id ?? fromChange;
    if (next !== realTaskId) setRealTaskId(next);
  }, [isRealDataMode, realTaskId, taskChoices, changes]);

  useEffect(() => {
    if (!isRealDataMode) {
      setRealData(null);
      setRealLoading(false);
      setRealError(null);
      return;
    }
    if (!activeTaskId) {
      setRealData(null);
      setRealLoading(false);
      setRealError(null);
      return;
    }
    let cancelled = false;
    setRealLoading(true);
    setRealData(null);
    setRealError(null);
    changesApi
      .getTaskChanges(activeTaskId)
      .then((data) => {
        if (cancelled) return;
        setRealData(data);
        setRealLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setRealData(null);
        setRealError(toApiErrorInfo(err));
        setRealLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isRealDataMode, activeTaskId, realReloadSeq]);

  useEffect(() => {
    setMergeConfirmOpen(false);
    setMergeResult(null);
    setMergeError(null);
    setConflictBusy(null);
    setRealRevertTarget(null);
    setRealRevertError(null);
  }, [activeTaskId]);

  useEffect(() => {
    if (!focusFileId && !focusFilePath) return;
    const target = listChanges.find(
      (c) =>
        (focusFileId && c.id === focusFileId) ||
        (focusFilePath && c.filePath === focusFilePath)
    );
    if (!target) return;

    if (!target.scopes.includes(scope)) {
      setScope('all_goal');
    }
    setExpandedIds((prev) => (prev[target.id] ? prev : { ...prev, [target.id]: true }));
    setHighlightedFileId(target.id);

    const scrollTimer = window.setTimeout(() => {
      const rows = listRef.current?.querySelectorAll<HTMLElement>('[data-file-id]');
      if (!rows) return;
      for (const el of Array.from(rows)) {
        if (el.getAttribute('data-file-id') === target.id) {
          if (typeof el.scrollIntoView === 'function') {
            el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
          break;
        }
      }
    }, 40);
    return () => window.clearTimeout(scrollTimer);
  }, [focusFileId, focusFilePath, focusChangeSeq, listChanges]);

  const visibleChanges = useMemo(() => {
    const filtered = filterGoalChanges({
      changes: listChanges,
      scope,
      revertedIds: source.mode === 'demo' ? revertedIds : [],
      filterSubAgentId: source.mode === 'demo' ? filterSubAgentId : undefined,
    });
    return sortGoalChanges(filtered, sortMode);
  }, [listChanges, scope, revertedIds, filterSubAgentId, sortMode, source.mode]);

  const summary = useMemo(() => summarizeGoalChanges(visibleChanges), [visibleChanges]);
  const filterSubAgent = source.mode === 'demo' && filterSubAgentId
    ? subAgents.find((s) => s.id === filterSubAgentId)
    : undefined;

  const allExpanded =
    visibleChanges.length > 0 && visibleChanges.every((item) => Boolean(expandedIds[item.id]));

  const toggleAllExpanded = () => {
    if (allExpanded) {
      setExpandedIds({});
    } else {
      const next: Record<string, boolean> = {};
      for (const item of visibleChanges) next[item.id] = true;
      setExpandedIds(next);
    }
  };

  const toggleRow = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleRefresh = () => {
    if (source.mode === 'real') {
      setRealReloadSeq((value) => value + 1);
      return;
    }
    onToast('已刷新变更列表（演示数据）');
  };

  const handleRequestRevert = (filePath: string | undefined, fileIds: string[], label: string) => {
    const plan = planRevert(source.mode === 'real', filePath);
    if (plan.mode === 'demo') {
      onRequestRevert(fileIds, label);
      return;
    }
    setRealRevertError(null);
    setRealRevertTarget({ filePath, label });
  };

  const handleConfirmRealRevert = async () => {
    if (!realRevertTarget || !activeTaskId) return;
    setRealRevertBusy(true);
    setRealRevertError(null);
    try {
      const result = await changesApi.revertChange(
        activeTaskId,
        realRevertTarget.filePath === undefined
          ? { all: true }
          : { filePath: realRevertTarget.filePath }
      );
      setRealRevertTarget(null);
      onToast(
        '已撤销变更',
        result.reverted.length > 0 ? `已还原 ${result.reverted.length} 个文件` : realRevertTarget.label
      );
      setRealReloadSeq((value) => value + 1);
    } catch (err) {
      const info = toApiErrorInfo(err);
      setRealRevertError(info.code ? `错误码 ${info.code} · ${info.message}` : info.message);
    } finally {
      setRealRevertBusy(false);
    }
  };

  const handleOpenMergeConfirm = () => {
    const plan = planMergeRequest(source.mode === 'real', activeTaskId);
    if (!plan) return;
    setMergeConfirmOpen(true);
  };

  const handleConfirmMerge = async () => {
    if (!activeTaskId) return;
    setMergeBusy(true);
    setMergeError(null);
    try {
      const result = await mergeApi.requestMerge(activeTaskId);
      setMergeResult(result);
      setMergeConfirmOpen(false);
      onToast('已生成合并审批单', `${result.approvalId} · ${result.approval.status}`);
    } catch (err) {
      setMergeError(err as MergeApiError);
      setMergeConfirmOpen(false);
    } finally {
      setMergeBusy(false);
    }
  };

  const handleResolveConflict = async (option: MergeConflictOption) => {
    if (!activeTaskId || !mergeError) return;
    const mergeId =
      typeof mergeError.extra?.mergeId === 'string' ? mergeError.extra.mergeId : '';
    if (!mergeId) return;
    setConflictBusy(option);
    try {
      const result = await mergeApi.resolveConflict(activeTaskId, { mergeId, option });
      setMergeError(null);
      onToast('冲突处理已提交', result.message);
      setRealReloadSeq((value) => value + 1);
    } catch (err) {
      setMergeError(err as MergeApiError);
    } finally {
      setConflictBusy(null);
    }
  };

  const handleCopyPath = async (filePath: string) => {
    const ok = await safeCopyText(filePath);
    if (ok) onToast('已复制路径', filePath);
  };

  const mergeExtra = mergeError?.extra;
  const mergeConflicts =
    mergeExtra && Array.isArray(mergeExtra.conflicts)
      ? mergeExtra.conflicts.filter((item): item is string => typeof item === 'string')
    : [];
  const mergeErrorId =
    typeof mergeError?.extra?.mergeId === 'string' ? mergeError.extra.mergeId : '';
  const mergeExtraText = mergeError?.extra ? JSON.stringify(mergeError.extra, null, 2) : '';

  return (
    <div
      data-testid="panel-view-changes"
      className="flex-1 flex flex-col min-h-0 min-w-0 bg-[var(--color-surface)]"
    >
      {/* Top Bar: Scope Dropdown + Total Delta | Right Toolbar Icons */}
      <div className="px-3.5 py-2.5 border-b border-[var(--color-border)] flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="relative flex items-center gap-1.5" ref={scopeRef}>
          <button
            type="button"
            data-testid="changes-scope-btn"
            onClick={() => setScopeMenuOpen((v) => !v)}
            aria-expanded={scopeMenuOpen}
            className="h-8 px-3 rounded-full bg-[var(--color-panel)] border border-[var(--color-border)] hover:bg-[var(--color-surface-hover)] flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--color-text)] transition-colors cursor-pointer"
          >
            <span>{SCOPE_LABELS[scope]}</span>
            <ChevronDown className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
            <span
              data-testid="changes-total-delta"
              className="ml-1 font-mono text-[12px] tabular-nums flex items-center gap-1"
            >
              <span className="text-[var(--color-success)]">+{summary.additions}</span>
              <span className="text-[var(--color-danger)]">-{summary.deletions}</span>
            </span>
          </button>

          {scopeMenuOpen && (
            <div
              role="menu"
              data-testid="changes-scope-menu"
              className="absolute left-0 top-full mt-1.5 w-[156px] rounded-[12px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] py-1 z-40"
            >
              {(Object.keys(SCOPE_LABELS) as ChangeScope[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  role="menuitem"
                  data-testid={`changes-scope-opt-${key}`}
                  onClick={() => {
                    setScope(key);
                    setScopeMenuOpen(false);
                  }}
                  className="w-full px-3 py-1.5 text-left text-[12.5px] flex items-center justify-between text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                >
                  <span>{SCOPE_LABELS[key]}</span>
                  {scope === key && <Check className="w-3.5 h-3.5 text-[var(--color-text)]" />}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right Icon Toolbar */}
        <div className="flex items-center gap-0.5 p-0.5 rounded-full bg-[var(--color-panel)] border border-[var(--color-border)]">
          <button
            type="button"
            disabled
            title="搜索文件（未接入）"
            aria-label="搜索文件（未接入）"
            className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--color-text-muted)] opacity-45 cursor-not-allowed"
          >
            <Search className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            data-testid="changes-refresh-btn"
            title={source.mode === 'real' && realLoading ? '正在刷新变更列表' : '刷新变更列表'}
            aria-label="刷新变更列表"
            disabled={source.mode === 'real' && realLoading}
            onClick={handleRefresh}
            className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                source.mode === 'real' && realLoading ? 'animate-spin' : ''
              }`}
            />
          </button>
          <button
            type="button"
            data-testid="changes-toggle-all-btn"
            title={allExpanded ? '折叠全部差异' : '展开全部差异'}
            aria-label={allExpanded ? '折叠全部差异' : '展开全部差异'}
            onClick={toggleAllExpanded}
            className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
          >
            <ChevronsUpDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            data-testid="changes-sort-btn"
            title={sortMode === 'path' ? '当前：按路径排序（点击切换为按改动量）' : '当前：按改动量排序（点击切换为按路径）'}
            aria-label="切换排序方式"
            onClick={() => setSortMode((m) => (m === 'path' ? 'delta' : 'path'))}
            className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              sortMode === 'delta'
                ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
            }`}
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled
            title="分栏差异显示（未接入，当前仅支持统一视图）"
            aria-label="分栏差异显示（未接入）"
            className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--color-text-muted)] opacity-45 cursor-not-allowed"
          >
            <Columns2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            data-testid="changes-revert-all-btn"
            disabled={visibleChanges.length === 0}
            title="撤销当前范围全部变更"
            aria-label="撤销全部"
            onClick={() =>
              handleRequestRevert(
                undefined,
                visibleChanges.map((c) => c.id),
                `当前范围全部 ${visibleChanges.length} 个文件`
              )
            }
            className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-danger)] hover:bg-[var(--color-surface-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {source.mode === 'real' && (
        <div
          data-testid="changes-real-toolbar"
          className="px-3.5 py-2 border-b border-[var(--color-border)] bg-[var(--color-panel)]/45 space-y-2 shrink-0"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap min-w-0">
            <div className="flex items-center gap-2 text-[12px] min-w-0">
              <span className="text-[var(--color-text-secondary)] shrink-0">任务</span>
              {taskChoices.length > 1 ? (
                <select
                  data-testid="changes-task-select"
                  value={activeTaskId ?? ''}
                  onChange={(event) => setRealTaskId(event.target.value || null)}
                  className="h-7 max-w-[240px] rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[12px] text-[var(--color-text)] cursor-pointer"
                >
                  {taskChoices.map((task) => (
                    <option key={task.id} value={task.id}>
                      {task.number} {task.title}
                    </option>
                  ))}
                </select>
              ) : (
                <span data-testid="changes-task-label" className="truncate text-[var(--color-text)]">
                  {taskChoices[0]?.title || activeTaskId || '未绑定任务'}
                </span>
              )}
              {realData?.branch && (
                <span className="text-[var(--color-text-secondary)] truncate min-w-0">
                  分支 {realData.branch}
                </span>
              )}
            </div>
            <button
              type="button"
              data-testid="changes-merge-request-btn"
              disabled={!activeTaskId || !realData?.worktreeId || mergeBusy}
              onClick={handleOpenMergeConfirm}
              className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[12px] font-medium text-[var(--color-text)] flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              {mergeBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <GitMerge className="w-3.5 h-3.5" />}
              申请合并
            </button>
          </div>

          {mergeResult && (
            <div
              data-testid="merge-approval-panel"
              className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-2 text-[11.5px] text-[var(--color-text-secondary)] space-y-1"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text)] font-medium">
                  {mergeResult.approval.title}
                </span>
                <span className="shrink-0 rounded-full border border-[var(--color-border)] px-2 py-0.5">
                  {mergeResult.approval.status}
                </span>
              </div>
              <div className="font-mono text-[11px]">
                审批单 {mergeResult.approvalId} · 合并单 {mergeResult.mergeId}
              </div>
              <div>{mergeResult.approval.actionSummary}</div>
              <div>{mergeResult.approval.reason}</div>
              <div>{mergeResult.approval.validityNote}</div>
              {mergeResult.precheck && (
                <>
                  <div className="font-mono text-[11px]">
                    {mergeResult.precheck.targetBranch} @ {mergeResult.precheck.targetHead.slice(0, 8)} ←{' '}
                    {mergeResult.precheck.sourceBranch} @ {mergeResult.precheck.sourceHead.slice(0, 8)}
                  </div>
                  <div>
                    变更 {mergeResult.precheck.diff?.totalFiles ?? 0} 个文件，+
                    {mergeResult.precheck.diff?.totalAdditions ?? 0}/-
                    {mergeResult.precheck.diff?.totalDeletions ?? 0}；hooks{' '}
                    {mergeResult.precheck.hooks.entries.length} 个，读取失败{' '}
                    {mergeResult.precheck.hooks.issues.length} 处
                    {mergeResult.precheck.hooks.highRisk ? '（高危）' : ''}
                  </div>
                </>
              )}
              {mergeResult.approval.evidenceSummary.length > 0 && (
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  {mergeResult.approval.evidenceSummary.map((item) => (
                    <span key={item.label}>
                      {item.passed ? '✓' : '✗'} {item.label}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {mergeError && (
            <div
              data-testid="merge-error-panel"
              className="rounded-[8px] border border-[var(--color-danger)]/40 bg-[var(--color-danger)]/5 px-2.5 py-2 text-[11.5px] text-[var(--color-text-secondary)] space-y-1.5"
            >
              <div data-testid="merge-error-message" className="text-[var(--color-text)]">
                错误码 {mergeError.code ?? '—'} · {mergeError.message}
              </div>
              {mergeConflicts.length > 0 && (
                <div data-testid="merge-conflict-files" className="font-mono text-[11px] break-all">
                  冲突文件：{mergeConflicts.join('、')}
                </div>
              )}
              {mergeError.code === 40910 && mergeErrorId && (
                <div data-testid="merge-conflict-options" className="flex flex-wrap gap-1.5 pt-0.5">
                  {MERGE_CONFLICT_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      data-testid={`merge-conflict-option-${option.id}`}
                      title={option.description}
                      disabled={conflictBusy !== null}
                      onClick={() => handleResolveConflict(option.id)}
                      className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[11.5px] text-[var(--color-text)] cursor-pointer"
                    >
                      {conflictBusy === option.id ? '提交中…' : option.label}
                    </button>
                  ))}
                </div>
              )}
              {mergeExtraText && (
                <pre
                  data-testid="merge-error-extra"
                  className="max-h-[160px] overflow-auto rounded-[6px] bg-[var(--color-panel)] p-2 text-[10.5px] leading-relaxed font-mono whitespace-pre-wrap break-all"
                >
                  {mergeExtraText}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {/* Sub-agent Filter Chip */}
      {filterSubAgent && (
        <div
          data-testid="changes-subagent-filter-banner"
          className="px-4 py-2 border-b border-[var(--color-border)] bg-[var(--color-panel)]/70 flex items-center justify-between gap-2 text-[12px]"
        >
          <span className="text-[var(--color-text-secondary)] truncate">
            仅显示子智能体 <strong className="text-[var(--color-text)]">{filterSubAgent.name}</strong> 改动的文件（{visibleChanges.length} 个）
          </span>
          <button
            type="button"
            data-testid="changes-clear-filter-btn"
            onClick={onClearSubAgentFilter}
            className="text-[var(--color-text)] hover:underline shrink-0 cursor-pointer"
          >
            显示全部
          </button>
        </div>
      )}

      {/* File List */}
      <div
        ref={listRef}
        className="flex-1 overflow-y-auto divide-y divide-[var(--color-border)]/70"
      >
        {source.mode === 'real' && realLoading ? (
          <div
            data-testid="changes-real-loading"
            className="px-4 py-12 flex items-center justify-center gap-2 text-[13px] text-[var(--color-text-muted)]"
          >
            <Loader2 className="w-4 h-4 animate-spin" />
            正在读取变更…
          </div>
        ) : source.mode === 'real' && realError ? (
          <div
            data-testid="changes-real-error"
            className="px-4 py-10 text-center text-[13px] text-[var(--color-danger)] whitespace-pre-wrap"
          >
            {realError.code ? `错误码 ${realError.code} · ` : ''}
            {realError.message}
          </div>
        ) : visibleChanges.length === 0 ? (
          <div
            data-testid="changes-empty"
            className="px-4 py-12 text-center text-[13px] text-[var(--color-text-muted)]"
          >
            {source.mode === 'real' ? '该任务暂无变更文件' : '当前范围下暂无待查看的变更文件'}
          </div>
        ) : (
          visibleChanges.map((item) => {
            const isExpanded = Boolean(expandedIds[item.id]);
            const isFocused = highlightedFileId === item.id;
            const meta = source.mode === 'real' ? realMetaById.get(item.id) : undefined;
            const parts = item.filePath.split('/');
            const fileName = parts.pop() || item.filePath;
            const dirPath = parts.join('/');

            return (
              <div
                key={item.id}
                data-testid="changes-file-row"
                data-file-id={item.id}
                data-file-path={item.filePath}
                data-focused={isFocused ? 'true' : 'false'}
                className={`bg-[var(--color-surface)] ${
                  isFocused ? 'ring-1 ring-inset ring-[var(--color-focus-border)]/50' : ''
                }`}
              >
                <div className="px-3.5 py-2.5 flex items-center justify-between gap-2 hover:bg-[var(--color-surface-hover)]/70 transition-colors group">
                  <button
                    type="button"
                    data-testid="changes-file-toggle-btn"
                    aria-expanded={isExpanded}
                    title={meta?.oldPath ? `${meta.oldPath} → ${item.filePath}` : item.filePath}
                    onClick={() => toggleRow(item.id)}
                    className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--color-text)] rounded-[4px]"
                  >
                    {renderFileTypeIcon(item.filePath)}
                    <div className="flex items-baseline min-w-0 text-[12.5px] leading-snug">
                      {dirPath && (
                        <>
                          <MiddleEllipsisText
                            text={dirPath}
                            maxChars={22}
                            className="text-[var(--color-text-muted)] shrink min-w-0"
                          />
                          <span className="text-[var(--color-text-muted)] shrink-0">/</span>
                        </>
                      )}
                      <span className="font-medium text-[var(--color-text)] truncate shrink-0 max-w-[190px]">
                        {fileName}
                      </span>
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {meta && (
                      <span
                        data-testid="changes-type-badge"
                        className="rounded-full border border-[var(--color-border)] px-1.5 py-0.5 text-[10.5px] text-[var(--color-text-secondary)]"
                      >
                        {CHANGE_TYPE_LABELS[meta.changeType]}
                      </span>
                    )}
                    {meta?.binary ? (
                      <span
                        data-testid="changes-binary-badge"
                        className="font-mono text-[11px] text-[var(--color-text-secondary)] mr-1"
                      >
                        二进制
                      </span>
                    ) : (
                      <span className="font-mono text-[12px] tabular-nums flex items-center gap-1 mr-1">
                        <span className="text-[var(--color-success)]">+{item.additions}</span>
                        <span className="text-[var(--color-danger)]">-{item.deletions}</span>
                      </span>
                    )}

                    <button
                      type="button"
                      title="复制路径"
                      aria-label={`复制路径 ${item.filePath}`}
                      onClick={() => handleCopyPath(item.filePath)}
                      className="w-6 h-6 rounded-[6px] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      data-testid="changes-file-revert-btn"
                      title="撤销此文件"
                      aria-label={`撤销 ${fileName}`}
                      onClick={() => handleRequestRevert(item.filePath, [item.id], fileName)}
                      className="w-6 h-6 rounded-[6px] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-danger)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>

                    <div className="relative">
                      <button
                        type="button"
                        title="更多操作"
                        aria-label="文件更多操作"
                        onClick={() =>
                          setRowMenuId((prev) => (prev === item.id ? null : item.id))
                        }
                        className="w-6 h-6 rounded-[6px] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                      >
                        <MoreHorizontal className="w-3.5 h-3.5" />
                      </button>

                      {rowMenuId === item.id && (
                        <div
                          role="menu"
                          className="absolute right-0 top-full mt-1 w-[136px] rounded-[10px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] py-1 z-30"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              toggleRow(item.id);
                              setRowMenuId(null);
                            }}
                            className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                          >
                            {isExpanded ? '收起差异' : '展开差异'}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              handleCopyPath(item.filePath);
                              setRowMenuId(null);
                            }}
                            className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                          >
                            复制路径
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setRowMenuId(null);
                              handleRequestRevert(item.filePath, [item.id], fileName);
                            }}
                            className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--color-danger)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                          >
                            撤销此文件
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {isExpanded && (
                  <div
                    data-testid="changes-file-diff-expanded"
                    className="px-3.5 pb-3 pt-0.5 bg-[var(--color-panel)]/35"
                  >
                    {source.mode === 'real' && meta ? (
                      meta.binary ? (
                        <div
                          data-testid="changes-binary-notice"
                          className="py-2 text-[12px] text-[var(--color-text-secondary)]"
                        >
                          二进制文件已变更，无法显示文本差异
                        </div>
                      ) : (
                        <RealChangeDiff
                          taskId={realData?.taskId ?? activeTaskId ?? ''}
                          filePath={item.filePath}
                          branch={item.branch}
                        />
                      )
                    ) : (
                      <DirectFileDiffGroup fileDiffs={[item.diff]} defaultExpanded hideHeaderSummary />
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <RevertConfirmDialog
        isOpen={source.mode === 'real' && Boolean(realRevertTarget)}
        isRealDataMode
        targetLabel={realRevertTarget?.label || ''}
        busy={realRevertBusy}
        error={realRevertError}
        onCancel={() => {
          if (realRevertBusy) return;
          setRealRevertTarget(null);
          setRealRevertError(null);
        }}
        onConfirm={handleConfirmRealRevert}
      />

      <MergeConfirmDialog
        isOpen={source.mode === 'real' && mergeConfirmOpen}
        taskId={activeTaskId || ''}
        taskTitle={taskChoices.find((task) => task.id === activeTaskId)?.title || ''}
        branch={realData?.branch || ''}
        targetRef={realData?.baseRef || ''}
        fileCount={realData?.totalFiles ?? visibleChanges.length}
        additions={realData?.totalAdditions ?? summary.additions}
        deletions={realData?.totalDeletions ?? summary.deletions}
        busy={mergeBusy}
        onCancel={() => {
          if (mergeBusy) return;
          setMergeConfirmOpen(false);
        }}
        onConfirm={handleConfirmMerge}
      />
    </div>
  );
};

// ============================================================================
// 4. 「新标签页」视图（参考图五，同时用于 0 标签空态与「+」新建标签页）
// ============================================================================

export interface NewTabViewProps {
  outputs: GoalOutputItem[];
  changes: GoalChangeFileItem[];
  tasks: TaskNode[];
  subAgents: GoalSubAgentItem[];
  openKinds: Set<RightPanelTabKind>;
  onSelectSearchResult: (result: NewTabSearchResult) => void;
  onOpenOutput: (output: GoalOutputItem) => void;
  onOpenCard: (cardId: 'tasks' | 'subagents' | 'changes' | 'sidechat' | 'terminal') => void;
}

export const NewTabView: React.FC<NewTabViewProps> = ({
  outputs,
  changes,
  tasks,
  subAgents,
  openKinds,
  onSelectSearchResult,
  onOpenOutput,
  onOpenCard,
}) => {
  const { isRealDataMode, devSpecsVisible } = useSettingsStore((s) => ({
    isRealDataMode: s.isRealDataMode,
    devSpecsVisible: s.devSpecsVisible,
  }));
  const demoControlsVisible = !isRealDataMode || devSpecsVisible;
  const [query, setQuery] = useState('');
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const searchResults = useMemo(
    () =>
      searchNewTabItems({
        query,
        outputs,
        changes,
        tasks,
        subAgents,
      }),
    [query, outputs, changes, tasks, subAgents]
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && searchResults.length > 0) {
      e.preventDefault();
      onSelectSearchResult(searchResults[0]);
    }
  };

  const cards: {
    id: 'files' | 'tasks' | 'subagents' | 'changes' | 'sidechat' | 'terminal';
    label: string;
    hint?: string;
    icon: React.ReactNode;
    isOpen: boolean;
  }[] = [
    {
      id: 'files',
      label: '文件',
      icon: <FolderOpen className="w-4 h-4 text-[var(--color-text-secondary)]" />,
      isOpen: openKinds.has('output') || openKinds.has('evidence'),
    },
    {
      id: 'tasks',
      label: '任务',
      icon: <ListTree className="w-4 h-4 text-[var(--color-text-secondary)]" />,
      isOpen: openKinds.has('tasks'),
    },
    {
      id: 'subagents',
      label: '子智能体',
      icon: <Bot className="w-4 h-4 text-[var(--color-text-secondary)]" />,
      isOpen: openKinds.has('subagents'),
    },
    {
      id: 'changes',
      label: '变更',
      icon: <FileDiff className="w-4 h-4 text-[var(--color-text-secondary)]" />,
      isOpen: openKinds.has('changes'),
    },
    ...(demoControlsVisible
      ? [
          {
            id: 'sidechat' as const,
            label: '侧边聊天',
            hint: '演示',
            icon: <MessageSquarePlus className="w-4 h-4 text-[var(--color-text-secondary)]" />,
            isOpen: openKinds.has('sidechat'),
          },
        ]
      : []),
    {
      id: 'terminal',
      label: '终端',
      hint: '只读',
      icon: <Terminal className="w-4 h-4 text-[var(--color-text-secondary)]" />,
      isOpen: openKinds.has('terminal'),
    },
  ];

  return (
    <div
      data-testid="panel-newtab"
      className="flex-1 overflow-y-auto px-6 pt-12 pb-8 bg-[var(--color-surface)]"
    >
      <div className="max-w-[540px] mx-auto space-y-7">
        {/* Large Rounded Search Box */}
        <div className="relative">
          <Search className="w-4 h-4 text-[var(--color-text-muted)] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            data-testid="panel-newtab-search-input"
            placeholder="搜索文件、任务或子智能体"
            aria-label="搜索文件、任务或子智能体"
            className="w-full h-11 pl-11 pr-9 rounded-full bg-[var(--color-surface)] border border-[var(--color-border)] shadow-[0_2px_10px_rgba(0,0,0,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.22)] text-[13.5px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-focus-border)] transition-colors"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
              className="w-6 h-6 rounded-full hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-muted)] absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Live Search Matches */}
          {query.trim().length > 0 && (
            <div
              data-testid="panel-newtab-search-results"
              className="mt-2 rounded-[14px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] py-1.5 overflow-hidden"
            >
              {searchResults.length === 0 ? (
                <div className="px-4 py-4 text-center text-[12.5px] text-[var(--color-text-muted)]">
                  未找到与「{query.trim()}」匹配的文件、任务或子智能体
                </div>
              ) : (
                searchResults.map((res) => (
                  <button
                    key={res.id}
                    type="button"
                    data-testid="panel-newtab-search-item"
                    onClick={() => onSelectSearchResult(res)}
                    className="w-full px-3.5 py-2 text-left flex items-center justify-between gap-2.5 hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-[var(--color-text)] truncate">
                        {res.title}
                      </div>
                      <div className="text-[11.5px] text-[var(--color-text-muted)] truncate">
                        {res.subtitle}
                      </div>
                    </div>
                    {res.tag && (
                      <span className="text-[11px] font-mono text-[var(--color-text-secondary)] shrink-0">
                        {res.tag}
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* Open Section */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium text-[var(--color-text-secondary)]">
              打开
            </span>
            <div className="relative">
              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                aria-label="打开区域选项"
                className="w-7 h-7 rounded-[7px] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>
              {menuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-full mt-1 w-28 rounded-[10px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] py-1 z-30"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setQuery('');
                      setFilePickerOpen(false);
                      setMenuOpen(false);
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                  >
                    重置
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {cards.map((card) => (
              <button
                key={card.id}
                type="button"
                data-testid={`panel-newtab-card-${card.id}`}
                onClick={() => {
                  if (card.id === 'files') {
                    setFilePickerOpen((v) => !v);
                  } else {
                    onOpenCard(card.id);
                  }
                }}
                className={`relative p-3.5 rounded-[14px] text-left flex flex-col justify-between gap-2.5 min-h-[82px] transition-colors cursor-pointer border ${
                  card.id === 'files' && filePickerOpen
                    ? 'bg-[var(--color-surface-muted)] border-[var(--color-focus-border)]'
                    : 'bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)] border-transparent'
                }`}
              >
                {card.isOpen && (
                  <span
                    aria-label="已打开"
                    data-testid={`panel-newtab-card-dot-${card.id}`}
                    className="absolute top-2.5 right-2.5 w-2 h-2 rounded-full bg-[var(--color-success)]"
                  />
                )}
                <div className="flex items-center justify-between">
                  {card.icon}
                  {card.hint && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-[4px] bg-[var(--color-surface)] text-[var(--color-text-muted)] border border-[var(--color-border)]">
                      {card.hint}
                    </span>
                  )}
                </div>
                <span className="text-[13px] font-medium text-[var(--color-text)]">
                  {card.label}
                </span>
              </button>
            ))}
          </div>

          {/* Inline File Picker when 「文件」 card is clicked */}
          {filePickerOpen && (
            <div
              data-testid="panel-newtab-file-picker"
              className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)]/60 p-2.5 space-y-1.5"
            >
              <div className="px-2 py-0.5 flex items-center justify-between text-[11.5px] font-medium text-[var(--color-text-secondary)]">
                <span>选择当前目标输出或项目文件</span>
                <button
                  type="button"
                  onClick={() => setFilePickerOpen(false)}
                  className="text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer"
                >
                  收起
                </button>
              </div>
              {outputs.length === 0 ? (
                <div className="px-2 py-3 text-center text-[12px] text-[var(--color-text-muted)]">
                  当前目标还没有输出文件
                </div>
              ) : (
                <div className="space-y-0.5 max-h-[220px] overflow-y-auto">
                  {outputs.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      data-testid="panel-newtab-file-option"
                      onClick={() => onOpenOutput(item)}
                      className="w-full px-2.5 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left hover:bg-[var(--color-surface)] transition-colors cursor-pointer"
                    >
                      <span className="text-[12.5px] text-[var(--color-text)] truncate">
                        {item.title}
                      </span>
                      <span className="text-[11px] font-mono text-[var(--color-text-muted)] shrink-0">
                        {item.tag}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 5. 「侧边聊天」占位标签（明确标注「演示」，输入框可用、回复为本地 mock）
// ============================================================================

export const SideChatTabView: React.FC<{ goalTitle: string }> = ({ goalTitle }) => {
  const [messages, setMessages] = useState<{ id: string; role: 'user' | 'assistant'; text: string }[]>([
    {
      id: 'sc-welcome',
      role: 'assistant',
      text: `这是围绕目标「${goalTitle}」的侧边追问窗口（演示占位）。输入问题后将返回本地模拟回复，不会改动主对话记录。`,
    },
  ]);
  const [input, setInput] = useState('');

  const handleSend = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    const userId = `sc-u-${Date.now()}`;
    const replyId = `sc-a-${Date.now() + 1}`;
    setMessages((prev) => [
      ...prev,
      { id: userId, role: 'user', text: trimmed },
      {
        id: replyId,
        role: 'assistant',
        text: `（演示回复）已结合「${goalTitle}」记录你的追问：「${trimmed}」。真实模型接入后将在此基于当前目标上下文直接作答。`,
      },
    ]);
    setInput('');
  };

  return (
    <div
      data-testid="panel-view-sidechat"
      className="flex-1 flex flex-col min-h-0 bg-[var(--color-surface)]"
    >
      <div className="px-4 py-2.5 border-b border-[var(--color-border)] flex items-center justify-between shrink-0">
        <span className="text-[13px] font-medium text-[var(--color-text)] truncate">
          侧边聊天 · {goalTitle}
        </span>
        <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-panel)] border border-[var(--color-border)] text-[11px] text-[var(--color-text-muted)] shrink-0">
          演示
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {messages.map((m) => (
          <div
            key={m.id}
            className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[85%] px-3 py-2 rounded-[12px] text-[13px] leading-relaxed ${
                m.role === 'user'
                  ? 'bg-[var(--color-text)] text-[var(--color-surface)]'
                  : 'bg-[var(--color-panel)] text-[var(--color-text)] border border-[var(--color-border)]'
              }`}
            >
              {m.text}
            </div>
          </div>
        ))}
      </div>

      <div className="p-3 border-t border-[var(--color-border)] shrink-0">
        <div className="flex items-center gap-2 rounded-[12px] bg-[var(--color-panel)] border border-[var(--color-border)] px-3 py-1.5">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSend();
              }
            }}
            data-testid="sidechat-input"
            placeholder="就本目标继续追问（演示）…"
            className="flex-1 bg-transparent text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none"
          />
          <button
            type="button"
            onClick={handleSend}
            disabled={!input.trim()}
            aria-label="发送侧边消息"
            className="w-7 h-7 rounded-[7px] bg-[var(--color-text)] text-[var(--color-surface)] flex items-center justify-center disabled:opacity-40 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 6. 「运行日志」只读标签（取现有运行记录输出，明确标注「只读」，非可交互终端）
// ============================================================================

export const ReadOnlyLogsTabView: React.FC<{
  runs: AgentRun[];
  onOpenRunsPage: () => void;
}> = ({ runs, onOpenRunsPage }) => {
  const activeRun = runs[0];

  return (
    <div
      data-testid="panel-view-terminal"
      className="flex-1 flex flex-col min-h-0 bg-[var(--color-surface)]"
    >
      <div className="px-4 py-2.5 border-b border-[var(--color-border)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Terminal className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
          <span className="text-[13px] font-medium text-[var(--color-text)] truncate">
            {activeRun ? activeRun.title : '运行日志'}
          </span>
          <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-panel)] border border-[var(--color-border)] text-[11px] text-[var(--color-text-muted)] shrink-0">
            只读
          </span>
        </div>
        <button
          type="button"
          onClick={onOpenRunsPage}
          className="text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] shrink-0 cursor-pointer"
        >
          查看全部运行
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-2.5 font-mono text-[12px]">
        <div className="px-3 py-2 rounded-[8px] bg-[var(--color-panel)] text-[var(--color-text-muted)] text-[11.5px] font-sans">
          当前为只读运行日志视图，取自现有运行记录输出，不接入交互式 Shell。
        </div>

        {!activeRun ? (
          <div className="py-8 text-center text-[var(--color-text-muted)] font-sans text-[13px]">
            暂无运行日志记录
          </div>
        ) : (
          activeRun.steps.map((step) => (
            <div
              key={step.id}
              className="p-3 rounded-[10px] bg-[var(--color-panel)] border border-[var(--color-border)] space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2 text-[11.5px]">
                <span className="font-semibold text-[var(--color-text)]">
                  [{step.timestamp}] {step.title}
                </span>
                <span className="text-[var(--color-text-muted)]">{step.duration}</span>
              </div>
              {step.command && (
                <div className="text-[var(--color-text-secondary)]">$ {step.command}</div>
              )}
              {step.commandOutput && step.commandOutput.length > 0 ? (
                <pre className="text-[11.5px] leading-relaxed text-[var(--color-text-secondary)] whitespace-pre-wrap break-words">
                  {step.commandOutput.join('\n')}
                </pre>
              ) : (
                <div className="text-[var(--color-text-secondary)]">{step.outputSummary || step.description}</div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};

// ============================================================================
// 7. 撤销确认弹窗（应用内对话框，禁用 window.confirm）
// ============================================================================

export interface RevertConfirmDialogProps {
  isOpen: boolean;
  targetLabel: string;
  isRealDataMode?: boolean;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export const RevertConfirmDialog: React.FC<RevertConfirmDialogProps> = ({
  isOpen,
  targetLabel,
  isRealDataMode = false,
  busy = false,
  error,
  onCancel,
  onConfirm,
}) => {
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="确认撤销变更"
      data-testid="revert-confirm-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[380px] rounded-[16px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] p-5 space-y-4"
      >
        <div className="space-y-1.5">
          <h3 className="text-[15px] font-semibold text-[var(--color-text)]">确认撤销变更</h3>
          <p className="text-[13px] text-[var(--color-text-secondary)] leading-relaxed">
            {isRealDataMode
              ? `撤销后该文件的改动会还原并生成快照提交，是否继续？（目标：${targetLabel}）`
              : `撤销后该文件的改动会还原，是否继续？（目标：${targetLabel}，当前为演示数据）`}
          </p>
          {error && (
            <p
              data-testid="revert-confirm-error"
              className="text-[12.5px] text-[var(--color-danger)] whitespace-pre-wrap"
            >
              {error}
            </p>
          )}
        </div>
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            data-testid="revert-cancel-btn"
            onClick={onCancel}
            disabled={busy}
            className="h-8 px-3.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[12.5px] font-medium text-[var(--color-text)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="revert-confirm-btn"
            onClick={onConfirm}
            disabled={busy}
            className="h-8 px-3.5 rounded-[8px] bg-[var(--color-danger)] text-white hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed text-[12.5px] font-medium cursor-pointer"
          >
            {busy ? '撤销中…' : '确认撤销'}
          </button>
        </div>
      </div>
    </div>
  );
};

export interface MergeConfirmDialogProps {
  isOpen: boolean;
  taskId: string;
  taskTitle: string;
  branch: string;
  targetRef: string;
  fileCount: number;
  additions: number;
  deletions: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export const MergeConfirmDialog: React.FC<MergeConfirmDialogProps> = ({
  isOpen,
  taskId,
  taskTitle,
  branch,
  targetRef,
  fileCount,
  additions,
  deletions,
  busy,
  onCancel,
  onConfirm,
}) => {
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="确认申请合并"
      data-testid="merge-confirm-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onCancel}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-[440px] rounded-[16px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-[var(--shadow-elevated)] p-5 space-y-4"
      >
        <div className="space-y-2">
          <h3 className="text-[15px] font-semibold text-[var(--color-text)]">确认申请合并</h3>
          <p className="text-[13px] text-[var(--color-text-secondary)] leading-relaxed">
            本次确认会立即执行合并预检并生成合并审批单；预检通过后审批单进入待审批，审批通过后由平台执行合并。
          </p>
          <div className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[12px] text-[var(--color-text-secondary)] space-y-1">
            <div className="text-[var(--color-text)]">
              {taskTitle || '未命名任务'} <span className="font-mono text-[11px]">{taskId}</span>
            </div>
            <div className="font-mono text-[11.5px] break-all">
              {branch || '—'} → {targetRef || '—'}
            </div>
            <div>
              变更 {fileCount} 个文件，+{additions}/-{deletions}
            </div>
            <div>预检覆盖目标分支 HEAD、worktree 清洁度、merge-tree 冲突与 hooks 三来源。</div>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            data-testid="merge-confirm-cancel-btn"
            onClick={onCancel}
            disabled={busy}
            className="h-8 px-3.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[12.5px] font-medium text-[var(--color-text)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="merge-confirm-submit-btn"
            onClick={onConfirm}
            disabled={busy}
            className="h-8 px-3.5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed text-[12.5px] font-medium cursor-pointer flex items-center gap-1.5"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {busy ? '预检中…' : '确认申请合并'}
          </button>
        </div>
      </div>
    </div>
  );
};
