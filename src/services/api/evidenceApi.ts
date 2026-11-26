import type { EvidenceFile } from '../../types/platform';
import { apiCall, enc } from './http';

const dash = (v: unknown) => (typeof v === 'string' && v ? v : '—');

export function normalizeEvidence(e: any): EvidenceFile {
  return {
    ...e,
    size: dash(e.size),
    taskGroupCompleteness: dash(e.taskGroupCompleteness),
    previewContent: e.previewContent ?? undefined,
  };
}

export const evidenceApi = {
  verifyEvidence(
    id: string,
    input: { status: '已核验' | '待归档' | '驳回'; note: string; expectedVersion: number }
  ) {
    return apiCall('PATCH', `/api/v1/evidence/${enc(id)}/verify`, { ...input, confirm: true });
  },
};
