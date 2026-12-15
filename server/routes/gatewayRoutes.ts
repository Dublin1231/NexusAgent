import express from 'express';
import {
  ApiStatusCode,
  type ModelGatewayStatusPayload,
  type ModelProviderTestResult,
} from '../../src/shared/apiContracts';
import { createRealModelProviders } from '../../src/data/agentCatalog';
import type {
  CustomModelProtocol,
  CustomModelVendor,
  ModelProviderConfig,
} from '../../src/types/platform';
import { DomainError, notFound, validationFailed } from '../errors';
import {
  GatewayDisposedError,
  GatewayHealthError,
  GatewayInfoError,
  GatewayStartError,
  type GatewayInstallationState,
  type GatewayLifecycle,
  type GatewayManager,
} from '../gateway/magpieManager';
import { MagpieVerifyError } from '../gateway/magpieVerify';
import type { CatalogService } from '../services/catalogService';
import { handleAsync } from './handler';

export type GatewayCatalogDeps = Pick<
  CatalogService,
  'listProviders' | 'readSecretForInternalUse'
>;

export interface GatewayRoutesDeps {
  gateway: GatewayManager | null;
  catalog: GatewayCatalogDeps;
  /** 默认 real 目录；W 若需要 demo 展示可传 createInitialModelProviders() */
  providerCatalog?: ModelProviderConfig[];
  fetchFn?: typeof fetch;
  providerTestTimeoutMs?: number;
}

export type GatewayAvailability =
  | 'running'
  | 'starting'
  | 'stopped'
  | 'not_installed'
  | 'unavailable';

export interface GatewayStatusDto extends ModelGatewayStatusPayload {
  /** GatewayManager 的真实生命周期；未接入时为 null */
  lifecycle: GatewayLifecycle | null;
  availability: GatewayAvailability;
  installed: boolean;
  installation: GatewayInstallationState;
  reasonCode: string | null;
  reason: string | null;
}

export interface ProviderConnectivityResult extends ModelProviderTestResult {
  modelCount?: number;
}

const NOT_CONFIGURED_REASON = '网关未接入：GatewayManager 未配置';
const DEFAULT_PROVIDER_TEST_TIMEOUT_MS = 10_000;

function mapLifecycleStatus(
  lifecycle: GatewayLifecycle | null
): ModelGatewayStatusPayload['status'] {
  if (lifecycle === 'running') return 'running';
  if (lifecycle === 'failed') return 'failed';
  return 'stopped';
}

function unconfiguredStatus(): GatewayStatusDto {
  return {
    status: 'stopped',
    port: null,
    actualPort: null,
    error: NOT_CONFIGURED_REASON,
    lifecycle: null,
    availability: 'unavailable',
    installed: false,
    installation: 'unknown',
    reasonCode: 'GATEWAY_NOT_CONFIGURED',
    reason: NOT_CONFIGURED_REASON,
  };
}

async function gatewayStatus(gateway: GatewayManager): Promise<GatewayStatusDto> {
  const state = gateway.getState();
  const lifecycle = state.status;
  const running = lifecycle === 'running';
  const base = {
    status: mapLifecycleStatus(lifecycle),
    port: running ? ('dynamic' as const) : null,
    actualPort: running ? state.actualPort : null,
    lifecycle,
  };

  if (running) {
    return {
      ...base,
      ...(state.lastError ? { error: state.lastError } : {}),
      availability: 'running',
      installed: true,
      installation: 'verified',
      reasonCode: null,
      reason: null,
    };
  }

  if (lifecycle === 'starting' || lifecycle === 'restarting') {
    const reason = '网关正在启动';
    return {
      ...base,
      error: reason,
      availability: 'starting',
      installed: false,
      installation: 'unknown',
      reasonCode: 'GATEWAY_STARTING',
      reason,
    };
  }

  const inspection = await gateway.inspectInstallation();
  const error = inspection.message ?? state.lastError;
  const common = {
    ...base,
    ...(error ? { error } : {}),
    installed: inspection.state === 'verified',
    installation: inspection.state,
    reasonCode: inspection.code,
    reason: inspection.message,
  };

  if (inspection.state === 'missing') {
    return { ...common, availability: 'not_installed' };
  }
  if (inspection.state !== 'verified') {
    return { ...common, availability: 'unavailable' };
  }
  if (lifecycle === 'failed') {
    const reason = state.lastError ?? '网关启动失败';
    return {
      ...common,
      error: reason,
      availability: 'unavailable',
      reasonCode: 'GATEWAY_START_FAILED',
      reason,
    };
  }
  if (lifecycle === 'disposed') {
    const reason = '网关已释放';
    return {
      ...common,
      error: reason,
      availability: 'unavailable',
      reasonCode: 'GATEWAY_DISPOSED',
      reason,
    };
  }
  return {
    ...common,
    availability: 'stopped',
    reasonCode: null,
    reason: null,
  };
}

