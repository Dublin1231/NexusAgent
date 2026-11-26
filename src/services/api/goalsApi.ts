import type { Conversation, GoalDivisionMode } from '../../types/platform';
import { apiCall, enc } from './http';

export const goalsApi = {
  createGoal(input: {
    projectId: string;
    prompt: string;
    divisionMode: GoalDivisionMode;
    providerId: string;
    model: string;
    autoDispatch: boolean;
  }) {
    return apiCall<{ goal: Conversation }>('POST', '/api/v1/goals', input, {
      'idempotency-key': `goal-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    });
  },
  decideSplit(goalId: string, input: { decision: 'accept' | 'continue'; suggestionId: string }) {
    return apiCall('POST', `/api/v1/goals/${enc(goalId)}/split`, input);
  },
};
