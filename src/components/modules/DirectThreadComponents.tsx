import React, { useState, useRef, useEffect } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  FileDiff,
  FileText,
  Folder,
  GitBranch,
  Loader2,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SquarePen,
  X,
} from 'lucide-react';
import {
  ApprovalMode,
  ChatErrorInfo,
  Conversation,
  FileDiffItem,
  GoalDivisionMode,
  LocalExecutionMode,
  ProjectItem,
  TaskNode,
  ToolCallStep,
} from '../../types/platform';
import { approvalModeLabel } from '../../shared/domain';
import {
  ReasoningEffort,
  formatToolListEntry,
  summarizeFileDiffs,
  summarizeToolGroup,
} from '../../utils/directThreadHelpers';
import { shouldBlockEnterSend } from '../../utils/chatHelpers';
import {
  START_TITLE,
  getBudgetState,
  getGoalPendingApprovals,
  getSuggestedPromptsForProject,
} from '../../utils/workbenchHelpers';
import {
  useBudgetStore,
  useGoalsStore,
  useInboxStore,
  usePlatformStores,
  useSettingsStore,
  useUiStore,
} from '../../stores';
import { ProjectPickerPopover } from '../modals/ProjectPickerPopover';
import { MiddleEllipsisText } from '../common/MiddleEllipsisText';
import { AgentIcon } from '../common/AgentIcon';
import { BrandLogo } from '../common/BrandLogo';
import { safeCopyText } from '../../utils/clipboard';
import { buildRouterDispatchSummary, RouterDispatchCard } from './RouterDispatchCard';
import {
  approvalCommandText,
  isCredentialApproval,
  isHighRiskApproval,
  type ApprovalDetail,
} from '../../services/api/approvalsApi';

interface DirectWorkLogGroupProps {
  tools: ToolCallStep[];
  defaultExpanded?: boolean;
}

