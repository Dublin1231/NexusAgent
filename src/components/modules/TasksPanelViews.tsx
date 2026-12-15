import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileText,
  GitBranch,
  GitCommit,
  GitFork,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Search,
  User,
  Zap,
} from 'lucide-react';
import { AgentRun, Conversation, EvidenceFile, TaskNode } from '../../types/platform';
import { getTaskContextualAction } from '../../utils/workbenchHelpers';
import { usePlatformStores } from '../../stores';
import {
  TaskDetailSegment,
  TasksPanelTabKind,
  buildTaskDependencyLayers,
  buildTaskProgress,
  deriveTaskCommits,
  deriveTaskDeliverables,
  deriveTaskLogs,
  formatTaskCommitsBoundary,
  formatTaskProgress,
  getTaskStateAction,
  searchTasksItems,
  type TaskDerivedCommit,
  type TaskDerivedDeliverable,
  type TaskDerivedLog,
} from '../../utils/tasksPanelHelpers';
import { UnifiedStatusIcon } from './DirectThreadComponents';
import {
  tasksApi,
  type TaskDeliverablesResult,
  type TaskDetailDto,
  type TaskStateAction,
} from '../../services/api/tasksApi';
import {
  runsApi,
  type RunListItemDto,
  type RunStepItemDto,
} from '../../services/api/runsApi';

export function renderTaskStatusBadge(status: TaskNode['status']): React.ReactNode {
  const colorClass =
    status === '已完成'
      ? 'text-[var(--color-success)]'
      : status === '已阻塞'
      ? 'text-[var(--color-danger)]'
      : status === '待审批'
      ? 'text-[var(--color-warning)]'
      : 'text-[var(--color-text-secondary)]';
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap ${colorClass}`}
    >
      <UnifiedStatusIcon status={status} />
      <span>{status}</span>
    </span>
  );
}

export function renderTaskTabIcon(kind: TasksPanelTabKind, status?: TaskNode['status']): React.ReactNode {
  if (kind === 'newtab') {
    return <Search className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-secondary)]" />;
  }
  if (kind === 'filter_all') {
    return <ClipboardList className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-secondary)]" />;
  }
  if (kind === 'filter_blocked') {
    return <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[var(--color-danger)]" />;
  }
  if (kind === 'filter_in_progress') {
    return <Loader2 className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-secondary)]" />;
  }
  if (kind === 'dependency_graph') {
    return <GitFork className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-secondary)]" />;
  }
  if (status) {
    return <UnifiedStatusIcon status={status} />;
  }
  return <ClipboardList className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-secondary)]" />;
}

async function loadAllRunSteps(runId: string): Promise<RunStepItemDto[]> {
  const items: RunStepItemDto[] = [];
  let afterSeq = 0;
  for (;;) {
    const page = await runsApi.getRunSteps(runId, { afterSeq, limit: 100 });
    items.push(...page.items);
    if (!page.hasMore) return items;
    afterSeq = page.nextAfterSeq;
  }
}

async function loadAllTaskRuns(taskId: string): Promise<RunListItemDto[]> {
  const items: RunListItemDto[] = [];
  let page = 1;
  for (;;) {
    const result = await runsApi.listRuns({
      taskId,
      page,
      pageSize: 100,
      order: 'desc',
      sort: 'queuedAt',
    });
    items.push(...result.items);
    if (!result.hasMore) return items;
    page = result.page + 1;
  }
}

function buildRealRunLogs(
  runs: RunListItemDto[],
  stepsByRun: Record<string, RunStepItemDto[]>
): TaskDerivedLog[] {
  return runs.flatMap((run) => {
    const steps = stepsByRun[run.id] ?? [];
    if (steps.length > 0) {
      return steps.map((step) => ({
        id: `run:${run.id}:step:${step.seq}`,
        author: run.executorName || run.adapterId,
        time: step.endedAt || step.startedAt || run.queuedAt,
        content: step.command
          ? `${step.title} — ${step.command}`
          : step.title,
        status:
          step.status === 'completed'
            ? 'success'
            : step.status === 'failed'
            ? 'warning'
            : step.status === 'running'
            ? 'running'
            : 'info',
        runId: run.id,
      }));
    }
    return [
      {
        id: `run:${run.id}`,
        author: run.executorName || run.adapterId,
        time: run.endedAt || run.startedAt || run.queuedAt,
        content: [
          run.status,
          run.outcome,
          run.failureReason ? `失败原因：${run.failureReason}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
        status:
          run.outcome === 'succeeded'
            ? 'success'
            : run.outcome === 'failed' || run.outcome === 'timeout'
            ? 'warning'
            : run.status === '运行中'
            ? 'running'
            : 'info',
        runId: run.id,
      },
    ];
  });
}

