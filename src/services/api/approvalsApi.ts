import { apiCall, enc } from './http';

export const approvalsApi = {
  decideApproval(
    id: string,
    input: { decision: '已批准' | '已拒绝' | '驳回'; comment?: string; expectedVersion: number }
  ) {
    return apiCall('POST', `/api/v1/approvals/${enc(id)}/decision`, input);
  },
  resubmitApproval(id: string, expectedVersion: number) {
    return apiCall('POST', `/api/v1/approvals/${enc(id)}/resubmit`, { expectedVersion });
  },
};
