import { apiCall, enc } from './http';

export type RunStatus = '运行中' | '等待中' | '待人工干预' | '已完成' | '已终止';

export interface RunListQuery {
  page?: number;
  pageSize?: number;
  order?: 'asc' | 'desc';
  sort?: 'queuedAt' | 'startedAt' | 'endedAt';
  taskId?: string;
  goalId?: string;
  adapterId?: string;
  executorId?: string;
  statuses?: RunStatus[];
}

export interface RunListItemDto {
  id: string;
  taskId: string;
  goalId: string | null;
  adapterId: string;
  status: RunStatus;
  outcome: 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'interrupted' | 'start_failed' | null;
  failureReason: string | null;
  commit: string;
  priority: number;
  exitCode: number | null;
  model: string | null;
  totalTokens: number | null;
  durationMs: number | null;
  cwd: string | null;
  willExecuteCommand: boolean | null;
  queuedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  version: number;
  queuePosition: number | null;
  branch: string | null;
  taskTitle: string;
  executorName: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costRmb: number | null;
  usageSource: string | null;
}

export interface RunListResult {
  items: RunListItemDto[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export interface RunStepItemDto {
  seq: number;
  kind: string;
  title: string;
  status: string;
  detail: Record<string, unknown>;
  itemId: string | null;
  sourceSequence: number | null;
  command: string | null;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
}

export interface RunStepsResult {
  items: RunStepItemDto[];
  total: number;
  nextAfterSeq: number;
  hasMore: boolean;
}

export interface RunLogChunkDto {
  seq: number;
  stream: string;
  chunk: string;
  byteLength: number;
  itemId: string | null;
  firstEventAt: string;
  flushedAt: string;
}

export interface RunEventDto {
  runId: string;
  sequence: number;
  type: string;
  payload: Record<string, unknown>;
  receivedAt: string;
}

export interface RunCapabilityStatusDto {
  status?: string;
  evidence?: string;
  note?: string;
}

export interface SaveRunEvidenceRequest {
  name: string;
  type: '测试日志' | '运行报告';
  content: string;
}

export interface SaveRunEvidenceResult {
  id: string;
  name: string;
  type: '测试日志' | '运行报告';
  status: string;
  sha256: string;
  replayed?: boolean;
}

export interface SteerRunResult {
  runId: string;
  delivery: 'steer';
}

export interface RunCapabilitiesDto {
  adapterId: string;
  capabilities?: {
    steer?: RunCapabilityStatusDto;
    [key: string]: unknown;
  };
  capabilityStatus?: Record<string, RunCapabilityStatusDto>;
  gates?: Record<string, unknown>;
}

export interface RunDetailDto {
  id: string;
  taskId: string;
  goalId: string | null;
  adapterId: string;
  status: RunStatus;
  outcome: RunListItemDto['outcome'];
  failureReason: string | null;
  commit: string;
  priority: number;
  exitCode: number | null;
  model: string | null;
  totalTokens: number | null;
  durationMs: number | null;
  cwd: string | null;
  willExecuteCommand: boolean | null;
  queuedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  version: number;
  queuePosition: number | null;
  branch: string | null;
  events?: unknown[];
  diagnostics?: unknown[];
  artifacts?: unknown[];
}

function runListPath(query: RunListQuery): string {
  const params = new URLSearchParams();
  params.set('page', String(query.page ?? 1));
  params.set('pageSize', String(query.pageSize ?? 30));
  params.set('order', query.order ?? 'desc');
  params.set('sort', query.sort ?? 'queuedAt');
  if (query.taskId) params.set('taskId', query.taskId);
  if (query.goalId) params.set('goalId', query.goalId);
  if (query.adapterId) params.set('adapterId', query.adapterId);
  if (query.executorId) params.set('executorId', query.executorId);
  for (const status of query.statuses ?? []) params.append('status', status);
  return `/api/v1/runs?${params.toString()}`;
}

export const runsApi = {
  listRuns(query: RunListQuery = {}) {
    return apiCall<RunListResult>('GET', runListPath(query));
  },

  getRun(runId: string) {
    return apiCall<RunDetailDto>('GET', `/api/v1/runs/${enc(runId)}`);
  },

  getRunSteps(
    runId: string,
    query: {
      afterSeq?: number;
      limit?: number;
      q?: string;
      kind?: 'command' | 'file_change' | 'tool' | 'message';
      status?: 'running' | 'completed' | 'failed';
    } = {}
  ) {
    const params = new URLSearchParams();
    params.set('afterSeq', String(query.afterSeq ?? 0));
    params.set('limit', String(query.limit ?? 100));
    if (query.q?.trim()) params.set('q', query.q.trim());
    if (query.kind) params.set('kind', query.kind);
    if (query.status) params.set('status', query.status);
    return apiCall<RunStepsResult>(
      'GET',
      `/api/v1/runs/${enc(runId)}/steps?${params.toString()}`
    );
  },

  getRunLogs(runId: string, afterSeq = 0) {
    const params = new URLSearchParams({ afterSeq: String(afterSeq) });
    return apiCall<RunLogChunkDto[]>(
      'GET',
      `/api/v1/runs/${enc(runId)}/logs?${params.toString()}`
    );
  },

  getRunEvent(runId: string, sequence: number) {
    return apiCall<RunEventDto>(
      'GET',
      `/api/v1/runs/${enc(runId)}/events/${encodeURIComponent(String(sequence))}`
    );
  },

  terminateRun(runId: string) {
    return apiCall<RunListItemDto>('POST', `/api/v1/runs/${enc(runId)}/terminate`);
  },

  steerRun(runId: string, instruction: string) {
    return apiCall<SteerRunResult>('POST', `/api/v1/runs/${enc(runId)}/steer`, { instruction });
  },

  cancelQueuedRun(runId: string) {
    return apiCall<unknown>('POST', `/api/v1/runs/${enc(runId)}/cancel-queue`);
  },

  promoteQueuedRun(runId: string) {
    return apiCall<unknown>('POST', `/api/v1/runs/${enc(runId)}/promote`);
  },

  getRunCapabilities(adapterId: string) {
    return apiCall<RunCapabilitiesDto>(
      'GET',
      `/api/v1/agents/${enc(adapterId)}/capabilities`
    );
  },

  saveEvidence(runId: string, input: SaveRunEvidenceRequest) {
    return apiCall<SaveRunEvidenceResult>(
      'POST',
      `/api/v1/runs/${enc(runId)}/save-evidence`,
      input
    );
  },
};