function formatBytes(sizeBytes: number | null): string {
  if (sizeBytes === null) return '—';
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface TaskDetailTabViewProps {
  task: TaskNode;
  evidenceFiles: EvidenceFile[];
  runs: AgentRun[];
  conversations: Conversation[];
  devSpecsVisible: boolean;
  onPrimaryAction: (task: TaskNode) => void;
  onResolveBlocker: (taskId: string) => void;
  onTaskStateAction: (
    taskId: string,
    action: TaskStateAction,
    expectedVersion?: number
  ) => void;
  onAdvanceStatus: (taskId: string, nextStatus?: TaskNode['status']) => void;
  onOpenFullModal: (task: TaskNode) => void;
  onNavigateToEntity: (
    module: 'chat' | 'tasks' | 'files' | 'runs' | 'workflows' | 'inbox' | 'settings',
    entityId?: string
  ) => void;
  onNotify: (title: string, desc?: string, variant?: 'success' | 'warning' | 'danger') => void;
  moreMenuOpen: boolean;
  setMoreMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

export const TaskDetailTabView: React.FC<TaskDetailTabViewProps> = ({
  task,
  evidenceFiles,
  runs,
  conversations,
  devSpecsVisible,
  onPrimaryAction,
  onResolveBlocker,
  onTaskStateAction,
  onAdvanceStatus,
  onOpenFullModal,
  onNavigateToEntity,
  onNotify,
  moreMenuOpen,
  setMoreMenuOpen,
}) => {
  const { goalsStore: goalsApiBacked, runsStore: runsApiBacked } =
    usePlatformStores().apiBackedStores;
  const detailApiBacked = goalsApiBacked && runsApiBacked;
  const [segment, setSegment] = useState<TaskDetailSegment>('detail');
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [realTask, setRealTask] = useState<TaskDetailDto | null>(null);
  const [realCommits, setRealCommits] = useState<Awaited<
    ReturnType<typeof tasksApi.getTaskCommits>
  > | null>(null);
  const [realDeliverables, setRealDeliverables] =
    useState<TaskDeliverablesResult | null>(null);
  const [realRuns, setRealRuns] = useState<RunListItemDto[]>([]);
  const [realStepsByRun, setRealStepsByRun] = useState<
    Record<string, RunStepItemDto[]>
  >({});
  const [realLoading, setRealLoading] = useState(false);
  const [realError, setRealError] = useState<string | null>(null);
  const [deliverablesLoadingMore, setDeliverablesLoadingMore] = useState(false);

  useEffect(() => {
    setSegment('detail');
    setMoreMenuOpen(false);
  }, [task.id, setMoreMenuOpen]);

  useEffect(() => {
    if (!detailApiBacked) {
      setRealTask(null);
      setRealCommits(null);
      setRealDeliverables(null);
      setRealRuns([]);
      setRealStepsByRun({});
      setRealError(null);
      setRealLoading(false);
      return;
    }

    let active = true;
    setRealTask(null);
    setRealCommits(null);
    setRealDeliverables(null);
    setRealRuns([]);
    setRealStepsByRun({});
    setRealLoading(true);
    setRealError(null);
    setDeliverablesLoadingMore(false);
    Promise.all([
      tasksApi.getTask(task.id),
      tasksApi.getTaskCommits(task.id, 50),
      tasksApi.getTaskDeliverables(task.id, { page: 1, pageSize: 20 }),
      loadAllTaskRuns(task.id),
    ])
      .then(async ([detail, commits, deliverables, realRuns]) => {
        const stepEntries = await Promise.all(
          realRuns.map(async (run) => [run.id, await loadAllRunSteps(run.id)] as const)
        );
        if (!active) return;
        setRealTask(detail);
        setRealCommits(commits);
        setRealDeliverables(deliverables);
        setRealRuns(realRuns);
        setRealStepsByRun(Object.fromEntries(stepEntries));
        setRealLoading(false);
      })
      .catch((error: { message?: string }) => {
        if (!active) return;
        setRealError(error.message || '读取任务真实数据失败');
        setRealLoading(false);
      });

    return () => {
      active = false;
    };
  }, [detailApiBacked, task.id, task.version]);

  const loadMoreDeliverables = useCallback(async () => {
    if (
      !detailApiBacked ||
      !realDeliverables?.hasMore ||
      deliverablesLoadingMore
    ) {
      return;
    }
    setDeliverablesLoadingMore(true);
    try {
      const nextPage = await tasksApi.getTaskDeliverables(task.id, {
        page: realDeliverables.page + 1,
        pageSize: realDeliverables.pageSize,
        sort: 'updatedAt',
        order: 'desc',
      });
      setRealDeliverables((prev) => ({
        ...nextPage,
        items: [...(prev?.items ?? []), ...nextPage.items],
      }));
    } catch (error) {
      const apiError = error as { message?: string };
      setRealError(apiError.message || '读取交付物下一页失败');
    } finally {
      setDeliverablesLoadingMore(false);
    }
  }, [deliverablesLoadingMore, detailApiBacked, realDeliverables, task.id]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [moreMenuOpen, setMoreMenuOpen]);

  const currentTask = realTask ?? task;
  const demoDeliverables = useMemo(
    () => deriveTaskDeliverables(task, evidenceFiles, conversations),
    [task, evidenceFiles, conversations]
  );
  const deliverables = useMemo<TaskDerivedDeliverable[]>(() => {
    if (!detailApiBacked) return demoDeliverables;
    return (realDeliverables?.items ?? []).map((item) => ({
      id: item.id,
      name: item.name,
      type: item.type,
      status: item.status,
      size: formatBytes(item.sizeBytes),
      evidenceId: item.id,
    }));
  }, [demoDeliverables, detailApiBacked, realDeliverables]);
  const demoCommits = useMemo(
    () => deriveTaskCommits(task, evidenceFiles),
    [task, evidenceFiles]
  );
  const commits = useMemo<TaskDerivedCommit[]>(() => {
    if (!detailApiBacked) return demoCommits;
    return (realCommits?.items ?? []).map((item) => ({
      id: item.hash,
      hash: item.shortHash,
      branch: currentTask.branch,
      message: item.subject,
      author: item.authorName,
      timestamp: item.authoredAt,
      evidenceId: undefined,
    }));
  }, [currentTask.branch, demoCommits, detailApiBacked, realCommits]);
  const demoLogs = useMemo(
    () => deriveTaskLogs(task, runs, evidenceFiles),
    [task, runs, evidenceFiles]
  );
  const logs = useMemo(
    () => (detailApiBacked ? buildRealRunLogs(realRuns, realStepsByRun) : demoLogs),
    [demoLogs, detailApiBacked, realRuns, realStepsByRun]
  );
  const ctxAction = useMemo(() => getTaskContextualAction(currentTask), [currentTask]);
  const taskStateAction = useMemo(
    () => getTaskStateAction(currentTask),
    [currentTask]
  );
  const realProgress = useMemo(
    () => (detailApiBacked ? buildTaskProgress(realRuns, realStepsByRun) : null),
    [detailApiBacked, realRuns, realStepsByRun]
  );
  const commitsBoundary = formatTaskCommitsBoundary(realCommits);

  const relatedRunId = useMemo(() => {
    if (detailApiBacked) return realRuns[0]?.id ?? '';
    const matched = runs.find((r) => r.taskId === task.id || r.branch === task.branch);
    return matched?.id || (task.id === 'task-3b' ? 'run-2' : 'run-1');
  }, [detailApiBacked, realRuns, runs, task]);

  const relatedEvidenceId = useMemo(() => {
    if (detailApiBacked) return deliverables[0]?.evidenceId ?? '';
    const matched = evidenceFiles.find((ef) => ef.taskId === task.id);
    return matched?.id || 'ev-5';
  }, [deliverables, evidenceFiles, detailApiBacked, task.id]);

  return (
    <div
      className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--color-surface)] select-text"
      data-testid="tasks-panel-detail"
      data-task-id={task.id}
    >
      {/* Task Header */}
      <div className="px-4 pt-3.5 pb-3 border-b border-[var(--color-border)] bg-[var(--color-surface)] shrink-0 space-y-2.5">
        <div className="flex items-start justify-between gap-2.5">
          <h2 className="text-[15px] font-semibold text-[var(--color-text)] leading-snug min-w-0">
            <span className="font-mono text-[13px] text-[var(--color-text-secondary)] mr-1.5">
              {currentTask.number}
            </span>
            <span>{currentTask.title}</span>
          </h2>
          <div className="shrink-0 pt-0.5">{renderTaskStatusBadge(currentTask.status)}</div>
        </div>

        {/* Owner + Branch meta line */}
        <div className="flex items-center flex-wrap gap-x-3 gap-y-1 text-[12px] text-[var(--color-text-secondary)]">
          <span className="inline-flex items-center gap-1">
            <User className="w-3.5 h-3.5 shrink-0" />
            <span>{currentTask.ownerName}</span>
          </span>
          <span className="inline-flex items-center gap-1 font-mono min-w-0 max-w-full">
            <GitBranch className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{currentTask.branch}</span>
          </span>
        </div>

        {realLoading && (
          <div className="text-[11.5px] text-[var(--color-text-secondary)]">正在读取任务真实数据…</div>
        )}
        {realError && (
          <div
            data-testid="tasks-panel-real-error"
            className="px-2.5 py-1.5 rounded-[7px] bg-[var(--color-danger-bg)] text-[11.5px] text-[var(--color-danger)]"
          >
            {realError}
          </div>
        )}

        {/* Quick Jump Buttons: 打开线程 & 运行记录 */}
        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="button"
            data-testid="task-open-thread-btn"
            onClick={() =>
              onNavigateToEntity(
                'chat',
                goalsApiBacked ? currentTask.goalId ?? '' : 'conv-direct-1'
              )
            }
            disabled={goalsApiBacked && !currentTask.goalId}
            className="flex-1 h-7.5 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-bg)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <MessageSquare className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
            <span>打开线程</span>
          </button>
          <button
            type="button"
            data-testid="task-open-runs-btn"
            onClick={() => onNavigateToEntity('runs', relatedRunId)}
            disabled={!relatedRunId}
            className="flex-1 h-7.5 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-bg)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Clock className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
            <span>运行记录</span>
          </button>
        </div>

        {/* Segmented Switch: 详情 | 交付 | 提交 | 记录 */}
        <div
          role="tablist"
          aria-label="任务详情分段视图"
          className="grid grid-cols-4 p-0.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)]"
        >
          {(
            [
              { id: 'detail', label: '详情' },
              { id: 'deliverables', label: `交付 (${deliverables.length})` },
              { id: 'commits', label: `提交 (${commits.length})` },
              { id: 'logs', label: `记录 (${logs.length})` },
            ] as const
          ).map((seg) => {
            const active = segment === seg.id;
            return (
              <button
                key={seg.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`tasks-panel-segment-${seg.id}`}
                onClick={() => setSegment(seg.id)}
                className={`h-7 px-1.5 rounded-[6px] text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap truncate ${
                  active
                    ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-[0_1px_2px_rgba(0,0,0,0.05)]'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                }`}
              >
                {seg.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-3.5">
        {segment === 'detail' && (
          <>
            {currentTask.description && (
              <p className="text-[12.5px] text-[var(--color-text-secondary)] leading-relaxed">
                {currentTask.description}
              </p>
            )}

            <div className="p-3.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)]/50 space-y-2 text-[12.5px]">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[var(--color-text-secondary)] shrink-0">执行者</span>
                <span className="font-medium text-[var(--color-text)] truncate">{currentTask.ownerName}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[var(--color-text-secondary)] shrink-0">上游依赖</span>
                <span className="text-[var(--color-text)] truncate">
                  {currentTask.dependencies.length > 0
                    ? currentTask.dependencies.join('、')
                    : currentTask.upstreamName || '无上游依赖'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[var(--color-text-secondary)] shrink-0">工作分支</span>
                <span className="font-mono text-[12px] text-[var(--color-text)] truncate">
                  {currentTask.branch}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[var(--color-text-secondary)] shrink-0">启动时间</span>
                <span className="font-mono text-[12px] text-[var(--color-text)]">
                  {currentTask.startedAt}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[var(--color-text-secondary)] shrink-0">耗时</span>
                <span className="font-mono text-[12px] text-[var(--color-text)]">
                  {currentTask.duration}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[var(--color-text-secondary)] shrink-0">进度</span>
                {goalsApiBacked && runsApiBacked ? (
                  <span
                    data-testid="task-real-progress"
                    className="text-right text-[11.5px] text-[var(--color-text)]"
                  >
                    {formatTaskProgress(realProgress)}
                  </span>
                ) : (
                  <div className="flex-1 max-w-[180px] flex items-center gap-2">
                    <div className="flex-1 h-1.5 rounded-full bg-[var(--color-surface-muted)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--color-text)] rounded-full transition-all"
                        style={{ width: `${currentTask.progress}%` }}
                      />
                    </div>
                    <span className="font-mono text-[11.5px] tabular-nums">{currentTask.progress}%</span>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[var(--color-text-secondary)] shrink-0">变更统计</span>
                <div className="font-mono text-[12px] tabular-nums space-x-1.5">
                  <span className="text-[var(--color-text)]">{currentTask.fileCount} 文件</span>
                  <span className="text-[var(--color-success)]">+{currentTask.additions}</span>
                  <span className="text-[var(--color-danger)]">-{currentTask.deletions}</span>
                </div>
              </div>
            </div>

            <div className="p-3.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)]">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[12.5px] font-semibold text-[var(--color-text)]">最新提交</span>
                <button
                  type="button"
                  onClick={() => setSegment('commits')}
                  className="text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
                >
                  全部 &gt;
                </button>
              </div>
              <div className="text-[12.5px] text-[var(--color-text)] font-medium">
                {commits[0]?.message || currentTask.latestCommitMsg || '暂无提交记录'}
              </div>
              <div className="text-[11.5px] text-[var(--color-text-secondary)] font-mono mt-0.5">
                {commits[0]?.hash || currentTask.latestCommitHash} ·{' '}
                {commits[0]?.timestamp || currentTask.latestCommitTime}
              </div>
            </div>

            <div className="p-3.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)]">
              <div className="text-[12.5px] font-semibold text-[var(--color-text)] mb-1">
                流转备注
              </div>
              <p className="text-[12.5px] text-[var(--color-text-secondary)] leading-relaxed">
                {currentTask.notes || '暂无额外备注'}
              </p>
              {currentTask.nextStep && (
                <p className="text-[12px] text-[var(--color-text-muted)] mt-2 pt-2 border-t border-[var(--color-border)]/70">
                  下一步：{currentTask.nextStep}
                </p>
              )}
              {!goalsApiBacked && currentTask.status === '已阻塞' && (
                <button
                  type="button"
                  onClick={() => onResolveBlocker(currentTask.id)}
                  className="mt-2.5 px-3 py-1.5 rounded-[8px] bg-[var(--color-warning)] text-white text-[12px] font-medium hover:opacity-90 cursor-pointer"
                >
                  解除阻断并继续
                </button>
              )}
            </div>

            {!goalsApiBacked && devSpecsVisible && (
              <button
                type="button"
                onClick={() => onAdvanceStatus(currentTask.id)}
                className="w-full h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] hover:bg-[var(--color-surface-hover)] text-[var(--color-text)] text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                title="开发者调试：推进任务到下一阶段"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>推进阶段 ({currentTask.status})</span>
              </button>
            )}
          </>
        )}

        {segment === 'deliverables' && (
          <div className="space-y-2">
            {deliverables.length === 0 ? (
              <div className="p-6 text-center text-[12.5px] text-[var(--color-text-muted)] rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)]/40">
                该任务暂未登记关联交付物
              </div>
            ) : (
              <>
                {deliverables.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() =>
                      f.evidenceId
                        ? onNavigateToEntity('files', f.evidenceId)
                        : onNotify('仅工作区变更记录', f.name)
                    }
                    className="w-full p-3 rounded-[9px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center justify-between gap-2.5 text-[12.5px] transition-colors cursor-pointer text-left"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />
                      <div className="min-w-0">
                        <div className="font-mono text-[12px] text-[var(--color-text)] truncate">
                          {f.name}
                        </div>
                        <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
                          {f.type} · {f.status}
                        </div>
                      </div>
                    </div>
                    <span className="font-mono text-[11.5px] shrink-0 tabular-nums">
                      {f.additions !== undefined ? (
                        <>
                          <span className="text-[var(--color-success)]">+{f.additions}</span>{' '}
                          <span className="text-[var(--color-danger)]">-{f.deletions}</span>
                        </>
                      ) : (
                        <span className="text-[var(--color-text-secondary)]">{f.size}</span>
                      )}
                    </span>
                  </button>
                ))}
                {detailApiBacked && realDeliverables?.hasMore && (
                  <button
                    type="button"
                    data-testid="task-deliverables-load-more"
                    onClick={() => void loadMoreDeliverables()}
                    disabled={deliverablesLoadingMore}
                    className="w-full h-8 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[12px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    {deliverablesLoadingMore ? '正在加载…' : '加载更多交付物'}
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {segment === 'commits' && (
          <>
            {commitsBoundary && (
              <div
                data-testid="task-commits-boundary"
                className="px-3 py-2 rounded-[8px] bg-[var(--color-warning-bg)] text-[12px] text-[var(--color-warning)]"
              >
                {commitsBoundary}
              </div>
            )}
            <div className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
              {commits.length === 0 ? (
                <div className="p-6 text-center text-[12.5px] text-[var(--color-text-muted)]">
                  暂无提交记录
                </div>
              ) : (
                commits.map((c) => (
                  <div key={c.id} className="p-3.5 flex items-start gap-2.5 text-[12.5px]">
                    <GitCommit className="w-4 h-4 text-[var(--color-text-secondary)] mt-0.5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-[var(--color-text)] break-words">
                        {c.message}
                      </div>
                      <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--color-text-secondary)] mt-1">
                        <span className="font-mono">{c.hash}</span>
                        <span>·</span>
                        <span>{c.author}</span>
                        <span>·</span>
                        <span className="font-mono">{c.timestamp}</span>
                      </div>
                    </div>
                    {'evidenceId' in c && c.evidenceId && (
                      <button
                        type="button"
                        onClick={() => onNavigateToEntity('files', c.evidenceId!)}
                        className="text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] shrink-0 cursor-pointer"
                      >
                        存证 →
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {segment === 'logs' && (
          <div className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)] text-[12.5px]">
            {logs.length === 0 ? (
              <div className="p-6 text-center text-[12.5px] text-[var(--color-text-muted)]">
                暂无执行记录
              </div>
            ) : (
              logs.map((log) => (
                <div key={log.id} className="p-3.5 flex items-start gap-2.5">
                  <span
                    className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${
                      log.status === 'success'
                        ? 'bg-[var(--color-success)]'
                        : log.status === 'warning'
                        ? 'bg-[var(--color-warning)]'
                        : log.status === 'running'
                        ? 'bg-[var(--color-text)] animate-pulse'
                        : 'bg-[var(--color-text-muted)]'
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--color-text)] truncate">
                        {log.author}
                      </span>
                      <span className="text-[11px] font-mono text-[var(--color-text-muted)] shrink-0">
                        {log.time}
                      </span>
                    </div>
                    <p className="text-[var(--color-text-secondary)] mt-0.5 break-words leading-relaxed">
                      {log.content}
                    </p>
                    {log.runId && (
                      <button
                        type="button"
                        onClick={() => onNavigateToEntity('runs', log.runId)}
                        className="mt-1.5 text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
                      >
                        查看运行明细 →
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Fixed Bottom Action Bar: Primary Action + ⋯ */}
      <div
        ref={moreMenuRef}
        className="px-4 py-3 border-t border-[var(--color-border)] bg-[var(--color-panel)]/85 flex items-center gap-2 shrink-0 relative select-none"
      >
        <button
          type="button"
          data-testid="tasks-panel-primary-action-btn"
          onClick={() => {
            if (goalsApiBacked) {
              if (taskStateAction) {
                onTaskStateAction(
                  currentTask.id,
                  taskStateAction.action,
                  currentTask.version
                );
              }
              return;
            }
            onPrimaryAction(task);
          }}
          disabled={goalsApiBacked && !taskStateAction}
          className="flex-1 h-8.5 px-3 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {goalsApiBacked
            ? taskStateAction?.label ?? '无可用操作'
            : ctxAction.primaryLabel}
        </button>
        <button
          type="button"
          aria-label="更多任务操作"
          aria-expanded={moreMenuOpen}
          data-testid="tasks-panel-more-btn"
          onClick={() => setMoreMenuOpen((o) => !o)}
          className="h-8.5 w-8.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer shrink-0"
        >
          <MoreHorizontal className="w-4 h-4" />
        </button>

        {moreMenuOpen && (
          <div
            role="menu"
            className="absolute right-4 bottom-13 z-30 w-44 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] shadow-lg py-1"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMoreMenuOpen(false);
                onOpenFullModal(currentTask);
              }}
              className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
            >
              完整任务单
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!relatedEvidenceId}
              onClick={() => {
                if (!relatedEvidenceId) return;
                setMoreMenuOpen(false);
                onNavigateToEntity('files', relatedEvidenceId);
              }}
              className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              关联存证
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={goalsApiBacked && !currentTask.goalId}
              onClick={() => {
                if (goalsApiBacked && !currentTask.goalId) return;
                setMoreMenuOpen(false);
                onNavigateToEntity(
                  'chat',
                  goalsApiBacked ? currentTask.goalId ?? '' : 'conv-direct-1'
                );
              }}
              className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              打开执行线程
            </button>
            {!goalsApiBacked && task.status === '已完成' && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onAdvanceStatus(task.id, '进行中');
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
              >
                重新打开任务
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

interface TasksNewTabViewProps {
  tasks: TaskNode[];
  onOpenTask: (task: TaskNode) => void;
  onOpenQuickKind: (kind: 'filter_all' | 'filter_blocked' | 'filter_in_progress' | 'dependency_graph') => void;
}

export const TasksNewTabView: React.FC<TasksNewTabViewProps> = ({
  tasks,
  onOpenTask,
  onOpenQuickKind,
}) => {
  const [query, setQuery] = useState('');
  const matched = useMemo(() => searchTasksItems(tasks, query), [tasks, query]);

  const allCount = tasks.length;
  const blockedCount = tasks.filter((t) => t.status === '已阻塞').length;
  const inProgressCount = tasks.filter((t) => t.status === '进行中').length;
  const depEdgeCount = tasks.reduce((acc, t) => acc + (t.dependencies?.length || 0), 0);

  return (
    <div
      data-testid="tasks-panel-newtab"
      className="flex-1 min-h-0 overflow-y-auto px-5 pt-12 pb-8 flex flex-col items-center bg-[var(--color-surface)]"
    >
      <div className="w-full max-w-[440px] space-y-6">
        {/* Top Search Box */}
        <div className="relative">
          <Search className="w-4 h-4 text-[var(--color-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索任务编号、标题、执行者或分支..."
            aria-label="搜索任务"
            data-testid="tasks-panel-newtab-search"
            className="w-full h-10 pl-10 pr-4 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-focus-border)] transition-colors"
          />
        </div>

        {/* Live Search Results */}
        {query.trim() ? (
          <div className="space-y-1.5">
            <div className="text-[11.5px] font-medium text-[var(--color-text-muted)] px-1">
              匹配任务 ({matched.length})
            </div>
            {matched.length === 0 ? (
              <div className="p-5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)]/50 text-center text-[12.5px] text-[var(--color-text-muted)]">
                未找到包含「{query.trim()}」的任务
              </div>
            ) : (
              <div className="rounded-[10px] border border-[var(--color-border)] divide-y divide-[var(--color-border)] overflow-hidden">
                {matched.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onOpenTask(t)}
                    className="w-full px-3.5 py-2.5 bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-[var(--color-text)] truncate">
                        <span className="font-mono text-[11.5px] text-[var(--color-text-secondary)] mr-1.5">
                          {t.number}
                        </span>
                        {t.title}
                      </div>
                      <div className="text-[11px] text-[var(--color-text-muted)] font-mono truncate mt-0.5">
                        {t.ownerName} · {t.branch}
                      </div>
                    </div>
                    <div className="shrink-0">{renderTaskStatusBadge(t.status)}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          /* Quick Open Cards */
          <div className="space-y-2.5">
            <div className="text-[12px] font-medium text-[var(--color-text-muted)] px-0.5">打开</div>
            <div className="grid grid-cols-2 gap-2.5">
              {(
                [
                  {
                    kind: 'filter_all' as const,
                    testId: 'tasks-newtab-card-all',
                    title: '全部任务',
                    subtitle: `${allCount} 项任务总览`,
                    icon: ClipboardList,
                    tone: 'text-[var(--color-text-secondary)]',
                  },
                  {
                    kind: 'filter_blocked' as const,
                    testId: 'tasks-newtab-card-blocked',
                    title: '已阻塞',
                    subtitle: blockedCount > 0 ? `${blockedCount} 项待解除阻断` : '当前无阻塞任务',
                    icon: AlertTriangle,
                    tone:
                      blockedCount > 0
                        ? 'text-[var(--color-danger)]'
                        : 'text-[var(--color-text-secondary)]',
                  },
                  {
                    kind: 'filter_in_progress' as const,
                    testId: 'tasks-newtab-card-in-progress',
                    title: '进行中',
                    subtitle: `${inProgressCount} 项正在推进`,
                    icon: Loader2,
                    tone: 'text-[var(--color-text-secondary)]',
                  },
                  {
                    kind: 'dependency_graph' as const,
                    testId: 'tasks-newtab-card-graph',
                    title: '依赖图',
                    subtitle: `${allCount} 节点 · ${depEdgeCount} 条依赖`,
                    icon: GitFork,
                    tone: 'text-[var(--color-text-secondary)]',
                  },
                ] as const
              ).map((card) => {
                const Icon = card.icon;
                return (
                  <button
                    key={card.kind}
                    type="button"
                    data-testid={card.testId}
                    onClick={() => onOpenQuickKind(card.kind)}
                    className="p-3.5 rounded-[11px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] hover:border-[var(--color-border-strong)]/40 text-left transition-all cursor-pointer flex flex-col gap-2"
                  >
                    <Icon className={`w-4 h-4 ${card.tone}`} />
                    <div>
                      <div className="text-[13px] font-medium text-[var(--color-text)]">
                        {card.title}
                      </div>
                      <div className="text-[11.5px] text-[var(--color-text-muted)] mt-0.5">
                        {card.subtitle}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

interface TasksFilteredListTabViewProps {
  kind: 'filter_all' | 'filter_blocked' | 'filter_in_progress';
  tasks: TaskNode[];
  onOpenTask: (task: TaskNode) => void;
  onPrimaryAction: (task: TaskNode) => void;
}

export const TasksFilteredListTabView: React.FC<TasksFilteredListTabViewProps> = ({
  kind,
  tasks,
  onOpenTask,
  onPrimaryAction,
}) => {
  const goalsApiBacked = usePlatformStores().apiBackedStores.goalsStore;
  const title =
    kind === 'filter_blocked'
      ? '已阻塞任务'
      : kind === 'filter_in_progress'
      ? '进行中任务'
      : '全部任务';

  const filtered = useMemo(() => {
    if (kind === 'filter_blocked') return tasks.filter((t) => t.status === '已阻塞');
    if (kind === 'filter_in_progress') return tasks.filter((t) => t.status === '进行中');
    return tasks;
  }, [kind, tasks]);

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--color-surface)]">
      <div className="px-4 py-3 border-b border-[var(--color-border)] flex items-center justify-between shrink-0">
        <span className="text-[13px] font-semibold text-[var(--color-text)]">{title}</span>
        <span className="text-[11.5px] font-mono text-[var(--color-text-muted)] tabular-nums">
          {filtered.length} 项
        </span>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-[12.5px] text-[var(--color-text-muted)] rounded-[10px] border border-[var(--color-border)]">
            当前分类下暂无任务
          </div>
        ) : (
          filtered.map((t) => {
            const action = getTaskContextualAction(t);
            const stateAction = getTaskStateAction(t);
            const primaryLabel = goalsApiBacked
              ? stateAction?.label ?? '无可用操作'
              : action.primaryLabel;
            return (
              <div
                key={t.id}
                className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)]/60 transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenTask(t)}
                    className="text-left min-w-0 flex-1 cursor-pointer"
                  >
                    <div className="text-[13px] font-medium text-[var(--color-text)] truncate">
                      <span className="font-mono text-[11.5px] text-[var(--color-text-secondary)] mr-1.5">
                        {t.number}
                      </span>
                      {t.title}
                    </div>
                    <div className="text-[11.5px] text-[var(--color-text-secondary)] font-mono mt-1 truncate">
                      {t.ownerName} · {t.branch} ·{' '}
                      {goalsApiBacked ? '进度未接入' : `${t.progress}%`}
                    </div>
                  </button>
                  <div className="shrink-0">{renderTaskStatusBadge(t.status)}</div>
                </div>
                <div className="mt-2.5 pt-2 border-t border-[var(--color-border)]/70 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenTask(t)}
                    className="text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>打开详情</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onPrimaryAction(t)}
                    disabled={goalsApiBacked && !stateAction}
                    className="h-6.5 px-2.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-bg)] hover:bg-[var(--color-surface-hover)] text-[11.5px] font-medium text-[var(--color-text)] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {primaryLabel}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

interface TasksDependencyGraphTabViewProps {
  tasks: TaskNode[];
  isRealMode: boolean;
  embedded?: boolean;
  onOpenTask: (task: TaskNode) => void;
  onSwitchToFlowView?: () => void;
}

export const TasksDependencyGraphTabView: React.FC<TasksDependencyGraphTabViewProps> = ({
  tasks,
  isRealMode,
  embedded = false,
  onOpenTask,
  onSwitchToFlowView,
}) => {
  const goalsApiBacked = usePlatformStores().apiBackedStores.goalsStore;
  const { layers, cycleTaskIds } = useMemo(
    () => buildTaskDependencyLayers(tasks),
    [tasks]
  );

  const renderNodeButton = (t: TaskNode) => (
    <button
      key={t.id}
      type="button"
      onClick={() => onOpenTask(t)}
      className="w-full p-2.5 rounded-[9px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-left transition-colors cursor-pointer"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-medium text-[var(--color-text)] truncate">
          <span className="font-mono text-[11.5px] text-[var(--color-text-secondary)] mr-1.5">
            {t.number}
          </span>
          {t.title}
        </span>
        {t.status === '已完成' ? (
          <CheckCircle2 className="w-3.5 h-3.5 text-[var(--color-success)] shrink-0" />
        ) : (
          <UnifiedStatusIcon status={t.status} />
        )}
      </div>
      <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--color-text-muted)] font-mono">
        <span className="truncate">{t.ownerName} · {t.branch}</span>
        <span className="shrink-0 ml-2">
          {goalsApiBacked ? '进度未接入' : `${t.progress}%`}
        </span>
      </div>
      {t.parallelGroup && (
        <div className="mt-1 text-[10.5px] text-[var(--color-text-muted)] font-mono">
          并行组：{t.parallelGroup}
        </div>
      )}
    </button>
  );

  return (
    <div
      className={
        embedded
          ? 'flex h-full min-h-0 flex-col overflow-hidden'
          : 'flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--color-surface)]'
      }
      data-testid="tasks-dependency-view"
    >
      {!embedded && (
        <div className="px-4 py-3 border-b border-[var(--color-border)] flex items-center justify-between shrink-0">
          <span className="text-[13px] font-semibold text-[var(--color-text)]">任务依赖图</span>
          {onSwitchToFlowView && (
            <button
              type="button"
              onClick={onSwitchToFlowView}
              className="text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
            >
              在主区打开拓扑 →
            </button>
          )}
        </div>
      )}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
        <div className="text-[11.5px] text-[var(--color-text-muted)]">
          {isRealMode
            ? '拓扑布局未接入；以下按后端真实任务依赖与并行组展示基础依赖视图。'
            : '以下按任务依赖与并行组展示基础依赖视图。'}
        </div>
        {tasks.length === 0 ? (
          <div className="p-8 text-center text-[12.5px] text-[var(--color-text-muted)] rounded-[10px] border border-[var(--color-border)]">
            当前没有可展示的任务依赖
          </div>
        ) : (
          <>
            {cycleTaskIds.length > 0 && (
              <div className="px-3 py-2 rounded-[8px] bg-[var(--color-warning-bg)] text-[11.5px] text-[var(--color-warning)]">
                依赖关系存在环：{cycleTaskIds.join('、')}
              </div>
            )}
            {layers.map((layer, layerIndex) => (
              <div key={layerIndex} className="space-y-2">
                <div className="text-[11px] font-mono text-[var(--color-text-muted)]">
                  依赖层级 {layerIndex + 1}
                </div>
                <div className="space-y-2">
                  {layer.map(renderNodeButton)}
                </div>
                {layerIndex < layers.length - 1 && (
                  <div className="flex justify-center">
                    <div className="w-[1.5px] h-4 bg-[var(--color-border-strong)]/40" />
                  </div>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
};
