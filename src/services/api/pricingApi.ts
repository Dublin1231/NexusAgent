import { apiCall } from './http';

export interface PricingRow {
  id: string;
  vendor_id: string | null;
  model_pattern: string;
  input_per_mtok_rmb: number;
  cached_input_per_mtok_rmb: number | null;
  output_per_mtok_rmb: number;
  source: 'builtin' | 'user';
  updated_at: string;
}

export interface PricingListResult {
  items: PricingRow[];
}

export interface UpsertPricingInput {
  modelPattern: string;
  vendorId?: string | null;
  inputPerMtokRmb: number;
  cachedInputPerMtokRmb?: number | null;
  outputPerMtokRmb: number;
}

export const pricingApi = {
  list(): Promise<PricingListResult> {
    return apiCall<PricingListResult>('GET', '/api/v1/pricing');
  },

  upsert(input: UpsertPricingInput): Promise<PricingRow> {
    return apiCall<PricingRow>('PUT', '/api/v1/pricing', input);
  },
};
