import type { ToastItem } from '../types/platform';
import { budgetApi } from '../services/api/budgetApi';
import type { RealApiError } from '../services/api/http';
import { getBudgetState } from '../utils/workbenchHelpers';
import { createStore, type Store } from './createStore';

export interface BudgetStoreDeps {
  isRealMode: boolean;
  addToast: (title: string, description?: string, type?: ToastItem['type']) => void;
}

export interface BudgetStoreState {
  dailyUsedRmb: number;
  dailyBudgetRmb: number | null;
  isBudgetPaused: boolean;
  setDailyBudgetRmb: (budget: number | null) => Promise<boolean>;
  recordCostUsage: (costRmb: number) => void;
  applyBudgetSnapshot: (usedRmb: number, dailyBudgetRmb: number | null) => void;
}

export function createBudgetStore(
  isRealMode: boolean,
  getDeps: () => BudgetStoreDeps
): Store<BudgetStoreState> {
  const initialUsed = isRealMode ? 0 : 18.4;
  const initialLimit: number | null = null;

  const store = createStore<BudgetStoreState>({
    dailyUsedRmb: initialUsed,
    dailyBudgetRmb: initialLimit,
    isBudgetPaused: getBudgetState(initialUsed, initialLimit).isPaused,

    setDailyBudgetRmb: async (budget) => {
      const deps = getDeps();
      if (deps.isRealMode) {
        try {
          const status = await budgetApi.setBudget(budget);
          store.setState({
            dailyBudgetRmb: status.dailyBudgetRmb,
            dailyUsedRmb: status.usedRmb,
            isBudgetPaused: getBudgetState(status.usedRmb, status.dailyBudgetRmb).isPaused,
          });
          return true;
        } catch (err) {
          const e = err as RealApiError;
          deps.addToast('保存预算未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
          return false;
        }
      }
      store.setState((prev) => ({
        ...prev,
        dailyBudgetRmb: budget,
        isBudgetPaused: getBudgetState(prev.dailyUsedRmb, budget).isPaused,
      }));
      return true;
    },

    recordCostUsage: (costRmb) => {
      if (getDeps().isRealMode) return;
      store.setState((prev) => {
        const nextUsed = Number((prev.dailyUsedRmb + Math.max(0.01, costRmb)).toFixed(2));
        return {
          ...prev,
          dailyUsedRmb: nextUsed,
          isBudgetPaused: getBudgetState(nextUsed, prev.dailyBudgetRmb).isPaused,
        };
      });
    },

    applyBudgetSnapshot: (usedRmb, dailyBudgetRmb) => {
      store.setState({
        dailyUsedRmb: usedRmb,
        dailyBudgetRmb,
        isBudgetPaused: getBudgetState(usedRmb, dailyBudgetRmb).isPaused,
      });
    },
  });

  return store;
}
