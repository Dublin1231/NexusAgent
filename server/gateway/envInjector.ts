import path from 'node:path';
import { buildAgentEnv } from '../process/envWhitelist';
import { safeRunId } from '../process/pidFile';
import type {
  AgentEnvInjection,
  AgentEnvInjectionRequest,
  AgentEnvInjector,
} from '../agents/types';

const DEFAULT_GATEWAY_API_KEY = 'magpie';
const DEFAULT_MODEL_PROVIDER = 'magpie';
const DEFAULT_GATEWAY_ENV_KEY = 'MAGPIE_API_KEY';
const NO_PROXY_HOSTS = ['127.0.0.1', 'localhost'];

export interface GatewayEnvInjectorConfig {
  gatewayBaseUrl: string;
  apiKey?: string;
  modelProvider?: string;
  gatewayEnvKey?: string;
}

export interface CodexEnvInjection extends Extract<AgentEnvInjection, { kind: 'codex-cli' }> {}
export interface ClaudeEnvInjection extends Extract<AgentEnvInjection, { kind: 'claude-code' }> {}

function readEnvCaseInsensitive(
  env: Record<string, string | undefined>,
  name: string
): string | undefined {
  if (env[name] !== undefined) return env[name];
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower && value !== undefined) {
      return value;
    }
  }
  return undefined;
}

function deleteEnvCaseInsensitive(env: Record<string, string>, name: string): void {
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower) {
      delete env[key];
    }
  }
}

function setEnvCaseInsensitive(env: Record<string, string>, name: string, value: string): void {
  deleteEnvCaseInsensitive(env, name);
  env[name] = value;
}

function mergeNoProxy(env: Record<string, string>): string {
  const parts = new Set<string>();
  for (const name of ['NO_PROXY', 'no_proxy']) {
    for (const item of (readEnvCaseInsensitive(env, name) ?? '').split(',')) {
      const trimmed = item.trim();
      if (trimmed) parts.add(trimmed);
    }
  }
  for (const host of NO_PROXY_HOSTS) {
    parts.add(host);
  }
  return [...parts].join(',');
}

function stripEnvPrefix(env: Record<string, string>, prefix: string): void {
  const pattern = new RegExp(`^${prefix}`, 'i');
  for (const key of Object.keys(env)) {
    if (pattern.test(key)) {
      delete env[key];
    }
  }
}

