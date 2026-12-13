import {
  changesApi,
  isChangeUpdatedForTask,
  toApiErrorInfo,
  type ApiErrorInfo,
  type TaskChanges,
} from '../services/api/changesApi';
import { sseClient, type SseClient } from '../services/sseClient';
import { createStore, type Store } from './createStore';

export interface ChangesStoreOptions {
  client: Pick<SseClient, 'subscribe'>;
  loadTaskChanges: (taskId: string) => Promise<TaskChanges>;
  debounceMs?: number;
}

export interface ChangesStoreState {
  activeTaskId: string | null;
  data: TaskChanges | null;
  loading: boolean;
  error: ApiErrorInfo | null;
  setActiveTask: (taskId: string | null) => void;
  refresh: () => void;
}

export function createChangesStore(options: ChangesStoreOptions): Store<ChangesStoreState> {
  const debounceMs = options.debounceMs ?? 120;
  let store: Store<ChangesStoreState>;
  let unsubscribeEvents: (() => void) | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let loadSeq = 0;

  const clearRefreshTimer = () => {
    if (refreshTimer !== null) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
  };

  const refresh = async () => {
    const taskId = store.getState().activeTaskId;
    if (!taskId) return;
    const seq = ++loadSeq;
    store.setState({ loading: true, data: null, error: null });
    try {
      const data = await options.loadTaskChanges(taskId);
      if (seq !== loadSeq || store.getState().activeTaskId !== taskId) return;
      store.setState({ data, loading: false });
    } catch (err) {
      if (seq !== loadSeq || store.getState().activeTaskId !== taskId) return;
      store.setState({ data: null, loading: false, error: toApiErrorInfo(err) });
    }
  };

  const scheduleRefresh = () => {
    clearRefreshTimer();
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void refresh();
    }, debounceMs);
  };

  const setActiveTask = (taskId: string | null) => {
    if (store.getState().activeTaskId === taskId) {
      if (taskId && !store.getState().loading) void refresh();
      return;
    }
    clearRefreshTimer();
    unsubscribeEvents?.();
    unsubscribeEvents = null;
    loadSeq += 1;
    store.setState({ activeTaskId: taskId, data: null, loading: false, error: null });
    if (!taskId) return;
    unsubscribeEvents = options.client.subscribe({
      onEvent: (message) => {
        if (!isChangeUpdatedForTask(message, taskId)) return;
        scheduleRefresh();
      },
    });
    void refresh();
  };

  store = createStore<ChangesStoreState>({
    activeTaskId: null,
    data: null,
    loading: false,
    error: null,
    setActiveTask,
    refresh: () => {
      void refresh();
    },
  });

  return store;
}

export const changesStore = createChangesStore({
  client: sseClient,
  loadTaskChanges: (taskId) => changesApi.getTaskChanges(taskId),
});
