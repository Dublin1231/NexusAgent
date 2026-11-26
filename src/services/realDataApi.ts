import type {
  ApprovalItem,
  Conversation,
  CustomModelVendor,
  EvidenceFile,
  ExecutorConfig,
  GoalDivisionMode,
  ModelProviderConfig,
  ProjectItem,
  TaskNode,
} from '../types/platform';

/**
 * M4：real 模式前端数据接入（目标 / 任务 / 审批 / 存证）。
 * 数据模式由服务端注入的 <meta name="nexus-data-mode"> 决定；demo 模式完全不调用本文件。
 */
export type DataMode = 'demo' | 'real';

export function readDataMode(): DataMode {
  if (typeof document === 'undefined') return 'demo';
  return document.querySelector('meta[name="nexus-data-mode"]')?.getAttribute('content') === 'real' ? 'real' : 'demo';
}

function localToken(): string {
  if (typeof document === 'undefined') return '';
  return document.querySelector('meta[name="nexus-local-token"]')?.getAttribute('content')?.trim() || '';
}

export interface RealApiError {
  status: number;
  code?: number;
  message: string;
}

async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const token = localToken();
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { 'x-nexus-local-token': token } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    throw { status: res.status, message: `服务响应格式异常 (HTTP ${res.status})` } as RealApiError;
  }
  if (!res.ok || payload?.code !== 0) {
    throw {
      status: res.status,
      code: payload?.code,
      message: payload?.errors?.[0]?.message || payload?.message || `请求失败 (${res.status})`,
    } as RealApiError;
  }
  return payload.data as T;
}

/** 后端未采集的字段为 null；界面只做占位展示（“—” / 0），不代表真实数值 */
const dash = (v: unknown) => (typeof v === 'string' && v ? v : '—');
const num = (v: unknown) => (typeof v === 'number' ? v : 0);

export function normalizeTask(t: any): TaskNode {
  return {
    ...t,
    startedAt: dash(t.startedAt),
    duration: dash(t.duration),
    fileCount: num(t.fileCount),
    primaryFile: dash(t.primaryFile),
    additions: num(t.additions),
    deletions: num(t.deletions),
    latestCommitMsg: dash(t.latestCommitMsg),
    latestCommitHash: dash(t.latestCommitHash),
    latestCommitTime: dash(t.latestCommitTime),
    goalId: t.goalId ?? null,
  };
}

export function normalizeEvidence(e: any): EvidenceFile {
  return {
    ...e,
    size: dash(e.size),
    taskGroupCompleteness: dash(e.taskGroupCompleteness),
    previewContent: e.previewContent ?? undefined,
  };
}

/** 与后端状态机一致的“下一步”（已阻塞不能直接到已完成） */
export function nextTaskStatus(s: TaskNode['status']): TaskNode['status'] {
  switch (s) {
    case '待开始':
      return '进行中';
    case '进行中':
      return '待审批';
    case '待审批':
      return '已完成';
    case '已阻塞':
      return '进行中';
    default:
      return '进行中';
  }
}

export interface RealSnapshot {
  projects: ProjectItem[];
  conversations: Conversation[];
  tasks: TaskNode[];
  approvals: ApprovalItem[];
  evidenceFiles: EvidenceFile[];
}

export interface BudgetStatusDto {
  level: 'unset' | 'ok' | 'warning' | 'paused';
  dailyBudgetRmb: number | null;
  usedRmb: number;
  ratio: number | null;
  localDate: string;
  unpricedRecords: number;
}

export interface CreateModelVendorInput {
  name: string;
  protocol: CustomModelVendor['protocol'];
  baseUrl: string;
  models: string[];
  requiresKey: boolean;
  apiKey?: string;
}

export type CreateExecutorInput = Omit<ExecutorConfig, 'id' | 'version' | 'createdAt' | 'updatedAt'>;

const enc = encodeURIComponent;

