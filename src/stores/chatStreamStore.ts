import type {
  ChatTextDeltaEventData,
  ChatTextFinishedEventData,
} from '../shared/apiContracts';
import { subscribeRunChatText, type ChatTextStreamListener } from '../services/sseClient';
import type { ChatMessage } from '../types/platform';
import { createStore, useStoreSelector, type Store } from './createStore';

export interface ChatStreamEntry {
  goalId: string;
  runId: string;
  text: string;
  lastSequence: number;
  status: 'running' | 'succeeded';
  baselineLastMessageId: string | null;
}

export interface ChatStreamState {
  byGoalId: Record<string, ChatStreamEntry>;
  beginChatRun: (input: {
    goalId: string;
    runId: string;
    baselineLastMessageId?: string | null;
  }) => void;
  appendDelta: (goalId: string, data: ChatTextDeltaEventData) => void;
  finishChatRun: (goalId: string, data: ChatTextFinishedEventData) => void;
  connectChatStream: (goalId: string, enabled: boolean) => void;
  resetFromSnapshot: (goalId: string) => void;
  clear: (goalId?: string) => void;
}

export type ChatTextSubscriber = (runId: string, listener: ChatTextStreamListener) => () => void;

export function hasPersistedAgentAfterBaseline(
  messages: Pick<ChatMessage, 'id' | 'senderType'>[],
  baselineLastMessageId: string | null
): boolean {
  const baselineIndex = baselineLastMessageId
    ? messages.findIndex((message) => message.id === baselineLastMessageId)
    : -1;
  return (baselineIndex >= 0 ? messages.slice(baselineIndex + 1) : messages).some(
    (message) => message.senderType === 'agent'
  );
}

export function createChatStreamStore(
  subscriber: ChatTextSubscriber = subscribeRunChatText
): Store<ChatStreamState> {
  let activeGoalId: string | null = null;
  let activeRunId: string | null = null;
  let unsubscribe: (() => void) | null = null;

  const stopConnection = () => {
    unsubscribe?.();
    unsubscribe = null;
    activeGoalId = null;
    activeRunId = null;
  };

  const store = createStore<ChatStreamState>({
    byGoalId: {},

    beginChatRun: ({ goalId, runId, baselineLastMessageId = null }) => {
      if (!goalId || !runId) return;
      stopConnection();
      store.setState((prev) => ({
        ...prev,
        byGoalId: {
          ...prev.byGoalId,
          [goalId]: {
            goalId,
            runId,
            text: '',
            lastSequence: 0,
            status: 'running',
            baselineLastMessageId,
          },
        },
      }));
    },

    appendDelta: (goalId, data) => {
      store.setState((prev) => {
        const entry = prev.byGoalId[goalId];
        if (
          !entry ||
          entry.runId !== data.runId ||
          entry.status !== 'running' ||
          data.channel.length === 0 ||
          data.channel.toLowerCase().includes('reasoning') ||
          data.text.length === 0 ||
          data.sequence <= entry.lastSequence
        ) {
          return prev;
        }
        return {
          ...prev,
          byGoalId: {
            ...prev.byGoalId,
            [goalId]: {
              ...entry,
              text: entry.text + data.text,
              lastSequence: data.sequence,
            },
          },
        };
      });
    },

    finishChatRun: (goalId, data) => {
      if (activeGoalId === goalId && activeRunId === data.runId) stopConnection();
      store.setState((prev) => {
        const entry = prev.byGoalId[goalId];
        if (!entry || entry.runId !== data.runId) return prev;
        if (data.outcome !== 'succeeded' || !data.hasFinalMessage) {
          const { [goalId]: _removed, ...rest } = prev.byGoalId;
          return { ...prev, byGoalId: rest };
        }
        return {
          ...prev,
          byGoalId: {
            ...prev.byGoalId,
            [goalId]: { ...entry, status: 'succeeded' },
          },
        };
      });
    },

    connectChatStream: (goalId, enabled) => {
      if (!enabled) {
        if (activeGoalId === goalId) stopConnection();
        return;
      }
      const entry = store.getState().byGoalId[goalId];
      if (!entry || entry.status !== 'running') {
        if (activeGoalId === goalId) stopConnection();
        return;
      }
      if (activeGoalId === goalId && activeRunId === entry.runId && unsubscribe) return;

      stopConnection();
      activeGoalId = goalId;
      activeRunId = entry.runId;
      unsubscribe = subscriber(entry.runId, {
        onDelta: (data) => {
          if (data.runId !== entry.runId) return;
          store.getState().appendDelta(goalId, data);
        },
        onFinished: (data) => {
          if (data.runId !== entry.runId) return;
          store.getState().finishChatRun(goalId, data);
        },
        onReconnect: () => store.getState().resetFromSnapshot(goalId),
        onSnapshotRefresh: () => store.getState().resetFromSnapshot(goalId),
      });
    },

    resetFromSnapshot: (goalId) => {
      store.setState((prev) => {
        const entry = prev.byGoalId[goalId];
        if (!entry || entry.status !== 'running') return prev;
        return {
          ...prev,
          byGoalId: {
            ...prev.byGoalId,
            [goalId]: { ...entry, text: '', lastSequence: 0 },
          },
        };
      });
    },

    clear: (goalId) => {
      if (goalId === undefined) {
        stopConnection();
        store.setState((prev) => ({ ...prev, byGoalId: {} }));
        return;
      }
      if (activeGoalId === goalId) stopConnection();
      store.setState((prev) => {
        if (!prev.byGoalId[goalId]) return prev;
        const { [goalId]: _removed, ...rest } = prev.byGoalId;
        return { ...prev, byGoalId: rest };
      });
    },
  });

  return store;
}

export const chatStreamStore = createChatStreamStore();

export function useChatStreamStore<T>(selector: (state: ChatStreamState) => T): T {
  return useStoreSelector(chatStreamStore, selector);
}
