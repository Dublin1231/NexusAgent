import type { TaskStatus } from '../../src/shared/domain';
import type { ApprovalItem } from '../../src/types/platform';

/**
 * 后端状态机（集中定义，路由层不写业务判断）。
 * 任务：DOMAIN_MODEL 4.2 记录的是前端现状（允许任意跳转）；后端收紧为下表，2026-11-24 起以此为准。
 */
export const TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  待开始: ['进行中', '已阻塞'],
  进行中: ['待审批', '已阻塞', '已完成'],
  待审批: ['已完成', '进行中'],
  已阻塞: ['进行中'],
  已完成: ['进行中'],
};

export const TASK_STATUSES = Object.keys(TASK_TRANSITIONS) as TaskStatus[];

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from]?.includes(to) ?? false;
}

export type ApprovalStatus = ApprovalItem['status'];
export type ApprovalDecision = '已批准' | '已拒绝' | '驳回';
export type ApprovalAction = ApprovalDecision | '重新提交';

/** 审批（DOMAIN_MODEL 4.4 已决策表）：已批准/已拒绝为终态；已驳回只能重新提交 */
const APPROVAL_TRANSITIONS: Readonly<Record<ApprovalStatus, Partial<Record<ApprovalAction, ApprovalStatus>>>> = {
  待审批: { 已批准: '已批准', 已拒绝: '已拒绝', 驳回: '已驳回' },
  已驳回: { 重新提交: '待审批' },
  已批准: {},
  已拒绝: {},
};

export function nextApprovalStatus(
  from: ApprovalStatus,
  action: ApprovalAction,
  opts: { runBound?: boolean } = {}
): ApprovalStatus | undefined {
  if (opts.runBound && action === '驳回') return undefined;
  return APPROVAL_TRANSITIONS[from]?.[action];
}

export type SplitStatus = 'pending' | 'accepted' | 'dismissed';
export type SplitDecision = 'accept' | 'continue';

/** 拆分建议：pending → accepted / dismissed；同一决策重复提交视为幂等；相反决策返回 40003 */
export function resolveSplitDecision(
  current: SplitStatus,
  decision: SplitDecision
): { kind: 'apply'; next: SplitStatus } | { kind: 'replay' } | { kind: 'invalid' } {
  const target: SplitStatus = decision === 'accept' ? 'accepted' : 'dismissed';
  if (current === 'pending') return { kind: 'apply', next: target };
  if (current === target) return { kind: 'replay' };
  return { kind: 'invalid' };
}

export type EvidenceStatus = '已核验' | '待归档' | '存证中' | '存证缺失' | '驳回';
export type EvidenceVerifyTarget = '已核验' | '待归档' | '驳回';

/** 存证核验（DOMAIN_MODEL 4.5 收紧版）：已核验为终态；存证缺失只能先补登为待归档 */
const EVIDENCE_TRANSITIONS: Readonly<Record<EvidenceStatus, readonly EvidenceVerifyTarget[]>> = {
  存证中: ['已核验', '待归档', '驳回'],
  待归档: ['已核验', '驳回'],
  驳回: ['已核验', '待归档'],
  存证缺失: ['待归档'],
  已核验: [],
};

export function canVerifyEvidence(from: EvidenceStatus, to: EvidenceVerifyTarget): boolean {
  return EVIDENCE_TRANSITIONS[from]?.includes(to) ?? false;
}

export type RunStatus = '运行中' | '等待中' | '待人工干预' | '已完成' | '已终止';
export const RUN_TERMINAL: readonly RunStatus[] = ['已完成', '已终止'];

/** 运行状态机（架构 §4.3）：运行中 ⇄ 待人工干预；运行中 / 待人工干预 / 等待中 → 已终止 */
export const RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  等待中: ['运行中', '已终止'],
  运行中: ['待人工干预', '已完成', '已终止'],
  待人工干预: ['运行中', '已终止'],
  已完成: [],
  已终止: [],
};

export function canTransitionRun(from: RunStatus, to: RunStatus): boolean {
  return RUN_TRANSITIONS[from]?.includes(to) ?? false;
}