export const realApi = {
  async bootstrap(): Promise<RealSnapshot> {
    const d = await call<any>('GET', '/api/v1/bootstrap');
    return {
      projects: d.projects ?? [],
      conversations: d.conversations ?? [],
      tasks: (d.tasks ?? []).map(normalizeTask),
      approvals: d.approvals ?? [],
      evidenceFiles: (d.evidenceFiles ?? []).map(normalizeEvidence),
    };
  },
  createGoal(input: { projectId: string; prompt: string; divisionMode: GoalDivisionMode; providerId: string; model: string; autoDispatch: boolean }) {
    return call<{ goal: Conversation }>('POST', '/api/v1/goals', input, {
      'idempotency-key': `goal-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    });
  },
  decideSplit(goalId: string, input: { decision: 'accept' | 'continue'; suggestionId: string }) {
    return call('POST', `/api/v1/goals/${enc(goalId)}/split`, input);
  },
  patchTaskStatus(taskId: string, status: TaskNode['status'], expectedVersion: number) {
    return call('PATCH', `/api/v1/tasks/${enc(taskId)}/status`, { status, expectedVersion });
  },
  decideApproval(id: string, input: { decision: '已批准' | '已拒绝' | '驳回'; comment?: string; expectedVersion: number }) {
    return call('POST', `/api/v1/approvals/${enc(id)}/decision`, input);
  },
  resubmitApproval(id: string, expectedVersion: number) {
    return call('POST', `/api/v1/approvals/${enc(id)}/resubmit`, { expectedVersion });
  },
  verifyEvidence(id: string, input: { status: '已核验' | '待归档' | '驳回'; note: string; expectedVersion: number }) {
    return call('PATCH', `/api/v1/evidence/${enc(id)}/verify`, { ...input, confirm: true });
  },
  getBudget(): Promise<BudgetStatusDto> {
    return call<BudgetStatusDto>('GET', '/api/v1/budget');
  },
  setBudget(dailyBudgetRmb: number | null): Promise<BudgetStatusDto> {
    return call<BudgetStatusDto>('PUT', '/api/v1/budget', { dailyBudgetRmb });
  },
  async listModelProviders(): Promise<ModelProviderConfig[]> {
    const data = await call<{ items: ModelProviderConfig[] }>('GET', '/api/v1/model-providers');
    return data.items ?? [];
  },
  createModelProvider(input: CreateModelVendorInput): Promise<CustomModelVendor> {
    return call<CustomModelVendor>('POST', '/api/v1/model-providers', input, {
      'idempotency-key': `vendor-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    });
  },
  deleteModelProvider(id: string): Promise<{ id: string; deleted: true }> {
    return call('DELETE', `/api/v1/model-providers/${enc(id)}`);
  },
  async listExecutors(): Promise<ExecutorConfig[]> {
    const data = await call<{ items: ExecutorConfig[] }>('GET', '/api/v1/executors');
    return data.items ?? [];
  },
  createExecutor(input: CreateExecutorInput): Promise<ExecutorConfig> {
    return call<ExecutorConfig>('POST', '/api/v1/executors', input, {
      'idempotency-key': `executor-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    });
  },
  updateExecutor(
    id: string,
    patch: Partial<CreateExecutorInput>,
    expectedVersion: number
  ): Promise<ExecutorConfig> {
    return call<ExecutorConfig>('PATCH', `/api/v1/executors/${enc(id)}`, { ...patch, expectedVersion });
  },
};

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
  'evidence.created',
  'evidence.verified',
  'run.queued',
  'run.started',
  'run.succeeded',
  'run.failed',
  'run.cancelled',
  'run.timeout',
];

/**
 * 订阅 SSE：收到任一变化通知就回调（调用方去重拉取快照）。
 * 浏览器重连会自动带 Last-Event-ID；若服务端返回 40903 REVISION_GAP（非 200），EventSource 关闭，
 * 这里先回调一次（重拉快照），再不带 Last-Event-ID 重新订阅。
 */
export function subscribeRealEvents(onChange: () => void): () => void {
  if (typeof EventSource === 'undefined') return () => {};
  let es: EventSource | null = null;
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  const open = () => {
    es = new EventSource('/api/v1/stream', { withCredentials: true });
    for (const t of STREAM_EVENT_TYPES) es.addEventListener(t, onChange);
    es.onerror = () => {
      if (!closed && es && es.readyState === EventSource.CLOSED) {
        es.close();
        onChange();
        retry = setTimeout(open, 3000);
      }
    };
  };
  open();
  return () => {
    closed = true;
    if (retry) clearTimeout(retry);
    es?.close();
  };
}
