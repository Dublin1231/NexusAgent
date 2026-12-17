import type React from 'react';
import type {
  AgentConfig,
  AgentTabId,
  CustomModelVendor,
  ExecutorConfig,
  ModelOrchestrationConfig,
  ModelProviderConfig,
  ModelProviderId,
  SettingsTabId,
  ToastItem,
} from '../types/platform';
import {
  createInitialModelProviders,
  createRealModelProviders,
  INITIAL_EXECUTORS,
} from '../data/agentCatalog';
import { INITIAL_AGENTS } from '../data/initialData';
import {
  settingsApi,
  type AgentCapabilityResponse,
  type AgentDetectResult,
} from '../services/api/settingsApi';
import type { RealApiError } from '../services/api/http';
import { createStore, type Store } from './createStore';

export const INITIAL_MODEL_PROVIDERS: ModelProviderConfig[] = createInitialModelProviders();
export const REAL_MODEL_PROVIDERS: ModelProviderConfig[] = createRealModelProviders();

const INITIAL_MODEL_ORCHESTRATION: ModelOrchestrationConfig = {
  orchestrationSource: 'mid',
  orchestrationCustomModel: '',
  autoFallbackToPrimary: true,
  tiers: {
    high: { providerId: 'codex', model: 'gpt-5.3-codex' },
    mid: { providerId: 'claude-code', model: 'claude-sonnet-4' },
    low: { providerId: 'custom-api', model: 'qwen3-coder-plus' },
  },
  advisor: {
    enabled: false,
    providerId: 'claude-code',
    model: 'claude-sonnet-4',
  },
};

export interface SettingsStoreDeps {
  isRealMode: boolean;
  addToast: (title: string, description?: string, type?: ToastItem['type']) => void;
  refreshRealSnapshot: () => Promise<void>;
}

export interface AgentDetectionEntry {
  status: 'idle' | 'detecting' | 'done' | 'error';
  result?: AgentDetectResult;
  capability?: AgentCapabilityResponse;
  error?: string;
  capabilityError?: string;
  detectedAt?: string;
}

export interface AgentDetectionView {
  label: string;
  detail: string;
  tone: 'success' | 'muted' | 'warning' | 'danger';
}

export interface SettingsStoreState {
  modelProviders: ModelProviderConfig[];
  activeProviderId: ModelProviderId;
  selectedModel: string;
  /** Codex 认证模式；后端未在设置快照中提供时为 null */
  codexAuthMode: 'gateway' | 'cli' | null;
  executors: ExecutorConfig[];
  modelOrchestration: ModelOrchestrationConfig;
  agents: AgentConfig[];
  activeAgentId: string;
  activeAgentTab: AgentTabId;
  agentSubView: 'detail' | 'table';
  activeSettingsTab: SettingsTabId;
  devSpecsVisible: boolean;
  isRealDataMode: boolean;
  agentDetections: Record<string, AgentDetectionEntry>;

  setActiveProviderId: (id: ModelProviderId) => void;
  setSelectedModel: (model: string) => void;
  updateModelProvider: (
    id: ModelProviderId,
    updater: (prev: ModelProviderConfig) => ModelProviderConfig
  ) => void;
  removeModelProvider: (id: ModelProviderId) => void;
  addModelProvider: (id: ModelProviderId) => void;
  createModelVendor: (input: {
    name: string;
    protocol: CustomModelVendor['protocol'];
    baseUrl: string;
    models: string[];
    requiresKey: boolean;
    apiKey?: string;
  }) => Promise<CustomModelVendor | null>;
  deleteModelVendor: (id: string) => Promise<boolean>;
  addExecutor: (
    input: Omit<ExecutorConfig, 'id' | 'version' | 'createdAt' | 'updatedAt'>
  ) => Promise<ExecutorConfig | null>;
  updateExecutor: (id: string, patch: Partial<Omit<ExecutorConfig, 'id'>>) => Promise<boolean>;
  deleteExecutor: (id: string) => Promise<boolean>;
  detectAgent: (providerId: string) => Promise<AgentDetectionEntry | null>;
  detectExecutors: (
    providerIds: string[]
  ) => Promise<Record<string, AgentDetectionEntry>>;
  setModelOrchestration: React.Dispatch<React.SetStateAction<ModelOrchestrationConfig>>;

