import {
  ApiStatusCode,
  type ChatTextDeltaEventData,
  type ChatTextFinishedEventData,
} from '../shared/apiContracts';
import { readLocalToken } from './api/http';

export const STREAM_EVENT_TYPES = [
  'project.opened',
  'goal.created',
  'goal.split_accepted',
  'goal.split_dismissed',
  'task.created',
  'task.status_changed',
  'approval.created',
  'approval.decided',
  'approval.resubmitted',
  'change.updated',
  'evidence.created',
  'evidence.verified',
  'run.queued',
  'run.updated',
  'run.started',
  'run.succeeded',
  'run.failed',
  'run.cancelled',
  'run.timeout',
  'chat.text.delta',
  'chat.text.finished',
] as const;

export const DEFAULT_SSE_BACKOFF_MS = [1000, 2000, 5000, 10000, 30000] as const;

export interface SseEventMessage<T = any> {
  id: string | null;
  event: string;
  data: T;
  rawData: string;
  version: number | null;
}

export type SnapshotRefreshReason = 'revision_gap' | 'reconnect';

export interface SseListener {
  onEvent?: (msg: SseEventMessage) => void;
  onSnapshotRefresh?: (reason: SnapshotRefreshReason) => void;
  onReconnect?: () => void;
}

export interface SseClientOptions {
  url?: string;
  fetchFn?: typeof fetch;
  readToken?: () => string;
  backoffDelaysMs?: readonly number[];
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface SseClient {
  subscribe(listener: SseListener | ((msg: SseEventMessage) => void)): () => void;
  getLastEventId(): string | null;
  getReconnectAttempt(): number;
  close(): void;
}

function parseSseBlock(block: string): { id: string | null; event: string; rawData: string } | null {
  let id: string | null = null;
  let event = 'message';
  const dataLines: string[] = [];
  let hasField = false;

  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    const colonIdx = line.indexOf(':');
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'id') {
      if (!value.includes('\0')) {
        id = value;
        hasField = true;
      }
    } else if (field === 'event') {
      event = value || 'message';
      hasField = true;
    } else if (field === 'data') {
      dataLines.push(value);
      hasField = true;
    } else if (field === 'retry') {
      hasField = true;
    }
  }

  if (!hasField || dataLines.length === 0) {
    return null;
  }

  return {
    id,
    event,
    rawData: dataLines.join('\n'),
  };
}

