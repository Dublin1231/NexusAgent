/**
 * 对话内联审批卡（RL-1d / P-03）。
 *
 * 只依赖 approval 快照与 onApprove / onReject / onReturn 回调，不读取 ChatModule 或
 * inboxStore 的内部状态，便于 CHAT-2 循环审批直接复用。拒绝的二次确认由 onReject
 * 处理器负责（沿用 FE-06a：real 模式在既有审批 action 内 window.confirm），卡片本身
 * 不再重复弹窗。
 */
import React, { useState } from 'react';
import { CheckCircle2, ChevronDown, ShieldAlert, XCircle } from 'lucide-react';
import type { ApprovalItem, Conversation } from '../../types/platform';
import {
  approvalCommandText,
  isCredentialApproval,
  isHighRiskApproval,
  type ApprovalDetail,
} from '../../services/api/approvalsApi';
import { getGoalPendingApprovals } from '../../utils/workbenchHelpers';

export interface ChatInlineApprovalCardProps {
  approval: ApprovalDetail;
  isRealDataMode: boolean;
  onApprove: (approval: ApprovalDetail) => void;
  onReject: (approval: ApprovalDetail) => void;
  onReturn: (approval: ApprovalDetail) => void;
}

export interface ChatInlineApprovalSelection {
  isRealDataMode: boolean;
  spaceMode: 'router' | 'single' | 'multi';
  isStartPage: boolean;
  goal: Pick<Conversation, 'id' | 'goalTaskIds'>;
  approvals: ApprovalItem[];
}

/** 只选当前目标下、状态为「待审批」的审批；demo 与 collab 分支不展示内联卡。 */
export function selectChatInlineApprovals({
  isRealDataMode,
  spaceMode,
  isStartPage,
  goal,
  approvals,
}: ChatInlineApprovalSelection): ApprovalDetail[] {
  if (!isRealDataMode || spaceMode !== 'single' || isStartPage || !goal.id) return [];
  return getGoalPendingApprovals(goal, approvals) as ApprovalDetail[];
}

export const ChatInlineApprovalCard: React.FC<ChatInlineApprovalCardProps> = ({
  approval,
  isRealDataMode,
  onApprove,
  onReject,
  onReturn,
}) => {
  const [expanded, setExpanded] = useState(false);
  const highRisk = isHighRiskApproval(approval);
  const credential = isCredentialApproval(approval);
  const needsReview = isRealDataMode && highRisk;
  const commandText = approvalCommandText(approval);
  const runBound = Boolean(approval.runId);
  const approveDisabled = needsReview && !expanded;

  return (
    <div
      data-testid={`chat-inline-approval-${approval.id}`}
      data-run-id={approval.runId ?? undefined}
      className="rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)] overflow-hidden"
    >
      <div className="px-4 py-3 space-y-2.5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <ShieldAlert className="w-4 h-4 text-[var(--color-warning)] shrink-0" />
              <span className="text-[13px] font-semibold text-[var(--color-text)] truncate">
                {approval.title}
              </span>
              <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-warning-bg)] text-[var(--color-warning)] text-[11px] font-medium shrink-0">
                {credential ? '凭据审批' : approval.type}
              </span>
              <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] text-[11px] shrink-0">
                待审批
              </span>
            </div>
            <div className="text-[12px] text-[var(--color-text-secondary)] mt-1 break-words">
              {approval.actionSummary} · 发起执行者：{approval.requester}
            </div>
          </div>
        </div>

        {needsReview && (
          <div
            data-testid={`chat-inline-approval-command-section-${approval.id}`}
            className="p-3 rounded-[10px] bg-[var(--color-panel)] border border-[var(--color-border)] space-y-2"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="text-[12px] font-medium text-[var(--color-text)]">命令原文与操作摘要</div>
              <button
                type="button"
                data-testid={`chat-inline-approval-command-toggle-${approval.id}`}
                aria-expanded={expanded}
                onClick={() => setExpanded((current) => !current)}
                className="h-7 px-2.5 shrink-0 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-text-secondary)] inline-flex items-center gap-1 cursor-pointer"
              >
                <span>{expanded ? '收起原文' : '展开命令原文'}</span>
                <ChevronDown
                  className={`w-3 h-3 transition-transform ${expanded ? 'rotate-180' : '-rotate-90'}`}
                />
              </button>
            </div>
            {expanded && (
              <pre
                data-testid={`chat-inline-approval-command-text-${approval.id}`}
                className="p-2.5 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] text-[12px] leading-relaxed text-[var(--color-text)] whitespace-pre-wrap break-all font-mono"
              >
                {commandText}
              </pre>
            )}
            {approveDisabled && (
              <div
                data-testid={`chat-inline-approval-command-gate-${approval.id}`}
                className="text-[12px] text-[var(--color-warning)]"
              >
                请先展开命令原文并核对后再批准
              </div>
            )}
          </div>
        )}

        {credential && (
          <div
            data-testid={`chat-inline-approval-credential-note-${approval.id}`}
            className="px-3 py-2 rounded-[8px] bg-[var(--color-warning-bg)] text-[12px] text-[var(--color-warning)] leading-relaxed"
          >
            凭据类审批：批准后本次任务可读取所需凭据。请确认凭据用途与最小权限范围，凭据原文不会在本页展示。
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          {runBound ? (
            <span
              data-testid={`chat-inline-approval-return-unavailable-${approval.id}`}
              className="mr-auto text-[11.5px] text-[var(--color-text-secondary)]"
            >
              运行类审批仅支持 批准 / 拒绝
            </span>
          ) : (
            <button
              type="button"
              data-testid={`chat-inline-approval-return-${approval.id}`}
              onClick={() => onReturn(approval)}
              className="mr-auto h-8 px-3 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-warning)] text-[12.5px] font-medium cursor-pointer"
            >
              退回修改
            </button>
          )}
          <button
            type="button"
            data-testid={`chat-inline-approval-reject-${approval.id}`}
            onClick={() => onReject(approval)}
            className="h-8 px-3 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-danger)] text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <XCircle className="w-3.5 h-3.5" />
            <span>拒绝执行</span>
          </button>
          <button
            type="button"
            data-testid={`chat-inline-approval-approve-${approval.id}`}
            onClick={() => onApprove(approval)}
            disabled={approveDisabled}
            title={approveDisabled ? '请先展开并核对命令原文' : undefined}
            className={`h-8 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium inline-flex items-center gap-1.5 ${
              approveDisabled ? 'opacity-45 cursor-not-allowed' : 'hover:opacity-90 cursor-pointer'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>批准放行</span>
          </button>
        </div>
      </div>
    </div>
  );
};
