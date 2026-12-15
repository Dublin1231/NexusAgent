import type { EvidenceChainStep, EvidenceFile } from '../../types/platform';
import { apiCall, enc, type RealApiError } from './http';

export const EVIDENCE_TYPES = [
  '设计稿',
  '代码Diff',
  '测试日志',
  '运行报告',
  '截屏存证',
  '客户回复',
  '审批记录',
] as const;

export const EVIDENCE_STATUSES = ['已核验', '待归档', '存证中', '存证缺失', '驳回'] as const;
export const EVIDENCE_VERIFY_TARGETS = ['已核验', '待归档', '驳回'] as const;

export type EvidenceType = (typeof EVIDENCE_TYPES)[number];
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];
export type EvidenceVerifyTarget = (typeof EVIDENCE_VERIFY_TARGETS)[number];

export type EvidenceFileRecord = Omit<EvidenceFile, 'type'> & {
  type: EvidenceType;
  runId?: string | null;
  goalId?: string | null;
  createdAt?: string;
  archivedAt?: string | null;
  verifications?: EvidenceVerificationRecord[];
};

export interface EvidenceVerificationRecord {
  fromStatus: string;
  toStatus: string;
  verifiedBy: string;
  verifiedAt: string;
  note: string;
  sha256AtVerify: string;
  integrityChecked: boolean;
}

export interface EvidenceListQuery {
  status?: EvidenceStatus;
  type?: EvidenceType;
  taskId?: string;
  runId?: string;
  page?: number;
  pageSize?: number;
  sort?: 'updatedAt' | 'createdAt';
  order?: 'asc' | 'desc';
}