function buildStreamUrl(baseUrl: string, lastEventId: string | null): string {
  if (!lastEventId) return baseUrl;
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}lastEventId=${encodeURIComponent(lastEventId)}`;
}

function extractVersionMeta(event: string, data: any, id: string | null): {
  dedupKey: string;
  version: number | null;
  revision: number | null;
} {
  const version = typeof data?.version === 'number' && Number.isFinite(data.version) ? data.version : null;
  const numericId = id !== null && id !== '' && Number.isFinite(Number(id)) ? Number(id) : null;
  const revision =
    typeof data?.revision === 'number' && Number.isFinite(data.revision) ? data.revision : numericId;

  let dedupKey = event;
  if (data && typeof data === 'object') {
    if (typeof data.aggregateType === 'string' && typeof data.aggregateId === 'string') {
      dedupKey = `${data.aggregateType}:${data.aggregateId}`;
    } else if (typeof data.id === 'string' || typeof data.id === 'number') {
      dedupKey = `${event}:${data.id}`;
    }
  }

  return { dedupKey, version, revision };
}

export function createSseClient(options: SseClientOptions = {}): SseClient {
  const baseUrl = options.url ?? '/api/v1/stream';
  const fetchFn = options.fetchFn ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  const readToken = options.readToken ?? readLocalToken;
  const backoffDelays = options.backoffDelaysMs && options.backoffDelaysMs.length > 0
    ? options.backoffDelaysMs
    : DEFAULT_SSE_BACKOFF_MS;
  const setTimeoutFn = options.setTimeoutFn ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimeoutFn = options.clearTimeoutFn ?? ((id) => globalThis.clearTimeout(id));

  const listeners = new Set<SseListener>();
  const lastVersionByKey = new Map<string, number>();
  let lastRevision: number | null = null;
  let lastEventId: string | null = null;
  let reconnectAttempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let abortController: AbortController | null = null;
  let activeConnectionId = 0;
  let running = false;
  let hasConnectedOnce = false;

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeoutFn(retryTimer);
      retryTimer = null;
    }
  };

  const resetDedupState = () => {
    lastVersionByKey.clear();
    lastRevision = null;
  };

  const notifySnapshotRefresh = (reason: SnapshotRefreshReason) => {
    for (const listener of listeners) {
      listener.onSnapshotRefresh?.(reason);
    }
  };

  const notifyEvent = (msg: SseEventMessage) => {
    for (const listener of listeners) {
      listener.onEvent?.(msg);
    }
  };

  const handleFrame = (frame: { id: string | null; event: string; rawData: string }) => {
    if (frame.id !== null && frame.id !== '') {
      lastEventId = frame.id;
    }

    if (frame.event === 'ready' || frame.event === 'heartbeat') {
      return;
    }

    let parsedData: any = frame.rawData;
    try {
      parsedData = JSON.parse(frame.rawData);
    } catch {
      // keep raw string if not JSON
    }

    const { dedupKey, version, revision } = extractVersionMeta(frame.event, parsedData, frame.id);

    if (version !== null) {
      const prevVersion = lastVersionByKey.get(dedupKey);
      if (prevVersion !== undefined && version <= prevVersion) {
        return;
      }
      lastVersionByKey.set(dedupKey, version);
    } else if (revision !== null) {
      if (lastRevision !== null && revision <= lastRevision) {
        return;
      }
      lastRevision = revision;
    }

    notifyEvent({
      id: frame.id,
      event: frame.event,
      data: parsedData,
      rawData: frame.rawData,
      version: version ?? revision,
    });
  };

  const scheduleReconnect = (connId: number, immediateReset = false) => {
    if (!running || connId !== activeConnectionId) return;
    clearRetryTimer();
    const delayIdx = Math.min(reconnectAttempt, backoffDelays.length - 1);
    const delay = immediateReset ? backoffDelays[0] : backoffDelays[delayIdx];
    reconnectAttempt += 1;
    retryTimer = setTimeoutFn(() => {
      retryTimer = null;
      if (running && connId === activeConnectionId) {
        void connect();
      }
    }, delay);
  };

  const connect = async () => {
    if (!running) return;
    clearRetryTimer();
    const connId = ++activeConnectionId;
    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;

    const url = buildStreamUrl(baseUrl, lastEventId);
    const token = readToken();
    const headers: Record<string, string> = {
      accept: 'text/event-stream',
    };
    if (lastEventId !== null && lastEventId !== '') {
      headers['last-event-id'] = lastEventId;
    }
    if (token) {
      headers['x-nexus-local-token'] = token;
    }

    try {
      const res = await fetchFn(url, {
        method: 'GET',
        credentials: 'same-origin',
        headers,
        signal: controller.signal,
      });

      if (!running || connId !== activeConnectionId) return;

      if (res.status === 409) {
        const body = await res.json().catch(() => null);
        if (body?.code === ApiStatusCode.REVISION_GAP) {
          lastEventId = null;
          resetDedupState();
          reconnectAttempt = 0;
          notifySnapshotRefresh('revision_gap');
          scheduleReconnect(connId, true);
          return;
        }
      }

      if (!res.ok || !res.body) {
        scheduleReconnect(connId);
        return;
      }

      reconnectAttempt = 0;
      if (hasConnectedOnce) {
        for (const listener of listeners) listener.onReconnect?.();
      }
      hasConnectedOnce = true;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (running && connId === activeConnectionId) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n');

        let sepIdx = buffer.indexOf('\n\n');
        while (sepIdx !== -1) {
          const block = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          const frame = parseSseBlock(block);
          if (frame) handleFrame(frame);
          sepIdx = buffer.indexOf('\n\n');
        }
      }

      const trailing = (buffer + decoder.decode()).trim();
      if (trailing && running && connId === activeConnectionId) {
        const frame = parseSseBlock(trailing);
        if (frame) handleFrame(frame);
      }

      if (running && connId === activeConnectionId) {
        scheduleReconnect(connId);
      }
    } catch (err: any) {
      if (!running || connId !== activeConnectionId) return;
      if (err?.name === 'AbortError') return;
      scheduleReconnect(connId);
    }
  };

  const stop = () => {
    running = false;
    activeConnectionId += 1;
    clearRetryTimer();
    abortController?.abort();
    abortController = null;
  };

  return {
    subscribe(listenerInput) {
      const listener: SseListener =
        typeof listenerInput === 'function' ? { onEvent: listenerInput } : listenerInput;
      listeners.add(listener);
      if (!running && typeof fetch !== 'undefined') {
        running = true;
        reconnectAttempt = 0;
        void connect();
      } else if (!running && options.fetchFn) {
        running = true;
        reconnectAttempt = 0;
        void connect();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stop();
        }
      };
    },
    getLastEventId() {
      return lastEventId;
    },
    getReconnectAttempt() {
      return reconnectAttempt;
    },
    close() {
      listeners.clear();
      stop();
    },
  };
}

export const sseClient = createSseClient();

/**
 * 兼容旧签名：订阅统一 SSE 流；收到变化事件时回调 onChange，收到 40903 时触发快照刷新回调。
 */
export function subscribeRealEvents(
  onChange: () => void,
  onSnapshotRefresh?: () => void
): () => void {
  if (typeof fetch === 'undefined') return () => {};
  return sseClient.subscribe({
    onEvent: () => onChange(),
    onSnapshotRefresh: () => {
      if (onSnapshotRefresh) {
        onSnapshotRefresh();
      } else {
        onChange();
      }
    },
  });
}

export interface ChatTextStreamListener {
  onDelta: (data: ChatTextDeltaEventData) => void;
  onFinished: (data: ChatTextFinishedEventData) => void;
  onReconnect?: () => void;
  onSnapshotRefresh?: () => void;
}

export function subscribeRunChatText(runId: string, listener: ChatTextStreamListener): () => void {
  if (typeof fetch === 'undefined') return () => {};
  const client = createSseClient({ url: `/api/v1/runs/${encodeURIComponent(runId)}/text-stream` });
  return client.subscribe({
    onEvent: (message) => {
      if (message.event === 'chat.text.delta') {
        listener.onDelta(message.data as ChatTextDeltaEventData);
      } else if (message.event === 'chat.text.finished') {
        listener.onFinished(message.data as ChatTextFinishedEventData);
      }
    },
    onReconnect: listener.onReconnect,
    onSnapshotRefresh: listener.onSnapshotRefresh,
  });
}