function unavailableError(
  action: 'start' | 'stop' | 'test',
  reasonCode: string,
  message: string
): DomainError {
  return new DomainError(ApiStatusCode.AGENT_UNAVAILABLE, message, undefined, {
    reasonCode,
    action,
  });
}

function mapGatewayOperationError(error: unknown, action: 'start' | 'stop'): unknown {
  if (error instanceof MagpieVerifyError) {
    const primary = error.issues[0];
    return new DomainError(
      ApiStatusCode.AGENT_UNAVAILABLE,
      `网关资源不可用：${primary.detail}`,
      undefined,
      {
        reasonCode: primary.code,
        issueCount: error.issues.length,
        action,
      }
    );
  }
  if (error instanceof GatewayHealthError) {
    return new DomainError(ApiStatusCode.AGENT_UNAVAILABLE, error.message, undefined, {
      reasonCode: `GATEWAY_HEALTH_${error.kind.toUpperCase()}`,
      kind: error.kind,
      action,
    });
  }
  if (error instanceof GatewayInfoError) {
    return new DomainError(ApiStatusCode.AGENT_UNAVAILABLE, error.message, undefined, {
      reasonCode: 'GATEWAY_INFO_UNAVAILABLE',
      action,
    });
  }
  if (error instanceof GatewayStartError) {
    return new DomainError(ApiStatusCode.AGENT_UNAVAILABLE, error.message, undefined, {
      reasonCode: 'GATEWAY_START_FAILED',
      action,
    });
  }
  if (error instanceof GatewayDisposedError) {
    return new DomainError(ApiStatusCode.INVALID_STATE_TRANSITION, error.message, undefined, {
      reasonCode: 'GATEWAY_DISPOSED',
      action,
    });
  }
  return error;
}

function findVendor(
  catalog: GatewayCatalogDeps,
  providerCatalog: ModelProviderConfig[],
  id: string
): CustomModelVendor | null {
  for (const provider of catalog.listProviders(providerCatalog)) {
    const vendor = provider.gatewayVendors?.find((item) => item.id === id);
    if (vendor) return vendor;
  }
  return null;
}

export function modelsUrlForBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const pathname = url.pathname.replace(/\/+$/, '');
  url.pathname = /\/v1$/i.test(pathname) ? `${pathname}/models` : `${pathname}/v1/models`;
  url.hash = '';
  return url.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function modelCountOf(body: unknown): number | null {
  const list = Array.isArray(body)
    ? body
    : isRecord(body) && Array.isArray(body.data)
      ? body.data
      : isRecord(body) && Array.isArray(body.models)
        ? body.models
        : null;
  return list ? list.length : null;
}

