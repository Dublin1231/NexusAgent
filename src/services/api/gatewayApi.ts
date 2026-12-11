import { apiCall, enc } from './http';

export type GatewayLifecycle =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'restarting'
  | 'failed'
  | 'disposed';

export type GatewayAvailability =
  | 'running'
  | 'starting'
  | 'stopped'
  | 'not_installed'
  | 'unavailable';

export type GatewayInstallationState = 'verified' | 'missing' | 'invalid' | 'unknown';

export interface GatewayStatus {
  status: 'running' | 'stopped' | 'failed';
  port: 'dynamic' | null;
  actualPort: number | null;
  error?: string;
  lifecycle: GatewayLifecycle | null;
  availability: GatewayAvailability;
  installed: boolean;
  installation: GatewayInstallationState;
  reasonCode: string | null;
  reason: string | null;
}

export interface GatewayProviderTestResult {
  ok: boolean;
  protocol: 'openai' | 'anthropic';
  status: number;
  message: string;
  latencyMs: number;
  modelCount?: number;
}

export interface GatewayStatusView {
  label: '未接入' | '未安装' | '启动中' | '运行中' | '已停止' | '启动失败' | '不可用';
  detail: string;
  tone: 'muted' | 'success' | 'warning' | 'danger';
}

export function describeGatewayStatus(status: GatewayStatus | null): GatewayStatusView {
  if (!status) {
    return {
      label: '未接入',
      detail: '后端未返回网关状态',
      tone: 'muted',
    };
  }

  if (status.reasonCode === 'GATEWAY_NOT_CONFIGURED' || status.lifecycle === null) {
    return {
      label: '未接入',
      detail: status.reason ?? status.error ?? '网关未接入：后端未配置 GatewayManager',
      tone: 'muted',
    };
  }

  if (status.availability === 'running') {
    return {
      label: '运行中',
      detail:
        status.actualPort === null
          ? '网关运行中，后端未返回实际端口'
          : `网关运行中，监听 127.0.0.1:${status.actualPort}`,
      tone: 'success',
    };
  }

  if (status.availability === 'starting') {
    return {
      label: '启动中',
      detail: status.reason ?? '网关正在启动',
      tone: 'warning',
    };
  }

  if (status.availability === 'not_installed') {
    return {
      label: '未安装',
      detail: status.reason ?? status.error ?? '未检测到 Magpie 资源',
      tone: 'warning',
    };
  }

  if (status.lifecycle === 'failed') {
    return {
      label: '启动失败',
      detail: status.reason ?? status.error ?? '网关启动失败',
      tone: 'danger',
    };
  }

  if (status.availability === 'stopped') {
    return {
      label: '已停止',
      detail: status.reason ?? '网关已安装，当前未运行',
      tone: 'muted',
    };
  }

  return {
    label: '不可用',
    detail: status.reason ?? status.error ?? '网关当前不可用',
    tone: 'danger',
  };
}

export const gatewayApi = {
  getStatus(): Promise<GatewayStatus> {
    return apiCall<GatewayStatus>('GET', '/api/v1/gateway');
  },

  start(): Promise<GatewayStatus> {
    return apiCall<GatewayStatus>('POST', '/api/v1/gateway/start');
  },

  stop(): Promise<GatewayStatus> {
    return apiCall<GatewayStatus>('POST', '/api/v1/gateway/stop');
  },

  testProvider(id: string): Promise<GatewayProviderTestResult> {
    return apiCall<GatewayProviderTestResult>(
      'POST',
      `/api/v1/model-providers/${enc(id)}/test`
    );
  },
};