export interface EvidencePage {
  items: EvidenceFileRecord[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export interface EvidenceContentResponse {
  evidence: EvidenceFileRecord;
  content: string;
  hashMatches: boolean;
}

export interface EvidenceSourceLink {
  type: 'run_terminal' | 'merge_succeeded' | 'approval_decided';
  sourceId: string;
  title: string;
  status: string | null;
  timestamp: string;
  runId: string | null;
  mergeId: string | null;
  approvalId: string | null;
  details: Record<string, unknown>;
}

export interface EvidenceChainEvent {
  id: string;
  evidenceId: string;
  evidenceName: string;
  kind: 'evidence' | 'run' | 'merge' | 'approval';
  action: string;
  title: string;
  description: string;
  timestamp: string;
  status: EvidenceChainStep['status'];
  runId: string | null;
  mergeId: string | null;
  approvalId: string | null;
}

export interface GoalEvidenceChainItem {
  evidence: {
    id: string;
    name: string;
    type: EvidenceType;
    status: EvidenceStatus;
    branch: string;
    commit: string;
    hash: string;
    createdAt: string;
    updatedAt: string;
    archivedAt: string | null;
  };
  sources: EvidenceSourceLink[];
}

export interface GoalEvidenceChainResponse {
  goalId: string;
  items: GoalEvidenceChainItem[];
  events: EvidenceChainEvent[];
  total: number;
}

export interface MissingEvidenceItem {
  taskId: string;
  taskNumber: string;
  taskTitle: string;
  taskStatus: string;
  ownerName: string;
  branch: string;
  expectedTypes: EvidenceType[];
  presentTypes: EvidenceType[];
  missingTypes: EvidenceType[];
}

export interface MissingEvidenceResponse {
  goalId: string;
  items: MissingEvidenceItem[];
  total: number;
  checkedTaskCount: number;
}

export interface EvidenceArchiveBatchResponse {
  items: EvidenceFileRecord[];
  archivedIds: string[];
  replayedIds: string[];
}

export interface RegisterEvidenceRequest {
  taskId: string;
  runId: string;
  name: string;
  type: EvidenceType;
  content: string;
  branch?: string;
  hash?: string;
}

export interface EvidenceApiError {
  status?: number;
  code?: number;
  message: string;
}

const dash = (v: unknown) => (typeof v === 'string' && v ? v : '—');

export function normalizeEvidenceRecord(value: any): EvidenceFileRecord {
  return {
    ...value,
    type: value.type,
    size: dash(value.size),
    taskGroupCompleteness: dash(value.taskGroupCompleteness),
    previewContent: value.previewContent ?? undefined,
    archivedAt: value.archivedAt ?? null,
    runId: value.runId ?? null,
    goalId: value.goalId ?? null,
  };
}

/**
 * bootstrapApi 仍消费共享的 EvidenceFile 类型；服务端的“审批记录”在 W 补齐
 * src/types/platform.ts 之前只通过 EvidenceFileRecord 暴露给存证页内部使用。
 */
export function normalizeEvidence(value: any): EvidenceFile {
  return normalizeEvidenceRecord(value) as unknown as EvidenceFile;
}

export function evidenceArchivedAt(file: EvidenceFile): string | null {
  return (file as EvidenceFileRecord).archivedAt ?? null;
}

export function toEvidenceApiError(err: unknown): EvidenceApiError {
  if (err && typeof err === 'object') {
    const value = err as Partial<RealApiError>;
    return {
      ...(typeof value.status === 'number' ? { status: value.status } : {}),
      ...(typeof value.code === 'number' ? { code: value.code } : {}),
      message: typeof value.message === 'string' && value.message ? value.message : '请求失败',
    };
  }
  return { message: typeof err === 'string' && err ? err : '请求失败' };
}

export function formatEvidenceApiError(error: EvidenceApiError): string {
  return error.code === undefined ? error.message : `${error.message}（错误码 ${error.code}）`;
}

function evidenceQueryPath(path: string, query: EvidenceListQuery): string {
  const params = new URLSearchParams();
  if (query.status) params.set('status', query.status);
  if (query.type) params.set('type', query.type);
  if (query.taskId) params.set('taskId', query.taskId);
  if (query.runId) params.set('runId', query.runId);
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.pageSize !== undefined) params.set('pageSize', String(query.pageSize));
  if (query.sort) params.set('sort', query.sort);
  if (query.order) params.set('order', query.order);
  const suffix = params.toString();
  return suffix ? `${path}?${suffix}` : path;
}

function normalizePage(page: EvidencePage): EvidencePage {
  return { ...page, items: page.items.map(normalizeEvidenceRecord) };
}

export const evidenceApi = {
  async listEvidence(query: EvidenceListQuery = {}): Promise<EvidencePage> {
    return normalizePage(await apiCall<EvidencePage>('GET', evidenceQueryPath('/api/v1/evidence', query)));
  },

  async listArchivedEvidence(query: EvidenceListQuery = {}): Promise<EvidencePage> {
    return normalizePage(
      await apiCall<EvidencePage>('GET', evidenceQueryPath('/api/v1/evidence/archived/list', query))
    );
  },

  async getEvidence(id: string): Promise<EvidenceFileRecord> {
    return normalizeEvidenceRecord(await apiCall<EvidenceFileRecord>('GET', `/api/v1/evidence/${enc(id)}`));
  },

  async getEvidenceContent(id: string): Promise<EvidenceContentResponse> {
    const response = await apiCall<EvidenceContentResponse>('GET', `/api/v1/evidence/${enc(id)}/content`);
    return { ...response, evidence: normalizeEvidenceRecord(response.evidence) };
  },

  async getGoalEvidenceChain(goalId: string): Promise<GoalEvidenceChainResponse> {
    return apiCall<GoalEvidenceChainResponse>('GET', `/api/v1/goals/${enc(goalId)}/evidence-chain`);
  },

  async getGoalEvidenceMissing(goalId: string): Promise<MissingEvidenceResponse> {
    return apiCall<MissingEvidenceResponse>('GET', `/api/v1/goals/${enc(goalId)}/evidence-missing`);
  },

  async verifyEvidence(
    id: string,
    input: { status: EvidenceVerifyTarget; note: string; expectedVersion: number }
  ): Promise<EvidenceFileRecord & { integrityChecked?: boolean }> {
    const result = await apiCall<EvidenceFileRecord & { integrityChecked?: boolean }>(
      'PATCH',
      `/api/v1/evidence/${enc(id)}/verify`,
      { ...input, confirm: true }
    );
    return normalizeEvidenceRecord(result) as EvidenceFileRecord & { integrityChecked?: boolean };
  },

  async archiveEvidence(id: string, note?: string): Promise<EvidenceFileRecord> {
    return normalizeEvidenceRecord(
      await apiCall<EvidenceFileRecord>('POST', `/api/v1/evidence/${enc(id)}/archive`, note ? { note } : {})
    );
  },

  async archiveEvidenceBatch(ids: string[], note?: string): Promise<EvidenceArchiveBatchResponse> {
    const result = await apiCall<EvidenceArchiveBatchResponse>('POST', '/api/v1/evidence/batch-archive', {
      ids,
      ...(note ? { note } : {}),
    });
    return { ...result, items: result.items.map(normalizeEvidenceRecord) };
  },

  async registerEvidence(input: RegisterEvidenceRequest): Promise<EvidenceFileRecord> {
    return normalizeEvidenceRecord(await apiCall<EvidenceFileRecord>('POST', '/api/v1/evidence', input));
  },
};
