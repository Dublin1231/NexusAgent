import React, { useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  Clock,
  ArrowRight,
  Layers,
  AlertTriangle,
  Copy,
  Check,
  Pencil,
  Trash2,
  BookOpen,
} from 'lucide-react';
import {
  CustomerReplyDraftData,
  RouterDispatchPlan,
  SplitSuggestionData,
} from '../../types/platform';
import { safeCopyText } from '../../utils/clipboard';
import { resolveProviderIdForExecutor } from '../../data/agentCatalog';
import { AgentIcon } from '../common/AgentIcon';
import { useSettingsStore } from '../../stores';

interface RouterDispatchCardProps {
  plan: RouterDispatchPlan;
  summary?: RouterDispatchSummary;
  onConfirmDispatch?: () => void;
  onInspectAgent?: (agentId: string) => void;
  onOpenTasks?: () => void;
}

export interface RouterDispatchSummary {
  project: string;
  branch: string;
  executor: string;
  approvalMode: string;
  timeoutClass: string;
  budgetBalance: string;
}

export function buildRouterDispatchSummary(input: {
  project: string;
  branch?: string | null;
  executors: string[];
  approvalMode: string;
  timeoutClass?: string;
  budgetUsedRmb: number;
  budgetLimitRmb?: number | null;
}): RouterDispatchSummary {
  return {
    project: input.project,
    branch: input.branch || '未分配',
    executor: input.executors.join('、') || '未指定',
    approvalMode: input.approvalMode,
    timeoutClass: input.timeoutClass || '默认超时档',
    budgetBalance: input.budgetLimitRmb == null
      ? `今日已用 ¥${input.budgetUsedRmb.toFixed(2)}`
      : `剩余 ¥${Math.max(0, input.budgetLimitRmb - input.budgetUsedRmb).toFixed(2)} / ¥${input.budgetLimitRmb.toFixed(0)}`,
  };
}