function normalizePathForCompare(value: string, platform: NodeJS.Platform): string {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const resolved = pathImpl.resolve(value);
  if (platform === 'win32') {
    const clean = resolved.replace(/\//g, '\\');
    return /^[a-zA-Z]:\\$/.test(clean) ? clean.toLowerCase() : clean.replace(/\\+$/, '').toLowerCase();
  }
  return resolved.length > 1 ? resolved.replace(/\/+$/, '') : resolved;
}

function isSameOrSubPath(
  target: string,
  parent: string,
  platform: NodeJS.Platform
): boolean {
  const normalizedTarget = normalizePathForCompare(target, platform);
  const normalizedParent = normalizePathForCompare(parent, platform);
  if (normalizedTarget === normalizedParent) return true;
  const separator = platform === 'win32' ? '\\' : '/';
  const prefix = normalizedParent.endsWith(separator)
    ? normalizedParent
    : normalizedParent + separator;
  return normalizedTarget.startsWith(prefix);
}

function resolveCodexHome(
  request: AgentEnvInjectionRequest
): string {
  const platform = request.platform ?? process.platform;
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const segment = safeRunId(request.taskId || 'default');

  const dataRoot =
    platform === 'win32'
      ? readEnvCaseInsensitive(request.baseEnv, 'LOCALAPPDATA')
      : readEnvCaseInsensitive(request.baseEnv, 'XDG_DATA_HOME') ??
        (() => {
          const home = readEnvCaseInsensitive(request.baseEnv, 'HOME');
          return home ? pathImpl.join(home, '.local', 'share') : undefined;
        })();

  if (!dataRoot?.trim()) {
    throw new Error(
      platform === 'win32'
        ? '缺少 LOCALAPPDATA，无法构建托管 CODEX_HOME（fail closed）'
        : '缺少 XDG_DATA_HOME/HOME，无法构建托管 CODEX_HOME（fail closed）'
    );
  }

  const candidate = pathImpl.join(
    pathImpl.resolve(dataRoot.trim()),
    'NexusAgent',
    'codex-home',
    segment
  );

  for (const tempName of ['TEMP', 'TMP', 'TMPDIR']) {
    const tempDir = readEnvCaseInsensitive(request.baseEnv, tempName)?.trim();
    if (tempDir && isSameOrSubPath(candidate, tempDir, platform)) {
      throw new Error(`托管 CODEX_HOME 禁止位于临时目录：${candidate}`);
    }
  }

  const userHome =
    readEnvCaseInsensitive(request.baseEnv, 'USERPROFILE') ??
    readEnvCaseInsensitive(request.baseEnv, 'HOME');
  if (userHome) {
    const globalCodexDir = pathImpl.join(userHome, '.codex');
    if (isSameOrSubPath(candidate, globalCodexDir, platform)) {
      throw new Error(`托管 CODEX_HOME 禁止位于用户全局 .codex：${candidate}`);
    }
  }

  return candidate;
}

function normalizeGatewayRootUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('缺少网关地址');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`无效的网关地址：${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`网关地址必须是 http/https：${rawUrl}`);
  }
  return /\/v1$/i.test(trimmed) ? trimmed.slice(0, -3) : trimmed;
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildCodexConfigToml(params: {
  model: string;
  gatewayBaseUrl: string;
  modelProvider: string;
  envKey: string;
}): string {
  const provider = params.modelProvider;
  return [
    `model = "${escapeTomlString(params.model)}"`,
    `model_provider = "${escapeTomlString(provider)}"`,
    '',
    '[windows]',
    'sandbox = "unelevated"',
    '',
    '[sandbox_workspace_write]',
    'exclude_tmpdir_env_var = true',
    '',
    `[model_providers.${provider}]`,
    `name = "${escapeTomlString(provider === 'magpie' ? 'Magpie' : provider)}"`,
    `base_url = "${escapeTomlString(params.gatewayBaseUrl + '/v1')}"`,
    `env_key = "${escapeTomlString(params.envKey)}"`,
    'wire_api = "responses"',
    'requires_openai_auth = false',
    'supports_websockets = false',
    '',
  ].join('\n');
}

function buildCodexInjection(
  config: Required<Pick<GatewayEnvInjectorConfig, 'apiKey' | 'modelProvider' | 'gatewayEnvKey'>> & {
    gatewayBaseUrl: string;
  },
  request: AgentEnvInjectionRequest
): CodexEnvInjection {
  const platform = request.platform ?? process.platform;
  const env = buildAgentEnv(request.callerEnv, request.baseEnv, platform) as Record<string, string>;
  stripEnvPrefix(env, 'OPENAI_');

  if (/^OPENAI_/i.test(config.gatewayEnvKey)) {
    throw new Error(`Codex gateway env_key 不得使用 OPENAI_*：${config.gatewayEnvKey}`);
  }

  const model = request.model?.trim();
  if (!model) {
    throw new Error('生成 Codex 托管配置必须提供 model');
  }

  const codexHome = resolveCodexHome(request);
  setEnvCaseInsensitive(env, 'CODEX_HOME', codexHome);
  setEnvCaseInsensitive(env, config.gatewayEnvKey, config.apiKey);
  const noProxy = mergeNoProxy(env);
  setEnvCaseInsensitive(env, 'NO_PROXY', noProxy);
  setEnvCaseInsensitive(env, 'no_proxy', noProxy);

  return {
    kind: 'codex-cli',
    env,
    codexHome,
    codexConfigToml: buildCodexConfigToml({
      model,
      gatewayBaseUrl: config.gatewayBaseUrl,
      modelProvider: config.modelProvider,
      envKey: config.gatewayEnvKey,
    }),
  };
}

function buildClaudeInjection(
  config: Required<Pick<GatewayEnvInjectorConfig, 'apiKey'>> & { gatewayBaseUrl: string },
  request: AgentEnvInjectionRequest
): ClaudeEnvInjection {
  const platform = request.platform ?? process.platform;
  const env = buildAgentEnv(request.callerEnv, request.baseEnv, platform) as Record<string, string>;

  deleteEnvCaseInsensitive(env, 'ANTHROPIC_AUTH_TOKEN');
  setEnvCaseInsensitive(env, 'ANTHROPIC_BASE_URL', config.gatewayBaseUrl);
  setEnvCaseInsensitive(env, 'ANTHROPIC_API_KEY', config.apiKey);
  const noProxy = mergeNoProxy(env);
  setEnvCaseInsensitive(env, 'NO_PROXY', noProxy);
  setEnvCaseInsensitive(env, 'no_proxy', noProxy);

  return {
    kind: 'claude-code',
    env,
    settingSources: [],
  };
}

/**
 * 依据 ARCHITECTURE §3.5、§5.2、§5.4、§9：
 * - 先继承白名单 base env，再合入调用方显式 env；
 * - 平台安全键最后写入，覆盖调用方冲突值（CODEX_HOME、网关 key、base URL、NO_PROXY）；
 * - 平台禁止项最后清除（Codex 的 OPENAI_*、Claude 的 ANTHROPIC_AUTH_TOKEN）。
 */
export function createEnvInjector(config: GatewayEnvInjectorConfig): AgentEnvInjector {
  const gatewayBaseUrl = normalizeGatewayRootUrl(config.gatewayBaseUrl);
  const codexConfig = {
    gatewayBaseUrl,
    apiKey: config.apiKey?.trim() || DEFAULT_GATEWAY_API_KEY,
    modelProvider: config.modelProvider?.trim() || DEFAULT_MODEL_PROVIDER,
    gatewayEnvKey: config.gatewayEnvKey?.trim() || DEFAULT_GATEWAY_ENV_KEY,
  };
  const claudeConfig = {
    gatewayBaseUrl,
    apiKey: config.apiKey?.trim() || DEFAULT_GATEWAY_API_KEY,
  };

  return {
    forRun(request: AgentEnvInjectionRequest): AgentEnvInjection {
      switch (request.adapterId) {
        case 'codex-cli':
          return buildCodexInjection(codexConfig, request);
        case 'claude-code':
          return buildClaudeInjection(claudeConfig, request);
        default:
          throw new Error(`不支持的适配器 env 注入类型：${request.adapterId}`);
      }
    },
  };
}

/**
 * 运行期动态注入器：每次 forRun 都重新读取网关端点，保证网关重启/换端口后新运行拿到新地址。
 * 端点不可用（网关未运行）时 fail closed，由派发前置校验先行拦截（42210 / gateway_down）。
 */
export function createLiveEnvInjector(
  resolve: () => GatewayEnvInjectorConfig | null
): AgentEnvInjector {
  return {
    forRun(request: AgentEnvInjectionRequest): AgentEnvInjection {
      const config = resolve();
      if (!config) {
        throw new Error('网关未运行：无法注入网关地址与凭据（fail closed）');
      }
      return createEnvInjector(config).forRun(request);
    },
  };
}

export function buildCodexEnvInjection(
  config: GatewayEnvInjectorConfig,
  request: AgentEnvInjectionRequest
): CodexEnvInjection {
  const injector = createEnvInjector(config);
  return injector.forRun({ ...request, adapterId: 'codex-cli' }) as CodexEnvInjection;
}

export function buildClaudeEnvInjection(
  config: GatewayEnvInjectorConfig,
  request: AgentEnvInjectionRequest
): ClaudeEnvInjection {
  const injector = createEnvInjector(config);
  return injector.forRun({ ...request, adapterId: 'claude-code' }) as ClaudeEnvInjection;
}