  setActiveAgentId: (id: string) => void;
  setActiveAgentTab: (tab: AgentTabId) => void;
  setAgentSubView: (v: 'detail' | 'table') => void;
  createAgent: (data: {
    name: string;
    displayName?: string;
    description?: string;
    runtime: string;
    model: string;
    responseMode?: '流式输出' | '全量批处理' | '严格结构化';
    fastMode?: boolean;
    avatar?: string;
  }) => AgentConfig;
  updateAgent: (agentId: string, updater: (prev: AgentConfig) => AgentConfig) => void;
  runAgentEvaluation: (agentId: string, evalId?: string) => void;
  publishAgentVersion: (agentId: string) => void;

  setActiveSettingsTab: (tab: SettingsTabId) => void;
  setDevSpecsVisible: (v: boolean) => void;
  applySettingsSnapshot: (
    providers: ModelProviderConfig[],
    executors: ExecutorConfig[],
    codexAuthMode?: 'gateway' | 'cli'
  ) => void;
}

const ADAPTER_BY_PROVIDER: Record<string, string> = {
  codex: 'codex-cli',
  'claude-code': 'claude-code',
  'gemini-cli': 'gemini-cli',
  cursor: 'cursor',
  antigravity: 'antigravity',
  qoder: 'qoder',
  trae: 'trae',
  kiro: 'kiro',
  opencode: 'opencode',
};

export function describeAgentDetection(entry?: AgentDetectionEntry): AgentDetectionView {
  if (!entry || entry.status === 'idle') {
    return { label: '未检测', detail: '尚未检测本机执行者', tone: 'muted' };
  }
  if (entry.status === 'detecting') {
    return { label: '检测中', detail: '正在检测本机执行者与登录态', tone: 'warning' };
  }
  if (entry.status === 'error') {
    return {
      label: '检测失败',
      detail: entry.error ?? '执行者检测失败',
      tone: 'danger',
    };
  }

  const result = entry.result;
  if (!result) {
    return { label: '未检测', detail: '后端未返回检测结果', tone: 'muted' };
  }

  const detailParts = [
    result.version,
    result.detail,
  ].filter((part): part is string => Boolean(part));
  const detail = detailParts.length > 0 ? detailParts.join(' · ') : '后端未返回更多信息';

  if (result.timedOut) {
    return { label: '检测超时', detail, tone: 'warning' };
  }
  if (!result.installed) {
    return { label: '未安装', detail, tone: 'muted' };
  }
  if (result.loginState === 'detected') {
    return { label: '已安装 · 已登录', detail, tone: 'success' };
  }
  if (result.loginState === 'not_detected') {
    return { label: '已安装 · 未登录', detail, tone: 'warning' };
  }
  return { label: '已安装 · 登录态未知', detail, tone: 'warning' };
}

export function isDevSpecsVisible(search: string): boolean {
  if (!search) return false;
  return new URLSearchParams(search).get('dev') === '1';
}

function readDevSpecsVisible(): boolean {
  try {
    return typeof window !== 'undefined' && isDevSpecsVisible(window.location.search);
  } catch {
    return false;
  }
}

