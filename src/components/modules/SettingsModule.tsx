import React, { useState, useMemo, useEffect } from 'react';
import {
  Archive,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Download,
  Folder,
  FolderPlus,
  GitBranch,
  GitFork,
  Globe,
  Info,
  KeyRound,
  Keyboard,
  Layers,
  LayoutGrid,
  Mic,
  Monitor,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Smartphone,
  Smile,
  Sparkles,
  Trash2,
  User,
  Users,
  Webhook,
  X,
} from 'lucide-react';
import {
  useBudgetStore,
  useGoalsStore,
  usePlatformStores,
  useSettingsStore,
  useUiStore,
} from '../../stores';
import { describeAgentDetection } from '../../stores/settingsStore';
import { pickInitialProviderTab } from './settingsProviderTab';
import {
  ExecutorConfig,
  ExecutorPermission,
  GoalDivisionMode,
  ModelProviderConfig,
  ModelProviderId,
  SettingsTabId,
} from '../../types/platform';
import { getAgentCatalogItem, isExecutorAvailable } from '../../data/agentCatalog';
import { CustomSelect } from '../common/CustomSelect';
import { AgentIcon } from '../common/AgentIcon';
import { BrandLogo } from '../common/BrandLogo';
import { ApiContractsPanel } from './ApiContractsPanel';
import { CustomModelSourcesPanel } from './CustomModelSourcesPanel';
import { LocalFolderModal } from '../modals/LocalFolderModal';
import {
  ExtendedSettingsTabView,
  KlausSwitch,
  PricingSettingsPanel,
  PreferencesKlausBlocks,
  RuntimePolicyPanel,
  useExtendedSettings,
} from './SettingsExtendedPanels';
import {
  formatShortcut,
  isMacPlatform,
  middleTruncatePath,
} from '../../utils/workbenchHelpers';
import { resolveEffectiveSettingsTab } from '../../utils/settingsTabsHelpers';

type TierKey = 'high' | 'mid' | 'low';

const TIER_META: Record<TierKey, { label: string; desc: string }> = {
  high: {
    label: '高',
    desc: '复杂重构、多文件架构演进与疑难排查',
  },
  mid: {
    label: '中',
    desc: '常规功能实现、测试补齐与代码审查',
  },
  low: {
    label: '低',
    desc: '文档润色、快速检索与简单脚本处理',
  },
};