function providerHeaders(
  protocol: CustomModelProtocol,
  apiKey: string | null
): Record<string, string> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (protocol === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    if (apiKey) headers['x-api-key'] = apiKey;
  } else if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function testProviderModels(
  target: {
    baseUrl: string;
    protocol: CustomModelProtocol;
    apiKey: string | null;
  },
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<ProviderConnectivityResult> {
  const startedAt = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const url = modelsUrlForBaseUrl(target.baseUrl);

  try {
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: 'GET',
        headers: providerHeaders(target.protocol, target.apiKey),
        redirect: 'manual',
        signal: ctrl.signal,
      });
    } catch (error) {
      const message = ctrl.signal.aborted
        ? `请求超时（${timeoutMs}ms）`
        : `无法连接：${error instanceof Error ? error.message : String(error)}`;
      return {
        ok: false,
        protocol: target.protocol,
        status: 0,
        message,
        latencyMs: Date.now() - startedAt,
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        protocol: target.protocol,
        status: response.status,
        message: `/v1/models 返回 HTTP ${response.status}`,
        latencyMs: Date.now() - startedAt,
      };
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return {
        ok: false,
        protocol: target.protocol,
        status: response.status,
        message: '/v1/models 响应不是合法 JSON',
        latencyMs: Date.now() - startedAt,
      };
    }

    const modelCount = modelCountOf(body);
    if (modelCount === null) {
      return {
        ok: false,
        protocol: target.protocol,
        status: response.status,
        message: '/v1/models 响应缺少 data/models 数组',
        latencyMs: Date.now() - startedAt,
      };
    }

    return {
      ok: true,
      protocol: target.protocol,
      status: response.status,
      message: `/v1/models 可用（${modelCount} 个模型）`,
      latencyMs: Date.now() - startedAt,
      modelCount,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createGatewayRouter(deps: GatewayRoutesDeps): express.Router {
  const router = express.Router();
  const providerCatalog = deps.providerCatalog ?? createRealModelProviders();
  const fetchFn = deps.fetchFn ?? fetch;
  const timeoutMs = deps.providerTestTimeoutMs ?? DEFAULT_PROVIDER_TEST_TIMEOUT_MS;

  router.get(
    '/api/v1/gateway',
    handleAsync(async () =>
      deps.gateway ? gatewayStatus(deps.gateway) : unconfiguredStatus()
    )
  );

  router.post(
    '/api/v1/gateway/start',
    handleAsync(async () => {
      if (!deps.gateway) {
        throw unavailableError(
          'start',
          'GATEWAY_NOT_CONFIGURED',
          `${NOT_CONFIGURED_REASON}，无法启动`
        );
      }
      try {
        await deps.gateway.start();
      } catch (error) {
        throw mapGatewayOperationError(error, 'start');
      }
      return gatewayStatus(deps.gateway);
    })
  );

  router.post(
    '/api/v1/gateway/stop',
    handleAsync(async () => {
      if (!deps.gateway) {
        throw unavailableError(
          'stop',
          'GATEWAY_NOT_CONFIGURED',
          `${NOT_CONFIGURED_REASON}，无法停止`
        );
      }
      try {
        await deps.gateway.stop();
      } catch (error) {
        throw mapGatewayOperationError(error, 'stop');
      }
      return gatewayStatus(deps.gateway);
    })
  );

  router.post(
    '/api/v1/model-providers/:id/test',
    handleAsync(async (req) => {
      const vendor = findVendor(deps.catalog, providerCatalog, req.params.id);
      if (!vendor) {
        const builtIn = providerCatalog.find((provider) => provider.id === req.params.id);
        if (builtIn?.kind === 'custom-api') {
          if (!deps.gateway) {
            throw unavailableError(
              'test',
              'GATEWAY_NOT_CONFIGURED',
              `${NOT_CONFIGURED_REASON}，无法测试自定义模型来源`
            );
          }
          const state = deps.gateway.getState();
          if (state.status !== 'running' || state.actualPort === null) {
            throw unavailableError(
              'test',
              'GATEWAY_NOT_RUNNING',
              '本机模型网关未运行，无法测试自定义模型来源'
            );
          }
          return testProviderModels(
            {
              baseUrl: `http://127.0.0.1:${state.actualPort}`,
              protocol: 'openai',
              apiKey: null,
            },
            fetchFn,
            timeoutMs
          );
        }
        if (builtIn) {
          throw validationFailed([
            {
              field: 'id',
              rule: 'custom-vendor-only',
              message: '内置订阅来源没有可测试的 API Base URL，只有自定义厂商支持连通性测试',
            },
          ]);
        }
        throw notFound('模型厂商', req.params.id);
      }

      const apiKey = deps.catalog.readSecretForInternalUse(vendor.id);
      if (vendor.requiresKey && !apiKey) {
        throw validationFailed([
          {
            field: 'id',
            rule: 'apiKey',
            message: '该厂商需要 API Key，但后端没有已保存的 Key',
          },
        ]);
      }

      return testProviderModels(
        { baseUrl: vendor.baseUrl, protocol: vendor.protocol, apiKey },
        fetchFn,
        timeoutMs
      );
    })
  );

  return router;
}
