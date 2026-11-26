import {
  CustomGatewaySupport,
  CustomModelVendor,
  ExecutorConfig,
  ModelProviderConfig,
  ModelProviderId,
} from '../types/platform';

export interface AgentCatalogItem {
  id: ModelProviderId;
  name: string;
  shortBadge: string;
  /** 厂商图标文件路径（由用户放入 public/assets/agents/<id>.png 或 .svg；自定义模型留空，改用通用图标） */
  icon?: string;
  kind: 'subscription' | 'custom';
  cliName?: string;
  /** 除「自定义模型」外，在 Windows 本机实测报告确认前一律为 unverified */
  integrationStatus?: 'verified' | 'unverified';
  /** 该 Agent 是否已验证可以通过本机模型网关接入自定义模型 */
  supportsCustomGateway: CustomGatewaySupport;
  supportsCustomGatewayDetail?: string;
  /** 演示占位模型名，接入真实适配器后由 Agent 实时读取 */
  defaultModels: string[];
  description: string;
}

export const AGENT_ICON_BASE_PATH = '/assets/agents';

/**
 * 主流 Agent 目录（数据驱动配置，组件不写死厂商名）。
 * 订阅账号登录态检测方式在获得 Windows 本机实测报告前均为 unverified；自定义网关能力单独标注。
 */
export const AGENT_CATALOG: AgentCatalogItem[] = [
  {
    id: 'codex',
    name: 'Codex CLI',
    shortBadge: 'C',
    icon: `${AGENT_ICON_BASE_PATH}/codex.png`,
    kind: 'subscription',
    cliName: 'codex',
    integrationStatus: 'unverified',
    supportsCustomGateway: 'verified',
    supportsCustomGatewayDetail:
      'Codex CLI 0.171.0 + Magpie 0.1.4650/0.1.4651 实测通过；Codex 桌面版未验证',
    defaultModels: ['gpt-5.3-codex', 'o3-mini', 'gpt-4o'],
    description: 'OpenAI 的编码 Agent（CLI）',
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    shortBadge: 'CC',
    icon: `${AGENT_ICON_BASE_PATH}/claude-code.png`,
    kind: 'subscription',
    cliName: 'claude',
    integrationStatus: 'unverified',
    supportsCustomGateway: 'verified',
    supportsCustomGatewayDetail: 'Claude Code 2.1.330 经按进程环境变量走网关已实测',
    defaultModels: ['claude-sonnet-4', 'claude-opus-4', 'claude-haiku-3.5'],
    description: 'Anthropic 的编码 Agent',
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    shortBadge: 'G',
    icon: `${AGENT_ICON_BASE_PATH}/gemini-cli.png`,
    kind: 'subscription',
    cliName: 'gemini',
    integrationStatus: 'unverified',
    supportsCustomGateway: 'unverified',
    supportsCustomGatewayDetail: '未在 Windows 本机验证',
    defaultModels: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    description: 'Google 的命令行编码 Agent',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    shortBadge: 'Cu',
    icon: `${AGENT_ICON_BASE_PATH}/cursor.png`,
    kind: 'subscription',
    cliName: 'cursor',
    integrationStatus: 'unverified',
    supportsCustomGateway: 'unverified',
    supportsCustomGatewayDetail: '未在 Windows 本机验证',
    defaultModels: ['cursor-auto', 'claude-sonnet-4', 'gpt-5.3-codex'],
    description: 'Cursor 的编码 Agent',
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    shortBadge: 'Ag',
    icon: `${AGENT_ICON_BASE_PATH}/antigravity.png`,
    kind: 'subscription',
    cliName: 'antigravity',
    integrationStatus: 'unverified',
    supportsCustomGateway: 'unverified',
    supportsCustomGatewayDetail: '未在 Windows 本机验证',
    defaultModels: ['antigravity-default'],
    description: 'Antigravity 编码 Agent',
  },
  {
    id: 'qoder',
    name: 'Qoder',
    shortBadge: 'Q',
    icon: `${AGENT_ICON_BASE_PATH}/qoder.png`,
    kind: 'subscription',
    cliName: 'qoder',
    integrationStatus: 'unverified',
    supportsCustomGateway: 'unverified',
    supportsCustomGatewayDetail: '未在 Windows 本机验证',
    defaultModels: ['qoder-pro', 'qoder-fast'],
    description: 'Qoder 编码 Agent',
  },
  {
    id: 'trae',
    name: 'TRAE',
    shortBadge: 'T',
    icon: `${AGENT_ICON_BASE_PATH}/trae.png`,
    kind: 'subscription',
    cliName: 'trae',
    integrationStatus: 'unverified',
    supportsCustomGateway: 'unverified',
    supportsCustomGatewayDetail: '未在 Windows 本机验证',
    defaultModels: ['trae-auto'],
    description: 'TRAE 编码 Agent',
  },
  {
    id: 'kiro',
    name: 'Kiro',
    shortBadge: 'K',
    icon: `${AGENT_ICON_BASE_PATH}/kiro.png`,
    kind: 'subscription',
    cliName: 'kiro',
    integrationStatus: 'unverified',
    supportsCustomGateway: 'unverified',
    supportsCustomGatewayDetail: '未在 Windows 本机验证',
    defaultModels: ['kiro-spec-v1'],
    description: 'Kiro 编码 Agent',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    shortBadge: 'O',
    icon: `${AGENT_ICON_BASE_PATH}/opencode.png`,
    kind: 'subscription',
    cliName: 'opencode',
    integrationStatus: 'unverified',
    supportsCustomGateway: 'unverified',
    supportsCustomGatewayDetail: '未在 Windows 本机验证',
    defaultModels: ['opencode-default', 'deepseek-r1'],
    description: 'OpenCode 终端编码 Agent',
  },
  {
    id: 'custom-api',
    name: '自定义模型',
    shortBadge: 'M',
    kind: 'custom',
    supportsCustomGateway: 'verified',
    supportsCustomGatewayDetail:
      '内置网关层：OpenAI Chat / Anthropic / Responses 协议转换已实测',
    defaultModels: ['deepseek-r1', 'qwen3-coder-plus'],
    description: '通过本机模型网关（如 Magpie）或兼容接口接入自定义模型',
  },
];

