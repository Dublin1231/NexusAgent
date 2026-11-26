import { apiCall } from './http';

export interface BudgetStatusDto {
  level: 'unset' | 'ok' | 'warning' | 'paused';
  dailyBudgetRmb: number | null;
  usedRmb: number;
  ratio: number | null;
  localDate: string;
  unpricedRecords: number;
}

export const budgetApi = {
  getBudget(): Promise<BudgetStatusDto> {
    return apiCall<BudgetStatusDto>('GET', '/api/v1/budget');
  },
  setBudget(dailyBudgetRmb: number | null): Promise<BudgetStatusDto> {
    return apiCall<BudgetStatusDto>('PUT', '/api/v1/budget', { dailyBudgetRmb });
  },
};
