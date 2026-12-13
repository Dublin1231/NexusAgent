import type { ApprovalMode, Conversation, GoalDivisionMode } from '../../types/platform';
import { apiCall, enc } from './http';

export const goalsApi = {
  createGoal(input: {
    projectId: string;
    prompt: string;
    divisionMode: GoalDivisionMode;
    providerId: string;
    model: string;
    autoDispatch: boolean;
    approvalMode?: ApprovalMode;
  }) {
    return apiCall<{ goal: Conversation }>('POST', '/api/v1/goals', input, {
      'idempotency-key': `goal-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    });
  },
  decideSplit(goalId: string, input: { decision: 'accept' | 'continue'; suggestionId: string }) {
    return apiCall('POST', `/api/v1/goals/${enc(goalId)}/split`, input);
  },
  patchGoal(goalId: string, input: { approvalMode: ApprovalMode; expectedVersion: number }) {
    return apiCall<Conversation>('PATCH', `/api/v1/goals/${enc(goalId)}`, input);
  },
};