export const EXPECTED_AGENT_ICON_FILES: string[] = AGENT_CATALOG.filter(
  (item) => Boolean(item.icon)
).map((item) => `${item.id}.png (或 ${item.id}.svg)`);

export function getAgentCatalogItem(id?: string): AgentCatalogItem | undefined {
  if (!id) return undefined;
  return AGENT_CATALOG.find((item) => item.id === id);
}

/**
 * 将执行者 ID 或展示名映射为对应的模型来源 ID，供图标组件统一渲染
 */
export function resolveProviderIdForExecutor(
  agentIdOrName?: string,
  executors?: ExecutorConfig[]
): ModelProviderId | undefined {
  if (!agentIdOrName) return undefined;
  const raw = agentIdOrName.trim();
  if (!raw) return undefined;

  const directCatalog = AGENT_CATALOG.find((item) => item.id === raw);
  if (directCatalog) return directCatalog.id;

  if (executors && executors.length > 0) {
    const matchedExec = executors.find(
      (e) => e.id === raw || e.name.toLowerCase() === raw.toLowerCase()
    );
    if (matchedExec) return matchedExec.providerId;
  }

  const lower = raw.toLowerCase();
  if (lower.includes('claude')) return 'claude-code';
  if (lower.includes('codex')) return 'codex';
  if (lower.includes('gemini')) return 'gemini-cli';
  if (lower.includes('cursor')) return 'cursor';
  if (lower.includes('antigravity')) return 'antigravity';
  if (lower.includes('qoder')) return 'qoder';
  if (lower.includes('trae')) return 'trae';
  if (lower.includes('kiro')) return 'kiro';
  if (lower.includes('opencode')) return 'opencode';
  if (lower.includes('自定义') || lower.includes('custom')) return 'custom-api';

  return undefined;
}

export function createInitialModelProviders(): ModelProviderConfig[] {
  return AGENT_CATALOG.map((entry) => {
    if (entry.id === 'codex') {
      return {
        id: entry.id,
        name: entry.name,
        shortBadge: entry.shortBadge,
        icon: entry.icon,
        kind: 'subscription',
        cliName: entry.cliName,
        integrationStatus: entry.integrationStatus,
        supportsCustomGateway: entry.supportsCustomGateway,
        supportsCustomGatewayDetail: entry.supportsCustomGatewayDetail,
        enabled: true,
        configured: true,
        accountLabel: 'alex@workspace.local（演示账号）',
        loggedIn: true,
        loginCheckStatus: 'detected',
        models: [...entry.defaultModels],
      };
    }
    if (entry.id === 'claude-code') {
      return {
        id: entry.id,
        name: entry.name,
        shortBadge: entry.shortBadge,
        icon: entry.icon,
        kind: 'subscription',
        cliName: entry.cliName,
        integrationStatus: entry.integrationStatus,
        supportsCustomGateway: entry.supportsCustomGateway,
        supportsCustomGatewayDetail: entry.supportsCustomGatewayDetail,
        enabled: true,
        configured: true,
        accountLabel: 'alex@anthropic-demo.local（演示账号）',
        loggedIn: true,
        loginCheckStatus: 'detected',
        models: [...entry.defaultModels],
      };
    }
    if (entry.id === 'custom-api') {
      const vendors = createInitialCustomModelVendors();
      return {
        id: entry.id,
        name: entry.name,
        shortBadge: entry.shortBadge,
        kind: 'custom-api',
        supportsCustomGateway: entry.supportsCustomGateway,
        supportsCustomGatewayDetail: entry.supportsCustomGatewayDetail,
        enabled: true,
        configured: true,
        models: vendors.flatMap((vendor) => vendor.models.map((model) => `${vendor.name}/${model}`)),
        gatewayStatus: 'running',
        gatewayPort: 'dynamic',
        gatewayActualPort: 64288,
        gatewayVendors: vendors,
      };
    }

    return {
      id: entry.id,
      name: entry.name,
      shortBadge: entry.shortBadge,
      icon: entry.icon,
      kind: 'subscription',
      cliName: entry.cliName,
      integrationStatus: entry.integrationStatus,
      supportsCustomGateway: entry.supportsCustomGateway,
      supportsCustomGatewayDetail: entry.supportsCustomGatewayDetail,
      enabled: false,
      configured: false,
      loggedIn: false,
      loginCheckStatus: 'idle',
      models: [...entry.defaultModels],
    };
  });
}