export const DirectWorkLogGroup: React.FC<DirectWorkLogGroupProps> = ({
  tools,
  defaultExpanded = false,
}) => {
  const [groupExpanded, setGroupExpanded] = useState(defaultExpanded);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [copiedStepId, setCopiedStepId] = useState<string | null>(null);

  if (!tools || tools.length === 0) return null;

  const summaryTitle = summarizeToolGroup(tools);

  const handleCopyCommand = async (step: ToolCallStep) => {
    const ok = await safeCopyText(step.command || step.title);
    if (ok) {
      setCopiedStepId(step.id);
      window.setTimeout(() => {
        setCopiedStepId((prev) => (prev === step.id ? null : prev));
      }, 2000);
    }
  };

  return (
    <div className="my-1.5 select-text">
      <button
        type="button"
        onClick={() => setGroupExpanded((prev) => !prev)}
        aria-expanded={groupExpanded}
        className="inline-flex items-center gap-1.5 py-0.5 text-[13px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
      >
        <span>{summaryTitle}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[var(--color-text-muted)] transition-transform duration-150 ${
            groupExpanded ? '' : '-rotate-90'
          }`}
        />
      </button>

      {groupExpanded && (
        <div className="mt-1 pl-3 border-l border-[var(--color-border)] space-y-1">
          {tools.map((step) => {
            const entry = formatToolListEntry(step);
            const isStepOpen = selectedStepId === step.id;

            return (
              <div key={step.id}>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedStepId((prev) => (prev === step.id ? null : step.id))
                  }
                  aria-expanded={isStepOpen}
                  className="w-full text-left py-0.5 flex items-center gap-2 text-[13px] hover:text-[var(--color-text)] transition-colors cursor-pointer min-w-0"
                >
                  {entry.kind === 'read' ? (
                    <span className="truncate text-[var(--color-text-secondary)]">
                      已读取{' '}
                      <span className="underline decoration-[var(--color-text-muted)] underline-offset-2 text-[var(--color-text)]">
                        {entry.fileName}
                      </span>
                    </span>
                  ) : entry.kind === 'failed' ? (
                    <span className="truncate text-[var(--color-text-muted)] font-mono text-[12.5px]">
                      {entry.label}
                    </span>
                  ) : (
                    <span className="truncate text-[var(--color-text-secondary)] font-mono text-[12.5px]">
                      {entry.label}
                    </span>
                  )}
                </button>

                {isStepOpen && (
                  <div className="my-1.5 rounded-[10px] bg-[var(--color-panel)] dark:bg-[var(--color-surface-elevated)] shadow-[inset_0_0_0_1px_var(--color-border)] overflow-hidden">
                    <div className="px-3 py-1.5 flex items-center justify-between shadow-[inset_0_-1px_0_0_var(--color-border)] bg-[var(--color-surface-muted)]/50 text-[11.5px] text-[var(--color-text-secondary)]">
                      <span className="font-mono font-medium">Shell</span>
                      <button
                        type="button"
                        onClick={() => handleCopyCommand(step)}
                        aria-label="复制命令"
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
                      >
                        {copiedStepId === step.id ? (
                          <>
                            <Check className="w-3 h-3 text-[var(--color-success)]" />
                            <span className="text-[var(--color-success)]">已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>复制</span>
                          </>
                        )}
                      </button>
                    </div>

                    <div className="px-3 py-2 font-mono text-[12px] leading-[19px] text-[var(--color-text)]">
                      <div className="text-[var(--color-text)] break-all">
                        <span className="text-[var(--color-text-muted)] select-none mr-1.5">
                          $
                        </span>
                        {step.command || step.title}
                      </div>
                      {step.output && (
                        <pre className="mt-1.5 pt-1.5 border-t border-[var(--color-border)] max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[11.5px] text-[var(--color-text-secondary)]">
                          {step.output}
                        </pre>
                      )}
                      <div className="mt-1.5 flex justify-end text-[11px] font-sans">
                        {step.status === 'failed' ? (
                          <span className="text-[var(--color-danger)]">✗ 失败</span>
                        ) : (
                          <span className="text-[var(--color-success)]">✓ 成功</span>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

interface DirectFileDiffGroupProps {
  fileDiffs: FileDiffItem[];
  onOpenEvidence?: (diff: FileDiffItem) => void;
  defaultExpanded?: boolean;
  hideHeaderSummary?: boolean;
  onViewChanges?: () => void;
  onSelectFileDiff?: (diff: FileDiffItem) => void;
  onRevertChanges?: () => void;
}

export const DirectFileDiffGroup: React.FC<DirectFileDiffGroupProps> = ({
  fileDiffs,
  onOpenEvidence,
  defaultExpanded = false,
  hideHeaderSummary = false,
  onViewChanges,
  onSelectFileDiff,
  onRevertChanges,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);

  if (!fileDiffs || fileDiffs.length === 0) return null;

  const summary = summarizeFileDiffs(fileDiffs);
  const showActionCard = Boolean(onViewChanges || onRevertChanges) && !hideHeaderSummary;

  return (
    <div className="my-2">
      {showActionCard ? (
        <div
          data-testid="chat-changes-card"
          className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden"
        >
          <div className="px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap bg-[var(--color-panel)]/50">
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              aria-expanded={expanded}
              className="flex items-center gap-2 text-left min-w-0 cursor-pointer group"
            >
              <span className="w-7 h-7 rounded-[8px] bg-[var(--color-surface)] border border-[var(--color-border)] flex items-center justify-center shrink-0">
                <FileDiff className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
              </span>
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-[var(--color-text)] truncate">
                  {summary.label}
                </span>
                <span className="font-mono tabular-nums text-[12px] flex items-center gap-1.5">
                  <span className="text-[var(--color-success)]">+{summary.additions}</span>
                  <span className="text-[var(--color-danger)]">-{summary.deletions}</span>
                </span>
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-[var(--color-text-muted)] transition-transform duration-150 shrink-0 ${
                  expanded ? '' : '-rotate-90'
                }`}
              />
            </button>

            <div className="flex items-center gap-1.5 shrink-0">
              {onRevertChanges && (
                <button
                  type="button"
                  data-testid="chat-revert-changes-btn"
                  onClick={onRevertChanges}
                  className="h-7 px-2.5 rounded-[7px] text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <span>撤销</span>
                  <RotateCcw className="w-3 h-3" />
                </button>
              )}
              {onViewChanges && (
                <button
                  type="button"
                  data-testid="chat-view-changes-btn"
                  onClick={onViewChanges}
                  className="h-7 px-3 rounded-[7px] bg-[var(--color-surface)] border border-[var(--color-border)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] transition-colors cursor-pointer"
                >
                  查看变更
                </button>
              )}
            </div>
          </div>

          {/* Preview of first 3 edited files */}
          <div className="divide-y divide-[var(--color-border)]/60 border-t border-[var(--color-border)]/70">
            {fileDiffs.slice(0, 3).map((diff) => {
              const parts = diff.filePath.split('/');
              const fileName = parts.pop() || diff.filePath;
              const prefix = parts.length > 0 ? `${parts.join('/')}/` : '';
              return (
                <button
                  key={diff.id}
                  type="button"
                  data-testid="chat-changes-file-row"
                  data-file-path={diff.filePath}
                  onClick={() => {
                    if (onSelectFileDiff) {
                      onSelectFileDiff(diff);
                    } else {
                      setExpanded((prev) => !prev);
                    }
                  }}
                  className="w-full px-3.5 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--color-surface-hover)]/60 transition-colors cursor-pointer text-[12px]"
                >
                  <span className="flex items-center min-w-0">
                    {prefix && (
                      <MiddleEllipsisText
                        text={prefix}
                        maxChars={22}
                        className="text-[var(--color-text-muted)]"
                      />
                    )}
                    <span className="font-medium text-[var(--color-text)] truncate">{fileName}</span>
                  </span>
                  <span className="font-mono tabular-nums text-[11.5px] shrink-0 flex items-center gap-1">
                    <span className="text-[var(--color-success)]">+{diff.additions}</span>
                    <span className="text-[var(--color-danger)]">-{diff.deletions}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : !hideHeaderSummary ? (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1.5 py-0.5 text-[13px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
        >
          <span>{summary.label}</span>
          <span className="font-mono tabular-nums text-[12.5px] text-[var(--color-success)]">
            +{summary.additions}
          </span>
          <span className="font-mono tabular-nums text-[12.5px] text-[var(--color-danger)]">
            -{summary.deletions}
          </span>
          <ChevronDown
            className={`w-3.5 h-3.5 text-[var(--color-text-muted)] transition-transform duration-150 ${
              expanded ? '' : '-rotate-90'
            }`}
          />
        </button>
      ) : null}

      {(expanded || hideHeaderSummary) && (
        <div className={hideHeaderSummary ? 'space-y-2.5' : 'mt-2 space-y-2.5'}>
          {fileDiffs.map((diff) => (
            <div
              key={diff.id}
              className="rounded-[12px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] overflow-hidden"
            >
              <div className="px-3.5 py-2 bg-[var(--color-panel)] shadow-[inset_0_-1px_0_0_var(--color-border)] flex items-center justify-between text-[12px] font-mono">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="inline-flex items-center gap-1 text-[var(--color-text-secondary)] shrink-0">
                    <GitBranch className="w-3.5 h-3.5 inline-icon" />
                    {diff.branch}
                  </span>
                  <span className="text-[var(--color-success)] font-medium tabular-nums shrink-0">
                    +{diff.additions}
                  </span>
                  <span className="text-[var(--color-danger)] font-medium tabular-nums shrink-0">
                    -{diff.deletions}
                  </span>
                  <MiddleEllipsisText
                    text={diff.filePath}
                    maxChars={32}
                    className="text-[var(--color-text)] font-medium"
                  />
                </div>
                {onOpenEvidence && (
                  <button
                    type="button"
                    onClick={() => onOpenEvidence(diff)}
                    className="p-1 rounded-[6px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer shrink-0"
                    title="在右侧面板查看完整文件"
                    aria-label="在右侧面板查看完整文件"
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="font-mono text-[12px] leading-[20px] overflow-x-auto tabular-nums">
                {diff.lines.map((line, idx) => {
                  const isAdd = line.type === 'add';
                  const isDel = line.type === 'del';
                  return (
                    <div
                      key={idx}
                      className={`px-3 py-0.5 flex items-center ${
                        isAdd
                          ? 'bg-[#EAF6EE] dark:bg-[rgba(56,178,107,0.14)] text-[var(--color-text)]'
                          : isDel
                          ? 'bg-[#FDECEC] dark:bg-[rgba(220,76,76,0.14)] text-[var(--color-text)]'
                          : 'text-[var(--color-text-secondary)]'
                      }`}
                    >
                      <span className="w-7 text-right pr-2 select-none opacity-60 tabular-nums">
                        {line.oldLine ?? '-'}
                      </span>
                      <span className="w-7 text-right pr-3 select-none opacity-60 tabular-nums">
                        {line.newLine ?? '+'}
                      </span>
                      <span
                        className={`w-4 select-none font-semibold ${
                          isAdd
                            ? 'text-[var(--color-success)]'
                            : isDel
                            ? 'text-[var(--color-danger)]'
                            : ''
                        }`}
                      >
                        {isAdd ? '+' : isDel ? '-' : ' '}
                      </span>
                      <span className="whitespace-pre">{line.content}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const DirectStatusLine: React.FC<{ text: string }> = ({ text }) => {
  return (
    <div className="flex items-center gap-2 py-1 text-[12.5px] text-[var(--color-text-muted)]">
      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
      <span>{text}</span>
    </div>
  );
};

export const DirectErrorCard: React.FC<{
  errorInfo: ChatErrorInfo;
  onLinkClick?: () => void;
}> = ({ errorInfo, onLinkClick }) => {
  return (
    <div className="my-2 rounded-[10px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-panel)] p-3.5 flex items-start gap-2.5 select-text">
      <AlertCircle className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0 mt-0.5" />
      <div className="min-w-0 flex-1 space-y-1 text-[13px] leading-[20px]">
        {errorInfo.title && (
          <div className="font-medium text-[var(--color-text)]">
            {errorInfo.title}
          </div>
        )}
        <p className="text-[var(--color-text-secondary)] break-words">
          {errorInfo.message}
        </p>
        <div className="flex items-center gap-3 flex-wrap pt-0.5 text-[12px]">
          {errorInfo.linkText && (
            <button
              type="button"
              onClick={onLinkClick}
              className="underline underline-offset-2 text-[var(--color-text)] hover:opacity-80 cursor-pointer"
            >
              {errorInfo.linkText}
            </button>
          )}
          {errorInfo.requestId && (
            <span className="font-mono text-[11.5px] text-[var(--color-text-muted)]">
              {errorInfo.requestId}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

export const UnifiedStatusIcon: React.FC<{
  status?: 'idle' | 'running' | 'pending_approval' | 'done' | TaskNode['status'];
}> = ({ status }) => {
  if (status === 'running' || status === '进行中') {
    return (
      <Loader2
        aria-label="运行中"
        className="w-3.5 h-3.5 text-[var(--color-text-secondary)] animate-spin shrink-0"
      />
    );
  }
  if (status === 'pending_approval' || status === '待审批' || status === '已阻塞') {
    return (
      <AlertCircle
        aria-label={status === '已阻塞' ? '已阻塞' : '待审批'}
        className={`w-3.5 h-3.5 shrink-0 ${
          status === '已阻塞' ? 'text-[var(--color-danger)]' : 'text-[var(--color-warning)]'
        }`}
      />
    );
  }
  if (status === 'done' || status === '已完成') {
    return (
      <CheckCircle2
        aria-label="已完成"
        className="w-3.5 h-3.5 text-[var(--color-success)] shrink-0"
      />
    );
  }
  return (
    <Circle
      aria-label="待开始"
      className="w-3.5 h-3.5 text-[var(--color-text-muted)] shrink-0"
    />
  );
};

interface DirectThreadSidebarProps {
  projects: ProjectItem[];
  currentProject: ProjectItem;
  conversations: Conversation[];
  tasks: TaskNode[];
  activeConversationId: string;
  isStartPage?: boolean;
  onSelectConversation: (convId: string) => void;
  onSelectTask?: (taskId: string) => void;
  onCreateThread: () => void;
}

/**
 * 阶段 1 侧栏（对话页）：
 * - 顶部「新建」（浅色行按钮，回到起始页）
 * - 下方按项目分组，组内为「目标」列表（最近在前）
 * - 某目标有 2 个及以上任务时可展开显示任务，只有 1 个任务时不展开
 * - 不放项目选择器与“新建项目”（全站只保留一个项目入口）
 */
export const DirectThreadSidebar: React.FC<DirectThreadSidebarProps> = ({
  projects,
  currentProject,
  conversations,
  tasks,
  activeConversationId,
  isStartPage = false,
  onSelectConversation,
  onSelectTask,
  onCreateThread,
}) => {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [expandedGoals, setExpandedGoals] = useState<Record<string, boolean>>({});
  const [showAllProjects, setShowAllProjects] = useState(false);

  const q = searchQuery.trim().toLowerCase();

  // 目标列表：映射现有 single + router 会话（排除 multi 调试频道）
  const goalList = conversations.filter((c) => {
    if (c.mode === 'multi') return false;
    if (!q) return true;
    return c.title.toLowerCase().includes(q) || (c.subtitle || '').toLowerCase().includes(q);
  });

  const projectGroups = projects.map((project) => ({
    project,
    goals: goalList.filter((g) => g.projectId === project.id),
  }));

  const visibleProjectGroups = showAllProjects
    ? projectGroups
    : projectGroups.filter((g) => g.project.id === currentProject.id);
  const hiddenProjectCount = projectGroups.filter(
    (g) => g.project.id !== currentProject.id
  ).length;

  const isProjectExpanded = (projectId: string) => {
    if (projectId in expandedProjects) return expandedProjects[projectId];
    return projectId === currentProject.id;
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 select-none">
      {/* Header: 目标 + Search toggle */}
      <div className="px-3 pt-2.5 pb-1.5 flex items-center justify-between gap-1.5">
        <span className="px-2 py-1 text-[13px] font-semibold text-[var(--color-text)] truncate">
          目标
        </span>
        <button
          type="button"
          onClick={() => {
            setSearchOpen((prev) => {
              if (prev) setSearchQuery('');
              return !prev;
            });
          }}
          title="筛选目标"
          aria-label="筛选目标"
          className={`w-7 h-7 rounded-[7px] flex items-center justify-center transition-colors cursor-pointer ${
            searchOpen
              ? 'bg-[var(--color-surface)] text-[var(--color-text)]'
              : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
          }`}
        >
          <Search className="w-3.5 h-3.5" />
        </button>
      </div>

      {searchOpen && (
        <div className="px-3 pb-2">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-[var(--color-text-muted)] absolute left-2.5 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="筛选目标..."
              aria-label="筛选目标"
              className="w-full h-8 pl-8 pr-7 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] text-[12.5px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="清除搜索"
                className="absolute right-2 text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Primary Action: 新建 (returns to Start Page) */}
      <div className="px-3 pb-3">
        <button
          type="button"
          data-testid="sidebar-new-chat-btn"
          onClick={onCreateThread}
          className={`w-full h-8 px-2.5 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] flex items-center gap-2 text-[13px] font-medium transition-colors cursor-pointer ${
            isStartPage
              ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
              : 'bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-text)]'
          }`}
        >
          <SquarePen className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />
          <span>新建</span>
        </button>
      </div>

      {/* Grouped by Project -> Goals (expandable only when goal has >=2 tasks) */}
      <div
        data-testid="sidebar-project-groups"
        className="flex-1 overflow-y-auto px-2 pb-4 space-y-3"
      >
        <div className="px-2 py-0.5 flex items-center justify-between text-[11.5px] font-medium text-[var(--color-text-muted)]">
          <span>按项目分组</span>
          {hiddenProjectCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAllProjects((v) => !v)}
              className="text-[11px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
            >
              {showAllProjects ? '仅看当前' : '展开全部'}
            </button>
          )}
        </div>

        <div className="space-y-1.5">
          {visibleProjectGroups.map(({ project, goals }) => {
            const expanded = isProjectExpanded(project.id);
            return (
              <div key={project.id} data-testid="sidebar-project-group">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedProjects((prev) => ({
                      ...prev,
                      [project.id]: !expanded,
                    }))
                  }
                  aria-expanded={expanded}
                  className="w-full px-2 py-1.5 rounded-[7px] flex items-center justify-between gap-2 text-left text-[12.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Folder className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{project.name}</span>
                  </div>
                  <ChevronRight
                    className={`w-3.5 h-3.5 text-[var(--color-text-muted)] transition-transform shrink-0 ${
                      expanded ? 'rotate-90' : ''
                    }`}
                  />
                </button>

                {expanded && (
                  <div className="pl-2.5 mt-0.5 space-y-0.5">
                    {goals.length === 0 ? (
                      <div className="px-2 py-1.5 text-[11.5px] text-[var(--color-text-muted)]">
                        暂无目标
                      </div>
                    ) : (
                      goals.map((goal) => {
                        const active = !isStartPage && goal.id === activeConversationId;
                        const linkedTasks = (goal.goalTaskIds || [])
                          .map((tid) => tasks.find((t) => t.id === tid))
                          .filter((t): t is TaskNode => Boolean(t));
                        const canExpandTasks = linkedTasks.length >= 2;
                        const goalExpanded = expandedGoals[goal.id] ?? active;

                        return (
                          <div key={goal.id}>
                            <div className="flex items-center gap-0.5">
                              {canExpandTasks && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedGoals((prev) => ({
                                      ...prev,
                                      [goal.id]: !goalExpanded,
                                    }))
                                  }
                                  aria-label={goalExpanded ? '收起子任务' : '展开子任务'}
                                  className="w-5 h-6 rounded-[5px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-muted)] cursor-pointer shrink-0"
                                >
                                  <ChevronRight
                                    className={`w-3 h-3 transition-transform ${
                                      goalExpanded ? 'rotate-90' : ''
                                    }`}
                                  />
                                </button>
                              )}
                              <button
                                type="button"
                                data-testid={`sidebar-goal-${goal.id}`}
                                onClick={() => onSelectConversation(goal.id)}
                                className={`flex-1 min-w-0 px-2 py-1.5 rounded-[8px] flex items-center gap-2 text-left text-[12.5px] transition-colors cursor-pointer ${
                                  active
                                    ? 'bg-[var(--color-surface)] font-medium text-[var(--color-text)] shadow-[inset_0_0_0_1px_var(--color-border)]'
                                    : 'text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                                }`}
                              >
                                <UnifiedStatusIcon status={goal.threadStatus} />
                                <span className="truncate">{goal.title}</span>
                              </button>
                            </div>

                            {canExpandTasks && goalExpanded && (
                              <div className="pl-6 mt-0.5 space-y-0.5">
                                {linkedTasks.map((task) => (
                                  <button
                                    key={task.id}
                                    type="button"
                                    onClick={() => {
                                      onSelectConversation(goal.id);
                                      onSelectTask?.(task.id);
                                    }}
                                    className="w-full px-2 py-1 rounded-[6px] flex items-center gap-1.5 text-left text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                                  >
                                    <UnifiedStatusIcon status={task.status} />
                                    <span className="truncate">{task.title}</span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {!showAllProjects && hiddenProjectCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAllProjects(true)}
              className="w-full px-2 py-1.5 rounded-[7px] flex items-center justify-between text-left text-[12px] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 shrink-0" />
                <span>其余 {hiddenProjectCount} 个项目</span>
              </span>
              <span className="text-[11px]">展开</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

interface CodexComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  placeholder?: string;
  isGenerating?: boolean;
  isBudgetPaused?: boolean;
  approvalMode: ApprovalMode;
  onApprovalModeChange: (mode: ApprovalMode) => void;
  selectedModel: string;
  onModelChange: (model: string) => void;
  reasoningEffort: ReasoningEffort;
  onReasoningEffortChange: (effort: ReasoningEffort) => void;
  onAttach?: () => void;
  testIdPrefix?: string;
  rows?: number;
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
}

export interface ModelSelectorView {
  label: string;
  value: string;
  options: string[];
  cliDefault: boolean;
}

/**
 * 模型选择器如实呈现：real 模式不得凭空造模型名，cli 模式由 CLI 默认决定。
 */
export function resolveModelSelectorView(input: {
  isRealDataMode: boolean;
  availableModels: string[];
  selectedModel: string;
  codexAuthMode: 'gateway' | 'cli' | null;
}): ModelSelectorView {
  if (input.isRealDataMode && input.codexAuthMode === 'cli') {
    return { label: '由 Codex CLI 默认决定', value: '', options: [], cliDefault: true };
  }
  if (input.isRealDataMode && input.availableModels.length === 0) {
    return { label: '暂无可用模型', value: '', options: [], cliDefault: false };
  }
  const value = input.availableModels.includes(input.selectedModel)
    ? input.selectedModel
    : input.availableModels[0] ?? '';
  return {
    label: value || '暂无可用模型',
    value,
    options: input.availableModels,
    cliDefault: false,
  };
}

/**
 * 起始页与线程页共用的极简输入框：
 * 底部从左到右：＋（附件）、供应商图标按钮、模型与推理强度、审批模式（完全访问 / 按需确认）、右侧圆形发送。
 * 不放麦克风，不放预估费用。
 */
export const CodexComposer: React.FC<CodexComposerProps> = ({
  value,
  onChange,
  onSend,
  placeholder = '描述你想完成的事',
  isGenerating = false,
  isBudgetPaused = false,
  approvalMode,
  onApprovalModeChange,
  selectedModel,
  onModelChange,
  reasoningEffort,
  onReasoningEffortChange,
  onAttach,
  testIdPrefix = 'direct',
  rows = 2,
  textareaRef,
}) => {
  const {
    modelProviders,
    activeProviderId,
    setActiveProviderId,
    isRealDataMode,
    codexAuthMode,
  } = useSettingsStore((s) => ({
    modelProviders: s.modelProviders,
    activeProviderId: s.activeProviderId,
    setActiveProviderId: s.setActiveProviderId,
    isRealDataMode: s.isRealDataMode,
    codexAuthMode: s.codexAuthMode,
  }));
  const navigateToEntity = useUiStore((s) => s.navigateToEntity);

  const [showProviderMenu, setShowProviderMenu] = useState(false);
  const [showAccessMenu, setShowAccessMenu] = useState(false);
  const [showModelMenu, setShowModelMenu] = useState(false);
  const composerRef = useRef<HTMLDivElement>(null);
  const isComposingRef = useRef<boolean>(false);
  const lastCompositionEndAtRef = useRef<number>(0);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setShowProviderMenu(false);
        setShowAccessMenu(false);
        setShowModelMenu(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const configuredProviders = modelProviders.filter((p) => p.configured && p.enabled);
  const activeProvider =
    configuredProviders.find((p) => p.id === activeProviderId) || configuredProviders[0] || null;
  const availableModels = activeProvider?.models?.length
    ? activeProvider.models
    : isRealDataMode
      ? []
      : ['gpt-5.3-codex'];
  const modelView = resolveModelSelectorView({
    isRealDataMode,
    availableModels,
    selectedModel,
    codexAuthMode,
  });
  const effectiveModel = modelView.value;

  const canSend = Boolean(value.trim()) && !isGenerating && !isBudgetPaused;

  return (
    <div
      ref={composerRef}
      className="w-full bg-[var(--color-surface-elevated)] rounded-[18px] shadow-[inset_0_0_0_1px_var(--color-border)] focus-dual-ring px-4 pt-3.5 pb-2.5 backdrop-blur-md"
    >
      {isBudgetPaused && (
        <div className="mb-2 px-2.5 py-1.5 rounded-[8px] bg-[var(--color-danger-bg)] text-[var(--color-danger)] text-[12px] flex items-center gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>今日预算已达上限 · 已暂停，请前往设置 → 偏好设置调整每日预算</span>
        </div>
      )}

      <textarea
        ref={textareaRef}
        rows={rows}
        value={value}
        data-testid={`${testIdPrefix}-composer-input`}
        onChange={(e) => onChange(e.target.value)}
        onCompositionStart={() => {
          isComposingRef.current = true;
        }}
        onCompositionEnd={() => {
          isComposingRef.current = false;
          lastCompositionEndAtRef.current = Date.now();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            const nativeEvt = e.nativeEvent as KeyboardEvent;
            const blocked = shouldBlockEnterSend(
              {
                isComposing: nativeEvt.isComposing || isComposingRef.current,
                keyCode: nativeEvt.keyCode || e.keyCode,
                shiftKey: e.shiftKey,
              },
              lastCompositionEndAtRef.current,
              Date.now(),
              500
            );
            if (blocked) {
              if (!e.shiftKey) {
                e.preventDefault();
              }
              return;
            }
            e.preventDefault();
            if (canSend) {
              onSend();
            }
          }
        }}
        placeholder={placeholder}
        className="w-full resize-none bg-transparent text-[14px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:!shadow-none"
      />

      <div className="flex items-center justify-between pt-2 gap-2">
        {/* Left: ＋ (附件)、供应商图标按钮、模型与推理强度、审批模式 */}
        <div className="flex items-center gap-1.5 relative flex-wrap">
          <button
            type="button"
            onClick={onAttach}
            title="添加附件"
            aria-label="添加附件"
            className="h-7 w-7 rounded-full flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>

          {/* Provider Icon Button (AgentIcon with user-provided file or circular initials fallback) */}
          <div className="relative">
            <button
              type="button"
              data-testid={`${testIdPrefix}-provider-btn`}
              onClick={() => {
                setShowProviderMenu((o) => !o);
                setShowModelMenu(false);
                setShowAccessMenu(false);
              }}
              title={activeProvider ? `供应商：${activeProvider.name}` : '未配置供应商（点击前往设置）'}
              aria-label={activeProvider ? `当前供应商 ${activeProvider.name}` : '供应商设置'}
              className="h-7 px-1.5 rounded-[7px] hover:bg-[var(--color-surface-hover)] flex items-center gap-1 transition-colors cursor-pointer"
            >
              <AgentIcon id={activeProvider?.id} name={activeProvider?.name} size={20} />
              <ChevronDown className="w-3 h-3 text-[var(--color-text-muted)]" />
            </button>

            {showProviderMenu && (
              <div
                data-testid={`${testIdPrefix}-provider-menu`}
                className="absolute left-0 bottom-full mb-1.5 w-60 p-1 rounded-[10px] bg-[var(--color-surface-elevated)] shadow-[inset_0_0_0_1px_var(--color-border),0_12px_28px_rgba(0,0,0,0.16)] z-50"
              >
                {configuredProviders.length > 0 && (
                  <div className="max-h-56 overflow-y-auto space-y-0.5 pb-1">
                    {configuredProviders.map((prov) => {
                      const active = activeProvider?.id === prov.id;
                      return (
                        <button
                          key={prov.id}
                          type="button"
                          data-testid={`provider-opt-${prov.id}`}
                          onClick={() => {
                            setActiveProviderId(prov.id);
                            if (prov.models[0]) onModelChange(prov.models[0]);
                            setShowProviderMenu(false);
                          }}
                          className={`w-full px-2.5 py-1.5 rounded-[7px] text-left flex items-center justify-between gap-2 text-[12.5px] cursor-pointer ${
                            active
                              ? 'bg-[var(--color-surface-muted)] font-medium text-[var(--color-text)]'
                              : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text)]'
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <AgentIcon id={prov.id} name={prov.name} size={20} />
                            <span className="truncate">{prov.name}</span>
                          </span>
                          <span className="flex items-center gap-1.5 shrink-0">
                            {prov.integrationStatus === 'unverified' && (
                              <span className="px-1 py-0.2 rounded bg-[var(--color-surface-muted)] text-[10px] text-[var(--color-text-muted)]">
                                接入方式待验证
                              </span>
                            )}
                            {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div
                  className={
                    configuredProviders.length > 0
                      ? 'pt-1 border-t border-[var(--color-border)]'
                      : ''
                  }
                >
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-provider-settings-btn`}
                    onClick={() => {
                      setShowProviderMenu(false);
                      navigateToEntity('settings', 'model-sources');
                    }}
                    className="w-full px-2.5 py-1.5 rounded-[7px] text-left flex items-center gap-2 text-[12px] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text)] cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5 shrink-0" />
                    <span>供应商设置</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Model & Reasoning Effort */}
          <div className="relative">
            <button
              type="button"
              data-testid={`${testIdPrefix}-model-effort-btn`}
              onClick={() => {
                setShowModelMenu((o) => !o);
                setShowProviderMenu(false);
                setShowAccessMenu(false);
              }}
              aria-label="选择模型与推理强度"
              className="h-7 px-2 rounded-[7px] flex items-center gap-1.5 text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer whitespace-nowrap"
            >
              <span className="truncate max-w-[160px]">
                <span data-testid={`${testIdPrefix}-model-label`}>{modelView.label}</span>
                {effectiveModel ? ` · ${reasoningEffort}` : ''}
              </span>
              {modelView.options.length > 0 && (
                <span
                  data-testid={`${testIdPrefix}-demo-model-badge`}
                  className="px-1 py-0.2 rounded bg-[var(--color-surface-muted)] text-[10px] text-[var(--color-text-muted)]"
                >
                  {isRealDataMode ? '未验证模型名' : '演示模型名'}
                </span>
              )}
              <ChevronDown className="w-3 h-3 opacity-75 shrink-0" />
            </button>

            {showModelMenu && (
              <div className="absolute left-0 bottom-full mb-1.5 w-60 p-2 rounded-[12px] bg-[var(--color-surface-elevated)] shadow-[inset_0_0_0_1px_var(--color-border),0_12px_28px_rgba(0,0,0,0.16)] z-50 space-y-2.5">
                <div>
                  <div className="px-1.5 pb-1 flex items-center justify-between gap-2 text-[11px] text-[var(--color-text-muted)]">
                    <span className="truncate">
                      {activeProvider ? `${activeProvider.name} 模型` : '模型'}
                    </span>
                    {modelView.options.length > 0 && (
                      <span className="px-1.5 py-0.2 rounded bg-[var(--color-surface-muted)] text-[10px] shrink-0">
                        {isRealDataMode ? '未验证模型名' : '演示模型名'}
                      </span>
                    )}
                  </div>
                  <div className="space-y-0.5">
                    {modelView.options.length === 0 ? (
                      <div
                        data-testid={`${testIdPrefix}-model-empty`}
                        className="px-2 py-1 text-[12px] text-[var(--color-text-muted)]"
                      >
                        {modelView.label}
                      </div>
                    ) : modelView.options.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => onModelChange(m)}
                        className={`w-full px-2 py-1 rounded-[6px] flex items-center justify-between text-[12px] cursor-pointer ${
                          modelView.value === m
                            ? 'bg-[var(--color-surface-muted)] font-medium text-[var(--color-text)]'
                            : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text)]'
                        }`}
                      >
                        <span className="truncate">{m}</span>
                        {modelView.value === m && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    ))}
                  </div>
                  <div className="px-1.5 pt-1 text-[10.5px] text-[var(--color-text-muted)] leading-snug">
                    接入适配器后将由 Agent 实时读取真实模型列表
                  </div>
                </div>

                <div className="pt-2 border-t border-[var(--color-border)]">
                  <div className="px-1.5 pb-1.5 text-[11px] text-[var(--color-text-muted)]">
                    推理强度
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-[8px] bg-[var(--color-bg)]">
                    {(['低', '中', '高'] as ReasoningEffort[]).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => {
                          onReasoningEffortChange(lvl);
                          setShowModelMenu(false);
                        }}
                        className={`py-1 rounded-[6px] text-[11.5px] font-medium cursor-pointer transition-colors ${
                          reasoningEffort === lvl
                            ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                            : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                        }`}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Approval Mode */}
          <div className="relative">
            <button
              type="button"
              data-testid={`${testIdPrefix}-access-btn`}
              onClick={() => {
                setShowAccessMenu((o) => !o);
                setShowProviderMenu(false);
                setShowModelMenu(false);
              }}
              aria-label="审批模式"
              className={`h-7 px-2 rounded-[7px] flex items-center gap-1 text-[12px] font-medium hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer whitespace-nowrap ${
                approvalMode === 'full_access'
                  ? 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                  : 'text-[var(--color-warning)]'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>{approvalModeLabel(approvalMode)}</span>
              <ChevronDown className="w-3 h-3 opacity-75" />
            </button>

            {showAccessMenu && (
              <div className="absolute left-0 bottom-full mb-1.5 w-48 p-1 rounded-[10px] bg-[var(--color-surface-elevated)] shadow-[inset_0_0_0_1px_var(--color-border),0_12px_28px_rgba(0,0,0,0.16)] z-50 space-y-0.5">
                {[
                  { value: 'full_access' as const, label: approvalModeLabel('full_access'), desc: '自动运行命令与编辑' },
                  { value: 'on_request' as const, label: approvalModeLabel('on_request'), desc: '关键写入与高危步骤需审批' },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      onApprovalModeChange(opt.value);
                      setShowAccessMenu(false);
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-[7px] text-left flex items-center justify-between text-[12px] cursor-pointer ${
                      approvalMode === opt.value
                        ? 'bg-[var(--color-surface-muted)] font-medium text-[var(--color-text)]'
                        : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    <div>
                      <div>{opt.label}</div>
                      <div className="text-[10.5px] text-[var(--color-text-muted)]">
                        {opt.desc}
                      </div>
                    </div>
                    {approvalMode === opt.value && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right: Circular Send Button only (No Mic, No Cost Estimate) */}
        <button
          type="button"
          data-testid={`${testIdPrefix}-send-btn`}
          onClick={onSend}
          disabled={!canSend}
          title={isBudgetPaused ? '今日预算已满 · 已暂停' : '发送目标'}
          aria-label="发送目标"
          className={`w-8 h-8 rounded-full flex items-center justify-center transition-all shrink-0 ${
            canSend
              ? 'bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 cursor-pointer'
              : 'bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] cursor-default'
          }`}
        >
          <Send className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

interface CodexStartPageProps {
  selectedModel: string;
  onModelChange: (model: string) => void;
  reasoningEffort: ReasoningEffort;
  onReasoningEffortChange: (effort: ReasoningEffort) => void;
  approvalMode: ApprovalMode;
  onApprovalModeChange: (mode: ApprovalMode) => void;
}

const DIVISION_OPTIONS: {
  value: GoalDivisionMode;
  label: string;
  desc: string;
}[] = [
  {
    value: 'auto',
    label: '自动',
    desc: '先由一个执行者开始，任务较大时建议你拆分。',
  },
  {
    value: 'single',
    label: '独立完成',
    desc: '只用一个执行者，不拆分。',
  },
  {
    value: 'collab',
    label: '团队协作',
    desc: '拆成多个任务，由多个执行者分工，关键步骤需要你审批。',
  },
];

export const CodexStartPage: React.FC<CodexStartPageProps> = ({
  selectedModel,
  onModelChange,
  reasoningEffort,
  onReasoningEffortChange,
  approvalMode,
  onApprovalModeChange,
}) => {
  const {
    currentProject,
    localMode,
    setLocalMode,
    goalDivisionMode,
    setGoalDivisionMode,
    submitStartPagePrompt,
  } = useGoalsStore((s) => ({
    currentProject: s.currentProject,
    localMode: s.localMode,
    setLocalMode: s.setLocalMode,
    goalDivisionMode: s.goalDivisionMode,
    setGoalDivisionMode: s.setGoalDivisionMode,
    submitStartPagePrompt: s.submitStartPagePrompt,
  }));
  const isBudgetPaused = useBudgetStore((s) => s.isBudgetPaused);
  const addToast = useUiStore((s) => s.addToast);
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);

  const [draft, setDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localMenuOpen, setLocalMenuOpen] = useState(false);
  const [divisionMenuOpen, setDivisionMenuOpen] = useState(false);
  const controlsRef = useRef<HTMLDivElement>(null);
  const startTextareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (controlsRef.current && !controlsRef.current.contains(e.target as Node)) {
        setLocalMenuOpen(false);
        setDivisionMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const isGitRepo = currentProject.isGit !== false && currentProject.branch !== '无 Git';
  const suggestions = getSuggestedPromptsForProject(currentProject);
  const currentDivision =
    DIVISION_OPTIONS.find((d) => d.value === goalDivisionMode) || DIVISION_OPTIONS[0];

  const handleSubmit = async (promptText?: string) => {
    const text = (promptText ?? draft).trim();
    if (!text || submitting) return;
    if (!promptText) {
      setDraft('');
    }
    setSubmitting(true);
    try {
      await submitStartPagePrompt(
        text,
        selectedModel,
        approvalMode === 'full_access',
        goalDivisionMode,
        approvalMode
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="codex-start-page"
      className="flex-1 overflow-y-auto px-8 py-8 flex flex-col items-center"
    >
      <div className="w-full max-w-[720px] mx-auto my-auto flex flex-col items-center pt-0 pb-10">
        {/* Title Row: enlarged hero greeting centered in the upper open space */}
        <div className="w-full flex items-center justify-center gap-3.5 mb-[104px]">
          <BrandLogo size={44} className="w-11 h-11" />
          <h1 className="text-[34px] leading-[42px] font-semibold tracking-tight text-[var(--color-text)]">
            {START_TITLE}
          </h1>
        </div>

        {/* Recessed Top Tray + Elevated Composer Stack */}
        <div className="w-full">
          {/* Recessed Top Tray: aligned full-width with composer below */}
          <div
            ref={controlsRef}
            data-testid="start-context-tray"
            className="w-full px-3.5 pt-2 pb-5 -mb-3.5 rounded-t-[18px] bg-[var(--color-panel)] border border-b-0 border-[var(--color-border)]/80 flex items-center justify-start flex-wrap gap-1 text-[12.5px] text-[var(--color-text-secondary)]"
          >
            <span className="text-[12px] text-[var(--color-text-muted)] pl-1 pr-0.5 select-none">
              运行于
            </span>
            <ProjectPickerPopover variant="tray" />

            <span
              className="h-3.5 w-[1px] bg-[var(--color-border)] mx-0.5 shrink-0"
              aria-hidden="true"
            />

            {/* Local Mode Dropdown (本地 / 隔离工作树; no 云端) */}
            <div className="relative">
              <button
                type="button"
                data-testid="start-local-mode-btn"
                onClick={() => {
                  setLocalMenuOpen((o) => !o);
                  setDivisionMenuOpen(false);
                }}
                className="h-7 px-2 rounded-[7px] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] flex items-center gap-1 text-[12.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer transition-colors"
              >
                <span>{localMode === 'worktree' ? '隔离工作树' : '本地'}</span>
                <ChevronDown className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
              </button>

              {localMenuOpen && (
                <div
                  data-testid="start-local-mode-menu"
                  className="absolute left-0 top-full mt-1.5 w-[270px] p-1.5 rounded-[10px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-xl z-50 space-y-0.5"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setLocalMode('local' as LocalExecutionMode);
                      setLocalMenuOpen(false);
                    }}
                    className={`w-full px-2.5 py-2 rounded-[7px] text-left flex items-start justify-between gap-2 cursor-pointer ${
                      localMode === 'local'
                        ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
                        : 'hover:bg-[var(--color-surface-hover)] text-[var(--color-text)]'
                    }`}
                  >
                    <div>
                      <div className="text-[12.5px] font-medium">本地</div>
                      <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
                        直接在所选项目目录中运行
                      </div>
                    </div>
                    {localMode === 'local' && <Check className="w-3.5 h-3.5 mt-0.5 shrink-0" />}
                  </button>

                  <button
                    type="button"
                    disabled={!isGitRepo}
                    onClick={() => {
                      if (!isGitRepo) return;
                      setLocalMode('worktree' as LocalExecutionMode);
                      setLocalMenuOpen(false);
                    }}
                    className={`w-full px-2.5 py-2 rounded-[7px] text-left flex items-start justify-between gap-2 ${
                      !isGitRepo
                        ? 'opacity-50 cursor-not-allowed text-[var(--color-text-muted)]'
                        : localMode === 'worktree'
                        ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)] cursor-pointer'
                        : 'hover:bg-[var(--color-surface-hover)] text-[var(--color-text)] cursor-pointer'
                    }`}
                  >
                    <div>
                      <div className="text-[12.5px] font-medium">隔离工作树</div>
                      <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
                        {isGitRepo
                          ? '每个任务新建 git worktree，互不干扰'
                          : '当前目录非 Git 仓库，无法创建 git worktree'}
                      </div>
                    </div>
                    {localMode === 'worktree' && isGitRepo && (
                      <Check className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    )}
                  </button>
                </div>
              )}
            </div>

            <span
              className="h-3.5 w-[1px] bg-[var(--color-border)] mx-0.5 shrink-0"
              aria-hidden="true"
            />

            {/* Division Mode Dropdown: 自动（默认）/ 单人 / 协作 */}
            <div className="relative">
              <button
                type="button"
                data-testid="start-division-mode-btn"
                onClick={() => {
                  setDivisionMenuOpen((o) => !o);
                  setLocalMenuOpen(false);
                }}
                className="h-7 px-2 rounded-[7px] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] flex items-center gap-1 text-[12.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer transition-colors"
              >
                <span>{currentDivision.label}</span>
                <ChevronDown className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
              </button>

              {divisionMenuOpen && (
                <div
                  data-testid="start-division-mode-menu"
                  className="absolute left-0 top-full mt-1.5 w-[310px] p-1.5 rounded-[10px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-xl z-50 space-y-0.5"
                >
                  {DIVISION_OPTIONS.map((opt) => {
                    const active = goalDivisionMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        data-testid={`division-opt-${opt.value}`}
                        onClick={() => {
                          setGoalDivisionMode(opt.value);
                          setDivisionMenuOpen(false);
                        }}
                        className={`w-full px-2.5 py-2 rounded-[7px] text-left flex items-start justify-between gap-2 cursor-pointer ${
                          active
                            ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
                            : 'hover:bg-[var(--color-surface-hover)] text-[var(--color-text)]'
                        }`}
                      >
                        <div>
                          <div className="text-[12.5px] font-medium flex items-center gap-1.5">
                            <span>{opt.label}</span>
                            {opt.value === 'auto' && (
                              <span className="text-[10.5px] font-normal text-[var(--color-text-muted)]">
                                {isRealDataMode ? '默认 · 规则判定' : '默认 · 演示规则'}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5 leading-relaxed">
                            {opt.desc}
                          </div>
                        </div>
                        {active && <Check className="w-3.5 h-3.5 mt-0.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Shared Composer (overlaps bottom of tray cleanly) */}
          <div className="relative z-10 w-full">
            <CodexComposer
              value={draft}
              onChange={setDraft}
              onSend={() => handleSubmit()}
              placeholder="描述你想完成的事"
              isGenerating={submitting}
              isBudgetPaused={isBudgetPaused}
              approvalMode={approvalMode}
              onApprovalModeChange={onApprovalModeChange}
              selectedModel={selectedModel}
              onModelChange={onModelChange}
              reasoningEffort={reasoningEffort}
              onReasoningEffortChange={onReasoningEffortChange}
              onAttach={() => addToast('添加附件', '支持附加上下文文档或代码片段')}
              testIdPrefix="start-page"
              rows={3}
              textareaRef={startTextareaRef}
            />
          </div>
        </div>

        {/* Suggested Chips (3 workspace prompts + 起草客户回复 template) */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 w-full mt-4">
          {suggestions.map((item) => (
            <button
              key={item.title}
              type="button"
              data-testid={item.fillOnly ? 'start-suggestion-customer-reply' : 'start-suggestion-card'}
            onClick={() => {
              setDraft(`${item.prompt}${item.fillOnly ? '：\n' : ''}`);
              window.setTimeout(() => {
                startTextareaRef.current?.focus();
              }, 20);
            }}
              className="p-3 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)] text-left transition-colors cursor-pointer flex flex-col gap-1"
            >
              <div className="text-[13px] font-medium text-[var(--color-text)] truncate">
                {item.title}
              </div>
              <div className="text-[11.5px] text-[var(--color-text-secondary)] line-clamp-2 leading-relaxed">
                {item.subtitle}
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

interface GoalOverviewPanelProps {
  goal: Conversation;
  onOpenTaskThread: (task: TaskNode) => void;
  changesSummary?: {
    fileCount: number;
    additions: number;
    deletions: number;
    files: { id: string; filePath: string; additions: number; deletions: number }[];
  };
  onViewChanges?: () => void;
  onViewFileChange?: (file: { id: string; filePath: string }) => void;
  onRevertChanges?: () => void;
}

/**
 * 阶段 1.4 目标视图（协作目标的默认落地页）：
 * 居中单列，最大宽度约 960px，三块依次排列 + 底部今日用量与预算一行小字：
 * 1. 目标标题 + 状态 + 摘要（已拆成几个任务、几个执行者） + RouterDispatchCard
 * 2. 待我决策（该目标下的待审批 / 阻塞项，复用收件箱行动作）
 * 3. 进行中的任务（行式列表：状态图标、任务标题、执行者、分支、进度，点击进入线程页）
 * 4. 今日用量与预算（未设置预算时仅显示已用）
 */
export const GoalOverviewPanel: React.FC<GoalOverviewPanelProps> = ({
  goal,
  onOpenTaskThread,
  changesSummary,
  onViewChanges,
  onViewFileChange,
  onRevertChanges,
}) => {
  const {
    tasks,
    currentProject,
    resolveBlockerTask,
    confirmRouterDispatch,
  } = useGoalsStore((s) => ({
    tasks: s.tasks,
    currentProject: s.currentProject,
    resolveBlockerTask: s.resolveBlockerTask,
    confirmRouterDispatch: s.confirmRouterDispatch,
  }));
  const { approvals, handleApprovalAction, inboxItems, refreshInbox, unblockTask } = useInboxStore((s) => ({
    approvals: s.approvals,
    handleApprovalAction: s.handleApprovalAction,
    inboxItems: s.inboxItems,
    refreshInbox: s.refreshInbox,
    unblockTask: s.unblockTask,
  }));
  const navigateToEntity = useUiStore((s) => s.navigateToEntity);
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);
  const { goalsStore: goalsApiBacked, inboxStore: inboxApiBacked } =
    usePlatformStores().apiBackedStores;
  const goalsInboxBacked = goalsApiBacked && inboxApiBacked;
  const { dailyUsedRmb, dailyBudgetRmb } = useBudgetStore((s) => ({
    dailyUsedRmb: s.dailyUsedRmb,
    dailyBudgetRmb: s.dailyBudgetRmb,
  }));

  const [changesPreviewOpen, setChangesPreviewOpen] = useState(false);
  const [expandedApprovalId, setExpandedApprovalId] = useState<string | null>(null);

  useEffect(() => {
    if (!goalsInboxBacked) return;
    void refreshInbox();
  }, [goalsInboxBacked, refreshInbox, approvals, tasks]);

  const linkedTasks = (goal.goalTaskIds || [])
    .map((tid) => tasks.find((t) => t.id === tid))
    .filter((t): t is TaskNode => Boolean(t));
  const displayedTasks = linkedTasks.length > 0 ? linkedTasks : tasks.slice(0, 4);

  const uniqueExecutors = Array.from(new Set(displayedTasks.map((t) => t.ownerName)));
  const dispatchMsg = [...goal.messages].reverse().find((m) => m.routerDispatch);

  // 严格按本目标 ID / 本目标任务 ID 过滤待我决策审批，不展示无关的全局审批
  const pendingDecisionApprovals = getGoalPendingApprovals(goal, approvals);
  const blockedGoalTasks = displayedTasks.filter((t) => t.status === '已阻塞');
  const budgetState = getBudgetState(dailyUsedRmb, dailyBudgetRmb);

  return (
    <div
      data-testid="goal-overview-panel"
      className="flex-1 overflow-y-auto px-8 py-7 bg-[var(--color-surface)]"
    >
      <div className="max-w-[960px] mx-auto space-y-6">
        {/* Block 1: 目标标题 + 状态 + 一行摘要 */}
        <section className="space-y-3">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <UnifiedStatusIcon status={goal.threadStatus || 'running'} />
                <h1 className="text-[22px] leading-[30px] font-semibold text-[var(--color-text)] truncate">
                  {goal.title}
                </h1>
                <span className="px-2 py-0.5 rounded-[6px] bg-[var(--color-surface-muted)] text-[11.5px] font-medium text-[var(--color-text-secondary)]">
                  团队协作
                </span>
                {goal.goalAutoClassified && (
                  <span className="text-[11.5px] text-[var(--color-text-muted)]">
                    {isRealDataMode ? '自动判定' : '自动判定（演示规则）'}
                  </span>
                )}
              </div>
              <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
                已拆成 {displayedTasks.length} 个任务 · {uniqueExecutors.length} 个执行者（
                {uniqueExecutors.join('、')}）
              </p>
            </div>
          </div>

          {dispatchMsg?.routerDispatch && (
            <RouterDispatchCard
              plan={dispatchMsg.routerDispatch}
              summary={buildRouterDispatchSummary({
                project: currentProject.name,
                branch: currentProject.branch,
                executors: uniqueExecutors,
                approvalMode: approvalModeLabel(goal.approvalMode),
                budgetUsedRmb: dailyUsedRmb,
                budgetLimitRmb: dailyBudgetRmb,
              })}
              onConfirmDispatch={() => confirmRouterDispatch(goal.id, dispatchMsg.id)}
              onInspectAgent={() => navigateToEntity('settings', 'executors')}
              onOpenTasks={() => navigateToEntity('tasks')}
            />
          )}

          {changesSummary && changesSummary.fileCount > 0 && (
            <div
              data-testid="chat-changes-card"
              className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden"
            >
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap bg-[var(--color-panel)]/50">
                <button
                  type="button"
                  onClick={() => setChangesPreviewOpen((v) => !v)}
                  aria-expanded={changesPreviewOpen}
                  className="flex items-center gap-2.5 text-left min-w-0 cursor-pointer"
                >
                  <span className="w-7 h-7 rounded-[8px] bg-[var(--color-surface)] border border-[var(--color-border)] flex items-center justify-center shrink-0">
                    <FileDiff className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-[var(--color-text)]">
                      已编辑 {changesSummary.fileCount} 个文件
                    </span>
                    <span className="font-mono tabular-nums text-[12px] flex items-center gap-1.5">
                      <span className="text-[var(--color-success)]">
                        +{changesSummary.additions}
                      </span>
                      <span className="text-[var(--color-danger)]">
                        -{changesSummary.deletions}
                      </span>
                    </span>
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-[var(--color-text-muted)] transition-transform duration-150 ${
                      changesPreviewOpen ? '' : '-rotate-90'
                    }`}
                  />
                </button>

                <div className="flex items-center gap-1.5 shrink-0">
                  {onRevertChanges && (
                    <button
                      type="button"
                      data-testid="chat-revert-changes-btn"
                      onClick={onRevertChanges}
                      className="h-7 px-2.5 rounded-[7px] text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] inline-flex items-center gap-1 transition-colors cursor-pointer"
                    >
                      <span>撤销</span>
                      <RotateCcw className="w-3 h-3" />
                    </button>
                  )}
                  {onViewChanges && (
                    <button
                      type="button"
                      data-testid="chat-view-changes-btn"
                      onClick={onViewChanges}
                      className="h-7 px-3 rounded-[7px] bg-[var(--color-surface)] border border-[var(--color-border)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] transition-colors cursor-pointer"
                    >
                      查看变更
                    </button>
                  )}
                </div>
              </div>

              {changesPreviewOpen && (
                <div className="divide-y divide-[var(--color-border)]/60 border-t border-[var(--color-border)]/70">
                  {changesSummary.files.slice(0, 4).map((f) => {
                    const parts = f.filePath.split('/');
                    const name = parts.pop() || f.filePath;
                    const prefix = parts.length > 0 ? `${parts.join('/')}/` : '';
                    return (
                      <button
                        key={f.id}
                        type="button"
                        data-testid="chat-changes-file-row"
                        data-file-path={f.filePath}
                        onClick={() => {
                          if (onViewFileChange) {
                            onViewFileChange(f);
                          } else {
                            onViewChanges?.();
                          }
                        }}
                        className="w-full px-3.5 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--color-surface-hover)]/60 transition-colors cursor-pointer text-[12px]"
                      >
                        <span className="flex items-center min-w-0">
                          {prefix && (
                            <MiddleEllipsisText
                              text={prefix}
                              maxChars={26}
                              className="text-[var(--color-text-muted)]"
                            />
                          )}
                          <span className="font-medium text-[var(--color-text)] truncate">
                            {name}
                          </span>
                        </span>
                        <span className="font-mono tabular-nums text-[11.5px] shrink-0 flex items-center gap-1">
                          <span className="text-[var(--color-success)]">+{f.additions}</span>
                          <span className="text-[var(--color-danger)]">-{f.deletions}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Block 2: 待我决策 */}
        <section className="space-y-2.5" data-testid="goal-decisions-section">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-semibold text-[var(--color-text)] flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-[var(--color-warning)]" />
              <span>待我决策</span>
              <span className="text-[12px] font-mono text-[var(--color-text-muted)]">
                ({pendingDecisionApprovals.length + blockedGoalTasks.length})
              </span>
            </h2>
          </div>

          {pendingDecisionApprovals.length === 0 && blockedGoalTasks.length === 0 ? (
            <div
              data-testid="goal-decisions-empty"
              className="px-4 py-4 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)] text-[12.5px] text-[var(--color-text-secondary)]"
            >
              暂无待决策，各执行者正在按计划推进。
            </div>
          ) : (
            <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)] overflow-hidden">
              {pendingDecisionApprovals.map((app) => {
                const detail = app as ApprovalDetail;
                const highRisk = isHighRiskApproval(detail);
                const credential = isCredentialApproval(detail);
                const commandText = approvalCommandText(detail);
                const needsReview = isRealDataMode && highRisk;
                const expanded = expandedApprovalId === app.id;
                return (
                  <div
                    key={app.id}
                    className="px-4 py-3 space-y-2 hover:bg-[var(--color-surface-hover)]/50 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[13px] font-medium text-[var(--color-text)] truncate">
                            {app.title}
                          </span>
                          <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-warning-bg)] text-[var(--color-warning)] text-[11px] font-medium shrink-0">
                            {credential ? '凭据审批' : app.type}
                          </span>
                        </div>
                        <div className="text-[12px] text-[var(--color-text-secondary)] truncate mt-0.5">
                          {app.actionSummary} · 发起执行者：{app.requester}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {needsReview && (
                          <button
                            type="button"
                            data-testid={`goal-approval-command-toggle-${app.id}`}
                            onClick={() =>
                              setExpandedApprovalId((current) =>
                                current === app.id ? null : app.id
                              )
                            }
                            className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-text-secondary)] cursor-pointer"
                          >
                            {expanded ? '收起原文' : '展开命令原文'}
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid={`goal-approval-reject-${app.id}`}
                          onClick={() => handleApprovalAction(app.id, '已拒绝')}
                          className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-danger)] cursor-pointer"
                        >
                          拒绝
                        </button>
                        <button
                          type="button"
                          data-testid={`goal-approval-approve-${app.id}`}
                          onClick={() => handleApprovalAction(app.id, '已批准')}
                          disabled={needsReview && !expanded}
                          title={needsReview && !expanded ? '请先展开并核对命令原文' : undefined}
                          className={`h-7 px-3 rounded-[7px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12px] font-medium ${
                            needsReview && !expanded
                              ? 'opacity-45 cursor-not-allowed'
                              : 'hover:opacity-90 cursor-pointer'
                          }`}
                        >
                          批准
                        </button>
                      </div>
                    </div>
                    {needsReview && expanded && (
                      <pre
                        data-testid={`goal-approval-command-${app.id}`}
                        className="p-2.5 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] text-[12px] leading-relaxed text-[var(--color-text)] whitespace-pre-wrap break-all font-mono"
                      >
                        {commandText}
                      </pre>
                    )}
                    {credential && (
                      <div
                        data-testid={`goal-approval-credential-note-${app.id}`}
                        className="px-3 py-2 rounded-[8px] bg-[var(--color-warning-bg)] text-[12px] text-[var(--color-warning)] leading-relaxed"
                      >
                        凭据类审批：批准后本次任务可读取所需凭据。请确认凭据用途与最小权限范围，凭据原文不会在本页展示。
                      </div>
                    )}
                  </div>
                );
              })}

              {blockedGoalTasks.map((t) => {
                const inboxItem = goalsInboxBacked
                  ? inboxItems.find(
                      (item) => item.kind === 'blocked_task' && item.id === t.id
                    )
                  : undefined;
                const canQuickUnblock = inboxItem?.canUnblock === true;
                return (
                  <div
                    key={t.id}
                    className="px-4 py-3 space-y-2 hover:bg-[var(--color-surface-hover)]/50 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium text-[var(--color-text)] truncate">
                          {t.number} {t.title}
                        </div>
                        <div className="text-[12px] text-[var(--color-text-secondary)] truncate mt-0.5">
                          已阻塞 · 执行者：{t.ownerName} · {t.notes || t.description}
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid={`goal-task-unblock-${t.id}`}
                        onClick={() => {
                          if (goalsInboxBacked) {
                            void unblockTask(t.id, '主理人于目标视图申请解除阻塞');
                            return;
                          }
                          resolveBlockerTask(t.id);
                        }}
                        className="h-7 px-3 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] cursor-pointer shrink-0"
                      >
                        {!goalsInboxBacked
                          ? '解除阻塞'
                          : canQuickUnblock
                          ? '解除阻塞'
                          : '申请解除（需审批）'}
                      </button>
                    </div>
                    {inboxItem?.blockKind === 'credential' && (
                      <div
                        data-testid={`goal-credential-block-note-${t.id}`}
                        className="px-3 py-2 rounded-[8px] bg-[var(--color-warning-bg)] text-[12px] text-[var(--color-warning)] leading-relaxed"
                      >
                        凭据类阻塞不能一键解除：提交后会生成独立凭据审批单，批准后才恢复任务。
                      </div>
                    )}
                    {inboxItem?.gateMessage && (
                      <div
                        data-testid={`goal-gate-message-${t.id}`}
                        className="px-3 py-2 rounded-[8px] bg-[var(--color-warning-bg)] text-[12px] text-[var(--color-warning)] leading-relaxed"
                      >
                        {inboxItem.gateMessage}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Block 3: 进行中的任务（行式列表，点击行进入该任务线程页） */}
        <section className="space-y-2.5" data-testid="goal-tasks-section">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-semibold text-[var(--color-text)]">
              进行中的任务
            </h2>
            <span className="text-[12px] text-[var(--color-text-muted)]">
              点击任务行打开执行线程
            </span>
          </div>

          <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)] overflow-hidden">
            {displayedTasks.map((task) => (
              <button
                key={task.id}
                type="button"
                data-testid={`goal-task-row-${task.id}`}
                onClick={() => onOpenTaskThread(task)}
                className="w-full px-4 py-3 flex items-center justify-between gap-4 text-left hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <UnifiedStatusIcon status={task.status} />
                  <span className="text-[13px] font-medium text-[var(--color-text)] truncate">
                    {task.title}
                  </span>
                </div>

                <div className="flex items-center gap-4 text-[12px] text-[var(--color-text-secondary)] shrink-0">
                  <span className="w-24 truncate">{task.ownerName}</span>
                  <span className="font-mono text-[11.5px] text-[var(--color-text-muted)] w-28 truncate">
                    {task.branch}
                  </span>
                  <span className="font-mono tabular-nums w-10 text-right">
                    {task.progress}%
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* Block 4: 今日用量与预算（一行小字，未设置预算时仅显示已用） */}
        <div
          data-testid="goal-budget-line"
          className="pt-2 border-t border-[var(--color-border)] flex items-center justify-between text-[12px] text-[var(--color-text-muted)] tabular-nums"
        >
          <span>
            {budgetState.budget != null
              ? `今日用量：¥${budgetState.used.toFixed(2)} / 每日预算 ¥${budgetState.budget.toFixed(0)}（${budgetState.pct}%）`
              : `今日已用：¥${budgetState.used.toFixed(2)}`}
          </span>
          <button
            type="button"
            onClick={() => navigateToEntity('settings', 'preferences')}
            className="hover:text-[var(--color-text)] cursor-pointer"
          >
            {budgetState.budget != null ? '调整每日预算' : '设置每日预算'}
          </button>
        </div>
      </div>
    </div>
  );
};
