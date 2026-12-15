import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  KeyRound,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Server,
  Square,
  Trash2,
} from 'lucide-react';
import { usePlatformStores, useSettingsStore, useUiStore } from '../../stores';
import {
  CustomModelProtocol,
  CustomModelVendor,
  ModelProviderConfig,
} from '../../types/platform';
import { CustomSelect } from '../common/CustomSelect';
import { validateCreateModelProviderReq } from '../../shared/apiContracts';
import {
  describeGatewayStatus,
  gatewayApi,
  isGatewayStartDisabled,
  type GatewayStatus,
} from '../../services/api/gatewayApi';
import type { RealApiError } from '../../services/api/http';

type VendorTestState = {
  status: 'idle' | 'testing' | 'success' | 'failed';
  message?: string;
};

const PROTOCOL_LABEL: Record<CustomModelProtocol, string> = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic 兼容',
};

export const CustomModelSourcesPanel: React.FC = () => {
  const {
    modelProviders,
    updateModelProvider,
    createModelVendor,
    deleteModelVendor,
    isRealDataMode,
  } = useSettingsStore((s) => ({
    modelProviders: s.modelProviders,
    updateModelProvider: s.updateModelProvider,
    createModelVendor: s.createModelVendor,
    deleteModelVendor: s.deleteModelVendor,
    isRealDataMode: s.isRealDataMode,
  }));
  const settingsApiBacked = usePlatformStores().apiBackedStores.settingsStore;
  const addToast = useUiStore((s) => s.addToast);
  const provider = modelProviders.find((item) => item.id === 'custom-api');
  const vendors = provider?.gatewayVendors || [];
  const [gateway, setGateway] = useState<GatewayStatus | null>(null);
  const [gatewayLoaded, setGatewayLoaded] = useState(!settingsApiBacked);
  const [gatewayBusy, setGatewayBusy] = useState<'start' | 'stop' | null>(null);
  const [gatewayActionError, setGatewayActionError] = useState('');
  const gatewayView = describeGatewayStatus(gateway);
  const gatewayStatus = settingsApiBacked
    ? gateway?.status ?? null
    : provider?.gatewayStatus ?? 'stopped';
  const gatewayActualPort = settingsApiBacked
    ? gateway?.actualPort ?? null
    : provider?.gatewayActualPort ?? null;
  const gatewayError = settingsApiBacked
    ? gatewayActionError || gateway?.reason || gateway?.error
    : provider?.gatewayError;

  const [vendorFormOpen, setVendorFormOpen] = useState(false);
  const [vendorName, setVendorName] = useState('');
  const [vendorProtocol, setVendorProtocol] = useState<CustomModelProtocol>('openai');
  const [vendorBaseUrl, setVendorBaseUrl] = useState('');
  const [vendorApiKey, setVendorApiKey] = useState('');
  const [vendorModels, setVendorModels] = useState('');
  const [vendorRequiresKey, setVendorRequiresKey] = useState(true);
  const [vendorFormError, setVendorFormError] = useState('');
  const [testResults, setTestResults] = useState<Record<string, VendorTestState>>({});

  useEffect(() => {
    if (!settingsApiBacked) {
      setGatewayLoaded(true);
      return;
    }
    let cancelled = false;
    setGatewayLoaded(false);
    gatewayApi
      .getStatus()
      .then((status) => {
        if (cancelled) return;
        setGateway(status);
        setGatewayActionError('');
      })
      .catch((error: RealApiError) => {
        if (cancelled) return;
        setGatewayActionError(
          `读取网关状态失败：${error.message}${error.code ? `（${error.code}）` : ''}`
        );
      })
      .finally(() => {
        if (!cancelled) setGatewayLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [settingsApiBacked]);

  const patchProvider = (patch: Partial<ModelProviderConfig>) => {
    updateModelProvider('custom-api', (prev) => ({ ...prev, ...patch }));
  };

  const updateVendors = (
    updater: (current: CustomModelVendor[]) => CustomModelVendor[]
  ) => {
    updateModelProvider('custom-api', (prev) => {
      const gatewayVendors = updater(prev.gatewayVendors || []);
      return {
        ...prev,
        gatewayVendors,
        models: gatewayVendors.flatMap((vendor) =>
          vendor.models.map((model) => `${vendor.name}/${model}`)
        ),
      };
    });
  };

  const resetVendorForm = () => {
    setVendorName('');
    setVendorProtocol('openai');
    setVendorBaseUrl('');
    setVendorApiKey('');
    setVendorModels('');
    setVendorRequiresKey(true);
    setVendorFormError('');
  };

  const handleStartGateway = async () => {
    if (isRealDataMode) {
      setGatewayBusy('start');
      setGatewayActionError('');
      try {
        const status = await gatewayApi.start();
        setGateway(status);
        setGatewayLoaded(true);
        addToast(
          '内置模型网关已启动',
          status.actualPort === null
            ? '后端未返回实际端口'
            : `监听 127.0.0.1:${status.actualPort}`
        );
      } catch (error) {
        const e = error as RealApiError;
        setGatewayActionError(
          `启动失败：${e.message}${e.code ? `（${e.code}）` : ''}`
        );
        addToast(
          '网关启动失败',
          `${e.message}${e.code ? `（${e.code}）` : ''}`,
          'danger'
        );
      } finally {
        setGatewayBusy(null);
      }
      return;
    }
    patchProvider({
      gatewayStatus: 'running',
      gatewayPort: 'dynamic',
      gatewayActualPort: 64288,
      gatewayError: undefined,
    });
    addToast('内置模型网关已启动', '端口：动态（由系统分配）');
  };

  const handleStopGateway = async () => {
    if (isRealDataMode) {
      setGatewayBusy('stop');
      setGatewayActionError('');
      try {
        const status = await gatewayApi.stop();
        setGateway(status);
        setGatewayLoaded(true);
        addToast('内置模型网关已停止', '后端已释放动态端口');
      } catch (error) {
        const e = error as RealApiError;
        setGatewayActionError(
          `停止失败：${e.message}${e.code ? `（${e.code}）` : ''}`
        );
        addToast(
          '网关停止失败',
          `${e.message}${e.code ? `（${e.code}）` : ''}`,
          'danger'
        );
      } finally {
        setGatewayBusy(null);
      }
      return;
    }
    patchProvider({
      gatewayStatus: 'stopped',
      gatewayPort: null,
      gatewayActualPort: null,
      gatewayError: undefined,
    });
    addToast('内置模型网关已停止', '动态端口已释放');
  };

  const handleSimulateGatewayFailure = () => {
    if (isRealDataMode) return;
    patchProvider({
      gatewayStatus: 'failed',
      gatewayPort: 'dynamic',
      gatewayActualPort: null,
      gatewayError: '端口被占用：系统分配的动态端口已被其他进程监听；健康检查超时 10s',
    });
    addToast('网关启动失败（演示）', '端口被占用或健康检查超时', 'warning');
  };

  const handleTestVendor = (vendor: CustomModelVendor) => {
    if (isRealDataMode) {
      setTestResults((prev) => ({ ...prev, [vendor.id]: { status: 'testing' } }));
      void gatewayApi
        .testProvider(vendor.id)
        .then((result) => {
          setTestResults((prev) => ({
            ...prev,
            [vendor.id]: result.ok
              ? {
                  status: 'success',
                  message: `连接成功 · ${PROTOCOL_LABEL[vendor.protocol]} · ${result.message}`,
                }
              : {
                  status: 'failed',
                  message: `${result.message}${result.status ? `（HTTP ${result.status}）` : ''}`,
                },
          }));
        })
        .catch((error: RealApiError) => {
          setTestResults((prev) => ({
            ...prev,
            [vendor.id]: {
              status: 'failed',
              message: `${error.message}${error.code ? `（${error.code}）` : ''}`,
            },
          }));
        });
      return;
    }
    setTestResults((prev) => ({ ...prev, [vendor.id]: { status: 'testing' } }));
    window.setTimeout(() => {
      const invalidBaseUrl = !/^https?:\/\//i.test(vendor.baseUrl);
      const missingKey = vendor.requiresKey && !vendor.hasKey;
      if (invalidBaseUrl) {
        setTestResults((prev) => ({
          ...prev,
          [vendor.id]: { status: 'failed', message: 'Base URL 必须以 http:// 或 https:// 开头' },
        }));
        return;
      }
      if (missingKey) {
        setTestResults((prev) => ({
          ...prev,
          [vendor.id]: { status: 'failed', message: '未配置 API Key，无法测试连接' },
        }));
        return;
      }
      setTestResults((prev) => ({
        ...prev,
        [vendor.id]: {
          status: 'success',
          message: `连接成功 · ${PROTOCOL_LABEL[vendor.protocol]}（演示）`,
        },
      }));
    }, 600);
  };

  const handleDeleteVendor = async (vendor: CustomModelVendor) => {
    if (isRealDataMode) {
      const deleted = await deleteModelVendor(vendor.id);
      if (!deleted) return;
    } else {
      updateVendors((current) => current.filter((item) => item.id !== vendor.id));
      addToast('已删除厂商', `${vendor.name} 的模型已从编排页移除`, 'warning');
    }
    setTestResults((prev) => {
      const next = { ...prev };
      delete next[vendor.id];
      return next;
    });
  };

  const handleSaveVendor = async () => {
    const models = vendorModels
      .split(/[,，\s]+/)
      .map((model) => model.trim())
      .filter(Boolean);
    const validation = validateCreateModelProviderReq({
      name: vendorName,
      protocol: vendorProtocol,
      baseUrl: vendorBaseUrl,
      apiKey: vendorApiKey,
      models,
      requiresKey: vendorRequiresKey,
    });
    if (!validation.ok) {
      setVendorFormError(validation.errors[0]?.message || '请检查填写内容');
      return;
    }

    const value = validation.value;
    if (isRealDataMode) {
      const created = await createModelVendor({
        name: value.name,
        protocol: value.protocol,
        baseUrl: value.baseUrl,
        models: value.models,
        requiresKey: value.requiresKey,
        apiKey: value.apiKey,
      });
      if (!created) return;
      setVendorApiKey('');
      resetVendorForm();
      setVendorFormOpen(false);
      return;
    }

    const vendor: CustomModelVendor = {
      id: `vendor-${Date.now()}`,
      name: value.name,
      protocol: value.protocol,
      baseUrl: value.baseUrl,
      models: value.models,
      requiresKey: value.requiresKey,
      hasKey: Boolean(value.apiKey),
      apiKeyLast4: value.apiKey ? value.apiKey.slice(-4) : undefined,
      preset: false,
    };
    updateVendors((current) => [...current, vendor]);
    setVendorApiKey('');
    resetVendorForm();
    setVendorFormOpen(false);
    addToast(
      '已添加自定义 API',
      `${vendor.name} · ${vendor.models.map((model) => `${vendor.name}/${model}`).join('、')}`
    );
  };

  const gatewayStatusLabel =
    settingsApiBacked
      ? gatewayLoaded
        ? gatewayView.label
        : '读取中'
      : gatewayStatus === 'running'
      ? '运行中'
      : gatewayStatus === 'failed'
      ? '启动失败'
      : '已停止';
  const gatewayStatusTone =
    settingsApiBacked
      ? gatewayView.tone === 'success'
        ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
        : gatewayView.tone === 'danger'
          ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
          : gatewayView.tone === 'warning'
            ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning)]'
            : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]'
      : gatewayStatus === 'running'
      ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
      : gatewayStatus === 'failed'
      ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
      : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]';
  const startDisabled = settingsApiBacked
    ? isGatewayStartDisabled(gateway, gatewayBusy !== null)
    : gatewayBusy !== null || gatewayStatus === 'running';
  const stopDisabled =
    gatewayBusy !== null ||
    (settingsApiBacked ? gatewayView.label !== '运行中' : gatewayStatus !== 'running');

  return (
    <div className="space-y-4" data-testid="custom-model-sources-panel">
      <div className="flex items-center gap-2 text-[11.5px] text-[var(--color-text-muted)]">
        <span
          data-testid="custom-model-demo-badge"
          className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[10.5px] font-medium text-[var(--color-text-secondary)]"
        >
          {isRealDataMode ? '真实接口' : '演示'}
        </span>
        <span>
          {isRealDataMode
            ? '厂商列表来自后端数据库；网关状态与连接测试走真实接口，未接入或失败时展示后端原文。'
            : '网关状态、厂商列表与连接测试均为前端演示，尚未接入真实 Magpie 子进程。'}
        </span>
      </div>
      <div
        className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 space-y-4"
        data-testid="model-gateway-status-card"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <Server className="w-4 h-4 text-[var(--color-text-secondary)]" />
              <h2 className="text-[15px] font-semibold text-[var(--color-text)]">
                内置模型网关
              </h2>
              <span
                data-testid="model-gateway-status-label"
                className={`px-2 py-0.5 rounded-[6px] text-[11.5px] font-medium ${gatewayStatusTone}`}
              >
                {gatewayStatusLabel}
              </span>
            </div>
            <p className="text-[12.5px] text-[var(--color-text-secondary)]">
              {isRealDataMode
                ? gatewayView.detail
                : '由本机 Magpie 提供模型协议转换，仅监听 127.0.0.1；模型由已接入的 Agent 按进程使用。'}
            </p>
            {isRealDataMode && gatewayView.code && (
              <div
                data-testid="model-gateway-reason-code"
                className="text-[11px] font-mono text-[var(--color-text-muted)]"
              >
                原因码：{gatewayView.code}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="model-gateway-start-btn"
              onClick={() => {
                void handleStartGateway();
              }}
              disabled={startDisabled}
              title={
                isRealDataMode && startDisabled
                  ? gatewayView.detail
                  : undefined
              }
              className="h-8 px-3 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[12.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
            >
              {gatewayBusy === 'start' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              <span>{gatewayBusy === 'start' ? '启动中…' : '启动'}</span>
            </button>
            <button
              type="button"
              data-testid="model-gateway-stop-btn"
              onClick={() => {
                void handleStopGateway();
              }}
              disabled={stopDisabled}
              title={
                isRealDataMode && gatewayView.label === '未接入'
                  ? gatewayView.detail
                  : undefined
              }
              className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] inline-flex items-center gap-1.5 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
            >
              {gatewayBusy === 'stop' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Square className="w-3.5 h-3.5" />
              )}
              <span>{gatewayBusy === 'stop' ? '停止中…' : '停止'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3 text-[12px]">
          <div className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2">
            <div className="text-[11px] text-[var(--color-text-muted)]">端口</div>
            <div
              data-testid="model-gateway-port-label"
              className="mt-0.5 font-medium text-[var(--color-text)]"
            >
              {settingsApiBacked
                ? gateway?.status === 'running'
                  ? '动态'
                  : '—'
                : '动态'}
            </div>
          </div>
          <div className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2">
            <div className="text-[11px] text-[var(--color-text-muted)]">当前端口</div>
            <div className="mt-0.5 font-mono font-medium text-[var(--color-text)]">
              {gatewayActualPort ?? '—'}
            </div>
          </div>
          <div className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2">
            <div className="text-[11px] text-[var(--color-text-muted)]">监听范围</div>
            <div className="mt-0.5 font-medium text-[var(--color-text)]">仅本机</div>
          </div>
        </div>

        {((settingsApiBacked && Boolean(gatewayError)) ||
          (!settingsApiBacked && gatewayStatus === 'failed')) && (
          <div
            data-testid="model-gateway-error"
            className="rounded-[8px] border border-[var(--color-danger)]/35 bg-[var(--color-danger-bg)] px-3.5 py-2.5 text-[12px] text-[var(--color-danger)]"
          >
            <div className="font-medium">
              {settingsApiBacked ? gatewayStatusLabel : '启动失败'}
            </div>
            <div className="mt-0.5">
              {gatewayError || '端口被占用或健康检查超时，请检查本机进程后重试。'}
            </div>
          </div>
        )}

        {!isRealDataMode && gatewayStatus === 'running' && (
          <div className="text-[11.5px] text-[var(--color-text-muted)]">
            动态端口由系统分配，不使用固定 3425；启动后以健康检查通过为准。
          </div>
        )}

        <div className="flex items-center justify-between gap-3 pt-3 border-t border-[var(--color-border)]">
          <span className="text-[11.5px] text-[var(--color-text-muted)]">
            网关管理凭据仅由本机后端持有，前端不展示、不保存。
          </span>
          {!isRealDataMode && (
            <button
              type="button"
              data-testid="model-gateway-demo-failure"
              onClick={handleSimulateGatewayFailure}
              className="text-[11.5px] text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] underline underline-offset-2 cursor-pointer shrink-0"
            >
              演示启动失败
            </button>
          )}
        </div>
      </div>

      <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[15px] font-semibold text-[var(--color-text)]">厂商与模型</h2>
            <p className="text-[12.5px] text-[var(--color-text-secondary)] mt-0.5">
              预设厂商可直接测试连接；模型在编排页按「厂商/模型」引用。
            </p>
          </div>
          <button
            type="button"
            data-testid="add-model-vendor-btn"
            onClick={() => {
              setVendorFormOpen((open) => !open);
              setVendorFormError('');
            }}
            className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>添加自定义 API</span>
          </button>
        </div>

        {vendorFormOpen && (
          <div
            data-testid="model-vendor-form"
            className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-panel)] p-4 space-y-3.5"
          >
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] font-medium text-[var(--color-text)] mb-1">
                  名称
                </label>
                <input
                  type="text"
                  data-testid="model-vendor-name-input"
                  value={vendorName}
                  onChange={(event) => setVendorName(event.target.value)}
                  placeholder="例如 DeepSeek / 我的中转"
                  className="w-full h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[12.5px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-text)]"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[var(--color-text)] mb-1">
                  协议类型
                </label>
                <div data-testid="model-vendor-protocol-select">
                  <CustomSelect
                    ariaLabel="厂商协议类型"
                    size="md"
                    className="w-full"
                    value={vendorProtocol}
                    options={[
                      { value: 'openai', label: 'OpenAI 兼容' },
                      { value: 'anthropic', label: 'Anthropic 兼容' },
                    ]}
                    onChange={(value) => setVendorProtocol(value as CustomModelProtocol)}
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[var(--color-text)] mb-1">
                Base URL
              </label>
              <input
                type="text"
                data-testid="model-vendor-base-url-input"
                value={vendorBaseUrl}
                onChange={(event) => setVendorBaseUrl(event.target.value)}
                placeholder="https://api.example.com/v1"
                className="w-full h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] font-mono text-[12.5px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-text)]"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] font-medium text-[var(--color-text)] mb-1">
                  API Key
                </label>
                <div className="relative">
                  <KeyRound className="w-3.5 h-3.5 text-[var(--color-text-muted)] absolute left-3 top-2.5 pointer-events-none" />
                  <input
                    type="password"
                    data-testid="model-vendor-api-key-input"
                    value={vendorApiKey}
                    onChange={(event) => setVendorApiKey(event.target.value)}
                    placeholder="保存后仅显示末四位"
                    autoComplete="off"
                    className="w-full h-9 pl-8 pr-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] font-mono text-[12.5px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-text)]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[var(--color-text)] mb-1">
                  模型名（可多个）
                </label>
                <input
                  type="text"
                  data-testid="model-vendor-models-input"
                  value={vendorModels}
                  onChange={(event) => setVendorModels(event.target.value)}
                  placeholder="deepseek-chat, deepseek-reasoner"
                  className="w-full h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] font-mono text-[12.5px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-text)]"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-[12px] text-[var(--color-text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={!vendorRequiresKey}
                onChange={(event) => setVendorRequiresKey(!event.target.checked)}
                className="w-3.5 h-3.5 accent-[var(--color-text)]"
              />
              <span>该服务无需 API Key（本地 Ollama 等）</span>
            </label>

            {vendorFormError && (
              <div
                data-testid="model-vendor-form-error"
                className="rounded-[8px] border border-[var(--color-danger)]/35 bg-[var(--color-danger-bg)] px-3 py-2 text-[12px] text-[var(--color-danger)]"
              >
                {vendorFormError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                data-testid="model-vendor-cancel-btn"
                onClick={() => {
                  setVendorFormOpen(false);
                  resetVendorForm();
                }}
                className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] text-[12.5px] text-[var(--color-text)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                data-testid="model-vendor-save-btn"
                onClick={() => void handleSaveVendor()}
                className="h-8 px-3.5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>保存</span>
              </button>
            </div>
          </div>
        )}

        {vendors.length === 0 ? (
          <div className="rounded-[10px] border border-dashed border-[var(--color-border)] px-4 py-8 text-center text-[12.5px] text-[var(--color-text-muted)]">
            还没有厂商。点击「添加自定义 API」接入第一个模型服务。
          </div>
        ) : (
          <div className="space-y-2.5">
            {vendors.map((vendor) => {
              const test = testResults[vendor.id] || { status: 'idle' as const };
              const keyLabel = !vendor.requiresKey
                ? '无需 Key'
                : vendor.hasKey
                ? `已配置 · 末四位 ${vendor.apiKeyLast4 || '••••'}`
                : '未配置 Key';
              return (
                <div
                  key={vendor.id}
                  data-testid={`model-vendor-row-${vendor.id}`}
                  className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] px-4 py-3.5 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[13px] font-semibold text-[var(--color-text)]">
                          {vendor.name}
                        </span>
                        <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[10.5px] text-[var(--color-text-secondary)]">
                          {PROTOCOL_LABEL[vendor.protocol]}
                        </span>
                        {vendor.preset && (
                          <span className="px-1.5 py-0.5 rounded-[5px] border border-[var(--color-border)] text-[10.5px] text-[var(--color-text-muted)]">
                            预设
                          </span>
                        )}
                        <span
                          data-testid={`model-vendor-key-${vendor.id}`}
                          className={`text-[11px] ${
                            !vendor.requiresKey || vendor.hasKey
                              ? 'text-[var(--color-success)]'
                              : 'text-[var(--color-text-muted)]'
                          }`}
                        >
                          {keyLabel}
                        </span>
                      </div>
                      <div className="font-mono text-[11.5px] text-[var(--color-text-secondary)] truncate">
                        {vendor.baseUrl}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        data-testid={`model-vendor-test-${vendor.id}`}
                        onClick={() => handleTestVendor(vendor)}
                        disabled={test.status === 'testing'}
                        className="h-7 px-2.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[11.5px] font-medium text-[var(--color-text)] inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                      >
                        {test.status === 'testing' ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3 h-3" />
                        )}
                        <span>测试连接</span>
                      </button>
                      <button
                        type="button"
                        data-testid={`model-vendor-delete-${vendor.id}`}
                        onClick={() => void handleDeleteVendor(vendor)}
                        aria-label={`删除厂商 ${vendor.name}`}
                        className="h-7 w-7 rounded-[6px] inline-flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-danger)] hover:bg-[var(--color-danger-bg)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {vendor.models.map((model) => (
                      <span
                        key={model}
                        className="px-2 py-0.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] font-mono text-[11.5px] text-[var(--color-text)]"
                      >
                        {vendor.name}/{model}
                      </span>
                    ))}
                  </div>

                  {test.status === 'success' && (
                    <div
                      data-testid={`model-vendor-test-result-${vendor.id}`}
                      className="text-[11.5px] text-[var(--color-success)]"
                    >
                      {test.message}
                    </div>
                  )}
                  {test.status === 'failed' && (
                    <div
                      data-testid={`model-vendor-test-result-${vendor.id}`}
                      className="text-[11.5px] text-[var(--color-danger)] inline-flex items-start gap-1"
                    >
                      <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
                      <span>{test.message}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