/**
 * real 模式的基础模型来源目录：只保留目录事实，不伪造账号、登录态或网关状态。
 * 自定义厂商与模型列表由后端数据库提供（由 catalogService 覆盖）。
 */
export function createRealModelProviders(): ModelProviderConfig[] {
  return AGENT_CATALOG.map((entry) => {
    if (entry.id === 'custom-api') {
      return {
        id: entry.id,
        name: entry.name,
        shortBadge: entry.shortBadge,
        kind: 'custom-api',
        supportsCustomGateway: entry.supportsCustomGateway,
        supportsCustomGatewayDetail: entry.supportsCustomGatewayDetail,
        enabled: false,
        configured: false,
        models: [],
        gatewayStatus: null,
        gatewayPort: null,
        gatewayActualPort: null,
        gatewayVendors: [],
      };
    }

    return {
      id: entry.id,
      name: entry.name,
      shortBadge: entry.shortBadge,
      icon: entry.icon,
      kind: 'subscription',
      cliName: entry.cliName,
      integrationStatus: entry.integrationStatus,
      supportsCustomGateway: entry.supportsCustomGateway,
      supportsCustomGatewayDetail: entry.supportsCustomGatewayDetail,
      enabled: false,
      configured: false,
      accountLabel: null,
      loggedIn: null,
      loginCheckStatus: null,
      models: [...entry.defaultModels],
    };
  });
}

export function createInitialCustomModelVendors(): CustomModelVendor[] {
  return [
    {
      id: 'vendor-deepseek',
      name: 'DeepSeek',
      protocol: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      models: ['deepseek-chat', 'deepseek-reasoner'],
      requiresKey: true,
      hasKey: true,
      apiKeyLast4: 'DEMO',
      preset: true,
    },
    {
      id: 'vendor-kimi',
      name: 'Kimi',
      protocol: 'openai',
      baseUrl: 'https://api.moonshot.cn/v1',
      models: ['kimi-k2', 'moonshot-v1-8k'],
      requiresKey: true,
      hasKey: false,
      preset: true,
    },
    {
      id: 'vendor-openai',
      name: 'OpenAI 兼容',
      protocol: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      models: ['gpt-5.3', 'gpt-5.3-mini'],
      requiresKey: true,
      hasKey: false,
      preset: true,
    },
    {
      id: 'vendor-anthropic',
      name: 'Anthropic 兼容',
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      models: ['claude-sonnet-4', 'claude-opus-4'],
      requiresKey: true,
      hasKey: false,
      preset: true,
    },
    {
      id: 'vendor-ollama',
      name: 'Ollama',
      protocol: 'openai',
      baseUrl: 'http://127.0.0.1:11434/v1',
      models: ['qwen3-coder', 'deepseek-r1'],
      requiresKey: false,
      hasKey: false,
      preset: true,
    },
  ];
}

/**
 * 预置执行者列表（绑定到 Agent 来源 + 演示模型名 + 权限，取代虚构岗位名）
 */
export const INITIAL_EXECUTORS: ExecutorConfig[] = [
  {
    id: 'exec-codex',
    name: 'Codex',
    providerId: 'codex',
    model: 'gpt-5.3-codex',
    roleTag: '写代码与工程实现',
    permission: '需审批',
  },
  {
    id: 'exec-claude',
    name: 'Claude Code',
    providerId: 'claude-code',
    model: 'claude-sonnet-4',
    roleTag: '做评审与方案梳理',
    permission: '需审批',
  },
  {
    id: 'exec-codex-qa',
    name: 'Codex · 测试',
    providerId: 'codex',
    model: 'o3-mini',
    roleTag: '跑测试与回归验证',
    permission: '只读',
  },
];

export function isExecutorAvailable(
  executor: ExecutorConfig,
  providers: ModelProviderConfig[]
): { available: boolean; statusLabel: '可用' | '来源未登录' } {
  const provider = providers.find((p) => p.id === executor.providerId);
  if (!provider || !provider.configured || !provider.enabled) {
    return { available: false, statusLabel: '来源未登录' };
  }
  if (provider.kind === 'subscription' && !provider.loggedIn) {
    return { available: false, statusLabel: '来源未登录' };
  }
  return { available: true, statusLabel: '可用' };
}
