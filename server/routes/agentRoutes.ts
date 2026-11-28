import express from 'express';
import { failResponse, okResponse } from '../../src/shared/apiContracts';
import { DomainError, HTTP_STATUS_BY_CODE, notFound, validationFailed } from '../errors';
import {
  DEFAULT_DETECT_TIMEOUT_MS,
  detectAgents,
  type DetectAllOptions,
  type DetectedAgentEntry,
} from '../agents/detect';
import { AGENT_CAPABILITY_KEYS, type AdapterRegistry } from '../agents/registry';

const AGENT_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_DETECT_IDS = 20;

export interface AgentRouterDeps {
  registry: AdapterRegistry;
  detectTimeoutMs?: number;
  detectFn?: (options: DetectAllOptions) => Promise<DetectedAgentEntry[]>;
}

function handleAsync(
  fn: (req: express.Request, res: express.Response) => Promise<unknown>
): express.RequestHandler {
  return async (req, res, next) => {
    try {
      const data = await fn(req, res);
      if (res.headersSent) return;
      res.json(okResponse(data));
    } catch (err) {
      if (err instanceof DomainError) {
        const status = HTTP_STATUS_BY_CODE[err.code] ?? 400;
        res.status(status).json({
          ...failResponse(err.code, err.message, err.errors),
          ...(err.extra ?? {}),
        });
        return;
      }
      next(err);
    }
  };
}

function parseIdsQuery(rawIds: unknown): string[] | undefined {
  if (rawIds === undefined) return undefined;
  if (typeof rawIds !== 'string') {
    throw validationFailed([{ field: 'ids', rule: 'string', message: 'ids 必须是逗号分隔的字符串' }]);
  }
  const trimmed = rawIds.trim();
  if (!trimmed) {
    throw validationFailed([{ field: 'ids', rule: 'nonempty', message: 'ids 不能为空字符串' }]);
  }
  const items = trimmed
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length === 0 || items.length > MAX_DETECT_IDS) {
    throw validationFailed([
      { field: 'ids', rule: `1..${MAX_DETECT_IDS}`, message: `ids 数量必须在 1 到 ${MAX_DETECT_IDS} 之间` },
    ]);
  }
  for (const item of items) {
    if (!AGENT_ID_PATTERN.test(item)) {
      throw validationFailed([{ field: 'ids', rule: 'pattern', message: `非法执行者标识：${item}` }]);
    }
  }
  return items;
}

/**
 * 执行者探测与能力查询接口（BE-312 / 架构 §5.7、§10.1）：
 * - GET /api/v1/agents/detect
 * - GET /api/v1/agents/:id/capabilities
 * 沿用 /api/v1 统一本机鉴权与 ApiResponse 包络；不读取任何登录或凭据文件。
 */
export function createAgentRouter(deps: AgentRouterDeps): express.Router {
  const r = express.Router();
  const timeoutMs = deps.detectTimeoutMs ?? DEFAULT_DETECT_TIMEOUT_MS;
  const runDetect = deps.detectFn ?? detectAgents;

  r.get(
    '/api/v1/agents/detect',
    handleAsync(async (req) => {
      const adapterIds = parseIdsQuery(req.query.ids);
      const items = await runDetect({
        registry: deps.registry,
        timeoutMs,
        ...(adapterIds ? { adapterIds } : {}),
      });
      return {
        items,
        total: items.length,
        timeoutMs,
      };
    })
  );

  r.get(
    '/api/v1/agents/:id/capabilities',
    handleAsync(async (req) => {
      const rawId = req.params.id;
      if (!AGENT_ID_PATTERN.test(rawId)) {
        throw validationFailed([{ field: 'id', rule: 'pattern', message: `非法执行者标识：${rawId}` }]);
      }
      const profile = deps.registry.getProfile(rawId);
      if (!profile) {
        throw notFound('适配器', rawId);
      }
      const unverifiedCapabilities = AGENT_CAPABILITY_KEYS.filter(
        (key) => profile.capabilityStatus[key].status === 'unverified'
      );
      return {
        adapterId: profile.adapterId,
        ...(profile.version ? { version: profile.version } : {}),
        ...(profile.preferredProtocol ? { preferredProtocol: profile.preferredProtocol } : {}),
        capabilities: profile.capabilities,
        capabilityStatus: profile.capabilityStatus,
        policy: profile.policy,
        unverifiedCapabilities,
        gates: {
          write: deps.registry.checkCapabilityGate({ adapterId: profile.adapterId, permission: '可写' }),
          readCommand: deps.registry.checkCapabilityGate({
            adapterId: profile.adapterId,
            permission: '只读',
            willExecuteCommand: true,
          }),
        },
      };
    })
  );

  return r;
}
