import type { CustomModelVendor, ExecutorConfig, ModelProviderConfig } from '../../types/platform';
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

export const settingsApi = {
  async listModelProviders(): Promise<ModelProviderConfig[]> {
    const data = await apiCall<{ items: ModelProviderConfig[] }>('GET', '/api/v1/model-providers');
    return data.items ?? [];
  },
  createModelProvider(input: CreateModelVendorInput): Promise<CustomModelVendor> {
    return apiCall<CustomModelVendor>('POST', '/api/v1/model-providers', input, {
      'idempotency-key': `vendor-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    });
  },
  deleteModelProvider(id: string): Promise<{ id: string; deleted: true }> {
    return apiCall('DELETE', `/api/v1/model-providers/${enc(id)}`);
  },
  async listExecutors(): Promise<ExecutorConfig[]> {
    const data = await apiCall<{ items: ExecutorConfig[] }>('GET', '/api/v1/executors');
    return data.items ?? [];
  },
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
};
