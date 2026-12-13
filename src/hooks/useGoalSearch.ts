import { useCallback, useEffect, useMemo, useState } from 'react';
import { conversationsApi, type ConversationSearchPage } from '../services/api/conversationsApi';

export type GoalSearchItem = ConversationSearchPage['items'][number];

export type GoalSearchStatus = 'idle' | 'loading' | 'success' | 'error';

export interface GoalSearchState {
  status: GoalSearchStatus;
  query: string;
  items: GoalSearchItem[];
  total: number;
  hasMore: boolean;
  error: string | null;
}

export const INITIAL_GOAL_SEARCH_STATE: GoalSearchState = {
  status: 'idle',
  query: '',
  items: [],
  total: 0,
  hasMore: false,
  error: null,
};

export function goalSearchErrorText(error: unknown): string {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message.trim() ? message : '搜索失败，请重试';
}

export interface GoalSearchRunner {
  run(rawQuery: string): Promise<void>;
  cancel(): void;
}

export function createGoalSearchRunner(
  goalId: string,
  emit: (state: GoalSearchState) => void,
  search: (goalId: string, q: string) => Promise<ConversationSearchPage> = conversationsApi.search
): GoalSearchRunner {
  const inFlight = new Set<string>();
  let seq = 0;

  return {
    async run(rawQuery: string) {
      const q = rawQuery.trim();
      if (!q) {
        emit(INITIAL_GOAL_SEARCH_STATE);
        return;
      }
      const key = `${goalId}\u0000${q}`;
      if (inFlight.has(key)) return;
      inFlight.add(key);
      const current = ++seq;
      emit({ status: 'loading', query: q, items: [], total: 0, hasMore: false, error: null });
      try {
        const page = await search(goalId, q);
        if (current !== seq) return;
        emit({
          status: 'success',
          query: q,
          items: page.items,
          total: page.total,
          hasMore: page.hasMore,
          error: null,
        });
      } catch (error) {
        if (current !== seq) return;
        emit({
          status: 'error',
          query: q,
          items: [],
          total: 0,
          hasMore: false,
          error: goalSearchErrorText(error),
        });
      } finally {
        inFlight.delete(key);
      }
    },
    cancel() {
      seq++;
      inFlight.clear();
    },
  };
}

export function useGoalSearch(goalId: string) {
  const [state, setState] = useState<GoalSearchState>(INITIAL_GOAL_SEARCH_STATE);
  const runner = useMemo(() => createGoalSearchRunner(goalId, setState), [goalId]);

  useEffect(() => {
    setState(INITIAL_GOAL_SEARCH_STATE);
    return () => runner.cancel();
  }, [runner]);

  const search = useCallback((rawQuery: string) => runner.run(rawQuery), [runner]);
  const clear = useCallback(() => {
    runner.cancel();
    setState(INITIAL_GOAL_SEARCH_STATE);
  }, [runner]);

  return { state, search, clear };
}
