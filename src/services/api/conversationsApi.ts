import { apiCall, enc } from './http';

export interface ConversationMessagePage {
  messages: unknown[];
  nextCursor: number | null;
  hasMore: boolean;
}

export type SendUserMessageResult =
  | {
      delivery: 'steer' | 'next_turn';
      runId: string | null;
      notice: string | null;
    }
  | {
      delivery: 'chat_run';
      runId: string;
      taskId: string;
    };

export interface DispatchGoalInput {
  willExecuteCommand?: boolean;
  commit?: string;
  priority?: number;
}

export interface DispatchGoalResult {
  goalId: string;
  status: 'dispatching' | 'done' | 'stopped';
  taskId: string | null;
  runId: string | null;
  branch: string | null;
  queuePosition: number;
  queueLength: number;
}

interface ApiEnvelope<T> {
  code: number;
  message: string;
  data: T;
  errors?: Array<{ message: string }>;
}

async function dispatchRequest(path: string, body: unknown, headers: Record<string, string>): Promise<DispatchGoalResult> {
  const token = typeof document === 'undefined'
    ? ''
    : document.querySelector('meta[name="nexus-local-token"]')?.getAttribute('content')?.trim() || '';
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(token ? { 'x-nexus-local-token': token } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const payload = await res.json() as ApiEnvelope<DispatchGoalResult & DispatchPrecheckErrorPayload>;
  if (!res.ok || payload?.code !== 0) {
    throw {
      status: res.status,
      code: payload?.code,
      message: payload?.errors?.[0]?.message || payload?.message || `请求失败 (${res.status})`,
      data: payload?.data,
    };
  }
  return payload.data;
}

export interface ConversationContext {
  goalId: string;
  title: string;
  project: { id: string; name: string; directory: string; branch: string; isGit: boolean } | null;
  executor: { id: string; name: string; providerId: string; model: string | null } | null;
  branch: string | null;
  status: 'idle' | 'running' | 'pending_approval' | 'done';
  usage: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null; costRmb: number | null } | null;
  startedAt: string;
  updatedAt: string;
}

export interface ConversationSubAgent {
  id: string;
  name: string;
  providerId: string;
  status: 'running' | 'completed' | 'failed' | 'paused' | 'stopped';
  runId: string | null;
  taskId: string | null;
}

export interface ConversationSearchPage {
  items: Array<{
    id: string;
    kind: 'output' | 'file' | 'task';
    title: string;
    subtitle: string;
    snippet: string;
    refId: string;
    taskId: string | null;
    runId: string | null;
  }>;
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  q: string;
  kinds: Array<'output' | 'file' | 'task'>;
}

export interface DispatchPrecheckErrorPayload {
  reasons?: Array<{
    reason: string;
    message: string;
    detail?: unknown;
  }>;
}

export const conversationsApi = {
  listMessages(goalId: string, cursor: number, pageSize = 50) {
    const params = new URLSearchParams({ cursor: String(cursor), pageSize: String(pageSize) });
    return apiCall<ConversationMessagePage>(
      'GET',
      `/api/v1/conversations/${enc(goalId)}/messages?${params.toString()}`
    );
  },
  sendMessage(goalId: string, content: string, runId?: string) {
    return apiCall<SendUserMessageResult>('POST', `/api/v1/conversations/${enc(goalId)}/messages`, {
      content,
      ...(runId ? { runId } : {}),
    });
  },
  context(goalId: string) {
    return apiCall<ConversationContext>('GET', `/api/v1/goals/${enc(goalId)}/context`);
  },
  subagents(goalId: string) {
    return apiCall<ConversationSubAgent[]>('GET', `/api/v1/goals/${enc(goalId)}/subagents`);
  },
  search(goalId: string, q: string, kinds: Array<'output' | 'file' | 'task'> = ['output', 'file', 'task']) {
    const params = new URLSearchParams({ q, kinds: kinds.join(',') });
    return apiCall<ConversationSearchPage>('GET', `/api/v1/goals/${enc(goalId)}/search?${params.toString()}`);
  },
  dispatch(goalId: string, input: DispatchGoalInput = {}) {
    return dispatchRequest(`/api/v1/goals/${enc(goalId)}/dispatch`, input, {
      'idempotency-key': `dispatch-${goalId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    });
  },
};

export function dispatchReasons(error: unknown): string[] {
  const data = (error as { data?: DispatchPrecheckErrorPayload })?.data;
  if (!Array.isArray(data?.reasons)) return [];
  return data.reasons.map((item) => item.message || item.reason);
}
