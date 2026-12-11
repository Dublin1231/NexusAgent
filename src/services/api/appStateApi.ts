import type { OnboardingAppState } from '../../types/platform';
import { apiCall, enc } from './http';

export interface AppStateDto<T> {
  key: string;
  value: T | null;
  updatedAt: string | null;
}

export const ONBOARDING_APP_STATE_KEY = 'onboarding';

export const appStateApi = {
  get<T>(key: string): Promise<AppStateDto<T>> {
    return apiCall<AppStateDto<T>>('GET', `/api/v1/app-state/${enc(key)}`);
  },

  put<T>(key: string, value: T): Promise<AppStateDto<T>> {
    return apiCall<AppStateDto<T>>('PUT', `/api/v1/app-state/${enc(key)}`, { value });
  },
};

export const onboardingAppStateApi = {
  get(): Promise<AppStateDto<OnboardingAppState>> {
    return appStateApi.get<OnboardingAppState>(ONBOARDING_APP_STATE_KEY);
  },
  put(value: OnboardingAppState): Promise<AppStateDto<OnboardingAppState>> {
    return appStateApi.put<OnboardingAppState>(ONBOARDING_APP_STATE_KEY, value);
  },
};
