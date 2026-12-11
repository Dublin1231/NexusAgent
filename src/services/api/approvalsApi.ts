import { apiCall, enc } from './http';
import type { ApprovalItem } from '../../types/platform';

export type ApprovalDetail = ApprovalItem & {
  actionKind?: string | null;
  commandText?: string | null;
  decidedBy?: string | null;
  decidedAt?: string | null;
};

export const HIGH_RISK_ACTION_KINDS = [
  'credential',
  'delete',
  'network_write',
  'publish',
  'merge',
  'command',
] as const;

export function approvalActionKind(approval: ApprovalDetail): string | null {
  return approval.actionKind ?? null;
}

/** 与后端 approvalRiskLevel 保持一致：有 action_kind 时按白名单，无 action_kind 时只有外部通知是普通风险。 */
export function isHighRiskApproval(approval: ApprovalDetail): boolean {
  const actionKind = approvalActionKind(approval);
  if (actionKind) return (HIGH_RISK_ACTION_KINDS as readonly string[]).includes(actionKind);
  return approval.type !== '外部通知';
}

export function isCredentialApproval(approval: ApprovalDetail): boolean {
  return approvalActionKind(approval) === 'credential';
}

/** 高风险审批优先展示命令原文；没有命令原文时回落到 actionSummary。 */
export function approvalCommandText(approval: ApprovalDetail): string {
  return approval.commandText?.trim() || approval.actionSummary;
}

export const approvalsApi = {
  getApproval(id: string) {
    return apiCall<ApprovalDetail>('GET', `/api/v1/approvals/${enc(id)}`);
  },
  decideApproval(
    id: string,
    input: { decision: '已批准' | '已拒绝' | '驳回'; comment?: string; expectedVersion: number }
  ) {
    return apiCall<ApprovalDetail>('POST', `/api/v1/approvals/${enc(id)}/decision`, input);
  },
  resubmitApproval(id: string, expectedVersion: number) {
    return apiCall<ApprovalDetail>('POST', `/api/v1/approvals/${enc(id)}/resubmit`, {
      expectedVersion,
    });
  },
};