export const RouterDispatchCard: React.FC<RouterDispatchCardProps> = ({
  plan,
  summary,
  onConfirmDispatch,
  onInspectAgent,
  onOpenTasks,
}) => {
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);
  return (
    <div
      data-testid="router-dispatch-card"
      className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)] overflow-hidden my-2"
    >
      {/* Top Bar: Goal Breakdown Header */}
      <div className="px-4 py-3 bg-[var(--color-surface)] border-b border-[var(--color-border)] flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold text-[var(--color-text)]">
                目标拆解方案
              </span>
              <span className="px-1.5 py-0.5 rounded-[5px] text-[10.5px] font-medium bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]">
                {isRealDataMode ? '规则判定' : '演示规则'}
              </span>
            </div>
            <p className="text-[11.5px] text-[var(--color-text-secondary)] truncate mt-0.5">
              {plan.intentSummary}
            </p>
          </div>
        </div>
      </div>

      {summary && (
        <div
          data-testid="router-dispatch-summary"
          className="px-4 py-2.5 bg-[var(--color-surface)] border-b border-[var(--color-border)] grid grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-1.5 text-[11.5px] text-[var(--color-text-secondary)]"
        >
          <span data-testid="router-dispatch-summary-project">项目：{summary.project}</span>
          <span data-testid="router-dispatch-summary-branch">分支：{summary.branch}</span>
          <span data-testid="router-dispatch-summary-executor">执行者：{summary.executor}</span>
          <span data-testid="router-dispatch-summary-approval">权限：{summary.approvalMode}</span>
          <span data-testid="router-dispatch-summary-timeout">超时档：{summary.timeoutClass}</span>
          <span data-testid="router-dispatch-summary-budget">预算余额：{summary.budgetBalance}</span>
          <span data-testid="router-dispatch-summary-safety" className="md:col-span-3 text-[11px]">
            防误写 + 高危审批 + 进程可回收
          </span>
        </div>
      )}

      {/* Dispatched Steps Breakdown */}
      <div className="p-3.5 space-y-2">
        {plan.steps.map((step, index) => {
          const isRunning = step.status === 'running';
          const isDone = step.status === 'completed';
          const statusLabel = isDone ? '已完成' : isRunning ? '执行中' : '待派发';
          return (
            <div
              key={step.id}
              className="px-3.5 py-2.5 rounded-[10px] bg-[var(--color-surface)] border border-[var(--color-border)] flex items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <span className="w-5 h-5 rounded-[6px] bg-[var(--color-surface-muted)] text-[11px] font-mono font-semibold text-[var(--color-text-secondary)] flex items-center justify-center shrink-0 mt-0.5">
                  {index + 1}
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onInspectAgent?.(step.agentId)}
                      className="text-[13px] font-medium text-[var(--color-text)] hover:underline cursor-pointer flex items-center gap-1.5"
                    >
                      <AgentIcon
                        id={
                          resolveProviderIdForExecutor(step.agentId) ||
                          resolveProviderIdForExecutor(step.agentName)
                        }
                        name={step.agentName}
                        size={20}
                      />
                      <span>{step.agentName}</span>
                    </button>
                  </div>
                  <p className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                    {step.taskSummary}
                  </p>
                </div>
              </div>

              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] text-[11px] font-medium shrink-0 ${
                  isDone
                    ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
                    : isRunning
                    ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
                    : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]'
                }`}
              >
                {isDone ? (
                  <CheckCircle2 className="w-3 h-3" />
                ) : isRunning ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Clock className="w-3 h-3" />
                )}
                <span>{statusLabel}</span>
              </span>
            </div>
          );
        })}
      </div>

      {/* Footer Actions */}
      <div className="px-4 py-2.5 bg-[var(--color-surface)] border-t border-[var(--color-border)] flex items-center justify-between gap-2 flex-wrap text-[12px]">
        <div className="flex items-center gap-1.5 text-[var(--color-text-secondary)] min-w-0">
          <Layers className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            {plan.dispatched
              ? `已将 ${plan.steps.length} 项任务分配至执行者团队协作推进`
              : '等待你确认拆解方案后派发'}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {!plan.dispatched && onConfirmDispatch && (
            <button
              type="button"
              onClick={onConfirmDispatch}
              className="h-7 px-3 rounded-[7px] bg-[var(--color-text)] text-[var(--color-surface)] font-medium hover:opacity-90 transition-opacity cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <span>确认派发</span>
              <ArrowRight className="w-3 h-3 shrink-0" />
            </button>
          )}
          {onOpenTasks && (
            <button
              type="button"
              onClick={onOpenTasks}
              className="h-7 px-2.5 rounded-[7px] bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)] border border-[var(--color-border)] text-[var(--color-text)] font-medium transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <span>查看任务列表</span>
              <ArrowRight className="w-3 h-3 shrink-0" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

interface SplitSuggestionCardProps {
  suggestion: SplitSuggestionData;
  onAccept: () => void;
  onContinueSingle: () => void;
}

export const SplitSuggestionCard: React.FC<SplitSuggestionCardProps> = ({
  suggestion,
  onAccept,
  onContinueSingle,
}) => {
  const isPending = suggestion.status === 'pending';
  const reasonText = suggestion.reason.replace(/演示规则/g, '规则判定');

  return (
    <div
      data-testid="split-suggestion-card"
      className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)] overflow-hidden my-2.5"
    >
      <div className="px-4 py-3 bg-[var(--color-surface)] border-b border-[var(--color-border)] flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[13.5px] font-semibold text-[var(--color-text)]">
              任务拆分建议
            </span>
            <span className="px-1.5 py-0.5 rounded-[5px] text-[10.5px] font-medium bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]">
              规则判定
            </span>
            {suggestion.status === 'accepted' && (
              <span className="px-1.5 py-0.5 rounded-[5px] text-[10.5px] font-medium bg-[var(--color-success-bg)] text-[var(--color-success)]">
                已同意拆分
              </span>
            )}
            {suggestion.status === 'dismissed' && (
              <span className="px-1.5 py-0.5 rounded-[5px] text-[10.5px] font-medium bg-[var(--color-surface-muted)] text-[var(--color-text-muted)]">
                已继续独立完成
              </span>
            )}
          </div>
          <p className="text-[12.5px] text-[var(--color-text)] mt-1 leading-relaxed">
            建议拆成 <strong>{suggestion.taskCount}</strong> 个任务，由{' '}
            <strong>{suggestion.executorCount}</strong> 个执行者团队协作，
            {suggestion.usageMultiplier == null ? (
              <span data-testid="split-usage-estimate">预计用量：暂无法估算</span>
            ) : (
              <span data-testid="split-usage-estimate">
                预计用量：约为独立完成的 <strong>{suggestion.usageMultiplier}</strong> 倍
              </span>
            )}
            。
          </p>
          <p className="text-[11.5px] text-[var(--color-text-secondary)] mt-0.5">
            判定依据：{reasonText}
          </p>
        </div>
      </div>

      <div className="px-4 py-3 space-y-1.5">
        {suggestion.proposedPlan.steps.map((step, idx) => (
          <div
            key={step.id}
            className="px-3 py-2 rounded-[8px] bg-[var(--color-surface)] border border-[var(--color-border)] flex items-center justify-between gap-3 text-[12px]"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-4 h-4 rounded-[4px] bg-[var(--color-surface-muted)] text-[10.5px] font-mono text-[var(--color-text-secondary)] flex items-center justify-center shrink-0">
                {idx + 1}
              </span>
              <AgentIcon
                id={
                  resolveProviderIdForExecutor(step.agentId) ||
                  resolveProviderIdForExecutor(step.agentName)
                }
                name={step.agentName}
                size={20}
              />
              <span className="font-medium text-[var(--color-text)] shrink-0">
                {step.agentName}
              </span>
              <span className="text-[var(--color-text-secondary)] truncate">
                {step.taskSummary}
              </span>
            </div>
          </div>
        ))}
      </div>

      {isPending && (
        <div className="px-4 py-2.5 bg-[var(--color-surface)] border-t border-[var(--color-border)] flex items-center justify-end gap-2">
          <button
            type="button"
            data-testid="split-continue-single-btn"
            onClick={onContinueSingle}
            className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
          >
            继续独立完成
          </button>
          <button
            type="button"
            data-testid="split-accept-btn"
            onClick={onAccept}
            className="h-8 px-3.5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[12.5px] font-medium transition-opacity cursor-pointer"
          >
            同意拆分
          </button>
        </div>
      )}
    </div>
  );
};

interface CustomerReplyDraftCardProps {
  draft: CustomerReplyDraftData;
  onCopyAndRecord: (finalDraftText: string) => void;
  onDiscard: () => void;
  onOpenEvidence?: (evidenceId: string) => void;
}

export const CustomerReplyDraftCard: React.FC<CustomerReplyDraftCardProps> = ({
  draft,
  onCopyAndRecord,
  onDiscard,
  onOpenEvidence,
}) => {
  const [isEditing, setIsEditing] = useState(false);
  const [editedText, setEditedText] = useState(draft.draftText);
  const [copiedRecently, setCopiedRecently] = useState(false);

  const hasSensitive = draft.sensitiveMatches.length > 0;
  const isDiscarded = draft.status === 'discarded';

  const handleCopy = async (textToCopy: string) => {
    await safeCopyText(textToCopy);
    setCopiedRecently(true);
    setIsEditing(false);
    onCopyAndRecord(textToCopy);
    window.setTimeout(() => setCopiedRecently(false), 2500);
  };

  return (
    <div
      data-testid="customer-reply-draft-card"
      className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel)] overflow-hidden my-2.5"
    >
      {/* Card Header */}
      <div className="px-4 py-3 bg-[var(--color-surface)] border-b border-[var(--color-border)] flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[13.5px] font-semibold text-[var(--color-text)]">
            客户回复草稿
          </span>
          {hasSensitive && (
            <span
              data-testid="sensitive-confirm-badge"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[5px] bg-[var(--color-warning-bg)] text-[var(--color-warning)] text-[11px] font-medium"
            >
              <AlertTriangle className="w-3 h-3" />
              <span>建议人工确认（命中：{draft.sensitiveMatches.join('、')}）</span>
            </span>
          )}
          {draft.status === 'copied' && (
            <span className="px-2 py-0.5 rounded-[5px] bg-[var(--color-success-bg)] text-[var(--color-success)] text-[11px] font-medium">
              已复制并存证
            </span>
          )}
          {isDiscarded && (
            <span className="px-2 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] text-[11px] font-medium">
              已丢弃
            </span>
          )}
        </div>
        {draft.evidenceId && onOpenEvidence && (
          <button
            type="button"
            onClick={() => onOpenEvidence(draft.evidenceId!)}
            className="text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:underline cursor-pointer"
          >
            查看存证记录 →
          </button>
        )}
      </div>

      {/* Draft Body */}
      <div className={`p-4 space-y-3.5 ${isDiscarded ? 'opacity-55' : ''}`}>
        {isEditing ? (
          <textarea
            rows={6}
            value={editedText}
            onChange={(e) => setEditedText(e.target.value)}
            data-testid="customer-reply-edit-textarea"
            aria-label="编辑回复草稿"
            className="w-full p-3 rounded-[9px] border border-[var(--color-border-strong)] bg-[var(--color-surface)] text-[13.5px] leading-[22px] text-[var(--color-text)] focus:outline-none"
          />
        ) : (
          <div
            data-testid="customer-reply-draft-body"
            className="p-3.5 rounded-[9px] bg-[var(--color-surface)] border border-[var(--color-border)] text-[13.5px] leading-[22px] text-[var(--color-text)] whitespace-pre-wrap select-text"
          >
            {editedText}
          </div>
        )}

        {/* 依据 (References) */}
        <div
          data-testid="customer-reply-references"
          className="rounded-[9px] bg-[var(--color-surface)]/80 border border-[var(--color-border)] p-3 space-y-2"
        >
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--color-text-secondary)]">
            <BookOpen className="w-3.5 h-3.5" />
            <span>依据（项目内规范 · 演示资料）</span>
          </div>
          <div className="space-y-1.5">
            {draft.references.map((ref, idx) => (
              <div key={idx} className="text-[12px] leading-relaxed">
                <span className="font-medium text-[var(--color-text)]">{ref.title}：</span>
                <span className="text-[var(--color-text-secondary)]">{ref.snippet}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Action Bar + Permanent Non-Auto-Send Footer */}
      <div className="px-4 py-2.5 bg-[var(--color-surface)] border-t border-[var(--color-border)] flex items-center justify-between gap-3 flex-wrap">
        <span
          data-testid="customer-reply-disclaimer"
          className="text-[11.5px] text-[var(--color-text-muted)]"
        >
          仅生成草稿，不会自动发送
        </span>

        {!isDiscarded && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="customer-reply-discard-btn"
              onClick={onDiscard}
              className="h-8 px-2.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-danger)] inline-flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>丢弃</span>
            </button>

            {isEditing ? (
              <button
                type="button"
                data-testid="customer-reply-save-copy-btn"
                onClick={() => handleCopy(editedText)}
                className="h-8 px-3.5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>保存并复制回复</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="customer-reply-edit-btn"
                  onClick={() => setIsEditing(true)}
                  className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>修改后复制</span>
                </button>
                <button
                  type="button"
                  data-testid="customer-reply-copy-btn"
                  onClick={() => handleCopy(editedText)}
                  className="h-8 px-3.5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedRecently ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>复制回复</span>
                    </>
                  )}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

