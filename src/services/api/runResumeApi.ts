import { apiCall, enc } from './http';
import type { RunDetailDto } from './runsApi';

export const runResumeApi = {
  /** S-13：复用原 run、原 cwd 与原 session_ref，后端门禁拒绝时保留原始错误码与文案。 */
  resumeRun(runId: string) {
    return apiCall<RunDetailDto>('POST', `/api/v1/runs/${enc(runId)}/resume`);
  },
};