export const SettingsModule: React.FC = () => {
  const {
    activeSettingsTab,
    setActiveSettingsTab,
    isRealDataMode,
    modelProviders,
    activeProviderId,
    updateModelProvider,
    addModelProvider,
    removeModelProvider,
    executors,
    addExecutor,
    updateExecutor,
    deleteExecutor,
    modelOrchestration,
    setModelOrchestration,
    devSpecsVisible,
    setDevSpecsVisible,
    agentDetections,
    detectAgent,
    detectExecutors,
  } = useSettingsStore((s) => ({
    activeSettingsTab: s.activeSettingsTab,
    setActiveSettingsTab: s.setActiveSettingsTab,
    isRealDataMode: s.isRealDataMode,
    modelProviders: s.modelProviders,
    activeProviderId: s.activeProviderId,
    updateModelProvider: s.updateModelProvider,
    addModelProvider: s.addModelProvider,
    removeModelProvider: s.removeModelProvider,
    executors: s.executors,
    addExecutor: s.addExecutor,
    updateExecutor: s.updateExecutor,
    deleteExecutor: s.deleteExecutor,
    modelOrchestration: s.modelOrchestration,
    setModelOrchestration: s.setModelOrchestration,
    devSpecsVisible: s.devSpecsVisible,
    setDevSpecsVisible: s.setDevSpecsVisible,
    agentDetections: s.agentDetections,
    detectAgent: s.detectAgent,
    detectExecutors: s.detectExecutors,
  }));
  const settingsApiBacked = usePlatformStores().apiBackedStores.settingsStore;
  const {
    dailyBudgetRmb,
    setDailyBudgetRmb,
    dailyUsedRmb,
  } = useBudgetStore((s) => ({
    dailyBudgetRmb: s.dailyBudgetRmb,
    setDailyBudgetRmb: s.setDailyBudgetRmb,
    dailyUsedRmb: s.dailyUsedRmb,
  }));
  const {
    projects,
    currentProject,
    setActiveProjectId,
    goalDivisionMode,
    setGoalDivisionMode,
  } = useGoalsStore((s) => ({
    projects: s.projects,
    currentProject: s.currentProject,
    setActiveProjectId: s.setActiveProjectId,
    goalDivisionMode: s.goalDivisionMode,
    setGoalDivisionMode: s.setGoalDivisionMode,
  }));
  const {
    returnFromSettings,
    themePreference,
    setThemePreference,
    appearanceTheme,
    setAppearanceTheme,
    fontPreset,
    setFontPreset,
    reopenOnboarding,
    navigateToEntity,
    navigationFocus,
    clearNavigationFocus,
    setConfirmDialog,
    addToast,
    currentUser,
    userAvatar,
    setIsUserProfileOpen,
  } = useUiStore((s) => ({
    returnFromSettings: s.returnFromSettings,
    themePreference: s.themePreference,
    setThemePreference: s.setThemePreference,
    appearanceTheme: s.appearanceTheme,
    setAppearanceTheme: s.setAppearanceTheme,
    fontPreset: s.fontPreset,
    setFontPreset: s.setFontPreset,
    reopenOnboarding: s.reopenOnboarding,
    navigateToEntity: s.navigateToEntity,
    navigationFocus: s.navigationFocus,
    clearNavigationFocus: s.clearNavigationFocus,
    setConfirmDialog: s.setConfirmDialog,
    addToast: s.addToast,
    currentUser: s.currentUser,
    userAvatar: s.userAvatar,
    setIsUserProfileOpen: s.setIsUserProfileOpen,
  }));

  useEffect(() => {
    if (navigationFocus?.type !== 'settingsTab' || !navigationFocus.id) return;
    setActiveSettingsTab(navigationFocus.id as SettingsTabId);
    clearNavigationFocus();
  }, [navigationFocus, setActiveSettingsTab, clearNavigationFocus]);

  const [settingsSearch, setSettingsSearch] = useState('');
  const [localFolderOpen, setLocalFolderOpen] = useState(false);
  const [lang, setLang] = useState<'简体中文' | 'English'>('简体中文');
  const [tokenActivityTab, setTokenActivityTab] = useState<'daily' | 'weekly' | 'cumulative'>(
    'daily'
  );
  const {
    state: extSettings,
    update: updateExtSetting,
    resetAll: resetExtSettings,
  } = useExtendedSettings();

  const customApiProvider = modelProviders.find((p) => p.id === 'custom-api');
  const customVendors = customApiProvider?.gatewayVendors || [];
  const customModelOptions = useMemo(
    () =>
      customVendors.flatMap((vendor) =>
        vendor.models.map((model) => `${vendor.name}/${model}`)
      ),
    [customVendors]
  );
  const getModelsForProvider = (providerId: ModelProviderId | '') => {
    if (providerId === 'custom-api') return customModelOptions;
    return modelProviders.find((p) => p.id === providerId)?.models || [];
  };
  const allModelOptions = useMemo(() => {
    const unique = new Set<string>();
    modelProviders.forEach((p) => {
      if (p.id === 'custom-api') return;
      p.models.forEach((m) => unique.add(m));
    });
    customModelOptions.forEach((model) => unique.add(model));
    return Array.from(unique);
  }, [modelProviders, customModelOptions]);

  // Daily budget text input synced with nullable dailyBudgetRmb
  const [budgetDraft, setBudgetDraft] = useState<string>(
    dailyBudgetRmb != null ? String(dailyBudgetRmb) : ''
  );
  useEffect(() => {
    setBudgetDraft(dailyBudgetRmb != null ? String(dailyBudgetRmb) : '');
  }, [dailyBudgetRmb]);

  // Model Sources sub-state
  const [activeProviderTabId, setActiveProviderTabId] = useState<ModelProviderId>(
    pickInitialProviderTab(modelProviders, activeProviderId)
  );
  const [loginCheckMsg, setLoginCheckMsg] = useState<string>('');
  const [addProviderMenuOpen, setAddProviderMenuOpen] = useState<boolean>(false);

  // Executors drawer state (Stage 6.2)
  const [executorDrawerOpen, setExecutorDrawerOpen] = useState(false);
  const [editingExecutorId, setEditingExecutorId] = useState<string | null>(null);
  const [execNameDraft, setExecNameDraft] = useState('');
  const [execProviderDraft, setExecProviderDraft] = useState<ModelProviderId>('codex');
  const [execModelDraft, setExecModelDraft] = useState('gpt-5.3-codex');
  const [execRoleTagDraft, setExecRoleTagDraft] = useState('');
  const [execPermissionDraft, setExecPermissionDraft] = useState<ExecutorPermission>('可写');

  const execProvider = modelProviders.find((p) => p.id === execProviderDraft);
  const execGatewaySupport = execProvider?.supportsCustomGateway || 'unverified';
  const execModelOptions = useMemo(() => {
    const nativeOptions = (execProvider?.models || []).map((model) => ({
      value: model,
      label: model,
    }));
    if (execProvider?.kind === 'custom-api') return nativeOptions;
    const customDisabled = execGatewaySupport !== 'verified';
    return [
      ...nativeOptions,
      ...customModelOptions.map((model) => ({
        value: model,
        label: `${model}（自定义网关）`,
        description: customDisabled
          ? execGatewaySupport === 'no'
            ? `${execProvider?.name || '该 Agent'} 不支持自定义模型网关`
            : `${execProvider?.name || '该 Agent'} 的自定义网关接入未验证`
          : '经内置模型网关调用',
        disabled: customDisabled,
      })),
    ];
  }, [execProvider, execGatewaySupport, customModelOptions]);

  // Model Orchestration tier edit modal
  const [editingTier, setEditingTier] = useState<TierKey | null>(null);
  const [tierDraftProviderId, setTierDraftProviderId] = useState<ModelProviderId>('codex');
  const [tierDraftModel, setTierDraftModel] = useState<string>('');

  // Pre-auth rules
  const [preAuthRules, setPreAuthRules] = useState<
    { id: string; title: string; desc: string; mode: '每次确认' | '自动放行' | '禁止' }[]
  >([
    {
      id: 'rule-main-merge',
      title: '合并或推送到 main / release 主分支',
      desc: '防止未经人工复核的变更直接进入受保护分支',
      mode: '每次确认',
    },
    {
      id: 'rule-shell-network',
      title: '可识别的外网请求或高危系统命令',
      desc: '涉及可识别的外部 API 写操作、rm -rf 或提权脚本（触发高危审批）',
      mode: '每次确认',
    },
    {
      id: 'rule-batch-delete',
      title: '单次删除超过 5 个工作区文件',
      desc: '保护项目代码与存证文件不被误删',
      mode: '每次确认',
    },
    {
      id: 'rule-read-workspace',
      title: '读取当前项目目录内的文件与 Git 状态',
      desc: '基础代码检索、Diff 对比与只读命令',
      mode: '自动放行',
    },
  ]);

  const isMac = useMemo(() => isMacPlatform(), []);

  const shortcutRows = useMemo(
    () => [
      { category: '导航', label: '新建目标（回到起始页）', shortcut: formatShortcut('N', isMac) },
      { category: '导航', label: '全局搜索', shortcut: formatShortcut('K', isMac) },
      { category: '导航', label: '关闭当前弹窗 / 取消', shortcut: formatShortcut('Esc', isMac) },
      { category: '导航', label: '打开设置', shortcut: isMac ? '⌘,' : 'Ctrl+,' },
      { category: '外观', label: '切换浅色 / 深色主题', shortcut: isMac ? '⌘⇧L' : 'Ctrl+Shift+L' },
      { category: '视图', label: '展开 / 收起右侧详情面板', shortcut: isMac ? '⌘\\' : 'Ctrl+\\' },
      { category: '编辑', label: '发送消息', shortcut: 'Enter' },
      { category: '编辑', label: '输入框换行', shortcut: 'Shift+Enter' },
    ],
    [isMac]
  );

  // Normalize legacy tab IDs if navigated from old shortcuts; slim default tabs when !devSpecsVisible
  const effectiveTab: SettingsTabId = useMemo(
    () => resolveEffectiveSettingsTab(activeSettingsTab, devSpecsVisible),
    [activeSettingsTab, devSpecsVisible]
  );

  // Deterministic 52x7 daily token activity cells (demo visualization matching Klaus profile card)
  const heatmapCells = useMemo(() => {
    const cells: { week: number; day: number; level: 0 | 1 | 2 | 3 | 4; label: string }[] = [];
    const totalWeeks = 52;
    for (let w = 0; w < totalWeeks; w++) {
      for (let d = 0; d < 7; d++) {
        let level: 0 | 1 | 2 | 3 | 4 = 0;
        let tokensLabel = '0 Token';
        if (w === 51 && d === 3) {
          level = 4;
          tokensLabel = '882.7万 Token（今日演示统计）';
        } else if (w === 51 && d === 2) {
          level = 2;
          tokensLabel = '142.3万 Token';
        } else if (w === 50 && (d === 4 || d === 5)) {
          level = 1;
          tokensLabel = '48.6万 Token';
        }
        cells.push({
          week: w,
          day: d,
          level,
          label: `第 ${w + 1} 周 · 周${['日', '一', '二', '三', '四', '五', '六'][d]} · ${tokensLabel}`,
        });
      }
    }
    return cells;
  }, []);

  const weeklyBars = useMemo(
    () => [
      { label: '9月W1', value: 12 },
      { label: '9月W2', value: 18 },
      { label: '9月W3', value: 15 },
      { label: '9月W4', value: 24 },
      { label: '10月W1', value: 20 },
      { label: '10月W2', value: 32 },
      { label: '10月W3', value: 28 },
      { label: '10月W4', value: 40 },
      { label: '11月W1', value: 36 },
      { label: '11月W2', value: 52 },
      { label: '11月W3', value: 46 },
      { label: '本周', value: 100 },
    ],
    []
  );

  const NAV_GROUPS: {
    groupTitle: string;
    items: {
      id: SettingsTabId;
      label: string;
      keywords: string;
      icon: React.FC<{ className?: string }>;
    }[];
  }[] = [
    {
      groupTitle: '账户',
      items: [
        {
          id: 'profile',
          label: '个人资料',
          keywords: '账户 个人资料 用户 token 活动 统计 头像',
          icon: User,
        },
      ],
    },
    {
      groupTitle: '通用',
      items: [
        {
          id: 'preferences',
          label: '偏好设置',
          keywords:
            '外观 主题 米白 字体 claude 衬线 无衬线 深色 浅色 语言 每日预算 预算 默认分工 自动 独立完成 团队协作 编辑器 会话 应用 通知 配置',
          icon: Sliders,
        },
        {
          id: 'shortcuts',
          label: '键盘快捷键',
          keywords: '快捷键 键盘 command ctrl',
          icon: Keyboard,
        },
        {
          id: 'project-storage',
          label: '项目与本地目录',
          keywords: '存储 项目 目录 文件夹 git 本地 移除 项目与本地目录',
          icon: Folder,
        },
      ],
    },
    {
      groupTitle: '引擎',
      items: [
        {
          id: 'model-sources',
          label: '模型来源',
          keywords: '模型 供应商 codex claude gemini cursor opencode api magpie 网关 密钥 登录',
          icon: Layers,
        },
        {
          id: 'executors',
          label: '执行者',
          keywords: '执行者 agent codex claude code 权限 职责 模型 实例',
          icon: Bot,
        },
        {
          id: 'model-orchestration',
          label: '模型分工与编排',
          keywords: '编排 档位 高 中 低 顾问 子智能体 模型分工',
          icon: LayoutGrid,
        },
        {
          id: 'pre-auth',
          label: '预授权规则',
          keywords: '审批 预授权 安全 权限 确认 联网 搜索',
          icon: KeyRound,
        },
        {
          id: 'worktree',
          label: '工作树',
          keywords: '工作树 git worktree 分支 隔离 并行',
          icon: GitFork,
        },
      ],
    },
    {
      groupTitle: '系统',
      items: [
        {
          id: 'about',
          label: '关于与更新',
          keywords: '关于 版本 更新 应用 首次启动 引导',
          icon: Info,
        },
      ],
    },
    ...(devSpecsVisible
      ? [
          {
            groupTitle: '扩展功能 (?dev=1)',
            items: [
              {
                id: 'friends' as const,
                label: '好友',
                keywords: '好友 协作者 联系人 成员 邀请',
                icon: Users,
              },
              {
                id: 'voice' as const,
                label: '语音',
                keywords: '语音 麦克风 转写 朗读 tts 语音输入',
                icon: Mic,
              },
              {
                id: 'desktop-pet' as const,
                label: '桌宠',
                keywords: '桌宠 悬浮 桌面 状态球',
                icon: Smile,
              },
              {
                id: 'import-data' as const,
                label: '导入',
                keywords: '导入 迁移 配置 会话 备份 json',
                icon: Download,
              },
              {
                id: 'archived-chats' as const,
                label: '已归档会话',
                keywords: '归档 会话 历史 恢复 删除',
                icon: Archive,
              },
              {
                id: 'multimodal' as const,
                label: '多模态模型',
                keywords: '多模态 视觉 图片 图像 语音 文档 解析',
                icon: Sparkles,
              },
              {
                id: 'web-search' as const,
                label: '联网（独立页）',
                keywords: '联网 搜索 网页 检索 bing searxng',
                icon: Globe,
              },
              {
                id: 'hooks' as const,
                label: '钩子',
                keywords: '钩子 hooks 生命周期 脚本 触发器',
                icon: Webhook,
              },
              {
                id: 'dream' as const,
                label: '梦',
                keywords: '梦 记忆 后台整理 上下文 归档 沉淀',
                icon: Brain,
              },
              {
                id: 'browser-ext' as const,
                label: '浏览器',
                keywords: '浏览器 自动化 playwright 无头 抓取',
                icon: Compass,
              },
              {
                id: 'computer-use' as const,
                label: '电脑操控',
                keywords: '电脑操控 桌面 键鼠 截屏 权限',
                icon: Monitor,
              },
              {
                id: 'remote-control' as const,
                label: '远程控制',
                keywords: '远程控制 手机 配对 审批 移动端',
                icon: Smartphone,
              },
            ],
          },
          {
            groupTitle: '开发者规范 (?dev=1)',
            items: [
              {
                id: 'api-contracts' as const,
                label: 'API 契约规范',
                keywords: 'api 契约 接口',
                icon: Server,
              },
              {
                id: 'system-states' as const,
                label: '状态规范',
                keywords: '状态 规范',
                icon: ShieldAlert,
              },
              {
                id: 'dialogs-spec' as const,
                label: '对话框规范',
                keywords: '弹窗 对话框',
                icon: ShieldAlert,
              },
              {
                id: 'ui-spec' as const,
                label: 'UI 设计基准',
                keywords: 'ui 设计',
                icon: LayoutGrid,
              },
            ],
          },
        ]
      : []),
  ];

  // Top tabs only display configured & enabled providers (Stage 6.1)
  const visibleProviderTabs = useMemo(() => {
    if (settingsApiBacked) return modelProviders;
    const enabled = modelProviders.filter((p) => p.configured && p.enabled);
    return enabled.length > 0 ? enabled : modelProviders.slice(0, 1);
  }, [modelProviders, settingsApiBacked]);

  const activeProvider: ModelProviderConfig =
    visibleProviderTabs.find((p) => p.id === activeProviderTabId) ||
    visibleProviderTabs[0] ||
    modelProviders[0];
  const activeProviderDetection = activeProvider
    ? agentDetections[activeProvider.id]
    : undefined;
  const activeProviderDetectionView = describeAgentDetection(activeProviderDetection);
  const isDetectingExecutors = Object.values(agentDetections).some(
    (entry) => entry.status === 'detecting'
  );
  const detectionToneClass =
    activeProviderDetectionView.tone === 'success'
      ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
      : activeProviderDetectionView.tone === 'danger'
        ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
        : activeProviderDetectionView.tone === 'warning'
          ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning)]'
          : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]';

  const unconfiguredProviders = modelProviders.filter((p) => !p.configured || !p.enabled);

  const openNewExecutorDrawer = () => {
    const defaultProv = visibleProviderTabs[0] || modelProviders[0];
    setEditingExecutorId(null);
    setExecNameDraft('');
    setExecProviderDraft(defaultProv?.id || 'codex');
    setExecModelDraft(defaultProv?.models[0] || 'gpt-5.3-codex');
    setExecRoleTagDraft('');
    setExecPermissionDraft('可写');
    setExecutorDrawerOpen(true);
  };

  const openEditExecutorDrawer = (exec: ExecutorConfig) => {
    setEditingExecutorId(exec.id);
    setExecNameDraft(exec.name);
    setExecProviderDraft(exec.providerId);
    setExecModelDraft(exec.model);
    setExecRoleTagDraft(exec.roleTag);
    setExecPermissionDraft(exec.permission);
    setExecutorDrawerOpen(true);
  };

  const handleSaveExecutor = async () => {
    const name = execNameDraft.trim();
    if (!name) {
      addToast('请输入执行者名称', '例如 Codex · 文档审查', 'warning');
      return;
    }
    const prov = modelProviders.find((p) => p.id === execProviderDraft);
    const model = execModelDraft || getModelsForProvider(execProviderDraft)[0] || 'gpt-5.3-codex';
    const roleTag = execRoleTagDraft.trim() || '通用执行';
    if (
      customModelOptions.includes(model) &&
      prov?.kind !== 'custom-api' &&
      prov?.supportsCustomGateway !== 'verified'
    ) {
      addToast(
        '该来源暂不可用自定义模型',
        `${prov?.name || '当前 Agent'} 的自定义网关接入未验证，请改选原生模型`,
        'warning'
      );
      return;
    }

    const saved = editingExecutorId
      ? await updateExecutor(editingExecutorId, {
        name,
        providerId: execProviderDraft,
        model,
        roleTag,
        permission: execPermissionDraft,
      })
      : Boolean(await addExecutor({
        name,
        providerId: execProviderDraft,
        model,
        roleTag,
        permission: execPermissionDraft,
      }));
    if (saved) setExecutorDrawerOpen(false);
  };

  const handleSaveBudget = async () => {
    const trimmed = budgetDraft.trim();
    if (!trimmed) {
      const saved = await setDailyBudgetRmb(null);
      if (saved) addToast('每日预算已清空', '当前不限额，不会触发预算告警');
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      addToast('请输入有效金额', '每日预算须为大于 0 的数字，或留空表示不限', 'warning');
      return;
    }
    const saved = await setDailyBudgetRmb(parsed);
    if (saved) addToast('每日预算已更新', `已设为 ¥${parsed.toFixed(0)}（达 80% 提示，达 100% 暂停新运行）`);
  };

  const handleDetectProvider = async () => {
    if (!activeProvider) return;
    if (!isRealDataMode) {
      updateModelProvider(activeProvider.id, (prev) => ({
        ...prev,
        loginCheckStatus: prev.loggedIn ? 'detected' : 'not_detected',
      }));
      setLoginCheckMsg(
        `演示检测完成：${activeProvider.name} 当前为「${
          activeProvider.loggedIn ? '已登录' : '未登录'
        }」（未真实读取本机凭证）`
      );
      return;
    }

    setLoginCheckMsg(`正在检测 ${activeProvider.name}…`);
    const entry = await detectAgent(activeProvider.id);
    if (!entry) {
      setLoginCheckMsg(`${activeProvider.name} 没有可用的本机执行者检测适配器`);
      return;
    }
    const view = describeAgentDetection(entry);
    setLoginCheckMsg(
      `检测完成：${activeProvider.name} · ${view.label}${
        view.detail ? ` · ${view.detail}` : ''
      }`
    );
  };

  const handleOpenTierModal = (tier: TierKey) => {
    const current = modelOrchestration.tiers[tier];
    setEditingTier(tier);
    setTierDraftProviderId((current.providerId || 'codex') as ModelProviderId);
    setTierDraftModel(current.model);
  };

  const handleSaveTierModal = () => {
    if (!editingTier) return;
    const prov = modelProviders.find((p) => p.id === tierDraftProviderId);
    const model = tierDraftModel || prov?.models[0] || 'GPT-5.3-Codex';
    setModelOrchestration((prev) => ({
      ...prev,
      tiers: {
        ...prev.tiers,
        [editingTier]: {
          providerId: tierDraftProviderId,
          model,
        },
      },
    }));
    setEditingTier(null);
    addToast(
      '档位模型已保存',
      `${TIER_META[editingTier].label}档位 → ${prov?.name || tierDraftProviderId} / ${model}`
    );
  };

  const getProviderName = (providerId: ModelProviderId | '') => {
    if (!providerId) return '未指定';
    return modelProviders.find((p) => p.id === providerId)?.name || providerId;
  };

  const q = settingsSearch.trim().toLowerCase();

  return (
    <div
      data-testid="settings-fullscreen-page"
      className="flex-1 flex min-w-0 h-full overflow-hidden bg-[var(--color-surface)] text-[var(--color-text)]"
    >
      {/* Full-Height Left Sidebar (Klaus style: < 返回应用 / 设置 / 胶囊搜索 / 分组导航 / 底部版本号) */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <aside
          data-testid="settings-sidebar"
          className="w-[236px] shrink-0 border-r border-[var(--color-border)]/70 bg-[var(--color-settings-sidebar)] flex flex-col select-none"
        >
          {/* Top Block: < 返回应用 + 设置 + Pill Search */}
          <div className="px-4 pt-5 pb-3">
            <button
              type="button"
              data-testid="settings-back-btn"
              onClick={returnFromSettings}
              className="-ml-1 px-1 py-0.5 rounded-[6px] text-[12.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] inline-flex items-center gap-1 transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>返回应用</span>
            </button>

            <h2 className="mt-2.5 text-[18px] leading-[24px] font-semibold tracking-tight text-[var(--color-text)]">
              设置
            </h2>

            <div className="relative mt-3.5">
              <Search className="w-3.5 h-3.5 text-[var(--color-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                data-testid="settings-search-input"
                value={settingsSearch}
                onChange={(e) => setSettingsSearch(e.target.value)}
                placeholder="搜索"
                aria-label="搜索设置"
                className="w-full h-8 pl-8 pr-7 rounded-full bg-black/[0.045] dark:bg-white/[0.07] text-[12.5px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--color-border-strong)]/25 transition-shadow"
              />
              {settingsSearch && (
                <button
                  type="button"
                  onClick={() => setSettingsSearch('')}
                  aria-label="清除搜索"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Grouped Nav Items */}
          <nav className="flex-1 overflow-y-auto px-3 py-2 space-y-4">
            {NAV_GROUPS.map((group) => {
              const visibleItems = group.items.filter(
                (item) =>
                  !q ||
                  item.label.toLowerCase().includes(q) ||
                  item.keywords.toLowerCase().includes(q)
              );
              if (visibleItems.length === 0) return null;
              return (
                <div key={group.groupTitle}>
                  <div className="px-2.5 pb-1.5 text-[11px] font-medium text-[var(--color-text-muted)] tracking-wide">
                    {group.groupTitle}
                  </div>
                  <div className="space-y-0.5">
                    {visibleItems.map((item) => {
                      const Icon = item.icon;
                      const active = effectiveTab === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-testid={`settings-nav-${item.id}`}
                          onClick={() => setActiveSettingsTab(item.id)}
                          className={`w-full px-2.5 py-1.5 rounded-[8px] flex items-center gap-2.5 text-[13px] transition-colors cursor-pointer text-left ${
                            active
                              ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)] font-medium'
                              : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0 opacity-80" />
                          <span className="truncate">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </nav>

          {/* Bottom Version Footer */}
          <div className="px-4 py-3 text-[11px] text-[var(--color-text-muted)] font-mono">
            版本 2.4.0
          </div>
        </aside>

        {/* Right Content Area (Clean open surface, no top bar) */}
        <main className="flex-1 min-w-0 overflow-y-auto px-10 py-8 bg-[var(--color-surface)]">
          {/* 0. 个人资料 (Default Klaus-style Profile & Token Activity View) */}
          {effectiveTab === 'profile' && (
            <div
              className="max-w-[820px] mx-auto flex flex-col"
              data-testid="settings-section-profile"
            >
              {/* Top-Right Edit Trigger */}
              <div className="flex justify-end">
                <button
                  type="button"
                  data-testid="profile-edit-btn"
                  onClick={() => setIsUserProfileOpen(true)}
                  className="px-2.5 py-1.5 rounded-[8px] text-[13px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>编辑</span>
                </button>
              </div>

              {/* Centered Avatar + Display Name (bound to live project userAvatar) */}
              <div className="flex flex-col items-center mt-4 mb-7">
                <button
                  type="button"
                  onClick={() => setIsUserProfileOpen(true)}
                  title="点击编辑头像与个人资料"
                  aria-label="编辑头像与个人资料"
                  data-testid="profile-avatar-btn"
                  className="group relative w-[92px] h-[92px] rounded-full overflow-hidden border border-[var(--color-border)] bg-[var(--color-surface-muted)] flex items-center justify-center select-none shadow-xs cursor-pointer transition-transform hover:scale-[1.02]"
                >
                  {userAvatar ? (
                    <img
                      src={userAvatar}
                      alt={currentUser.name || '用户头像'}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span className="w-full h-full bg-[#9E3E33] text-white flex items-center justify-center text-[30px] font-medium tracking-wide">
                      {(currentUser.name || '用户').slice(0, 2)}
                    </span>
                  )}
                  <span className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-colors flex items-center justify-center">
                    <Pencil className="w-5 h-5 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
                  </span>
                </button>
                <h1 className="mt-3 text-[19px] font-semibold text-[var(--color-text)]">
                  {currentUser.name || '用户'}
                </h1>
              </div>

              {/* 5-Column Rounded Metric Pill Bar & Token Activity */}
              {!currentUser.isLoggedIn || isRealDataMode ? (
                <div
                  data-testid="profile-empty-stats"
                  className="w-full max-w-[680px] mx-auto rounded-[16px] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-6 py-10 text-center"
                >
                  <div className="text-[14px] font-medium text-[var(--color-text)]">暂无统计</div>
                  <p className="mt-1.5 text-[12.5px] text-[var(--color-text-muted)]">
                    {isRealDataMode
                      ? 'real 模式尚未接入 Token 统计服务，暂不展示活动数据。'
                      : '当前未登录账户，登录后可查看累计 Token 与任务活动记录。'}
                  </p>
                </div>
              ) : (
                <>
                  <div className="w-full max-w-[680px] mx-auto rounded-[16px] border border-[var(--color-border)] bg-[var(--color-surface)] grid grid-cols-5 divide-x divide-[var(--color-border)] py-3.5">
                    {[
                      { value: '882.7万', label: '累计 Token 数' },
                      { value: '882.7万', label: 'Token 使用峰值' },
                      { value: '55 分', label: '最长任务用时' },
                      { value: '1 天', label: '最长连续天数' },
                      { value: '1 天', label: '当前连续天数' },
                    ].map((metric) => (
                      <div
                        key={metric.label}
                        className="flex flex-col items-center justify-center px-2 text-center"
                      >
                        <div className="text-[14px] font-semibold text-[var(--color-text)] tabular-nums">
                          {metric.value}
                        </div>
                        <div className="text-[11.5px] text-[var(--color-text-muted)] mt-0.5 whitespace-nowrap">
                          {metric.label}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Token Activity Heatmap Section */}
                  <div className="w-full max-w-[680px] mx-auto mt-9">
                <div className="flex items-center justify-between mb-3.5">
                  <div className="text-[13.5px] font-semibold text-[var(--color-text)]">
                    Token 活动
                  </div>
                  <div className="flex items-center gap-4 text-[12.5px]">
                    {(
                      [
                        { id: 'daily', label: '每天' },
                        { id: 'weekly', label: '每周' },
                        { id: 'cumulative', label: '累计总量' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        data-testid={`token-activity-tab-${tab.id}`}
                        onClick={() => setTokenActivityTab(tab.id)}
                        className={`cursor-pointer transition-colors ${
                          tokenActivityTab === tab.id
                            ? 'font-semibold text-[var(--color-text)]'
                            : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                {tokenActivityTab === 'daily' && (
                  <div>
                    {/* 52x7 Heatmap Grid (column-major: 52 weeks across, 7 days down) */}
                    <div
                      className="grid grid-flow-col grid-rows-7 gap-[3px] w-full"
                      role="img"
                      aria-label="过去一年每日 Token 活动热力图"
                    >
                      {heatmapCells.map((cell) => {
                        const tone =
                          cell.level === 4
                            ? 'bg-[#0B5CAD] dark:bg-[#2B7CD3]'
                            : cell.level === 3
                            ? 'bg-[#2563EB]'
                            : cell.level === 2
                            ? 'bg-[#60A5FA]'
                            : cell.level === 1
                            ? 'bg-[#BFDBFE] dark:bg-[#1E3A5F]'
                            : 'bg-[#F2F3F5] dark:bg-white/[0.06]';
                        return (
                          <div
                            key={`${cell.week}-${cell.day}`}
                            title={cell.label}
                            className={`aspect-square w-full rounded-[2.5px] ${tone}`}
                          />
                        );
                      })}
                    </div>

                    {/* Month Axis */}
                    <div className="grid grid-cols-12 mt-2 text-[11px] text-[var(--color-text-muted)] select-none">
                      {[
                        '12月',
                        '1月',
                        '2月',
                        '3月',
                        '4月',
                        '5月',
                        '6月',
                        '7月',
                        '8月',
                        '9月',
                        '10月',
                        '11月',
                      ].map((m) => (
                        <span key={m} className="text-center">
                          {m}
                        </span>
                      ))}
                    </div>

                    {/* Legend Footer */}
                    <div className="flex items-center justify-between mt-3">
                      <span className="text-[11px] text-[var(--color-text-muted)]/75">
                        演示统计数据
                      </span>
                      <div className="flex items-center gap-1.5 text-[11px] text-[var(--color-text-muted)] select-none">
                        <span>少</span>
                        <span className="w-2.5 h-2.5 rounded-full bg-[#ECEEF2] dark:bg-white/[0.08]" />
                        <span className="w-2.5 h-2.5 rounded-full bg-[#BFDBFE] dark:bg-[#1E3A5F]" />
                        <span className="w-2.5 h-2.5 rounded-full bg-[#60A5FA]" />
                        <span className="w-2.5 h-2.5 rounded-full bg-[#2563EB]" />
                        <span className="w-2.5 h-2.5 rounded-full bg-[#0B5CAD]" />
                        <span>多</span>
                      </div>
                    </div>
                  </div>
                )}

                {tokenActivityTab === 'weekly' && (
                  <div className="rounded-[12px] border border-[var(--color-border)] p-4">
                    <div className="h-[112px] flex items-end gap-2">
                      {weeklyBars.map((bar) => (
                        <div
                          key={bar.label}
                          className="flex-1 flex flex-col items-center justify-end gap-1.5 h-full"
                        >
                          <div className="w-full flex-1 flex items-end">
                            <div
                              style={{ height: `${bar.value}%` }}
                              className={`w-full rounded-t-[4px] transition-all ${
                                bar.value === 100
                                  ? 'bg-[#0B5CAD] dark:bg-[#2B7CD3]'
                                  : 'bg-[#DBEAFE] dark:bg-[#1E3A5F]'
                              }`}
                            />
                          </div>
                          <span className="text-[10px] text-[var(--color-text-muted)] truncate max-w-full">
                            {bar.label}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {tokenActivityTab === 'cumulative' && (
                  <div className="rounded-[12px] border border-[var(--color-border)] p-4">
                    <div className="flex items-baseline justify-between mb-2">
                      <span className="text-[12px] text-[var(--color-text-secondary)]">
                        近 12 个月累计消耗趋势（演示数据）
                      </span>
                      <span className="text-[14px] font-semibold font-mono text-[var(--color-text)] tabular-nums">
                        882.7万 Tokens
                      </span>
                    </div>
                    <svg
                      viewBox="0 0 640 96"
                      className="w-full h-[96px] overflow-visible"
                      aria-label="累计 Token 趋势图"
                    >
                      <defs>
                        <linearGradient id="tokenCumFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#0B5CAD" stopOpacity="0.18" />
                          <stop offset="100%" stopColor="#0B5CAD" stopOpacity="0.01" />
                        </linearGradient>
                      </defs>
                      <path
                        d="M 0 90 L 420 88 L 520 82 L 580 68 L 620 40 L 640 12 L 640 96 L 0 96 Z"
                        fill="url(#tokenCumFill)"
                      />
                      <path
                        d="M 0 90 L 420 88 L 520 82 L 580 68 L 620 40 L 640 12"
                        fill="none"
                        stroke="#0B5CAD"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <circle cx="640" cy="12" r="3.5" fill="#0B5CAD" />
                    </svg>
                  </div>
                )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* 1. 偏好设置 */}
          {effectiveTab === 'preferences' && (
            <div className="max-w-[780px] mx-auto pt-2 pb-10 space-y-6" data-testid="settings-section-preferences">
              <div>
                <h1 className="text-[20px] font-semibold text-[var(--color-text)]">偏好设置</h1>
                <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
                  管理外观主题、界面字体、对话交互、应用行为、通知提醒与工作区规则
                </p>
              </div>

              {/* 外观与字体 */}
              <section className="space-y-2.5" data-testid="settings-appearance-font-section">
                <h2 className="text-[13px] font-semibold text-[var(--color-text)] px-0.5">
                  外观与字体
                </h2>
                <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
                  {/* 外观主题：简约白灰（默认） / 简约米白 / 全米白 */}
                  <div className="px-5 py-4 space-y-3">
                    <div>
                      <div className="text-[13.5px] font-medium text-[var(--color-text)]">
                        外观主题
                      </div>
                      <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                        切换全站界面色系，支持简约白灰（默认）、简约米白与全米白三种主题
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <button
                        type="button"
                        data-testid="appearance-theme-default"
                        aria-pressed={appearanceTheme === 'default'}
                        onClick={() => {
                          setAppearanceTheme('default');
                          addToast('外观主题已切换', '简约白灰（默认）');
                        }}
                        className={`group text-left rounded-[10px] border p-3 transition-all cursor-pointer ${
                          appearanceTheme === 'default'
                            ? 'border-[var(--color-text)] bg-[var(--color-surface-hover)]/45'
                            : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)]/40'
                        }`}
                      >
                        <div className="h-[54px] rounded-[7px] border border-black/[0.08] overflow-hidden flex bg-[#FFFFFF] mb-2.5">
                          <div className="w-[12%] bg-[#ECECEF] border-r border-black/[0.06] py-2 flex flex-col items-center gap-1.5">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#181918]/70" />
                            <span className="h-1.5 w-1.5 rounded-full bg-black/[0.18]" />
                          </div>
                          <div className="w-[26%] bg-[#F5F5F7] border-r border-black/[0.06] p-1.5 flex flex-col gap-1.5">
                            <span className="h-1.5 w-6 rounded-full bg-[#181918]/75" />
                            <span className="h-1.5 w-8 rounded-full bg-black/[0.12]" />
                            <span className="h-1.5 w-5 rounded-full bg-black/[0.08]" />
                          </div>
                          <div className="flex-1 p-2 flex flex-col justify-between bg-[#FFFFFF]">
                            <div className="space-y-1">
                              <span className="block h-1.5 w-12 rounded-full bg-[#181918]/80" />
                              <span className="block h-1.5 w-16 rounded-full bg-[#686A66]/30" />
                            </div>
                            <div className="h-3 rounded-[4px] bg-[#F5F5F7] border border-black/[0.06]" />
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[13px] font-medium text-[var(--color-text)]">
                              简约白灰
                            </span>
                            <span className="text-[11px] text-[var(--color-text-muted)]">· 默认</span>
                          </div>
                          {appearanceTheme === 'default' && (
                            <Check className="w-3.5 h-3.5 text-[var(--color-text)] shrink-0" />
                          )}
                        </div>
                        <div className="text-[11.5px] text-[var(--color-text-secondary)] mt-0.5">
                          纯净中性白灰层次，清晰克制
                        </div>
                      </button>

                      <button
                        type="button"
                        data-testid="appearance-theme-ivory-clean"
                        aria-pressed={appearanceTheme === 'ivory-clean'}
                        onClick={() => {
                          setAppearanceTheme('ivory-clean');
                          addToast('外观主题已切换', '简约米白');
                        }}
                        className={`group text-left rounded-[10px] border p-3 transition-all cursor-pointer ${
                          appearanceTheme === 'ivory-clean'
                            ? 'border-[var(--color-text)] bg-[var(--color-surface-hover)]/45'
                            : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)]/40'
                        }`}
                      >
                        <div className="h-[54px] rounded-[7px] border border-black/[0.08] overflow-hidden flex bg-[#FFFFFF] mb-2.5">
                          <div className="w-[12%] bg-[#F7F7F5] border-r border-black/[0.06] py-2 flex flex-col items-center gap-1.5">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#181918]/70" />
                            <span className="h-1.5 w-1.5 rounded-full bg-black/[0.18]" />
                          </div>
                          <div className="w-[26%] bg-[#FAFAF8] border-r border-black/[0.06] p-1.5 flex flex-col gap-1.5">
                            <span className="h-1.5 w-6 rounded-full bg-[#181918]/75" />
                            <span className="h-1.5 w-8 rounded-full bg-black/[0.12]" />
                            <span className="h-1.5 w-5 rounded-full bg-black/[0.08]" />
                          </div>
                          <div className="flex-1 p-2 flex flex-col justify-between bg-[#FFFFFF]">
                            <div className="space-y-1">
                              <span className="block h-1.5 w-12 rounded-full bg-[#181918]/80" />
                              <span className="block h-1.5 w-16 rounded-full bg-[#686A66]/30" />
                            </div>
                            <div className="h-3 rounded-[4px] bg-[#FAFAF8] border border-black/[0.06]" />
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-medium text-[var(--color-text)]">
                            简约米白
                          </span>
                          {appearanceTheme === 'ivory-clean' && (
                            <Check className="w-3.5 h-3.5 text-[var(--color-text)] shrink-0" />
                          )}
                        </div>
                        <div className="text-[11.5px] text-[var(--color-text-secondary)] mt-0.5">
                          米白侧栏与纯白主区，柔和通透
                        </div>
                      </button>

                      <button
                        type="button"
                        data-testid="appearance-theme-ivory"
                        aria-pressed={appearanceTheme === 'ivory'}
                        onClick={() => {
                          setAppearanceTheme('ivory');
                          addToast('外观主题已切换', '全米白（纸感暖白）');
                        }}
                        className={`group text-left rounded-[10px] border p-3 transition-all cursor-pointer ${
                          appearanceTheme === 'ivory'
                            ? 'border-[var(--color-text)] bg-[var(--color-surface-hover)]/45'
                            : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)]/40'
                        }`}
                      >
                        <div className="h-[54px] rounded-[7px] border border-[#2D261C]/[0.12] overflow-hidden flex bg-[#FAF8F2] mb-2.5">
                          <div className="w-[12%] bg-[#F5F2E9] border-r border-[#2D261C]/[0.08] py-2 flex flex-col items-center gap-1.5">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#25221D]/70" />
                            <span className="h-1.5 w-1.5 rounded-full bg-[#2D261C]/[0.20]" />
                          </div>
                          <div className="w-[26%] bg-[#F0ECE1] border-r border-[#2D261C]/[0.08] p-1.5 flex flex-col gap-1.5">
                            <span className="h-1.5 w-6 rounded-full bg-[#25221D]/75" />
                            <span className="h-1.5 w-8 rounded-full bg-[#2D261C]/[0.14]" />
                            <span className="h-1.5 w-5 rounded-full bg-[#2D261C]/[0.09]" />
                          </div>
                          <div className="flex-1 p-2 flex flex-col justify-between bg-[#FAF8F2]">
                            <div className="space-y-1">
                              <span className="block h-1.5 w-12 rounded-full bg-[#25221D]/80" />
                              <span className="block h-1.5 w-16 rounded-full bg-[#666056]/35" />
                            </div>
                            <div className="h-3 rounded-[4px] bg-[#E6E0D2] border border-[#2D261C]/[0.08]" />
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-medium text-[var(--color-text)]">
                            全米白
                          </span>
                          {appearanceTheme === 'ivory' && (
                            <Check className="w-3.5 h-3.5 text-[var(--color-text)] shrink-0" />
                          )}
                        </div>
                        <div className="text-[11.5px] text-[var(--color-text-secondary)] mt-0.5">
                          全界面纸感暖米白，柔和护眼
                        </div>
                      </button>
                    </div>
                  </div>

                  {/* 色彩模式 */}
                  <div className="px-5 py-4 flex items-center justify-between gap-6">
                    <div>
                      <div className="text-[13.5px] font-medium text-[var(--color-text)]">色彩模式</div>
                      <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                        浅色、深色或自动跟随系统主题
                      </div>
                    </div>
                    <div className="inline-flex items-center p-0.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)]">
                      {(
                        [
                          { id: 'light', label: '浅色' },
                          { id: 'dark', label: '深色' },
                          { id: 'system', label: '跟随系统' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`theme-pref-${opt.id}`}
                          onClick={() => {
                            setThemePreference(opt.id);
                            addToast('色彩模式已更新', opt.label);
                          }}
                          className={`px-3 py-1 rounded-[6px] text-[12px] font-medium transition-colors cursor-pointer ${
                            themePreference === opt.id
                              ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                              : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 界面字体：现代无衬线（默认） vs Claude 官网风格衬线 */}
                  <div className="px-5 py-4 space-y-3">
                    <div>
                      <div className="text-[13.5px] font-medium text-[var(--color-text)]">
                        界面字体
                      </div>
                      <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                        在当前现代无衬线与类似 Claude 官网的人文衬线之间切换，代码块保持等宽字体
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        data-testid="font-preset-default"
                        aria-pressed={fontPreset === 'default'}
                        onClick={() => {
                          setFontPreset('default');
                          addToast('界面字体已切换', '现代无衬线（默认）');
                        }}
                        className={`text-left rounded-[10px] border p-3.5 transition-all cursor-pointer ${
                          fontPreset === 'default'
                            ? 'border-[var(--color-text)] bg-[var(--color-surface-hover)]/45'
                            : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)]/40'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[13px] font-medium text-[var(--color-text)]">
                              现代无衬线
                            </span>
                            <span className="text-[11px] text-[var(--color-text-muted)]">· 默认</span>
                          </div>
                          {fontPreset === 'default' && (
                            <Check className="w-3.5 h-3.5 text-[var(--color-text)] shrink-0" />
                          )}
                        </div>
                        <div className="text-[16px] leading-snug text-[var(--color-text)] font-medium font-[family-name:var(--font-sans-default)]">
                          Aa 今天想做成什么？
                        </div>
                        <div className="text-[11.5px] text-[var(--color-text-secondary)] mt-1 font-[family-name:var(--font-sans-default)]">
                          Plus Jakarta Sans · 干净利落的现代界面排版
                        </div>
                      </button>

                      <button
                        type="button"
                        data-testid="font-preset-claude-serif"
                        aria-pressed={fontPreset === 'claude-serif'}
                        onClick={() => {
                          setFontPreset('claude-serif');
                          addToast('界面字体已切换', 'Claude 风格衬线');
                        }}
                        className={`text-left rounded-[10px] border p-3.5 transition-all cursor-pointer ${
                          fontPreset === 'claude-serif'
                            ? 'border-[var(--color-text)] bg-[var(--color-surface-hover)]/45'
                            : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)]/40'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <span className="text-[13px] font-medium text-[var(--color-text)]">
                            Claude 风格衬线
                          </span>
                          {fontPreset === 'claude-serif' && (
                            <Check className="w-3.5 h-3.5 text-[var(--color-text)] shrink-0" />
                          )}
                        </div>
                        <div className="text-[16px] leading-snug text-[var(--color-text)] font-medium font-[family-name:var(--font-claude-serif)]">
                          Aa 今天想做成什么？
                        </div>
                        <div className="text-[11.5px] text-[var(--color-text-secondary)] mt-1 font-[family-name:var(--font-claude-serif)]">
                          Source Serif 4 / 思源宋体 · 优雅人文阅读感
                        </div>
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              <PreferencesKlausBlocks
                ext={extSettings}
                updateExt={updateExtSetting}
                resetExt={resetExtSettings}
                allModelOptions={allModelOptions}
                addToast={addToast}
              />

              <RuntimePolicyPanel
                ext={extSettings}
                updateExt={updateExtSetting}
                isRealDataMode={isRealDataMode}
              />

              <section className="space-y-2.5">
                <h2 className="text-[13px] font-semibold text-[var(--color-text)] px-0.5">
                  语言与预算
                </h2>
                <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
                {/* 默认分工 */}
                <div className="px-5 py-4 flex items-center justify-between gap-6">
                  <div>
                    <div className="text-[13.5px] font-medium text-[var(--color-text)]">默认分工</div>
                    <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                      新目标的默认执行策略：自动（大任务先出拆分建议）、独立完成或团队协作
                    </div>
                  </div>
                  <div className="inline-flex items-center p-0.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] shrink-0">
                    {(
                      [
                        { id: 'auto', label: '自动' },
                        { id: 'single', label: '独立完成' },
                        { id: 'collab', label: '团队协作' },
                      ] as { id: GoalDivisionMode; label: string }[]
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`default-division-${opt.id}`}
                        onClick={() => {
                          setGoalDivisionMode(opt.id);
                          addToast('默认分工已更新', opt.label);
                        }}
                        className={`px-3 py-1 rounded-[6px] text-[12px] font-medium transition-colors cursor-pointer ${
                          goalDivisionMode === opt.id
                            ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                            : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 语言 */}
                <div className="px-5 py-4 flex items-center justify-between gap-6">
                  <div>
                    <div className="text-[13.5px] font-medium text-[var(--color-text)]">语言</div>
                    <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                      工作台界面语言
                    </div>
                  </div>
                  <div className="inline-flex items-center p-0.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)]">
                    {(['简体中文', 'English'] as const).map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => {
                          setLang(opt);
                          addToast('界面语言', opt);
                        }}
                        className={`px-3 py-1 rounded-[6px] text-[12px] font-medium transition-colors cursor-pointer ${
                          lang === opt
                            ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                            : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                        }`}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 每日预算 */}
                <div className="px-5 py-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-6">
                    <div>
                      <div className="text-[13.5px] font-medium text-[var(--color-text)]">
                        每日预算（元）
                      </div>
                      <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                        留空不告警；设了后达到 80% 提示，达到 100% 暂停新运行。
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <input
                        type="number"
                        min={1}
                        step={1}
                        data-testid="daily-budget-input"
                        value={budgetDraft}
                        onChange={(e) => setBudgetDraft(e.target.value)}
                        placeholder="留空不限"
                        aria-label="每日预算"
                        className="w-28 h-8 px-2.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[13px] font-mono text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-text)]"
                      />
                      <button
                        type="button"
                        data-testid="save-daily-budget-btn"
                        onClick={() => void handleSaveBudget()}
                        className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] cursor-pointer"
                      >
                        保存
                      </button>
                      {dailyBudgetRmb != null && (
                        <button
                          type="button"
                          onClick={async () => {
                            setBudgetDraft('');
                            const saved = await setDailyBudgetRmb(null);
                            if (saved) addToast('已取消每日预算限制');
                          }}
                          className="h-8 px-2.5 rounded-[8px] text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
                        >
                          清除
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="text-[11.5px] font-mono text-[var(--color-text-muted)] tabular-nums">
                    今日已用：¥{dailyUsedRmb.toFixed(2)}
                    {dailyBudgetRmb != null
                      ? ` / ¥${dailyBudgetRmb.toFixed(0)}（${Math.round(
                          (dailyUsedRmb / dailyBudgetRmb) * 100
                        )}%）`
                      : '（当前未设预算上限）'}
                  </div>
                </div>

                {/* 开发者调试选项（real 模式隐藏，仅 ?dev=1 可用） */}
                {!isRealDataMode && (
                <div className="px-5 py-4 flex items-center justify-between gap-6">
                  <div>
                    <div className="text-[13.5px] font-medium text-[var(--color-text)]">
                      开发者调试模式
                    </div>
                    <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                      显示接口契约、设计规范与仿真按钮（亦可通过 URL 参数 ?dev=1 开启）
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    data-testid="toggle-dev-specs"
                    aria-checked={devSpecsVisible}
                    onClick={() => setDevSpecsVisible(!devSpecsVisible)}
                    className={`w-10 h-6 rounded-full p-0.5 transition-colors cursor-pointer shrink-0 ${
                      devSpecsVisible ? 'bg-[var(--color-text)]' : 'bg-[var(--color-border)]'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-[var(--color-surface)] transition-transform ${
                        devSpecsVisible ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
                )}
              </div>
              </section>
            </div>
          )}

          {/* 2. 键盘快捷键 */}
          {effectiveTab === 'shortcuts' && (
            <div className="max-w-[800px] mx-auto space-y-6" data-testid="settings-section-shortcuts">
              <div>
                <h1 className="text-[20px] font-semibold text-[var(--color-text)]">键盘快捷键</h1>
                <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
                  当前按 {isMac ? 'macOS (⌘)' : 'Windows / Linux (Ctrl)'} 显示快捷键说明
                </p>
              </div>

              <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
                {shortcutRows.map((item) => (
                  <div
                    key={item.label}
                    className="px-5 py-3.5 flex items-center justify-between gap-4 text-[13px]"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="text-[11px] px-1.5 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]">
                        {item.category}
                      </span>
                      <span className="text-[var(--color-text)] font-medium">{item.label}</span>
                    </div>
                    <kbd className="px-2 py-1 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-bg)] font-mono text-[12px] text-[var(--color-text)]">
                      {item.shortcut}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 3. 项目与本地目录 */}
          {effectiveTab === 'project-storage' && (
            <div className="max-w-[800px] mx-auto space-y-6" data-testid="settings-section-projects">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h1 className="text-[20px] font-semibold text-[var(--color-text)]">
                    项目与本地目录
                  </h1>
                  <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
                    管理已打开的本地文件夹。移除操作仅从列表移出，不删除磁盘文件。
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="settings-add-folder-btn"
                  onClick={() => setLocalFolderOpen(true)}
                  className="h-8 px-3 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium hover:opacity-90 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>添加本地文件夹…</span>
                </button>
              </div>

              <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
                {projects.map((p) => {
                  const isCurrent = p.id === currentProject.id;
                  const isGit = p.isGit !== false && p.branch !== '无 Git';
                  return (
                    <div
                      key={p.id}
                      className="px-5 py-3.5 flex items-center justify-between gap-4"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <Folder className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
                          <span className="text-[13.5px] font-medium text-[var(--color-text)] truncate">
                            {p.name}
                          </span>
                          {isCurrent && (
                            <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[11px] font-medium text-[var(--color-text-secondary)]">
                              当前选中
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1 text-[11.5px] font-mono text-[var(--color-text-muted)]">
                            {isGit ? (
                              <>
                                <GitBranch className="w-3 h-3" />
                                <span>{p.branch}</span>
                              </>
                            ) : (
                              <span>无 Git</span>
                            )}
                          </span>
                        </div>
                        <div
                          className="text-[12px] font-mono text-[var(--color-text-secondary)] truncate mt-0.5 pl-6"
                          title={p.directory}
                        >
                          {middleTruncatePath(p.directory, 64)}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {!isCurrent && (
                          <button
                            type="button"
                            onClick={() => {
                              setActiveProjectId(p.id);
                              addToast('已切换当前项目', p.name);
                            }}
                            className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-text)] cursor-pointer"
                          >
                            设为当前
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid={`remove-project-${p.id}`}
                          onClick={() =>
                            setConfirmDialog({
                              type: 'remove_project',
                              targetId: p.id,
                              title: p.name,
                            })
                          }
                          disabled={projects.length <= 1}
                          className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-danger)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                        >
                          移除
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 4. 模型来源 */}
          {effectiveTab === 'model-sources' && (
            <div className="max-w-[800px] mx-auto space-y-6" data-testid="settings-section-model-sources">
              <div>
                <h1 className="text-[20px] font-semibold text-[var(--color-text)]">模型来源</h1>
                <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
                  {isRealDataMode
                    ? '自定义 API 厂商由后端数据库读写；订阅登录态、模型实时读取与来源启停尚未接入。'
                    : '管理已接入的外部订阅与自定义 API。所有模型来源均交给本机已有的 Agent 使用，输入框里的供应商菜单会实时同步。'}
                </p>
              </div>

              {/* Horizontal Tabs: Only enabled/configured providers + ＋ 添加 */}
              <div className="flex items-center gap-1.5 border-b border-[var(--color-border)] pb-2.5 flex-wrap relative">
                {visibleProviderTabs.map((prov) => {
                  const active = activeProvider?.id === prov.id;
                  const ready = prov.kind === 'subscription' ? Boolean(prov.loggedIn) : prov.configured;
                  return (
                    <button
                      key={prov.id}
                      type="button"
                      data-testid={`provider-tab-${prov.id}`}
                      onClick={() => {
                        setActiveProviderTabId(prov.id);
                        setLoginCheckMsg('');
                      }}
                      className={`h-8 px-3 rounded-[8px] text-[12.5px] font-medium inline-flex items-center gap-2 transition-colors cursor-pointer ${
                        active
                          ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-[inset_0_0_0_1px_var(--color-border-strong)]'
                          : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                      }`}
                    >
                      <AgentIcon id={prov.id} name={prov.name} size={20} />
                      <span>{prov.name}</span>
                      {prov.integrationStatus === 'unverified' && (
                        <span className="px-1 py-0.2 rounded bg-[var(--color-surface-muted)] text-[10px] text-[var(--color-text-muted)]">
                          接入方式待验证
                        </span>
                      )}
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          ready ? 'bg-[var(--color-success)]' : 'bg-[var(--color-border-strong)]'
                        }`}
                      />
                    </button>
                  );
                })}

                <div className="relative">
                  <button
                    type="button"
                    data-testid="add-provider-tab-btn"
                    onClick={() => setAddProviderMenuOpen((o) => !o)}
                    disabled={isRealDataMode}
                    title={isRealDataMode ? 'real 模式来源启停未接入后端' : undefined}
                    className="h-8 px-2.5 rounded-[8px] border border-dashed border-[var(--color-border-strong)] hover:bg-[var(--color-surface-hover)] text-[12.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>添加</span>
                  </button>

                  {addProviderMenuOpen && (
                    <div
                      data-testid="add-provider-dropdown"
                      className="absolute left-0 top-full mt-1.5 w-72 max-h-[320px] overflow-y-auto p-1 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] shadow-lg z-30"
                    >
                      {unconfiguredProviders.length === 0 ? (
                        <div className="px-2.5 py-2 text-[12px] text-[var(--color-text-muted)]">
                          目录中的全部 Agent 均已启用
                        </div>
                      ) : (
                        unconfiguredProviders.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            data-testid={`add-provider-item-${p.id}`}
                            onClick={() => {
                              addModelProvider(p.id);
                              setActiveProviderTabId(p.id);
                              setAddProviderMenuOpen(false);
                              addToast('已启用模型来源', `${p.name} 已同步到输入框`);
                            }}
                            className="w-full px-2.5 py-1.5 rounded-[7px] text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center justify-between gap-2 cursor-pointer"
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <AgentIcon id={p.id} name={p.name} size={20} />
                              <span className="truncate">{p.name}</span>
                            </span>
                            <span className="flex items-center gap-1.5 shrink-0">
                              {p.integrationStatus === 'unverified' && (
                                <span className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[10px] text-[var(--color-text-muted)]">
                                  接入方式待验证
                                </span>
                              )}
                              <Plus className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Active Provider Panel */}
              {activeProvider && activeProvider.kind === 'subscription' ? (
                <div
                  data-testid={`provider-panel-${activeProvider.id}`}
                  className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 space-y-5"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <AgentIcon id={activeProvider.id} name={activeProvider.name} size={24} />
                        <h2 className="text-[15px] font-semibold text-[var(--color-text)]">
                          {activeProvider.name} 订阅账号
                        </h2>
                        <span
                          data-testid={`provider-status-${activeProvider.id}`}
                          className={`px-2 py-0.5 rounded-[6px] text-[11.5px] font-medium ${
                            isRealDataMode
                              ? detectionToneClass
                              : activeProvider.loggedIn
                                ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
                                : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]'
                          }`}
                        >
                          {isRealDataMode
                            ? activeProviderDetectionView.label
                            : activeProvider.loggedIn
                            ? '已登录（演示）'
                            : '未登录'}
                        </span>
                        {activeProvider.integrationStatus === 'unverified' && (
                          <span className="px-2 py-0.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-panel)] text-[11px] text-[var(--color-text-secondary)]">
                            接入方式待验证
                          </span>
                        )}
                      </div>
                      <p className="text-[12.5px] text-[var(--color-text-secondary)]">
                        {getAgentCatalogItem(activeProvider.id)?.description
                          ? `${getAgentCatalogItem(activeProvider.id)?.description}。`
                          : ''}
                        {isRealDataMode
                          ? ` 登录态来自本机 CLI 探测，不读取登录文件。${
                              activeProviderDetectionView.detail
                                ? ` ${activeProviderDetectionView.detail}`
                                : ''
                            }`
                          : activeProvider.integrationStatus === 'unverified'
                          ? ' 本机无界面驱动与登录态检测方式待在目标机器验证（参考 AGENT_ADAPTER_VERIFICATION_REPORT.md）。'
                          : activeProvider.loggedIn
                          ? ` 当前使用本机 ${activeProvider.name} 登录态${
                              activeProvider.accountLabel ? `（${activeProvider.accountLabel}）` : ''
                            }，已在输入框供应商下拉中启用。`
                          : ` 登录后可在输入框中选择 ${activeProvider.name} 及其模型列表。`}
                      </p>
                      <p
                        data-testid={`provider-gateway-support-${activeProvider.id}`}
                        className="text-[11.5px] text-[var(--color-text-muted)]"
                      >
                        自定义网关：
                        {activeProvider.supportsCustomGateway === 'verified'
                          ? '已验证'
                          : activeProvider.supportsCustomGateway === 'no'
                          ? '不支持'
                          : '未验证'}
                        {activeProvider.supportsCustomGatewayDetail
                          ? `（${activeProvider.supportsCustomGatewayDetail}）`
                          : ''}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        data-testid={`provider-detect-${activeProvider.id}`}
                        onClick={() => {
                          void handleDetectProvider();
                        }}
                        className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] text-[var(--color-text)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 text-[var(--color-text-secondary)] ${
                            activeProviderDetection?.status === 'detecting'
                              ? 'animate-spin'
                              : ''
                          }`}
                        />
                        <span>检测本机登录态</span>
                      </button>

                      {isRealDataMode ? (
                        <span
                          data-testid={`provider-login-source-${activeProvider.id}`}
                          className="text-[11.5px] text-[var(--color-text-muted)]"
                        >
                          本机 CLI 探测
                        </span>
                      ) : activeProvider.loggedIn ? (
                        <button
                          type="button"
                          data-testid={`provider-logout-${activeProvider.id}`}
                          onClick={() => {
                            removeModelProvider(activeProvider.id);
                            addToast(`已登出 ${activeProvider.name}`, '输入框供应商下拉已实时同步');
                          }}
                          className="h-8 px-3 rounded-[8px] border border-[var(--color-danger)]/40 text-[var(--color-danger)] hover:bg-[var(--color-danger-bg)] text-[12.5px] font-medium cursor-pointer"
                        >
                          登出
                        </button>
                      ) : (
                        <button
                          type="button"
                          data-testid={`provider-login-${activeProvider.id}`}
                          onClick={() => {
                            updateModelProvider(activeProvider.id, (prev) => ({
                              ...prev,
                              loggedIn: true,
                              configured: true,
                              enabled: true,
                              accountLabel:
                                prev.accountLabel || `${prev.name} 本机订阅（演示）`,
                            }));
                            addToast(`已登录 ${activeProvider.name}（演示）`, '已在输入框供应商下拉中显示');
                          }}
                          className="h-8 px-3.5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[12.5px] font-medium cursor-pointer"
                        >
                          登录
                        </button>
                      )}
                    </div>
                  </div>

                  {loginCheckMsg && (
                    <div className="px-3.5 py-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-panel)] text-[12px] text-[var(--color-text-secondary)]">
                      {loginCheckMsg}
                    </div>
                  )}

                  {isRealDataMode && activeProviderDetection?.capability && (
                    <div
                      data-testid={`provider-capability-gate-${activeProvider.id}`}
                      className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-panel)] px-3.5 py-3 space-y-2"
                    >
                      <div className="text-[12px] font-medium text-[var(--color-text)]">
                        能力门禁
                      </div>
                      <div className="flex flex-wrap gap-1.5 text-[11.5px]">
                        <span
                          className={`px-2 py-0.5 rounded-[5px] ${
                            activeProviderDetection.capability.gates.write.allowed
                              ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
                              : 'bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
                          }`}
                        >
                          可写：
                          {activeProviderDetection.capability.gates.write.allowed
                            ? '允许'
                            : '拦截'}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-[5px] ${
                            activeProviderDetection.capability.gates.readCommand.allowed
                              ? 'bg-[var(--color-success-bg)] text-[var(--color-success)]'
                              : 'bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
                          }`}
                        >
                          只读命令：
                          {activeProviderDetection.capability.gates.readCommand.allowed
                            ? '允许'
                            : '拦截'}
                        </span>
                      </div>
                      {!activeProviderDetection.capability.gates.write.allowed &&
                        activeProviderDetection.capability.gates.write.reason && (
                          <div className="text-[11.5px] text-[var(--color-danger)]">
                            可写拦截：{activeProviderDetection.capability.gates.write.reason}
                          </div>
                        )}
                      {!activeProviderDetection.capability.gates.readCommand.allowed &&
                        activeProviderDetection.capability.gates.readCommand.reason && (
                          <div className="text-[11.5px] text-[var(--color-danger)]">
                            命令拦截：
                            {activeProviderDetection.capability.gates.readCommand.reason}
                          </div>
                        )}
                      {activeProviderDetection.capability.unverifiedCapabilities.length >
                        0 && (
                        <div className="text-[11.5px] text-[var(--color-text-muted)]">
                          未验证能力：
                          {activeProviderDetection.capability.unverifiedCapabilities.join(
                            '、'
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {isRealDataMode && activeProviderDetection?.capabilityError && (
                    <div
                      data-testid={`provider-capability-error-${activeProvider.id}`}
                      className="rounded-[8px] border border-[var(--color-danger)]/35 bg-[var(--color-danger-bg)] px-3.5 py-2 text-[11.5px] text-[var(--color-danger)]"
                    >
                      能力信息读取失败：{activeProviderDetection.capabilityError}
                    </div>
                  )}

                  <div className="pt-4 border-t border-[var(--color-border)] space-y-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[12.5px] font-medium text-[var(--color-text)]">
                        可用模型
                      </span>
                      <span
                        data-testid="settings-demo-models-badge"
                        className="px-1.5 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[10.5px] text-[var(--color-text-muted)]"
                      >
                        {isRealDataMode ? '未验证模型名' : '演示模型名'}
                      </span>
                      <span className="text-[11.5px] text-[var(--color-text-muted)]">
                        （接入适配器后由 Agent 实时读取）
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeProvider.models.map((m) => (
                        <span
                          key={m}
                          className="px-2.5 py-1 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-bg)] font-mono text-[12px] text-[var(--color-text)]"
                        >
                          {m}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              ) : activeProvider ? (
                <CustomModelSourcesPanel />
              ) : null}
              <PricingSettingsPanel />
            </div>
          )}

          {/* 4.5 执行者管理 (Stage 6.2) */}
          {effectiveTab === 'executors' && (
            <div className="max-w-[820px] mx-auto space-y-6" data-testid="settings-section-executors">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="text-[20px] font-semibold text-[var(--color-text)]">执行者</h1>
                  <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
                    将具体的本机 Agent 来源、模型与权限绑定为可派发的执行者实例。执行者与「模型分工与编排」的复杂度档位解耦。
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {isRealDataMode && (
                    <button
                      type="button"
                      data-testid="detect-executors-btn"
                      disabled={isDetectingExecutors}
                      onClick={() => {
                        void detectExecutors(executors.map((exec) => exec.providerId));
                      }}
                      className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] inline-flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${isDetectingExecutors ? 'animate-spin' : ''}`}
                      />
                      <span>检测执行者</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="add-executor-btn"
                    onClick={openNewExecutorDrawer}
                    className="h-8 px-3 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium hover:opacity-90 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>新建执行者</span>
                  </button>
                </div>
              </div>

              <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden">
                <table className="w-full text-left border-collapse text-[13px]">
                  <thead>
                    <tr className="border-b border-[var(--color-border)] bg-[var(--color-panel)] text-[12px] text-[var(--color-text-secondary)]">
                      <th className="py-2.5 px-4 font-medium">名称</th>
                      <th className="py-2.5 px-3 font-medium">来源</th>
                      <th className="py-2.5 px-3 font-medium">
                        <span className="inline-flex items-center gap-1.5">
                          <span>模型</span>
                          <span className="px-1 py-0.2 rounded bg-[var(--color-surface-muted)] text-[10px] font-normal text-[var(--color-text-muted)]">
                            {isRealDataMode ? '未验证模型名' : '演示模型名'}
                          </span>
                        </span>
                      </th>
                      <th className="py-2.5 px-3 font-medium">职责标签</th>
                      <th className="py-2.5 px-3 font-medium">权限</th>
                      <th className="py-2.5 px-3 font-medium">状态</th>
                      <th className="py-2.5 px-4 font-medium text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border)]">
                    {executors.map((exec) => {
                      const avail = isExecutorAvailable(exec, modelProviders);
                      const providerName = getProviderName(exec.providerId);
                      const detection = agentDetections[exec.providerId];
                      const detectionView = describeAgentDetection(detection);
                      const capability = detection?.capability;
                      const statusText = isRealDataMode
                        ? detectionView.label
                        : avail.statusLabel;
                      const statusTone = isRealDataMode
                        ? detectionView.tone === 'success'
                          ? 'text-[var(--color-success)]'
                          : detectionView.tone === 'danger'
                            ? 'text-[var(--color-danger)]'
                            : detectionView.tone === 'warning'
                              ? 'text-[var(--color-warning)]'
                              : 'text-[var(--color-text-muted)]'
                        : avail.available
                          ? 'text-[var(--color-success)]'
                          : 'text-[var(--color-text-muted)]';
                      const statusDot =
                        isRealDataMode && detectionView.tone === 'success'
                          ? 'bg-[var(--color-success)]'
                          : isRealDataMode && detectionView.tone === 'danger'
                            ? 'bg-[var(--color-danger)]'
                            : isRealDataMode && detectionView.tone === 'warning'
                              ? 'bg-[var(--color-warning)]'
                              : !isRealDataMode && avail.available
                                ? 'bg-[var(--color-success)]'
                                : 'bg-[var(--color-border-strong)]';
                      return (
                        <tr
                          key={exec.id}
                          data-testid={`executor-row-${exec.id}`}
                          className="hover:bg-[var(--color-surface-hover)]/45 transition-colors"
                        >
                          <td className="py-3 px-4 font-medium text-[var(--color-text)]">
                            {exec.name}
                          </td>
                          <td className="py-3 px-3 text-[var(--color-text-secondary)]">
                            <span className="inline-flex items-center gap-2">
                              <AgentIcon id={exec.providerId} name={providerName} size={20} />
                              <span>{providerName}</span>
                            </span>
                          </td>
                          <td className="py-3 px-3 font-mono text-[12px] text-[var(--color-text)]">
                            {exec.model}
                          </td>
                          <td className="py-3 px-3 text-[var(--color-text-secondary)]">
                            {exec.roleTag}
                          </td>
                          <td className="py-3 px-3">
                            <span className="px-2 py-0.5 rounded-[5px] bg-[var(--color-surface-muted)] text-[11.5px] text-[var(--color-text-secondary)]">
                              {exec.permission}
                            </span>
                          </td>
                          <td className="py-3 px-3">
                            <span
                              className={`inline-flex items-center gap-1.5 text-[12px] font-medium ${statusTone}`}
                              title={isRealDataMode ? detectionView.detail : undefined}
                            >
                              <span className={`w-1.5 h-1.5 rounded-full ${statusDot}`} />
                              <span>{statusText}</span>
                            </span>
                            {isRealDataMode && capability && (
                              <div
                                className={`mt-1 text-[10.5px] ${
                                  capability.gates.write.allowed &&
                                  capability.gates.readCommand.allowed
                                    ? 'text-[var(--color-text-muted)]'
                                    : 'text-[var(--color-danger)]'
                                }`}
                                title={[
                                  capability.gates.write.reason,
                                  capability.gates.readCommand.reason,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              >
                                可写：
                                {capability.gates.write.allowed ? '允许' : '拦截'}
                                {' · '}命令：
                                {capability.gates.readCommand.allowed ? '允许' : '拦截'}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEditExecutorDrawer(exec)}
                                className="h-7 px-2 rounded-[6px] text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                disabled={executors.length <= 1}
                                title={
                                  isRealDataMode
                                    ? '从后端软删除该执行者'
                                    : undefined
                                }
                                onClick={() => void deleteExecutor(exec.id)}
                                className="h-7 w-7 rounded-[6px] inline-flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-danger)] hover:bg-[var(--color-danger-bg)] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                                aria-label={`删除 ${exec.name}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="text-[12px] text-[var(--color-text-muted)]">
                提示：任务页与运行页的「执行者」筛选列表、以及团队协作拆分方案会实时读取此处配置的执行者。
              </div>
            </div>
          )}

          {/* 5. 模型分工与编排 */}
          {effectiveTab === 'model-orchestration' && (
            <div className="max-w-[800px] mx-auto space-y-6" data-testid="settings-section-orchestration">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="text-[20px] font-semibold text-[var(--color-text)]">
                    模型分工与编排
                  </h1>
                  <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
                    为编排、子智能体不同档位及顾问分别指定模型来源，按任务复杂度分配算力
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[11.5px] text-[var(--color-text-secondary)] shrink-0">
                  当前仅保存配置，尚未接入执行
                </span>
              </div>

              {/* Block 1: 编排 */}
              <section className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 space-y-4">
                <div>
                  <h2 className="text-[14.5px] font-semibold text-[var(--color-text)]">编排</h2>
                  <p className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                    用于目标拆解、子任务指派与跨执行者上下文汇总
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[12px] font-medium text-[var(--color-text-secondary)] mb-1">
                      来源
                    </label>
                    <CustomSelect
                      ariaLabel="编排来源"
                      size="md"
                      className="w-full"
                      value={modelOrchestration.orchestrationSource}
                      options={[
                        { value: 'mid', label: '跟随「中」档位模型' },
                        { value: 'primary', label: '跟随当前主模型' },
                        { value: 'custom', label: '手动指定模型' },
                      ]}
                      onChange={(val) => {
                        const nextSource = val as 'mid' | 'primary' | 'custom';
                        setModelOrchestration((prev) => ({
                          ...prev,
                          orchestrationSource: nextSource,
                        }));
                      }}
                    />
                  </div>

                  <div>
                    <label className="block text-[12px] font-medium text-[var(--color-text-secondary)] mb-1">
                      当前编排模型
                    </label>
                    {modelOrchestration.orchestrationSource === 'custom' ? (
                      <input
                        type="text"
                        value={modelOrchestration.orchestrationCustomModel}
                        onChange={(e) =>
                          setModelOrchestration((prev) => ({
                            ...prev,
                            orchestrationCustomModel: e.target.value,
                          }))
                        }
                        placeholder="输入模型名称"
                        className="w-full h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] font-mono text-[12.5px] text-[var(--color-text)] focus:outline-none"
                      />
                    ) : (
                      <div className="h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-panel)] flex items-center font-mono text-[12.5px] text-[var(--color-text-secondary)]">
                        {modelOrchestration.orchestrationSource === 'mid'
                          ? modelOrchestration.tiers.mid.model
                          : '跟随输入框当前主模型'}
                      </div>
                    )}
                  </div>
                </div>

                <div className="pt-3 border-t border-[var(--color-border)] flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-medium text-[var(--color-text)]">
                      自动改用主模型
                    </div>
                    <div className="text-[12px] text-[var(--color-text-secondary)]">
                      编排来源不可用或未登录时，自动回退到当前输入框选中的主模型
                    </div>
                  </div>
                  <KlausSwitch
                    checked={modelOrchestration.autoFallbackToPrimary}
                    onChange={(next) =>
                      setModelOrchestration((prev) => ({
                        ...prev,
                        autoFallbackToPrimary: next,
                      }))
                    }
                    ariaLabel="自动改用主模型"
                  />
                </div>
              </section>

              {/* Block 2: 子智能体档位 (高 / 中 / 低 三张并排卡片) */}
              <section className="space-y-3">
                <div>
                  <h2 className="text-[14.5px] font-semibold text-[var(--color-text)]">
                    子智能体档位
                  </h2>
                  <p className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                    团队协作拆解后的各子任务按复杂度映射到对应档位模型
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-3.5">
                  {(['high', 'mid', 'low'] as TierKey[]).map((tier) => {
                    const cfg = modelOrchestration.tiers[tier];
                    return (
                      <div
                        key={tier}
                        data-testid={`tier-card-${tier}`}
                        className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 flex flex-col justify-between gap-4"
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[15px] font-semibold text-[var(--color-text)]">
                              {TIER_META[tier].label}
                            </span>
                            <button
                              type="button"
                              data-testid={`tier-edit-${tier}`}
                              onClick={() => handleOpenTierModal(tier)}
                              className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] cursor-pointer"
                            >
                              修改
                            </button>
                          </div>
                          <p className="text-[12px] text-[var(--color-text-secondary)] leading-relaxed">
                            {TIER_META[tier].desc}
                          </p>
                        </div>

                        <div className="pt-3 border-t border-[var(--color-border)] space-y-0.5">
                          <div className="text-[11.5px] text-[var(--color-text-muted)]">
                            {getProviderName(cfg.providerId)}
                          </div>
                          <div className="text-[12.5px] font-mono font-medium text-[var(--color-text)] truncate">
                            {cfg.model}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Block 3: 顾问 */}
              {(() => {
                const resolvedAdvisorProvider =
                  modelProviders.find((p) => p.id === modelOrchestration.advisor.providerId) ||
                  visibleProviderTabs[0] ||
                  modelProviders[0];
                const advisorModels =
                  resolvedAdvisorProvider?.models && resolvedAdvisorProvider.models.length > 0
                    ? resolvedAdvisorProvider.models
                    : ['claude-sonnet-4'];
                const resolvedAdvisorModel = advisorModels.includes(
                  modelOrchestration.advisor.model
                )
                  ? modelOrchestration.advisor.model
                  : advisorModels[0];

                return (
                  <section className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 space-y-4">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <h2 className="text-[14.5px] font-semibold text-[var(--color-text)]">
                          顾问
                        </h2>
                        <p className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                          在关键架构决策或高风险提交前进行二次审阅与风险提示
                        </p>
                      </div>
                      <KlausSwitch
                        checked={modelOrchestration.advisor.enabled}
                        testId="advisor-enable-switch"
                        ariaLabel="启用顾问"
                        onChange={(next) =>
                          setModelOrchestration((prev) => ({
                            ...prev,
                            advisor: {
                              enabled: next,
                              providerId: resolvedAdvisorProvider?.id || 'claude-code',
                              model: resolvedAdvisorModel,
                            },
                          }))
                        }
                      />
                    </div>

                    <div
                      className={`grid grid-cols-2 gap-4 transition-opacity ${
                        modelOrchestration.advisor.enabled
                          ? 'opacity-100'
                          : 'opacity-45 pointer-events-none'
                      }`}
                    >
                      <div>
                        <label className="block text-[12px] font-medium text-[var(--color-text-secondary)] mb-1">
                          来源
                        </label>
                        <CustomSelect
                          ariaLabel="顾问来源"
                          size="md"
                          className="w-full"
                          value={resolvedAdvisorProvider?.id || 'claude-code'}
                          options={modelProviders.map((p) => ({
                            value: p.id,
                            label: p.name,
                          }))}
                          onChange={(val) => {
                            const nextId = val as ModelProviderId;
                            const prov = modelProviders.find((p) => p.id === nextId);
                            setModelOrchestration((prev) => ({
                              ...prev,
                              advisor: {
                                ...prev.advisor,
                                providerId: nextId,
                                model: prov?.models[0] || prev.advisor.model || 'claude-sonnet-4',
                              },
                            }));
                          }}
                        />
                      </div>

                      <div>
                        <label className="block text-[12px] font-medium text-[var(--color-text-secondary)] mb-1">
                          模型
                        </label>
                        <CustomSelect
                          ariaLabel="顾问模型"
                          size="md"
                          className="w-full"
                          value={resolvedAdvisorModel}
                          options={advisorModels.map((m) => ({
                            value: m,
                            label: m,
                          }))}
                          onChange={(val) =>
                            setModelOrchestration((prev) => ({
                              ...prev,
                              advisor: {
                                ...prev.advisor,
                                model: val,
                              },
                            }))
                          }
                        />
                      </div>
                    </div>
                  </section>
                );
              })()}

              <p className="text-[12px] text-[var(--color-text-muted)] text-right">
                当前仅保存配置，尚未接入执行
              </p>
            </div>
          )}

          {/* 6. 预授权规则（合并联网开关） */}
          {effectiveTab === 'pre-auth' && (
            <div className="max-w-[800px] mx-auto space-y-6" data-testid="settings-section-pre-auth">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h1 className="text-[20px] font-semibold text-[var(--color-text)]">预授权规则</h1>
                  <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
                    定义各执行者触发哪些动作时需要暂停等待高危审批，遵循“防误写 + 高危审批 + 进程可回收”策略
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => navigateToEntity('inbox')}
                  className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] cursor-pointer shrink-0"
                >
                  查看待我决策
                </button>
              </div>

              <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
                {/* 联网检索权限（合并自原“联网”菜单） */}
                <div className="px-5 py-4 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium text-[var(--color-text)]">
                      允许执行者联网检索文档与依赖
                    </div>
                    <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                      开启后可在排查报错或查依赖版本时检索公开网页；关闭后策略引擎将拦截可识别的联网检索命令并触发高危审批（不作 OS 层断网隔离）
                    </div>
                  </div>
                  <KlausSwitch
                    checked={extSettings.webSearchEnabled}
                    onChange={(v) => {
                      updateExtSetting('webSearchEnabled', v);
                      addToast('联网策略已更新', v ? '允许可识别的联网检索命令' : '已拦截可识别的联网检索命令（高危审批兜底，非 OS 断网）');
                    }}
                    ariaLabel="允许执行者联网检索"
                    testId="pre-auth-web-search-switch"
                  />
                </div>

                {preAuthRules.map((rule) => (
                  <div
                    key={rule.id}
                    className="px-5 py-4 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-medium text-[var(--color-text)]">
                        {rule.title}
                      </div>
                      <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                        {rule.desc}
                      </div>
                    </div>
                    <CustomSelect
                      ariaLabel={rule.title}
                      size="sm"
                      align="right"
                      className="w-[116px] shrink-0"
                      value={rule.mode}
                      options={[
                        { value: '每次确认', label: '每次确认' },
                        { value: '自动放行', label: '自动放行' },
                        { value: '禁止', label: '禁止' },
                      ]}
                      onChange={(val) => {
                        const mode = val as '每次确认' | '自动放行' | '禁止';
                        setPreAuthRules((prev) =>
                          prev.map((r) => (r.id === rule.id ? { ...r, mode } : r))
                        );
                        addToast('预授权规则已更新', `${rule.title} → ${mode}`);
                      }}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 7. 关于与更新 */}
          {effectiveTab === 'about' && (
            <div className="max-w-[800px] mx-auto space-y-6" data-testid="settings-section-about">
              <div>
                <h1 className="text-[20px] font-semibold text-[var(--color-text)]">关于与更新</h1>
                <p className="text-[13px] text-[var(--color-text-secondary)] mt-1">
                  版本信息与运行架构说明
                </p>
              </div>

              <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <BrandLogo size={36} className="w-9 h-9" />
                    <div>
                      <div className="text-[15px] font-semibold text-[var(--color-text)]">
                        NexusAgent Workbench
                      </div>
                      <div className="text-[12px] font-mono text-[var(--color-text-secondary)]">
                        版本 v0.9.4-preview · 浏览器 + 本机后端架构
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      data-testid="reopen-onboarding-btn"
                      onClick={() => {
                        reopenOnboarding();
                        returnFromSettings();
                      }}
                      className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                      <span>重新打开首次启动引导</span>
                    </button>
                    <button
                      type="button"
                      disabled={isRealDataMode}
                      title={isRealDataMode ? '检查更新（未接入）' : undefined}
                      aria-label={isRealDataMode ? '检查更新（未接入）' : undefined}
                      onClick={() => {
                        if (isRealDataMode) return;
                        addToast('当前已是最新预览版', 'v0.9.4-preview（演示提示）');
                      }}
                      className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12.5px] font-medium text-[var(--color-text)] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      检查更新
                    </button>
                  </div>
                </div>

                <div className="pt-3 border-t border-[var(--color-border)] text-[12.5px] text-[var(--color-text-secondary)] space-y-1.5">
                  <div>• 基本产品单位：目标 → 任务 → 执行线程、审批与存证</div>
                  <div>• 本机目录接口默认仅监听 127.0.0.1，启用会话令牌与 Origin 校验</div>
                  <div>• 模型接入面向本机已有 Agent 与内置模型网关（Magpie）；自定义 API 密钥仅保存在本机后端，不写入前端存储</div>
                </div>
              </div>
            </div>
          )}

          {/* Developer Tabs (?dev=1) */}
          {devSpecsVisible && effectiveTab === 'api-contracts' && (
            <div className="max-w-[920px] mx-auto">
              <ApiContractsPanel onToast={addToast} />
            </div>
          )}

          {devSpecsVisible &&
            (effectiveTab === 'system-states' ||
              effectiveTab === 'dialogs-spec' ||
              effectiveTab === 'ui-spec') && (
              <div className="max-w-[800px] mx-auto space-y-4">
                <h1 className="text-[20px] font-semibold text-[var(--color-text)]">
                  {effectiveTab === 'system-states'
                    ? '状态规范 (开发者)'
                    : effectiveTab === 'dialogs-spec'
                    ? '对话框规范 (开发者)'
                    : 'UI 设计基准 (开发者)'}
                </h1>
                <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 text-[13px] text-[var(--color-text-secondary)] space-y-2">
                  <div>• 全站统一浅色 Codex 视觉语言，单页主黑按钮最多 1 个</div>
                  <div>• 桌面窗口最小宽度 1024px，顶栏单行 48px 不折行</div>
                  <div>• 全站统一词汇：目标、任务、执行者、审批、存证</div>
                </div>
              </div>
            )}

          {/* Extended Klaus Settings Tabs */}
          {(
            [
              'friends',
              'voice',
              'worktree',
              'desktop-pet',
              'import-data',
              'archived-chats',
              'multimodal',
              'web-search',
              'hooks',
              'dream',
              'browser-ext',
              'computer-use',
              'remote-control',
            ] as SettingsTabId[]
          ).includes(effectiveTab) && (
            <ExtendedSettingsTabView
              tab={effectiveTab}
              ext={extSettings}
              updateExt={updateExtSetting}
              modelProviders={modelProviders}
              addToast={addToast}
            />
          )}
        </main>
      </div>

      {/* Local Folder Browser Modal */}
      <LocalFolderModal isOpen={localFolderOpen} onClose={() => setLocalFolderOpen(false)} />

      {/* Tier Edit Modal */}
      {editingTier && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-6">
          <div
            data-testid="tier-edit-modal"
            className="w-full max-w-[420px] rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-[var(--color-text)]">
                修改子智能体档位 · {TIER_META[editingTier].label}
              </h3>
              <button
                type="button"
                onClick={() => setEditingTier(null)}
                aria-label="关闭"
                className="text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-[12px] font-medium text-[var(--color-text-secondary)] mb-1">
                  选择已配置的模型来源
                </label>
                <CustomSelect
                  ariaLabel="档位来源"
                  size="md"
                  className="w-full"
                  value={tierDraftProviderId}
                  options={modelProviders.map((p) => ({
                    value: p.id,
                    label: `${p.name}${
                      p.kind === 'subscription'
                        ? p.loggedIn === null || p.loggedIn === undefined
                          ? '（登录态未验证）'
                          : p.loggedIn
                          ? ''
                          : '（未登录）'
                        : p.configured
                        ? ''
                        : '（未启用）'
                    }`,
                  }))}
                  onChange={(val) => {
                    const nextId = val as ModelProviderId;
                    setTierDraftProviderId(nextId);
                    const prov = modelProviders.find((p) => p.id === nextId);
                    if (prov?.models[0]) setTierDraftModel(prov.models[0]);
                  }}
                />
              </div>

              <div>
                <label className="block text-[12px] font-medium text-[var(--color-text-secondary)] mb-1">
                  选择模型
                </label>
                <CustomSelect
                  ariaLabel="档位模型"
                  size="md"
                  className="w-full"
                  value={tierDraftModel}
                  options={(
                    modelProviders.find((p) => p.id === tierDraftProviderId)?.models || [
                      tierDraftModel || 'gpt-5.3-codex',
                    ]
                  ).map((m) => ({ value: m, label: m }))}
                  onChange={(val) => setTierDraftModel(val)}
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingTier(null)}
                className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] text-[12.5px] text-[var(--color-text)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                data-testid="tier-modal-save-btn"
                onClick={handleSaveTierModal}
                className="h-8 px-3.5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>保存</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Executor Slide-Over Drawer (Stage 6.2) */}
      {executorDrawerOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/35 flex justify-end"
          onClick={() => setExecutorDrawerOpen(false)}
        >
          <div
            data-testid="executor-drawer"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[400px] h-full bg-[var(--color-surface)] border-l border-[var(--color-border)] shadow-2xl flex flex-col"
          >
            <div className="px-5 py-4 border-b border-[var(--color-border)] flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-[var(--color-text)]">
                {editingExecutorId ? '编辑执行者' : '新建执行者'}
              </h3>
              <button
                type="button"
                onClick={() => setExecutorDrawerOpen(false)}
                aria-label="关闭抽屉"
                className="w-7 h-7 rounded-[6px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div>
                <label className="block text-[12.5px] font-medium text-[var(--color-text)] mb-1">
                  名称
                </label>
                <input
                  type="text"
                  data-testid="executor-name-input"
                  value={execNameDraft}
                  onChange={(e) => setExecNameDraft(e.target.value)}
                  placeholder="例如 Codex · 测试 / Claude Code · 文档"
                  className="w-full h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-text)]"
                />
              </div>

              <div>
                <label className="block text-[12.5px] font-medium text-[var(--color-text)] mb-1">
                  来源
                </label>
                <CustomSelect
                  ariaLabel="执行者来源"
                  size="md"
                  className="w-full"
                  value={execProviderDraft}
                  options={modelProviders.map((p) => ({
                    value: p.id,
                    label: p.name,
                  }))}
                  onChange={(val) => {
                    const nextId = val as ModelProviderId;
                    setExecProviderDraft(nextId);
                    const nextModels = getModelsForProvider(nextId);
                    if (nextModels[0]) setExecModelDraft(nextModels[0]);
                  }}
                />
              </div>

              <div>
                <label className="block text-[12.5px] font-medium text-[var(--color-text)] mb-1">
                  模型
                </label>
                <CustomSelect
                  ariaLabel="执行者模型"
                  size="md"
                  className="w-full"
                  value={execModelDraft}
                  options={
                    execModelOptions.length > 0
                      ? execModelOptions
                      : [{ value: execModelDraft || 'gpt-5.3-codex', label: execModelDraft || 'gpt-5.3-codex' }]
                  }
                  onChange={(val) => setExecModelDraft(val)}
                />
                {execProvider?.kind !== 'custom-api' &&
                  execGatewaySupport !== 'verified' &&
                  customModelOptions.length > 0 && (
                    <p
                      data-testid="executor-custom-gateway-hint"
                      className="text-[11.5px] text-[var(--color-text-muted)] mt-1.5 leading-relaxed"
                    >
                      自定义模型选项已置灰：{execProvider?.name || '当前 Agent'} 的自定义网关接入
                      {execGatewaySupport === 'no' ? '不受支持' : '未验证'}
                      {execProvider?.supportsCustomGatewayDetail
                        ? `（${execProvider.supportsCustomGatewayDetail}）`
                        : ''}
                      。
                    </p>
                  )}
              </div>

              <div>
                <label className="block text-[12.5px] font-medium text-[var(--color-text)] mb-1">
                  职责标签
                </label>
                <input
                  type="text"
                  data-testid="executor-role-input"
                  value={execRoleTagDraft}
                  onChange={(e) => setExecRoleTagDraft(e.target.value)}
                  placeholder="例如 代码实现与重构 / 回归测试与校验"
                  className="w-full h-9 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-text)]"
                />
              </div>

              <div>
                <label className="block text-[12.5px] font-medium text-[var(--color-text)] mb-1">
                  权限
                </label>
                <CustomSelect
                  ariaLabel="执行者权限"
                  size="md"
                  className="w-full"
                  value={execPermissionDraft}
                  options={[
                    { value: '只读', label: '只读（仅查阅与分析）' },
                    { value: '可写', label: '可写（工作区内读写与测试）' },
                    { value: '需审批', label: '需审批（写入与外发均需确认）' },
                  ]}
                  onChange={(val) => setExecPermissionDraft(val as ExecutorPermission)}
                />
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-[var(--color-border)] bg-[var(--color-panel)] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setExecutorDrawerOpen(false)}
                className="h-8 px-3 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[12.5px] text-[var(--color-text)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                data-testid="executor-save-btn"
                onClick={() => void handleSaveExecutor()}
                className="h-8 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium inline-flex items-center gap-1 cursor-pointer hover:opacity-90"
              >
                <Check className="w-3.5 h-3.5" />
                <span>保存</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
