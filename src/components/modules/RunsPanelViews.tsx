import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  Cpu,
  DollarSign,
  FileText,
  GitBranch,
  History,
  MoreHorizontal,
  Pause,
  Play,
  Search,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import { AgentRun } from '../../types/platform';
import { safeCopyText } from '../../utils/clipboard';
import { useSettingsStore } from '../../stores';
import {
  RunDetailSegment,
  RunsPanelTabKind,
  filterRunsByKind,
  formatRunLogLines,
  getUsageSourceLabel,
  searchRunsItems,
  type RunViewModel,
} from '../../utils/runsPanelHelpers';

export function renderRunStatusBadge(status: AgentRun['status']): React.ReactNode {
  const toneClass =
    status === '运行中'
      ? 'text-[var(--color-success)] bg-[var(--color-success-bg)]'
      : status === '待人工干预'
      ? 'text-[var(--color-danger)] bg-[var(--color-danger-bg)]'
      : status === '已完成'
      ? 'text-[var(--color-success)] bg-[var(--color-success-bg)]'
      : status === '已终止'
      ? 'text-[var(--color-text-secondary)] bg-[var(--color-surface-muted)]'
      : 'text-[var(--color-warning)] bg-[var(--color-warning-bg)]';

  const Icon =
    status === '运行中'
      ? Clock
      : status === '待人工干预'
      ? AlertCircle
      : status === '已完成'
      ? CheckCircle2
      : status === '已终止'
      ? XCircle
      : Clock;

  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11.5px] font-medium whitespace-nowrap ${toneClass}`}
    >
      <Icon className="w-3 h-3 shrink-0" />
      <span>{status}</span>
    </span>
  );
}

export function renderRunTabIcon(kind: RunsPanelTabKind, status?: AgentRun['status']): React.ReactNode {
  if (kind === 'newtab') {
    return <Search className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-secondary)]" />;
  }
  if (kind === 'filter_running') {
    return <Clock className="w-3.5 h-3.5 shrink-0 text-[var(--color-success)]" />;
  }
  if (kind === 'filter_action_needed') {
    return <AlertCircle className="w-3.5 h-3.5 shrink-0 text-[var(--color-danger)]" />;
  }
  if (kind === 'filter_completed') {
    return <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[var(--color-success)]" />;
  }
  if (kind === 'filter_history') {
    return <History className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-secondary)]" />;
  }
  if (status === '待人工干预') {
    return <AlertCircle className="w-3.5 h-3.5 shrink-0 text-[var(--color-danger)]" />;
  }
  if (status === '已完成') {
    return <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[var(--color-success)]" />;
  }
  if (status === '已终止') {
    return <XCircle className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-muted)]" />;
  }
  return <Code2 className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-secondary)]" />;
}

interface RunDetailTabViewProps {
  run: RunViewModel;
  initialSegment?: RunDetailSegment;
  onTogglePause: (runId: string) => void;
  onOpenTerminal: (run: RunViewModel) => void;
  onSaveAsEvidence: (runId: string, stepId: string) => void;
  onRequestTerminate: (run: RunViewModel) => void;
  onLoadLogs: (runId: string, options?: { append?: boolean }) => void;
  onNavigateToEntity: (
    module: 'chat' | 'tasks' | 'files' | 'runs' | 'workflows' | 'agents' | 'inbox' | 'settings',
    entityId?: string
  ) => void;
  onNotify: (title: string, desc?: string, variant?: 'success' | 'warning' | 'danger') => void;
  moreMenuOpen: boolean;
  setMoreMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

export const RunDetailTabView: React.FC<RunDetailTabViewProps> = ({
  run,
  initialSegment,
  onTogglePause,
  onOpenTerminal,
  onSaveAsEvidence,
  onRequestTerminate,
  onLoadLogs,
  onNavigateToEntity,
  onNotify,
  moreMenuOpen,
  setMoreMenuOpen,
}) => {
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);
  const [segment, setSegment] = useState<RunDetailSegment>(initialSegment || 'overview');
  const moreMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSegment(initialSegment || 'overview');
    setMoreMenuOpen(false);
  }, [run.id, initialSegment, setMoreMenuOpen]);

  useEffect(() => {
    if (segment === 'logs' && isRealDataMode && !run.logsLoaded) {
      onLoadLogs(run.id);
    }
  }, [segment, isRealDataMode, run.id, run.logsLoaded, onLoadLogs]);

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

  const isRunning = run.status === '运行中';
  const latestStepId = run.steps[run.steps.length - 1]?.id || '';

  return (
    <div
      className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--color-surface)] select-text"
      data-testid="runs-panel-detail"
      data-run-id={run.id}
    >
      {/* Run Header */}
      <div className="px-4 pt-3.5 pb-3 border-b border-[var(--color-border)] bg-[var(--color-surface)] shrink-0 space-y-2.5">
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-[14.5px] font-semibold text-[var(--color-text)] leading-snug truncate max-w-full">
                {run.title}
              </h2>
              {renderRunStatusBadge(run.status)}
            </div>
            {/* Second line small meta: 执行者 · 分支 · 用时 */}
            <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--color-text-secondary)]">
              <span className="font-medium">{run.agentName}</span>
              <span className="opacity-50">·</span>
              <span className="inline-flex items-center gap-1 font-mono truncate max-w-[180px]">
                <GitBranch className="w-3 h-3 shrink-0" />
                <span className="truncate">{run.branch}</span>
              </span>
              <span className="opacity-50">·</span>
              <span className="font-mono tabular-nums">{run.duration}</span>
            </div>
          </div>

          <button
            type="button"
            data-testid="runs-panel-pause-btn"
            disabled={isRealDataMode}
            title={isRealDataMode ? '暂停 / 继续未接入' : undefined}
            onClick={() => onTogglePause(run.id)}
            className="h-7.5 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-bg)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
          >
            {isRunning ? (
              <>
                <Pause className="w-3 h-3" />
                <span>{isRealDataMode ? '暂停 · 未接入' : '暂停'}</span>
              </>
            ) : (
              <>
                <Play className="w-3 h-3" />
                <span>{isRealDataMode ? '继续 · 未接入' : '继续'}</span>
              </>
            )}
          </button>
        </div>

        {/* Segmented Switch: 概览 | 日志 | 工具调用 | 资源 */}
        <div
          role="tablist"
          aria-label="运行详情分段视图"
          className="grid grid-cols-4 p-0.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)]"
        >
          {(
            [
              { id: 'overview', label: '概览' },
              { id: 'logs', label: '日志' },
              { id: 'tools', label: '工具调用' },
              { id: 'resources', label: '资源' },
            ] as const
          ).map((seg) => {
            const active = segment === seg.id;
            return (
              <button
                key={seg.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`runs-panel-segment-${seg.id}`}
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

      {/* Scrollable Segment Body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-3.5">
        {segment === 'overview' && (
          <div className="space-y-3.5 text-[12.5px]">
            <div className="p-3.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)]/50 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-secondary)] shrink-0">所属任务</span>
                <button
                  type="button"
                  data-testid="runs-panel-task-link"
                  onClick={() => onNavigateToEntity('tasks', run.taskId)}
                  className="font-medium text-[var(--color-text)] hover:underline flex items-center gap-0.5 cursor-pointer min-w-0"
                >
                  <span className="truncate">{run.taskTitle}</span>
                  <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />
                </button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-secondary)] shrink-0">执行者</span>
                <button
                  type="button"
                  onClick={() => onNavigateToEntity('agents', run.agentId)}
                  className="font-medium text-[var(--color-text)] hover:underline cursor-pointer truncate"
                >
                  {run.agentName}
                </button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-secondary)] shrink-0">目录</span>
                <span className="font-mono text-[11.5px] text-[var(--color-text)] truncate">
                  {run.workdir}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-secondary)] shrink-0">分支</span>
                <span className="font-mono text-[11.5px] text-[var(--color-text)] truncate">
                  {run.branch}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-secondary)] shrink-0">模型</span>
                <span className="font-mono text-[11.5px] text-[var(--color-text)] truncate">
                  {run.model}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-secondary)] shrink-0">当前节点</span>
                <span className="text-[var(--color-text)] truncate">{run.currentStepTitle}</span>
              </div>
              {run.status === '等待中' && run.queuePosition !== null && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--color-text-secondary)] shrink-0">队列排位</span>
                  <span className="font-mono tabular-nums text-[var(--color-text)]">
                    第 {run.queuePosition} 位
                  </span>
                </div>
              )}
              {run.failureReason && (
                <div className="pt-2 border-t border-[var(--color-border)]/70">
                  <div className="text-[var(--color-text-secondary)] mb-1">失败原因</div>
                  <div className="text-[var(--color-danger)] leading-relaxed break-words">
                    {run.failureReason}
                  </div>
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] space-y-2">
              <div className="font-semibold text-[var(--color-text)]">资源与额度</div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--color-text-secondary)] flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5" /> Token
                </span>
                <span className="font-mono tabular-nums text-[var(--color-text)]">{run.tokens}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--color-text-secondary)] flex items-center gap-1.5">
                  <DollarSign className="w-3.5 h-3.5" /> {isRealDataMode ? '成本' : '预估成本'}
                </span>
                <span className="font-mono tabular-nums text-[var(--color-text)]">{run.cost}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--color-text-secondary)]">用量来源</span>
                <span className="text-[var(--color-text)]">
                  {isRealDataMode ? getUsageSourceLabel(run.usageSource) : '运行汇总'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--color-text-secondary)] flex items-center gap-1.5">
                  <Wrench className="w-3.5 h-3.5" /> 工具调用
                </span>
                <span className="font-mono tabular-nums text-[var(--color-text)]">
                  {run.toolCallCount} 次
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--color-text-secondary)] flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5" /> 用时
                </span>
                <span className="font-mono tabular-nums text-[var(--color-text)]">
                  {run.duration}
                </span>
              </div>
            </div>
          </div>
        )}

        {segment === 'logs' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-[var(--color-text)]">
                {isRealDataMode ? '只读日志流' : '沙箱输出'}
              </span>
              <button
                type="button"
                onClick={async () => {
                  const fullLog = isRealDataMode
                    ? run.logs.map((log) => `[${log.seq}] [${log.stream}] ${log.chunk}`).join('\n')
                    : formatRunLogLines(run);
                  await safeCopyText(fullLog);
                  onNotify(
                    isRealDataMode ? '已复制只读日志' : '已复制沙箱日志',
                    isRealDataMode
                      ? `${run.title} (${run.logs.length} 个日志分段)`
                      : `${run.title} (${run.steps.length} 条步骤记录)`
                  );
                }}
                className="text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>复制</span>
              </button>
            </div>
            <div className="p-3 rounded-[10px] bg-[var(--color-bg)] border border-[var(--color-border)] font-mono text-[11.5px] space-y-1.5 max-h-[420px] overflow-y-auto leading-relaxed">
              {isRealDataMode ? (
                run.logsLoading && run.logs.length === 0 ? (
                  <div className="text-[var(--color-text-secondary)]">正在读取日志...</div>
                ) : run.logs.length === 0 ? (
                  <div className="text-[var(--color-text-secondary)]">
                    {run.logsLoaded
                      ? '没有可回放的日志；运行结束后内存日志会释放。'
                      : '正在读取日志...'}
                  </div>
                ) : (
                  run.logs.map((log) => (
                    <pre
                      key={log.seq}
                      className="whitespace-pre-wrap break-words text-[var(--color-text-secondary)]"
                    >
                      <span className="text-[var(--color-text-muted)]">[{log.seq}]</span>{' '}
                      <span className="text-[var(--color-text)]">[{log.stream}]</span>{' '}
                      {log.chunk}
                    </pre>
                  ))
                )
              ) : run.steps.length === 0 ? (
                <div className="text-[var(--color-text-secondary)]">暂无执行日志</div>
              ) : (
                run.steps.map((step) => (
                  <div
                    key={step.id}
                    className={
                      step.status === 'completed'
                        ? 'text-[var(--color-success)]'
                        : step.status === 'failed'
                        ? 'text-[var(--color-danger)]'
                        : 'text-[var(--color-text-secondary)]'
                    }
                  >
                    {step.timestamp} [{step.category}] {step.title}
                    {step.outputSummary ? ` · ${step.outputSummary}` : ''}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {segment === 'tools' && (
          <div className="space-y-2">
            {run.steps.length === 0 ? (
              <div className="p-6 text-center text-[12.5px] text-[var(--color-text-muted)] rounded-[10px] border border-[var(--color-border)]">
                暂无工具调用记录
              </div>
            ) : (
              run.steps.map((step) => (
                <div
                  key={step.id}
                  className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] space-y-1 text-[12px]"
                >
                  <div className="flex items-center justify-between gap-2 font-mono">
                    <span className="font-medium text-[var(--color-text)] truncate">
                      {step.category}
                    </span>
                    <span className="text-[var(--color-success)] shrink-0 tabular-nums">
                      {step.duration}
                    </span>
                  </div>
                  <div className="text-[var(--color-text-secondary)] font-mono truncate">
                    {step.command || step.title}
                  </div>
                  <div className="text-[var(--color-text-secondary)] leading-relaxed">
                    {step.outputSummary || step.description}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {segment === 'resources' && (
          <div className="space-y-3 text-[12px]">
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                <div className="text-[var(--color-text-secondary)]">已执行步骤</div>
                <div className="text-[18px] font-mono font-semibold text-[var(--color-text)] tabular-nums mt-0.5">
                  {run.steps.length}
                </div>
              </div>
              <div className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                <div className="text-[var(--color-text-secondary)]">运行时长</div>
                <div className="text-[18px] font-mono font-semibold text-[var(--color-text)] tabular-nums mt-0.5">
                  {run.duration}
                </div>
              </div>
              <div className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                <div className="text-[var(--color-text-secondary)]">Token 消耗</div>
                <div className="text-[15px] font-mono font-semibold text-[var(--color-text)] tabular-nums mt-0.5">
                  {run.tokens}
                </div>
              </div>
              <div className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                <div className="text-[var(--color-text-secondary)]">
                  {isRealDataMode ? '成本' : '预估成本'}
                </div>
                <div className="text-[15px] font-mono font-semibold text-[var(--color-text)] tabular-nums mt-0.5">
                  {run.cost}
                </div>
              </div>
            </div>
            {isRealDataMode && (
              <div className="px-3 py-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)]/60 text-[11.5px] text-[var(--color-text-muted)]">
                用量来源：{getUsageSourceLabel(run.usageSource)}
                {run.inputTokens !== null || run.outputTokens !== null
                  ? ` · 输入 ${run.inputTokens ?? 0} / 输出 ${run.outputTokens ?? 0} tokens`
                  : ' · 未返回输入/输出拆分'}
              </div>
            )}
            <div className="px-3 py-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)]/60 text-[11.5px] text-[var(--color-text-muted)]">
              {isRealDataMode ? '未采集宿主机 CPU/内存实时遥测数据（仅展示当前运行会话的统计字段）' : '演示环境未采集宿主机 CPU/内存实时遥测数据（仅展示当前运行会话的统计字段）'}
            </div>
          </div>
        )}
      </div>

      {/* Fixed Bottom Action Bar: 沙箱终端 (演示/只读) + ⋯ */}
      <div
        ref={moreMenuRef}
        className="px-4 py-3 border-t border-[var(--color-border)] bg-[var(--color-panel)]/85 flex items-center gap-2 shrink-0 relative select-none"
      >
        <button
          type="button"
          data-testid="runs-panel-terminal-btn"
          onClick={() => onOpenTerminal(run)}
          className="flex-1 h-8.5 px-3 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Terminal className="w-3.5 h-3.5 shrink-0" />
          <span>{isRealDataMode ? '运行日志（只读）' : '沙箱终端'}</span>
          <span className="px-1.5 py-0.5 rounded bg-[var(--color-surface)]/15 text-[10.5px] font-normal opacity-90">
            {isRealDataMode ? '只读' : '演示/只读'}
          </span>
        </button>

        <button
          type="button"
          aria-label="更多运行操作"
          aria-expanded={moreMenuOpen}
          data-testid="runs-panel-more-btn"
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
              onClick={async () => {
                setMoreMenuOpen(false);
                await safeCopyText(run.id);
                onNotify('已复制运行 ID', run.id);
              }}
              className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
              <span>复制运行 ID</span>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={isRealDataMode}
              title={isRealDataMode ? '步骤存证未接入' : undefined}
              onClick={() => {
                setMoreMenuOpen(false);
                if (isRealDataMode) return;
                if (latestStepId) {
                  onSaveAsEvidence(run.id, latestStepId);
                } else {
                  onNotify('无可存证步骤', '当前运行暂无可归档的步骤日志', 'warning');
                }
              }}
              className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <FileText className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
              <span>{isRealDataMode ? '保存为存证 · 未接入' : '保存为存证'}</span>
            </button>
            <div className="my-1 border-t border-[var(--color-border)]" />
            <button
              type="button"
              role="menuitem"
              disabled={
                isRealDataMode &&
                !['运行中', '等待中', '待人工干预'].includes(run.status)
              }
              onClick={() => {
                setMoreMenuOpen(false);
                if (
                  isRealDataMode &&
                  !['运行中', '等待中', '待人工干预'].includes(run.status)
                ) {
                  return;
                }
                onRequestTerminate(run);
              }}
              className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-danger)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>终止运行</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

interface RunsNewTabViewProps {
  runs: RunViewModel[];
  onOpenRun: (run: RunViewModel) => void;
  onOpenQuickKind: (
    kind: 'filter_running' | 'filter_action_needed' | 'filter_completed' | 'filter_history'
  ) => void;
}

export const RunsNewTabView: React.FC<RunsNewTabViewProps> = ({
  runs,
  onOpenRun,
  onOpenQuickKind,
}) => {
  const [query, setQuery] = useState('');
  const matched = useMemo(() => searchRunsItems(runs, query), [runs, query]);

  const runningCount = runs.filter((r) => r.status === '运行中').length;
  const actionCount = runs.filter((r) => r.status === '待人工干预').length;
  const completedCount = runs.filter((r) => r.status === '已完成').length;
  const totalStepsCount = runs.reduce((acc, r) => acc + r.steps.length, 0);

  return (
    <div
      data-testid="runs-panel-newtab"
      className="flex-1 min-h-0 overflow-y-auto px-5 pt-12 pb-8 flex flex-col items-center bg-[var(--color-surface)]"
    >
      <div className="w-full max-w-[440px] space-y-6">
        <div className="relative">
          <Search className="w-4 h-4 text-[var(--color-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索运行、步骤或命令"
            aria-label="搜索运行、步骤或命令"
            data-testid="runs-panel-newtab-search"
            className="w-full h-10 pl-10 pr-4 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-focus-border)] transition-colors"
          />
        </div>

        {query.trim() ? (
          <div className="space-y-1.5">
            <div className="text-[11.5px] font-medium text-[var(--color-text-muted)] px-1">
              匹配运行 ({matched.length})
            </div>
            {matched.length === 0 ? (
              <div className="p-5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)]/50 text-center text-[12.5px] text-[var(--color-text-muted)]">
                未找到包含「{query.trim()}」的运行或命令
              </div>
            ) : (
              <div className="rounded-[10px] border border-[var(--color-border)] divide-y divide-[var(--color-border)] overflow-hidden">
                {matched.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => onOpenRun(r)}
                    className="w-full px-3.5 py-2.5 bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-[var(--color-text)] truncate">
                        {r.title}
                      </div>
                      <div className="text-[11px] text-[var(--color-text-muted)] font-mono truncate mt-0.5">
                        {r.agentName} · {r.branch} · {r.duration}
                      </div>
                    </div>
                    <div className="shrink-0">{renderRunStatusBadge(r.status)}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="text-[12px] font-medium text-[var(--color-text-muted)] px-0.5">打开</div>
            <div className="grid grid-cols-2 gap-2.5">
              {(
                [
                  {
                    kind: 'filter_running' as const,
                    testId: 'runs-newtab-card-running',
                    title: '运行中',
                    subtitle: `${runningCount} 个活跃沙箱`,
                    icon: Activity,
                    tone: 'text-[var(--color-success)]',
                  },
                  {
                    kind: 'filter_action_needed' as const,
                    testId: 'runs-newtab-card-action',
                    title: '待人工干预',
                    subtitle: actionCount > 0 ? `${actionCount} 项等待处理` : '当前无待干预项',
                    icon: AlertCircle,
                    tone:
                      actionCount > 0
                        ? 'text-[var(--color-danger)]'
                        : 'text-[var(--color-text-secondary)]',
                  },
                  {
                    kind: 'filter_completed' as const,
                    testId: 'runs-newtab-card-completed',
                    title: '已完成',
                    subtitle: `${completedCount} 次执行完成`,
                    icon: CheckCircle2,
                    tone: 'text-[var(--color-text-secondary)]',
                  },
                  {
                    kind: 'filter_history' as const,
                    testId: 'runs-newtab-card-history',
                    title: '历史日志',
                    subtitle: `${runs.length} 次运行 · ${totalStepsCount} 条步骤`,
                    icon: History,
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

interface RunsFilteredListTabViewProps {
  kind: 'filter_running' | 'filter_action_needed' | 'filter_completed' | 'filter_history';
  runs: RunViewModel[];
  onOpenRun: (run: RunViewModel) => void;
  onTogglePause: (runId: string) => void;
}

export const RunsFilteredListTabView: React.FC<RunsFilteredListTabViewProps> = ({
  kind,
  runs,
  onOpenRun,
  onTogglePause,
}) => {
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);
  const titleMap: Record<typeof kind, string> = {
    filter_running: '运行中',
    filter_action_needed: '待人工干预',
    filter_completed: '已完成',
    filter_history: '历史日志',
  };

  const filtered = useMemo(() => filterRunsByKind(runs, kind), [runs, kind]);

  return (
    <div
      data-testid="runs-panel-filtered-list"
      className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--color-surface)]"
    >
      <div className="px-4 py-3 border-b border-[var(--color-border)] flex items-center justify-between shrink-0">
        <span className="text-[13px] font-semibold text-[var(--color-text)]">{titleMap[kind]}</span>
        <span className="text-[11.5px] font-mono text-[var(--color-text-muted)] tabular-nums">
          {filtered.length} 项
        </span>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-[12.5px] text-[var(--color-text-muted)] rounded-[10px] border border-[var(--color-border)]">
            当前状态下暂无运行记录
          </div>
        ) : (
          filtered.map((r) => (
            <div
              key={r.id}
              className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)]/60 transition-colors"
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onOpenRun(r)}
                  className="text-left min-w-0 flex-1 cursor-pointer"
                >
                  <div className="text-[13px] font-medium text-[var(--color-text)] truncate">
                    {r.title}
                  </div>
                  <div className="text-[11.5px] text-[var(--color-text-secondary)] font-mono mt-1 truncate">
                    {r.agentName} · {r.branch} · {r.duration}
                  </div>
                </button>
                <div className="shrink-0">{renderRunStatusBadge(r.status)}</div>
              </div>
              <div className="mt-2.5 pt-2 border-t border-[var(--color-border)]/70 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onOpenRun(r)}
                  className="text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>打开详情</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
                {(r.status === '运行中' || r.status === '等待中' || r.status === '待人工干预') && (
                  <button
                    type="button"
                    disabled={isRealDataMode}
                    title={isRealDataMode ? '暂停 / 继续未接入' : undefined}
                    onClick={() => onTogglePause(r.id)}
                    className="h-6.5 px-2.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-bg)] hover:bg-[var(--color-surface-hover)] text-[11.5px] font-medium text-[var(--color-text)] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    {isRealDataMode
                      ? r.status === '运行中'
                        ? '暂停 · 未接入'
                        : '继续 · 未接入'
                      : r.status === '运行中'
                      ? '暂停'
                      : '继续'}
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
