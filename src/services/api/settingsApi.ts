import type { CustomModelVendor, ExecutorConfig, ModelProviderConfig } from '../../types/platform';
import type { PaginatedPayload } from '../../shared/apiContracts';
import { apiCall, enc } from './http';

export interface CreateModelVendorInput {
  name: string;
  protocol: CustomModelVendor['protocol'];
  baseUrl: string;
  models: string[];
  requiresKey: boolean;
  apiKey?: string;
}

export type CreateExecutorInput = Omit<ExecutorConfig, 'id' | 'version' | 'createdAt' | 'updatedAt'>;

export interface AgentDetectResult {
  adapterId: string;
  displayName: string;
  installed: boolean;
  executablePath?: string;
  version?: string;
  loginState: 'detected' | 'not_detected' | 'unknown';
  detail?: string;
  checkedAt: string;
  durationMs: number;
  timedOut: boolean;
}

export interface AgentDetectResponse {
  items: AgentDetectResult[];
  total: number;
  timeoutMs: number;
}

export interface AgentCapabilityGate {
  allowed: boolean;
  code: number | null;
  adapterId: string;
  missingCapabilities: string[];
  reason: string | null;
}

export interface AgentCapabilityResponse {
  adapterId: string;
  version?: string;
  preferredProtocol?: string;
  capabilities: Record<string, boolean>;
  capabilityStatus: Record<
    string,
    {
      status: 'verified' | 'unverified' | 'unsupported';
      evidence?: string;
      note?: string;
      rawStatus?: string;
    }
  >;
  unverifiedCapabilities: string[];
  gates: {
    write: AgentCapabilityGate;
    readCommand: AgentCapabilityGate;
  };
}

export function buildAgentDetectPath(ids?: string[]): string {
  const params = new URLSearchParams();
  if (ids && ids.length > 0) params.set('ids', ids.join(','));
  const search = params.toString();
  return `/api/v1/agents/detect${search ? `?${search}` : ''}`;
}

async function listAllPages<T>(path: string): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; ; page += 1) {
    const data = await apiCall<PaginatedPayload<T>>('GET', `${path}?page=${page}&pageSize=100`);
    items.push(...data.items);
    if (!data.hasMore) return items;
  }
}

export const settingsApi = {
  listModelProviders: () => listAllPages<ModelProviderConfig>('/api/v1/model-providers'),
  createModelProvider(input: CreateModelVendorInput): Promise<CustomModelVendor> {
    return apiCall<CustomModelVendor>('POST', '/api/v1/model-providers', input, {
      'idempotency-key': `vendor-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    });
  },
  deleteModelProvider(id: string): Promise<{ id: string; deleted: true }> {
    return apiCall('DELETE', `/api/v1/model-providers/${enc(id)}`);
  },
  detectAgents(ids?: string[]): Promise<AgentDetectResponse> {
    return apiCall<AgentDetectResponse>('GET', buildAgentDetectPath(ids));
  },
  getAgentCapabilities(id: string): Promise<AgentCapabilityResponse> {
    return apiCall<AgentCapabilityResponse>(
      'GET',
      `/api/v1/agents/${enc(id)}/capabilities`
    );
  },
  listExecutors: () => listAllPages<ExecutorConfig>('/api/v1/executors'),
  createExecutor(input: CreateExecutorInput): Promise<ExecutorConfig> {
    return apiCall<ExecutorConfig>('POST', '/api/v1/executors', input, {
      'idempotency-key': `executor-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    });
  },
  updateExecutor(
    id: string,
    patch: Partial<CreateExecutorInput>,
    expectedVersion: number
  ): Promise<ExecutorConfig> {
    return apiCall<ExecutorConfig>('PATCH', `/api/v1/executors/${enc(id)}`, { ...patch, expectedVersion });
  },
  deleteExecutor(id: string): Promise<{ id: string; deleted: true }> {
    return apiCall('DELETE', `/api/v1/executors/${enc(id)}`);
  },
};