export function createSettingsStore(
  isRealMode: boolean,
  getDeps: () => SettingsStoreDeps,
  apiBacked = isRealMode
): Store<SettingsStoreState> {
  const store: Store<SettingsStoreState> = createStore<SettingsStoreState>({
    modelProviders: apiBacked ? REAL_MODEL_PROVIDERS : INITIAL_MODEL_PROVIDERS,
    activeProviderId: 'codex',
    selectedModel: isRealMode ? '' : 'gpt-5.3-codex',
    codexAuthMode: null,
    executors: apiBacked ? [] : INITIAL_EXECUTORS,
    modelOrchestration: INITIAL_MODEL_ORCHESTRATION,
    agents: INITIAL_AGENTS,
    activeAgentId: 'agent-arch',
    activeAgentTab: 'overview',
    agentSubView: 'detail',
    activeSettingsTab: 'preferences',
    devSpecsVisible: readDevSpecsVisible(),
    isRealDataMode: isRealMode,
    agentDetections: {},

    setActiveProviderId: (id) => {
      store.setState((prev) => {
        const found = prev.modelProviders.find((p) => p.id === id);
        return {
          ...prev,
          activeProviderId: id,
          selectedModel: found ? found.models[0] ?? '' : prev.selectedModel,
        };
      });
    },
    setSelectedModel: (model) => store.setState({ selectedModel: model }),

    updateModelProvider: (id, updater) => {
      const deps = getDeps();
      if (apiBacked) {
        deps.addToast('模型来源状态未接入后端', 'real 模式只支持自定义厂商的读写，订阅登录态未接入', 'warning');
        return;
      }
      store.setState((prev) => ({
        ...prev,
        modelProviders: prev.modelProviders.map((p) => (p.id === id ? updater(p) : p)),
      }));
    },

    removeModelProvider: (id) => {
      const deps = getDeps();
      if (apiBacked) {
        deps.addToast('模型来源状态未接入后端', '订阅来源的登录/登出尚未接入后端', 'warning');
        return;
      }
      store.setState((prev) => {
        const next = prev.modelProviders.map((p) =>
          p.id === id ? { ...p, configured: false, enabled: false, loggedIn: false } : p
        );
        const fallback = next.find((p) => p.configured && p.enabled);
        let nextActiveProviderId = prev.activeProviderId;
        let nextSelectedModel = prev.selectedModel;
        if (prev.activeProviderId === id && fallback) {
          nextActiveProviderId = fallback.id;
          if (fallback.models[0]) nextSelectedModel = fallback.models[0];
        }
        return {
          ...prev,
          modelProviders: next,
          activeProviderId: nextActiveProviderId,
          selectedModel: nextSelectedModel,
        };
      });
    },

    addModelProvider: (id) => {
      const deps = getDeps();
      if (apiBacked) {
        deps.addToast('模型来源启停未接入后端', 'real 模式不会在本地伪造启用状态', 'warning');
        return;
      }
      store.setState((prev) => ({
        ...prev,
        modelProviders: prev.modelProviders.map((p) =>
          p.id === id ? { ...p, configured: true, enabled: true } : p
        ),
      }));
    },

    createModelVendor: async (input) => {
      const deps = getDeps();
      if (apiBacked) {
        try {
          const vendor = await settingsApi.createModelProvider(input);
          await deps.refreshRealSnapshot();
          deps.addToast('已添加自定义 API', vendor.name);
          return vendor;
        } catch (err) {
          const e = err as RealApiError;
          deps.addToast('添加自定义 API 未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
          return null;
        }
      }
      const vendor: CustomModelVendor = {
        id: `vendor-${Date.now()}`,
        name: input.name,
        protocol: input.protocol,
        baseUrl: input.baseUrl,
        models: input.models,
        requiresKey: input.requiresKey,
        hasKey: Boolean(input.apiKey),
        apiKeyLast4: input.apiKey ? input.apiKey.slice(-4) : undefined,
        preset: false,
      };
      store.setState((prev) => ({
        ...prev,
        modelProviders: prev.modelProviders.map((p) => {
          if (p.id !== 'custom-api') return p;
          const gatewayVendors = [...(p.gatewayVendors ?? []), vendor];
          return {
            ...p,
            gatewayVendors,
            models: gatewayVendors.flatMap((item) => item.models.map((model) => `${item.name}/${model}`)),
          };
        }),
      }));
      deps.addToast('已添加自定义 API', vendor.name);
      return vendor;
    },

    deleteModelVendor: async (id) => {
      const deps = getDeps();
      if (apiBacked) {
        try {
          await settingsApi.deleteModelProvider(id);
          await deps.refreshRealSnapshot();
          deps.addToast('已删除厂商', '模型已从编排页移除', 'warning');
          return true;
        } catch (err) {
          const e = err as RealApiError;
          deps.addToast('删除厂商未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
          return false;
        }
      }
      store.setState((prev) => ({
        ...prev,
        modelProviders: prev.modelProviders.map((p) => {
          if (p.id !== 'custom-api') return p;
          const gatewayVendors = (p.gatewayVendors ?? []).filter((item) => item.id !== id);
          return {
            ...p,
            gatewayVendors,
            models: gatewayVendors.flatMap((item) => item.models.map((model) => `${item.name}/${model}`)),
          };
        }),
      }));
      deps.addToast('已删除厂商', '模型已从编排页移除', 'warning');
      return true;
    },

    addExecutor: async (input) => {
      const deps = getDeps();
      if (apiBacked) {
        try {
          const created = await settingsApi.createExecutor(input);
          await deps.refreshRealSnapshot();
          deps.addToast('已创建执行者', created.name);
          return created;
        } catch (err) {
          const e = err as RealApiError;
          deps.addToast('创建执行者未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
          return null;
        }
      }
      const created: ExecutorConfig = {
        id: `exec-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        ...input,
      };
      store.setState((prev) => ({ ...prev, executors: [...prev.executors, created] }));
      return created;
    },

    updateExecutor: async (id, patch) => {
      const deps = getDeps();
      if (apiBacked) {
        const current = store.getState().executors.find((e) => e.id === id);
        if (!current) {
          deps.addToast('执行者不存在', '请刷新后重试', 'danger');
          return false;
        }
        try {
          await settingsApi.updateExecutor(id, patch, current.version ?? 1);
          await deps.refreshRealSnapshot();
          deps.addToast('执行者已更新', current.name);
          return true;
        } catch (err) {
          const e = err as RealApiError;
          deps.addToast('更新执行者未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
          await deps.refreshRealSnapshot();
          return false;
        }
      }
      store.setState((prev) => ({
        ...prev,
        executors: prev.executors.map((e) => (e.id === id ? { ...e, ...patch } : e)),
      }));
      return true;
    },

    deleteExecutor: async (id) => {
      const deps = getDeps();
      if (apiBacked) {
        const current = store.getState().executors.find((executor) => executor.id === id);
        try {
          await settingsApi.deleteExecutor(id);
          await deps.refreshRealSnapshot();
          deps.addToast('已删除执行者', current?.name ?? id, 'warning');
          return true;
        } catch (err) {
          const e = err as RealApiError;
          deps.addToast(
            '删除执行者未成功',
            `${e.message}${e.code ? `（${e.code}）` : ''}`,
            'danger'
          );
          return false;
        }
      }
      store.setState((prev) => ({
        ...prev,
        executors: prev.executors.filter((e) => e.id !== id),
      }));
      return true;
    },

    detectExecutors: async (providerIds) => {
      const deps = getDeps();
      if (!apiBacked) return {};

      const targets = Array.from(
        new Set(
          providerIds
            .map((providerId) => providerId.trim())
            .filter((providerId) => Boolean(ADAPTER_BY_PROVIDER[providerId]))
        )
      );
      if (targets.length === 0) return {};

      store.setState((prev) => ({
        ...prev,
        agentDetections: {
          ...prev.agentDetections,
          ...Object.fromEntries(
            targets.map((providerId) => [
              providerId,
              { status: 'detecting' } satisfies AgentDetectionEntry,
            ])
          ),
        },
      }));

      try {
        const response = await settingsApi.detectAgents(
          targets.map((providerId) => ADAPTER_BY_PROVIDER[providerId])
        );
        const byAdapter = new Map(
          response.items.map((item) => [item.adapterId, item] as const)
        );
        const detections = new Map<string, AgentDetectResult>();
        for (const providerId of targets) {
          const item = byAdapter.get(ADAPTER_BY_PROVIDER[providerId]);
          if (item) detections.set(providerId, item);
        }

        const capabilityResults = await Promise.all(
          targets.map(async (providerId) => {
            try {
              const capability = await settingsApi.getAgentCapabilities(
                ADAPTER_BY_PROVIDER[providerId]
              );
              return { providerId, capability };
            } catch (err) {
              return { providerId, error: (err as RealApiError).message };
            }
          })
        );
        const capabilityByProvider = new Map<
          string,
          { capability?: AgentCapabilityResponse; error?: string }
        >();
        for (const item of capabilityResults) {
          capabilityByProvider.set(item.providerId, item);
        }

        const detected: Record<string, AgentDetectionEntry> = {};
        for (const providerId of targets) {
          const result = detections.get(providerId);
          if (!result) {
            detected[providerId] = {
              status: 'error',
              error: '后端未返回该执行者的检测结果',
            };
            continue;
          }
          const capabilityResult = capabilityByProvider.get(providerId);
          detected[providerId] = {
            status: 'done',
            result,
            ...(capabilityResult?.capability
              ? { capability: capabilityResult.capability }
              : {}),
            ...(capabilityResult?.error
              ? { capabilityError: capabilityResult.error }
              : {}),
            detectedAt: result.checkedAt,
          };
        }
        store.setState((prev) => ({
          ...prev,
          agentDetections: { ...prev.agentDetections, ...detected },
        }));
        return detected;
      } catch (err) {
        const e = err as RealApiError;
        const failed: Record<string, AgentDetectionEntry> = {};
        for (const providerId of targets) {
          failed[providerId] = {
            status: 'error',
            error: e.message,
          };
        }
        store.setState((prev) => ({
          ...prev,
          agentDetections: { ...prev.agentDetections, ...failed },
        }));
        deps.addToast(
          '执行者检测失败',
          `${e.message}${e.code ? `（${e.code}）` : ''}`,
          'danger'
        );
        return failed;
      }
    },

    detectAgent: async (providerId) => {
      const deps = getDeps();
      if (!apiBacked) return null;
      await store.getState().detectExecutors([providerId]);
      return store.getState().agentDetections[providerId] ?? null;
    },

    setModelOrchestration: (updater) => {
      store.setState((prev) => ({
        ...prev,
        modelOrchestration:
          typeof updater === 'function' ? updater(prev.modelOrchestration) : updater,
      }));
    },

    setActiveAgentId: (id) => store.setState({ activeAgentId: id }),
    setActiveAgentTab: (tab) => store.setState({ activeAgentTab: tab }),
    setAgentSubView: (v) => store.setState({ agentSubView: v }),

    createAgent: (data) => {
      const id = `agent-${Date.now()}`;
      const newAgent: AgentConfig = {
        ...INITIAL_AGENTS[0],
        id,
        name: data.displayName || data.name || '新定制研发智能体',
        displayName: data.displayName,
        roleType: '自定义角色',
        iconType: 'support',
        avatar: data.avatar || INITIAL_AGENTS[0]?.avatar,
        status: '就绪',
        runtime: data.runtime || 'Codex',
        responseMode: data.responseMode || '流式输出',
        fastMode: data.fastMode,
        description:
          data.description ||
          `基于 ${data.model} 的定制业务研发智能体，支持上下文感知与沙箱执行。`,
        owner: '当前用户',
        currentVersion: 'v1.0',
        draftVersion: 'v1.0',
        unpublishedChanges: 0,
        updatedAt: '2026-10-10 14:35',
        modelConfig: {
          ...INITIAL_AGENTS[0].modelConfig,
          primaryModel: data.model,
          reasoningEffort: data.fastMode ? '低延时' : '深度思考',
        },
      };
      store.setState((prev) => ({
        ...prev,
        agents: [...prev.agents, newAgent],
        activeAgentId: id,
      }));
      getDeps().addToast('智能体角色已创建', `已配置 ${newAgent.name} (${data.name})，已加入当前 Space #all 频道`);
      return newAgent;
    },

    updateAgent: (agentId, updater) => {
      store.setState((prev) => ({
        ...prev,
        agents: prev.agents.map((a) => (a.id === agentId ? updater(a) : a)),
      }));
    },

    runAgentEvaluation: (agentId, evalId) => {
      store.setState((prev) => ({
        ...prev,
        agents: prev.agents.map((a) => {
          if (a.id !== agentId) return a;
          return {
            ...a,
            passRate: '100%',
            evaluations: a.evaluations.map((ev) =>
              !evalId || ev.id === evalId
                ? { ...ev, status: '通过', lastRunAt: '2026-10-10 14:35', score: '100%' }
                : ev
            ),
          };
        }),
      }));
      getDeps().addToast(
        evalId ? '评测用例执行完毕' : '全量自动化基准评测通过',
        '智能体当前版本规范遵守度达到 100%'
      );
    },

    publishAgentVersion: (agentId) => {
      store.setState((prev) => ({
        ...prev,
        agents: prev.agents.map((a) => {
          if (a.id !== agentId) return a;
          return {
            ...a,
            currentVersion: a.draftVersion,
            unpublishedChanges: 0,
            updatedAt: '刚刚',
            versions: a.versions.map((v, idx) =>
              idx === 0 ? { ...v, status: '已发布', updatedAt: '2026-10-10 14:36' } : v
            ),
          };
        }),
      }));
      getDeps().addToast('智能体版本发布成功', '最新变更已推送到各协同模块');
    },

    setActiveSettingsTab: (tab) => store.setState({ activeSettingsTab: tab }),
    setDevSpecsVisible: (v) => store.setState({ devSpecsVisible: v }),

    applySettingsSnapshot: (providers, executors, codexAuthMode) => {
      store.setState((prev) => {
        let nextActiveProviderId = prev.activeProviderId;
        let nextSelectedModel = prev.selectedModel;
        const active = providers.find((p) => p.id === prev.activeProviderId);
        if (active && active.configured && active.enabled) {
          if (active.models.length === 0) {
            nextSelectedModel = '';
          } else if (!active.models.includes(nextSelectedModel)) {
            nextSelectedModel = active.models[0];
          }
        } else {
          const fallback = providers.find((p) => p.configured && p.enabled);
          if (fallback) {
            nextActiveProviderId = fallback.id;
            nextSelectedModel = fallback.models[0] ?? '';
          } else {
            // 当前来源仍在列表里（哪怕未配置）就不切换来源；只有来源被移除才取列表首项。
            if (!active && providers[0]) nextActiveProviderId = providers[0].id;
            nextSelectedModel = '';
          }
        }
        return {
          ...prev,
          modelProviders: providers,
          executors,
          activeProviderId: nextActiveProviderId,
          selectedModel: nextSelectedModel,
          codexAuthMode: codexAuthMode ?? prev.codexAuthMode,
        };
      });
    },
  });

  return store;
}
