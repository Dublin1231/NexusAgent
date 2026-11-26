import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
} from 'react';
import {
  ModuleId,
  SettingsTabId,
  AgentTabId,
  SystemStateMode,
  ProjectItem,
  Conversation,
  TaskNode,
  EvidenceFile,
  AgentRun,
  WorkflowItem,
  AgentConfig,
  ApprovalItem,
  NotificationItem,
  ToastItem,
  UserProfile,
  LocalExecutionMode,
  GoalDivisionMode,
  ModelProviderId,
  ModelProviderConfig,
  CustomModelVendor,
  ModelOrchestrationConfig,
  ExecutorConfig,
  AppearanceTheme,
  FontPreset,
  NavigationFocus,
  NavigateTarget,
} from '../types/platform';
import { generateNotionistAvatar } from '../utils/avatarGenerator';
import { nextTaskStatus, readDataMode, realApi, subscribeRealEvents, type RealApiError } from '../services/realDataApi';
import {
  INITIAL_PROJECTS,
  INITIAL_CONVERSATIONS,
  INITIAL_TASKS,
  INITIAL_EVIDENCE_FILES,
  INITIAL_RUNS,
  INITIAL_WORKFLOWS,
  INITIAL_AGENTS,
  INITIAL_APPROVALS,
  INITIAL_NOTIFICATIONS,
} from '../data/initialData';
import {
  createInitialModelProviders,
  createRealModelProviders,
  INITIAL_EXECUTORS,
} from '../data/agentCatalog';
import { buildRouterDispatchPlan } from '../utils/soloCompanyHelpers';
import { DIRECT_ASSISTANT_NAME } from '../utils/directThreadHelpers';
import {
  ACTIVE_PROJECT_STORAGE_KEY,
  applySplitSuggestionDecision,
  classifyGoal,
  getBudgetState,
  loadRecentProjectsFromStorage,
  readOnboardedFlag,
  resolveGoalSubmitStrategy,
  saveRecentProjectsToStorage,
  writeOnboardedFlag,
} from '../utils/workbenchHelpers';
import {
  generateCustomerReplyDraft,
  isCustomerReplyPrompt,
} from '../utils/customerDraftHelpers';

const INITIAL_MODEL_PROVIDERS: ModelProviderConfig[] = createInitialModelProviders();
const REAL_MODEL_PROVIDERS: ModelProviderConfig[] = createRealModelProviders();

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

export interface ConfirmDialogState {
  type: 'none' | 'delete_files' | 'publish_workflow' | 'terminate_run' | 'clear_memory' | 'remove_project';
  targetId?: string;
  title?: string;
  version?: string;
  changesCount?: number;
}

interface PlatformContextType {
  // Navigation & View state
  activeModule: ModuleId;
  setActiveModule: (m: ModuleId) => void;
  activeProjectId: string;
  setActiveProjectId: (id: string) => void;
  currentProject: ProjectItem;
  projects: ProjectItem[];
  createProject: (input: {
    name: string;
    projectType?: 'dev' | 'business';
    businessGoal?: string;
    directory: string;
    branch: string;
    candidateBranch?: string;
  }) => ProjectItem;
  updateProjectBranch: (projectId: string, branch: string) => void;
  openLocalProject: (project: ProjectItem, warning?: string) => void;
  removeProject: (projectId: string) => void;

  // Start Page, Goal Division & Local Mode
  isStartPage: boolean;
  setIsStartPage: (v: boolean) => void;
  localMode: LocalExecutionMode;
  setLocalMode: (m: LocalExecutionMode) => void;
  goalDivisionMode: GoalDivisionMode;
  setGoalDivisionMode: (m: GoalDivisionMode) => void;
  startNewChat: () => void;
  submitStartPagePrompt: (
    prompt: string,
    modelName?: string,
    autoDispatch?: boolean,
    divisionModeOverride?: GoalDivisionMode
  ) => Promise<void>;
  switchGoalToCollab: (convId: string) => void;
  respondToSplitSuggestion: (
    convId: string,
    messageId: string,
    decision: 'accept' | 'continue'
  ) => void;
  recordCustomerReplyEvidence: (
    convId: string,
    messageId: string,
    finalDraftText: string,
    customerMessage: string
  ) => void;
  discardCustomerReplyDraft: (convId: string, messageId: string) => void;
  previousModule: ModuleId;
  returnFromSettings: () => void;

  // Onboarding (Stage 6.3)
  showOnboarding: boolean;
  completeOnboarding: () => void;
  reopenOnboarding: () => void;

  // Model Providers, Executors & Orchestration (Stages 3 & 6)
  modelProviders: ModelProviderConfig[];
  activeProviderId: ModelProviderId;
  setActiveProviderId: (id: ModelProviderId) => void;
  selectedModel: string;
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
  executors: ExecutorConfig[];
  addExecutor: (input: Omit<ExecutorConfig, 'id' | 'version' | 'createdAt' | 'updatedAt'>) => Promise<ExecutorConfig | null>;
  updateExecutor: (id: string, patch: Partial<Omit<ExecutorConfig, 'id'>>) => Promise<boolean>;
  deleteExecutor: (id: string) => Promise<boolean>;
  modelOrchestration: ModelOrchestrationConfig;
  setModelOrchestration: React.Dispatch<React.SetStateAction<ModelOrchestrationConfig>>;

  // Sub-views & Selected Entities
  activeConversationId: string;
  setActiveConversationId: (id: string) => void;
  conversations: Conversation[];
  sendMessage: (
    convId: string,
    content: string,
    modelName?: string,
    mode?: 'router' | 'single' | 'multi',
    autoDispatch?: boolean
  ) => Promise<void>;
  confirmRouterDispatch: (convId: string, messageId: string) => void;
  createNewConversation: (mode?: 'router' | 'single' | 'multi', agentId?: string) => void;
  toggleConversationMode: (convId: string, mode: 'router' | 'single' | 'multi') => void;

  tasks: TaskNode[];
  activeTaskId: string;
  setActiveTaskId: (id: string) => void;
  createTaskFromInput: (text: string) => void;
  resolveBlockerTask: (taskId: string) => void;
  advanceTaskStatus: (taskId: string, targetStatus?: TaskNode['status']) => void;
  autoSimulateAllTasks: () => void;

  evidenceFiles: EvidenceFile[];
  activeEvidenceId: string;
  setActiveEvidenceId: (id: string) => void;
  verifyEvidence: (
    fileId: string,
    status: '已核验' | '待归档' | '驳回',
    note?: string,
    silentToast?: boolean
  ) => void;
  addEvidenceFile: (name: string, type: EvidenceFile['type'], taskTitle: string) => string;
  deleteEvidenceFile: (fileId: string) => void;
  registerOutputEvidence: (input: {
    name: string;
    type: EvidenceFile['type'];
    taskTitle: string;
    content?: string;
    existingEvidenceId?: string;
  }) => { added: boolean; evidenceId: string };

  runs: AgentRun[];
  activeRunId: string;
  setActiveRunId: (id: string) => void;
  togglePauseRun: (runId: string) => void;
  terminateRun: (runId: string, reason?: string) => void;
  sendRunInstruction: (runId: string, instruction: string) => void;
  saveRunStepAsEvidence: (runId: string, stepId: string) => void;

  workflows: WorkflowItem[];
  activeWorkflowId: string;
  setActiveWorkflowId: (id: string) => void;
  workflowSubView: 'center' | 'editor';
  setWorkflowSubView: (v: 'center' | 'editor') => void;
  createWorkflowDraft: (name: string, description: string, fromPresetId?: string, aiGenerated?: boolean) => void;
  updateWorkflowNode: (workflowId: string, nodeId: string, updates: Partial<WorkflowItem['nodes'][0]>) => void;
  deleteWorkflowNode: (workflowId: string, nodeId: string) => void;
  addWorkflowNode: (workflowId: string) => void;
  publishWorkflow: (workflowId: string) => void;

  agents: AgentConfig[];
  activeAgentId: string;
  setActiveAgentId: (id: string) => void;
  activeAgentTab: AgentTabId;
  setActiveAgentTab: (tab: AgentTabId) => void;
  agentSubView: 'detail' | 'table';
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

  activeSettingsTab: SettingsTabId;
  setActiveSettingsTab: (tab: SettingsTabId) => void;
  devSpecsVisible: boolean;
  setDevSpecsVisible: (v: boolean) => void;
  approvals: ApprovalItem[];
  activeApprovalId: string;
  setActiveApprovalId: (id: string) => void;
  handleApprovalAction: (approvalId: string, decision: '已批准' | '已拒绝' | '驳回') => void;
  /** 已驳回的审批由发起人修改后重新提交（OQ-14） */
  resubmitApproval: (approvalId: string) => void;
  /** real = 目标/任务/审批/存证读写后端；其余页面仍为演示数据 */
  isRealDataMode: boolean;

  // Daily Cost & Budget Visibility on Top Bar (默认空，未填时不触发 80%/100% 规则)
  dailyUsedRmb: number;
  dailyBudgetRmb: number | null;
  setDailyBudgetRmb: (budget: number | null) => Promise<boolean>;
  recordCostUsage: (costRmb: number) => void;
  isBudgetPaused: boolean;

  notifications: NotificationItem[];
  markAllNotificationsRead: () => void;
  handleNotificationClick: (notif: NotificationItem) => void;

  // Theme, Appearance, Font, Density & System States
  theme: 'light' | 'dark';
  setTheme: (t: 'light' | 'dark') => void;
  themePreference: 'light' | 'dark' | 'system';
  setThemePreference: (pref: 'light' | 'dark' | 'system') => void;
  appearanceTheme: AppearanceTheme;
  setAppearanceTheme: (preset: AppearanceTheme) => void;
  fontPreset: FontPreset;
  setFontPreset: (preset: FontPreset) => void;
  density: '标准' | '紧凑';
  setDensity: (d: '标准' | '紧凑') => void;
  systemStateMode: SystemStateMode;
  setSystemStateMode: (mode: SystemStateMode) => void;

  // Global Modals & Toasts
  isSearchOpen: boolean;
  setIsSearchOpen: (open: boolean) => void;
  isCreateAgentOpen: boolean;
  setIsCreateAgentOpen: (open: boolean) => void;
  createWorkflowModal: 'none' | 'choose' | 'ai';
  setCreateWorkflowModal: (m: 'none' | 'choose' | 'ai') => void;
  confirmDialog: ConfirmDialogState;
  setConfirmDialog: (d: ConfirmDialogState) => void;
  toasts: ToastItem[];
  addToast: (title: string, description?: string, type?: ToastItem['type']) => void;
  removeToast: (id: string) => void;

  // User Profile & Authentication
  currentUser: UserProfile;
  userAvatar: string;
  setUserAvatar: (avatar: string) => void;
  updateUserProfile: (patch: Partial<UserProfile>) => void;
  isUserProfileOpen: boolean;
  setIsUserProfileOpen: (open: boolean) => void;
  isAuthModalOpen: boolean;
  setIsAuthModalOpen: (open: boolean) => void;
  authModalMode: 'login' | 'register';
  setAuthModalMode: (mode: 'login' | 'register') => void;
  login: (email: string, name?: string, role?: string, teamTemplateName?: string) => void;
  register: (data: { email: string; name: string; password?: string; role?: string }) => void;
  logout: () => void;

  // Unified cross-module navigation & focus highlight
  navigationFocus: NavigationFocus | null;
  clearNavigationFocus: () => void;
  navigateTo: (target: NavigateTarget) => void;
  navigateToEntity: (module: ModuleId, entityId?: string, subTab?: string) => void;
}

/** real 模式尚未打开任何项目时的占位（不是演示数据，不会写入后端） */
const NO_PROJECT_PLACEHOLDER: ProjectItem = {
  id: '',
  name: '未打开项目',
  status: '需关注',
  branch: '无 Git',
  commit: '',
  candidateBranch: '无 Git',
  candidateCommit: '',
  updatedAt: '',
  directory: '',
  directory_path: null,
  isGit: false,
};

const PlatformContext = createContext<PlatformContextType | null>(null);

export const PlatformProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // 默认进入「对话」模块的目标优先起始页
  const [activeModuleState, setActiveModuleState] = useState<ModuleId>('chat');
  const [previousModule, setPreviousModule] = useState<ModuleId>('chat');
  const [isStartPage, setIsStartPage] = useState<boolean>(true);
  const [localMode, setLocalMode] = useState<LocalExecutionMode>('local');
  const [goalDivisionMode, setGoalDivisionMode] = useState<GoalDivisionMode>('auto');
  const [navigationFocus, setNavigationFocus] = useState<NavigationFocus | null>(null);

  const clearNavigationFocus = useCallback(() => {
    setNavigationFocus(null);
  }, []);

  const setActiveModule = useCallback((next: ModuleId) => {
    React.startTransition(() => {
      setActiveModuleState((curr) => {
        if (next === 'settings' && curr !== 'settings') {
          setPreviousModule(curr);
        }
        return next;
      });
    });
  }, []);

  const returnFromSettings = useCallback(() => {
    React.startTransition(() => {
      setActiveModuleState(previousModule === 'settings' ? 'chat' : previousModule);
    });
  }, [previousModule]);

  // real 模式首屏不渲染任何演示数据，等 bootstrap 返回
  const isRealModeAtBoot = React.useMemo(() => readDataMode() === 'real', []);
  const isRealMode = isRealModeAtBoot;
  const initialProjects = React.useMemo(
    () => (isRealModeAtBoot ? [] : loadRecentProjectsFromStorage(INITIAL_PROJECTS)),
    [isRealModeAtBoot]
  );
  const [projects, setProjects] = useState<ProjectItem[]>(initialProjects);
  const [activeProjectId, setActiveProjectIdState] = useState<string>(() => {
    try {
      const saved = window.localStorage?.getItem(ACTIVE_PROJECT_STORAGE_KEY);
      if (saved && initialProjects.some((p) => p.id === saved)) return saved;
    } catch {}
    return initialProjects[0]?.id || 'proj-cs';
  });

  const [modelProviders, setModelProviders] = useState<ModelProviderConfig[]>(
    isRealModeAtBoot ? REAL_MODEL_PROVIDERS : INITIAL_MODEL_PROVIDERS
  );
  const [activeProviderId, setActiveProviderIdState] = useState<ModelProviderId>('codex');
  const [selectedModel, setSelectedModel] = useState<string>('gpt-5.3-codex');
  const [executors, setExecutors] = useState<ExecutorConfig[]>(isRealModeAtBoot ? [] : INITIAL_EXECUTORS);
  const [modelOrchestration, setModelOrchestration] = useState<ModelOrchestrationConfig>(
    INITIAL_MODEL_ORCHESTRATION
  );

  // Onboarding: 仅在未完成引导且既无已配置来源也无项目时自动弹出（支持 ?autostart=1 跳过）
  const [showOnboarding, setShowOnboarding] = useState<boolean>(() => {
    try {
      if (typeof window !== 'undefined' && window.location.search.includes('autostart=1')) {
        return false;
      }
      if (readOnboardedFlag()) return false;
      const hasEnabledProvider = INITIAL_MODEL_PROVIDERS.some((p) => p.configured && p.enabled);
      const hasProject = initialProjects.length > 0;
      return !hasEnabledProvider && !hasProject;
    } catch {
      return false;
    }
  });

  const completeOnboarding = useCallback(() => {
    writeOnboardedFlag(true);
    setShowOnboarding(false);
  }, []);

  const reopenOnboarding = useCallback(() => {
    setShowOnboarding(true);
  }, []);

  const setActiveProviderId = useCallback(
    (id: ModelProviderId) => {
      setActiveProviderIdState(id);
      const found = modelProviders.find((p) => p.id === id);
      if (found && found.models.length > 0) {
        setSelectedModel(found.models[0]);
      }
    },
    [modelProviders]
  );

  const [conversations, setConversations] = useState<Conversation[]>(isRealModeAtBoot ? [] : INITIAL_CONVERSATIONS);
  const [activeConversationId, setActiveConversationId] = useState<string>('conv-3');

  const [tasks, setTasks] = useState<TaskNode[]>(isRealModeAtBoot ? [] : INITIAL_TASKS);
  const [activeTaskId, setActiveTaskId] = useState<string>('task-3a');

  const [evidenceFiles, setEvidenceFiles] = useState<EvidenceFile[]>(isRealModeAtBoot ? [] : INITIAL_EVIDENCE_FILES);
  const [activeEvidenceId, setActiveEvidenceId] = useState<string>('ev-5');

  const [runs, setRuns] = useState<AgentRun[]>(INITIAL_RUNS);
  const [activeRunId, setActiveRunId] = useState<string>('run-1');

  const [workflows, setWorkflows] = useState<WorkflowItem[]>(INITIAL_WORKFLOWS);
  const [activeWorkflowId, setActiveWorkflowId] = useState<string>('wf-1');
  const [workflowSubView, setWorkflowSubView] = useState<'center' | 'editor'>('center');

  const [agents, setAgents] = useState<AgentConfig[]>(INITIAL_AGENTS);
  const [activeAgentId, setActiveAgentId] = useState<string>('agent-arch');
  const [activeAgentTab, setActiveAgentTab] = useState<AgentTabId>('overview');
  const [agentSubView, setAgentSubView] = useState<'detail' | 'table'>('detail');

  const [activeSettingsTab, setActiveSettingsTab] = useState<SettingsTabId>('preferences');
  const [devSpecsVisible, setDevSpecsVisible] = useState<boolean>(() => {
    try {
      return window.location.search.includes('dev=1');
    } catch {
      return false;
    }
  });
  const [approvals, setApprovals] = useState<ApprovalItem[]>(isRealModeAtBoot ? [] : INITIAL_APPROVALS);
  const [activeApprovalId, setActiveApprovalId] = useState<string>('app-1');
  const [notifications, setNotifications] = useState<NotificationItem[]>(INITIAL_NOTIFICATIONS);

  // 今日已用成本与日预算（默认未填，不触发 80%/100% 规则；设置后 >=80% 提醒，>=100% 暂停）
  const [dailyUsedRmb, setDailyUsedRmb] = useState<number>(isRealModeAtBoot ? 0 : 18.4);
  const [dailyBudgetRmb, setDailyBudgetRmbState] = useState<number | null>(null);
  const budgetState = getBudgetState(dailyUsedRmb, dailyBudgetRmb);
  const isBudgetPaused = budgetState.isPaused;

  const recordCostUsage = useCallback((costRmb: number) => {
    if (isRealMode) return;
    setDailyUsedRmb((prev) => Number((prev + Math.max(0.01, costRmb)).toFixed(2)));
  }, [isRealMode]);

  useEffect(() => {
    saveRecentProjectsToStorage(projects);
    try {
      window.localStorage?.setItem(ACTIVE_PROJECT_STORAGE_KEY, activeProjectId);
    } catch {}
  }, [projects, activeProjectId]);

  const setActiveProjectId = useCallback(
    (id: string) => {
      setActiveProjectIdState(id);
      const targetProj = projects.find((p) => p.id === id);
      if (targetProj && targetProj.isGit === false) {
        setLocalMode('local');
      }
      const hasGoal = conversations.some((c) => c.projectId === id);
      if (!hasGoal) {
        setIsStartPage(true);
      }
    },
    [conversations, projects]
  );

  const [themePreference, setThemePreferenceState] = useState<'light' | 'dark' | 'system'>('light');
  const [theme, setThemeState] = useState<'light' | 'dark'>('light');
  const [appearanceTheme, setAppearanceThemeState] = useState<AppearanceTheme>(() => {
    try {
      const saved = localStorage.getItem('nexus_appearance_theme_v1');
      if (saved === 'ivory' || saved === 'ivory-clean' || saved === 'default') return saved;
    } catch {}
    return 'default';
  });
  const [fontPreset, setFontPresetState] = useState<FontPreset>(() => {
    try {
      const saved = localStorage.getItem('nexus_font_preset_v1');
      if (saved === 'claude-serif' || saved === 'default') return saved;
    } catch {}
    return 'default';
  });

  const setTheme = useCallback((t: 'light' | 'dark') => {
    setThemeState(t);
    setThemePreferenceState(t);
  }, []);
  const setThemePreference = useCallback((pref: 'light' | 'dark' | 'system') => {
    setThemePreferenceState(pref);
    if (pref === 'system') {
      const prefersDark =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-color-scheme: dark)').matches;
      setThemeState(prefersDark ? 'dark' : 'light');
    } else {
      setThemeState(pref);
    }
  }, []);
  const setAppearanceTheme = useCallback((preset: AppearanceTheme) => {
    setAppearanceThemeState(preset);
    try {
      localStorage.setItem('nexus_appearance_theme_v1', preset);
    } catch {}
    if (preset === 'ivory' || preset === 'ivory-clean') {
      setThemePreferenceState('light');
      setThemeState('light');
    }
  }, []);
  const setFontPreset = useCallback((preset: FontPreset) => {
    setFontPresetState(preset);
    try {
      localStorage.setItem('nexus_font_preset_v1', preset);
    } catch {}
  }, []);
  const [density, setDensity] = useState<'标准' | '紧凑'>('标准');
  const [systemStateMode, setSystemStateMode] = useState<SystemStateMode>('normal');

  const [isSearchOpen, setIsSearchOpen] = useState<boolean>(false);
  const [isCreateAgentOpen, setIsCreateAgentOpen] = useState<boolean>(false);
  const [createWorkflowModal, setCreateWorkflowModal] = useState<'none' | 'choose' | 'ai'>('none');
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState>({ type: 'none' });
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const addToast = useCallback((title: string, description?: string, type: ToastItem['type'] = 'success') => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-4), { id, title, description, type }]);
  }, []);

  // ===== M4：real 模式数据接入（只覆盖目标 / 任务 / 审批 / 存证四个领域）=====
  const realStateRef = useRef({ tasks, approvals, evidenceFiles, activeProjectId, activeProviderId, selectedModel, goalDivisionMode });
  realStateRef.current = { tasks, approvals, evidenceFiles, activeProjectId, activeProviderId, selectedModel, goalDivisionMode };

  const refreshRealSnapshot = useCallback(async () => {
    try {
      const [snap, providers, executorList, budgetStatus] = await Promise.all([
        realApi.bootstrap(),
        realApi.listModelProviders(),
        realApi.listExecutors(),
        realApi.getBudget(),
      ]);
      setProjects(snap.projects);
      setConversations(snap.conversations);
      setTasks(snap.tasks);
      setApprovals(snap.approvals);
      setEvidenceFiles(snap.evidenceFiles);
      setModelProviders(providers);
      setExecutors(executorList);
      setDailyUsedRmb(budgetStatus.usedRmb);
      setDailyBudgetRmbState(budgetStatus.dailyBudgetRmb);
      if (snap.projects.length > 0 && !snap.projects.some((p) => p.id === realStateRef.current.activeProjectId)) {
        setActiveProjectIdState(snap.projects[0].id);
      }
      if (providers.length > 0 && !providers.some((p) => p.id === realStateRef.current.activeProviderId)) {
        const fallback = providers.find((p) => p.configured && p.enabled) ?? providers[0];
        setActiveProviderIdState(fallback.id);
        if (fallback.models[0]) setSelectedModel(fallback.models[0]);
      }
    } catch (err) {
      addToast('读取后端数据失败', (err as RealApiError).message, 'danger');
    }
  }, [addToast]);

  useEffect(() => {
    if (!isRealMode) return;
    void refreshRealSnapshot();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeRealEvents(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void refreshRealSnapshot(), 120);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [isRealMode, refreshRealSnapshot]);

  const realAction = useCallback(
    async (fn: () => Promise<unknown>, okTitle: string, okDesc?: string): Promise<boolean> => {
      try {
        await fn();
        addToast(okTitle, okDesc);
        await refreshRealSnapshot();
        return true;
      } catch (err) {
        const e = err as RealApiError;
        addToast('操作未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
        await refreshRealSnapshot();
        return false;
      }
    },
    [addToast, refreshRealSnapshot]
  );

  const updateModelProvider = useCallback(
    (id: ModelProviderId, updater: (prev: ModelProviderConfig) => ModelProviderConfig) => {
      if (isRealMode) {
        addToast('模型来源状态未接入后端', 'real 模式只支持自定义厂商的读写，订阅登录态未接入', 'warning');
        return;
      }
      setModelProviders((prev) => prev.map((p) => (p.id === id ? updater(p) : p)));
    },
    [addToast, isRealMode]
  );

  const removeModelProvider = useCallback(
    (id: ModelProviderId) => {
      if (isRealMode) {
        addToast('模型来源状态未接入后端', '订阅来源的登录/登出尚未接入后端', 'warning');
        return;
      }
      setModelProviders((prev) => {
        const next = prev.map((p) =>
          p.id === id ? { ...p, configured: false, enabled: false, loggedIn: false } : p
        );
        const fallback = next.find((p) => p.configured && p.enabled);
        if (activeProviderId === id && fallback) {
          setActiveProviderIdState(fallback.id);
          if (fallback.models[0]) setSelectedModel(fallback.models[0]);
        }
        return next;
      });
    },
    [activeProviderId, addToast, isRealMode]
  );

  const addModelProvider = useCallback(
    (id: ModelProviderId) => {
      if (isRealMode) {
        addToast('模型来源启停未接入后端', 'real 模式不会在本地伪造启用状态', 'warning');
        return;
      }
      setModelProviders((prev) =>
        prev.map((p) => (p.id === id ? { ...p, configured: true, enabled: true } : p))
      );
    },
    [addToast, isRealMode]
  );

  const createModelVendor = useCallback(
    async (input: {
      name: string;
      protocol: CustomModelVendor['protocol'];
      baseUrl: string;
      models: string[];
      requiresKey: boolean;
      apiKey?: string;
    }): Promise<CustomModelVendor | null> => {
      if (isRealMode) {
        try {
          const vendor = await realApi.createModelProvider(input);
          await refreshRealSnapshot();
          addToast('已添加自定义 API', vendor.name);
          return vendor;
        } catch (err) {
          const e = err as RealApiError;
          addToast('添加自定义 API 未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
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
      setModelProviders((prev) =>
        prev.map((p) => {
          if (p.id !== 'custom-api') return p;
          const gatewayVendors = [...(p.gatewayVendors ?? []), vendor];
          return {
            ...p,
            gatewayVendors,
            models: gatewayVendors.flatMap((item) => item.models.map((model) => `${item.name}/${model}`)),
          };
        })
      );
      addToast('已添加自定义 API', vendor.name);
      return vendor;
    },
    [addToast, isRealMode, refreshRealSnapshot]
  );

  const deleteModelVendor = useCallback(
    async (id: string): Promise<boolean> => {
      if (isRealMode) {
        try {
          await realApi.deleteModelProvider(id);
          await refreshRealSnapshot();
          addToast('已删除厂商', '模型已从编排页移除', 'warning');
          return true;
        } catch (err) {
          const e = err as RealApiError;
          addToast('删除厂商未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
          return false;
        }
      }
      setModelProviders((prev) =>
        prev.map((p) => {
          if (p.id !== 'custom-api') return p;
          const gatewayVendors = (p.gatewayVendors ?? []).filter((item) => item.id !== id);
          return {
            ...p,
            gatewayVendors,
            models: gatewayVendors.flatMap((item) => item.models.map((model) => `${item.name}/${model}`)),
          };
        })
      );
      addToast('已删除厂商', '模型已从编排页移除', 'warning');
      return true;
    },
    [addToast, isRealMode, refreshRealSnapshot]
  );

  const addExecutor = useCallback(
    async (input: Omit<ExecutorConfig, 'id' | 'version' | 'createdAt' | 'updatedAt'>): Promise<ExecutorConfig | null> => {
      if (isRealMode) {
        try {
          const created = await realApi.createExecutor(input);
          await refreshRealSnapshot();
          addToast('已创建执行者', created.name);
          return created;
        } catch (err) {
          const e = err as RealApiError;
          addToast('创建执行者未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
          return null;
        }
      }
      const created: ExecutorConfig = {
        id: `exec-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        ...input,
      };
      setExecutors((prev) => [...prev, created]);
      return created;
    },
    [addToast, isRealMode, refreshRealSnapshot]
  );

  const updateExecutor = useCallback(
    async (id: string, patch: Partial<Omit<ExecutorConfig, 'id'>>): Promise<boolean> => {
      if (isRealMode) {
        const current = executors.find((e) => e.id === id);
        if (!current) {
          addToast('执行者不存在', '请刷新后重试', 'danger');
          return false;
        }
        try {
          await realApi.updateExecutor(id, patch, current.version ?? 1);
          await refreshRealSnapshot();
          addToast('执行者已更新', current.name);
          return true;
        } catch (err) {
          const e = err as RealApiError;
          addToast('更新执行者未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
          await refreshRealSnapshot();
          return false;
        }
      }
      setExecutors((prev) => prev.map((e) => (e.id === id ? { ...e, ...patch } : e)));
      return true;
    },
    [addToast, executors, isRealMode, refreshRealSnapshot]
  );

  const deleteExecutor = useCallback(
    async (id: string): Promise<boolean> => {
      if (isRealMode) {
        addToast('删除执行者未接入后端', '当前后端没有执行者删除接口，未在本地伪造删除', 'warning');
        return false;
      }
      setExecutors((prev) => prev.filter((e) => e.id !== id));
      return true;
    },
    [addToast, isRealMode]
  );

  const setDailyBudgetRmb = useCallback(
    async (budget: number | null): Promise<boolean> => {
      if (isRealMode) {
        try {
          const status = await realApi.setBudget(budget);
          setDailyBudgetRmbState(status.dailyBudgetRmb);
          setDailyUsedRmb(status.usedRmb);
          return true;
        } catch (err) {
          const e = err as RealApiError;
          addToast('保存预算未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
          return false;
        }
      }
      setDailyBudgetRmbState(budget);
      return true;
    },
    [addToast, isRealMode]
  );

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const [currentUser, setCurrentUser] = useState<UserProfile>(() => {
    try {
      const savedUser = localStorage.getItem('nexus_user_profile');
      if (savedUser) {
        return JSON.parse(savedUser);
      }
    } catch {}
    const initAvatar = generateNotionistAvatar('user-lead-developer-1');
    return {
      id: 'usr-1',
      name: '张三',
      email: 'zhangsan@example.com',
      role: '技术总监 / 超级管理员',
      department: '平台工程部',
      avatar: initAvatar,
      isLoggedIn: true,
      status: '在线',
      bio: '专注于复杂软件工程与多智能体协同架构设计。',
    };
  });

  const [isUserProfileOpen, setIsUserProfileOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'register'>('login');

  const userAvatar = currentUser.avatar;

  const setUserAvatar = useCallback((avatar: string) => {
    setCurrentUser((prev) => {
      const updated = { ...prev, avatar };
      try {
        localStorage.setItem('nexus_user_profile', JSON.stringify(updated));
        localStorage.setItem('nexus_user_avatar', avatar);
      } catch {}
      return updated;
    });
  }, []);

  const updateUserProfile = useCallback((patch: Partial<UserProfile>) => {
    setCurrentUser((prev) => {
      const updated = { ...prev, ...patch };
      try {
        localStorage.setItem('nexus_user_profile', JSON.stringify(updated));
      } catch {}
      return updated;
    });
  }, []);

  const login = useCallback(
    (email: string, name?: string, role?: string, teamTemplateName?: string) => {
      setCurrentUser((prev) => {
        const updated: UserProfile = {
          ...prev,
          email: email.trim() || 'founder@nexus-agent.dev',
          name: name?.trim() || (email.split('@')[0] || '一人公司主理人'),
          role: role || '主理人 (Founder)',
          teamTemplateName: teamTemplateName || prev.teamTemplateName || '全栈产品研发 AI 团队',
          isLoggedIn: true,
        };
        try {
          localStorage.setItem('nexus_user_profile', JSON.stringify(updated));
        } catch {}
        return updated;
      });
      setIsAuthModalOpen(false);
      setActiveModule('chat');
      setIsStartPage(true);
      addToast(
        '已进入 NexusAgent 工作台',
        teamTemplateName ? `已挂载模板「${teamTemplateName}」` : '已就绪，可直接选择本地项目开始'
      );
    },
    [addToast]
  );

  const register = useCallback(
    (data: { email: string; name: string; password?: string; role?: string }) => {
      const newAvatar = generateNotionistAvatar(`notion-user-${Date.now()}`);
      const newUser: UserProfile = {
        id: `usr-${Date.now()}`,
        name: data.name.trim() || '主理人',
        email: data.email.trim(),
        role: data.role || '主理人 (Founder)',
        department: '一人公司总部',
        teamTemplateName: '全栈产品研发 AI 团队',
        avatar: newAvatar,
        isLoggedIn: true,
      };
      setCurrentUser(newUser);
      try {
        localStorage.setItem('nexus_user_profile', JSON.stringify(newUser));
        localStorage.setItem('nexus_user_avatar', newAvatar);
      } catch {}
      setIsAuthModalOpen(false);
      setActiveModule('chat');
      setIsStartPage(true);
      addToast('账号创建成功', '已进入工作台起始页');
    },
    [addToast]
  );

  const logout = useCallback(() => {
    setCurrentUser((prev) => {
      const updated = { ...prev, isLoggedIn: false };
      try {
        localStorage.setItem('nexus_user_profile', JSON.stringify(updated));
      } catch {}
      return updated;
    });
    setIsUserProfileOpen(false);
    setIsAuthModalOpen(true);
    setAuthModalMode('login');
    addToast('已安全退出登录', '请重新登录或注册账号');
  }, [addToast]);

  // 主题切换瞬间抑制 transition-colors 滞后，确保按钮/顶栏标题与整页在同一帧同步切换，切换后立即恢复正常悬停过渡
  const themeSwitchRafRef = useRef<number | null>(null);
  const applyThemeDomMutation = useCallback((mutate: (root: HTMLElement) => void) => {
    const root = document.documentElement;
    if (themeSwitchRafRef.current !== null) {
      window.cancelAnimationFrame(themeSwitchRafRef.current);
      themeSwitchRafRef.current = null;
    }
    root.classList.add('theme-switching');
    mutate(root);
    // 强制在无过渡状态下完成样式重算，避免 transition-colors 触发 150ms 滞后插值
    void window.getComputedStyle(root).backgroundColor;
    themeSwitchRafRef.current = window.requestAnimationFrame(() => {
      themeSwitchRafRef.current = window.requestAnimationFrame(() => {
        root.classList.remove('theme-switching');
        themeSwitchRafRef.current = null;
      });
    });
  }, []);

  useEffect(() => {
    return () => {
      if (themeSwitchRafRef.current !== null) {
        window.cancelAnimationFrame(themeSwitchRafRef.current);
        themeSwitchRafRef.current = null;
      }
      document.documentElement.classList.remove('theme-switching');
    };
  }, []);

  // Sync dark class, appearance theme preset, and font preset on <html>
  useLayoutEffect(() => {
    applyThemeDomMutation((root) => {
      if (theme === 'dark') {
        root.classList.add('dark');
      } else {
        root.classList.remove('dark');
      }
    });
  }, [theme, applyThemeDomMutation]);

  useLayoutEffect(() => {
    applyThemeDomMutation((root) => {
      if (appearanceTheme === 'default') {
        delete root.dataset.themePreset;
      } else {
        root.dataset.themePreset = appearanceTheme;
      }
    });
  }, [appearanceTheme, applyThemeDomMutation]);

  useEffect(() => {
    const root = document.documentElement;
    if (fontPreset === 'default') {
      delete root.dataset.fontPreset;
    } else {
      root.dataset.fontPreset = fontPreset;
    }
  }, [fontPreset]);

  const startNewChat = useCallback(() => {
    setActiveModule('chat');
    setIsStartPage(true);
  }, []);

  // Global keyboard shortcuts: ⌘K / Ctrl+K (search), ⌘N / Ctrl+N (new chat), Esc (close modals)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsSearchOpen((prev) => !prev);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        startNewChat();
      } else if (e.key === 'Escape') {
        if (isSearchOpen) setIsSearchOpen(false);
        if (confirmDialog.type !== 'none') setConfirmDialog({ type: 'none' });
        if (isUserProfileOpen) setIsUserProfileOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSearchOpen, confirmDialog.type, isUserProfileOpen, startNewChat]);

  const currentProject = projects.find((p) => p.id === activeProjectId) || projects[0] || NO_PROJECT_PLACEHOLDER;

  const createProject = useCallback(
    (input: {
      name: string;
      projectType?: 'dev' | 'business';
      businessGoal?: string;
      directory: string;
      branch: string;
      candidateBranch?: string;
    }): ProjectItem => {
      const now = new Date();
      const updatedAt = `2026-10-31 ${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
      const pType = input.projectType || 'dev';
      const newProj: ProjectItem = {
        id: `proj-${Date.now()}`,
        name: input.name.trim(),
        projectType: pType,
        businessGoal: input.businessGoal?.trim(),
        status: '正常运行',
        branch: pType === 'business' ? '业务主线' : input.branch.trim() || 'main',
        commit: pType === 'business' ? 'biz-v1' : Math.random().toString(16).slice(2, 9),
        candidateBranch:
          pType === 'business'
            ? '阶段目标评审'
            : input.candidateBranch?.trim() || 'work/codex-space',
        candidateCommit: Math.random().toString(16).slice(2, 9),
        updatedAt,
        directory:
          pType === 'business'
            ? `business://${input.name.trim()}`
            : input.directory.trim() || `/workspace/${input.name.trim()}`,
      };
      setProjects((prev) => [newProj, ...prev]);
      setActiveProjectId(newProj.id);
      return newProj;
    },
    []
  );

  const updateProjectBranch = useCallback((projectId: string, branch: string) => {
    setProjects((prev) =>
      prev.map((p) => (p.id === projectId ? { ...p, branch } : p))
    );
  }, []);

  const openLocalProject = useCallback(
    (project: ProjectItem, warning?: string) => {
      setProjects((prev) => {
        const filtered = prev.filter((p) => p.directory !== project.directory && p.id !== project.id);
        return [project, ...filtered];
      });
      setActiveProjectIdState(project.id);
      if (project.isGit === false) {
        setLocalMode('local');
      }
      const hasGoal = conversations.some((c) => c.projectId === project.id);
      if (!hasGoal) {
        setIsStartPage(true);
      }
      if (warning) {
        addToast(`已打开 ${project.name}`, warning, 'warning');
      } else {
        addToast(`已切换项目 ${project.name}`, project.directory);
      }
    },
    [conversations, addToast]
  );

  const removeProject = useCallback(
    (projectId: string) => {
      setProjects((prev) => {
        if (prev.length <= 1) {
          addToast('至少保留一个工作区记录', '移除记录不会删除磁盘上的本地文件夹', 'warning');
          return prev;
        }
        const next = prev.filter((p) => p.id !== projectId);
        if (activeProjectId === projectId && next[0]) {
          setActiveProjectIdState(next[0].id);
        }
        addToast('已从最近项目移除', '仅移除工作台记录，磁盘文件未受影响');
        return next;
      });
    },
    [activeProjectId, addToast]
  );

  const confirmRouterDispatch = useCallback(
    (convId: string, messageId: string) => {
      let addedCost = 0.08;
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== convId) return c;
          return {
            ...c,
            messages: c.messages.map((m) => {
              if (m.id !== messageId || !m.routerDispatch) return m;
              addedCost = m.routerDispatch.totalEstimatedCostRmb;
              return {
                ...m,
                routerDispatch: {
                  ...m.routerDispatch,
                  dispatched: true,
                  steps: m.routerDispatch.steps.map((s, idx) => ({
                    ...s,
                    status: idx === 0 ? 'completed' : idx === 1 ? 'running' : 'pending',
                  })),
                },
              };
            }),
          };
        })
      );
      recordCostUsage(addedCost);
      addToast('已派发团队协作任务', `已计入今日用量 ¥${addedCost.toFixed(2)}`);
    },
    [recordCostUsage, addToast]
  );

  const sendMessage = useCallback(
    async (
      convId: string,
      content: string,
      modelName = 'GPT-4o',
      mode?: 'router' | 'single' | 'multi',
      autoDispatch = true
    ) => {
      if (!content.trim()) return;
      if (isBudgetPaused) {
        addToast('今日预算已达上限 · 已暂停', '请在设置中调高日预算后再发起新对话执行', 'danger');
        return;
      }
      const now = new Date();
      const nowStr = `${(now.getMonth() + 1).toString().padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')} ${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
      const userMsgId = `msg-${Date.now()}`;
      const replyId = `msg-reply-${Date.now() + 1}`;
      const effectiveMode = mode || 'router';

      // Insert User message first
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== convId) return c;
          return {
            ...c,
            mode: effectiveMode,
            updatedAt: '刚刚',
            messages: [
              ...c.messages,
              {
                id: userMsgId,
                senderType: 'user',
                timestamp: nowStr,
                content,
              },
            ],
          };
        })
      );

      // Attempt server Gemini call if available, or generate contextual agent response
      let aiText = '';
      let chatUnavailable = false;
      let chatUnavailableTitle = '对话后端未接入';
      let chatUnavailableText = '对话后端未接入。当前 real 模式尚未接入对话后端，本次消息未发送给任何模型。';
      let chatUnavailableToast = 'real 模式未接入对话后端，请使用目标 / 任务流程';
      try {
        const res = await fetch('/api/gemini/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: content,
            projectName: currentProject.name,
            model: modelName,
          }),
        });
        const data = await res.json().catch(() => null);
        if (res.ok) {
          if (data && data.reply) {
            aiText = data.reply;
          } else if (isRealMode) {
            chatUnavailable = true;
            chatUnavailableTitle = '对话后端未返回内容';
            chatUnavailableText = '对话后端未返回内容，未生成回复。当前 real 模式不会生成本地模拟回复。';
            chatUnavailableToast = 'real 模式不会生成本地模拟回复';
          }
        } else if (data?.code === 42201) {
          chatUnavailable = true;
        } else if (isRealMode) {
          chatUnavailable = true;
          chatUnavailableTitle = '对话请求失败';
          chatUnavailableText = `对话请求失败（HTTP ${res.status}），未生成回复。当前 real 模式不会生成本地模拟回复。`;
          chatUnavailableToast = 'real 模式不会生成本地模拟回复';
        }
      } catch {
        if (isRealMode) {
          chatUnavailable = true;
          chatUnavailableTitle = '对话请求失败';
          chatUnavailableText = '对话请求失败，未生成回复。当前 real 模式不会生成本地模拟回复。';
          chatUnavailableToast = 'real 模式不会生成本地模拟回复';
        }
      }

      if (chatUnavailable) {
        setConversations((prev) =>
          prev.map((c) => {
            if (c.id !== convId) return c;
            return {
              ...c,
              updatedAt: '刚刚',
              messages: [
                ...c.messages,
                {
                  id: replyId,
                  senderType: 'agent',
                  agentName: '系统提示',
                  timestamp: nowStr,
                  content: chatUnavailableText,
                },
              ],
            };
          })
        );
        addToast(chatUnavailableTitle, chatUnavailableToast, 'warning');
        return;
      }

      const projType = currentProject.projectType || 'dev';
      const dispatchPlan =
        effectiveMode === 'router'
          ? buildRouterDispatchPlan(content, modelName, projType, autoDispatch, executors)
          : undefined;

      if (dispatchPlan && autoDispatch) {
        recordCostUsage(dispatchPlan.totalEstimatedCostRmb);
      } else {
        recordCostUsage(0.04);
      }

      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== convId) return c;
          const activeExec = executors[0] || { id: 'exec-codex', name: 'Codex' };
          const isMentionClaude = content.includes('@Claude');
          const isMentionQA = content.includes('@测试');

          const responderName =
            effectiveMode === 'router'
              ? '团队协作调度'
              : effectiveMode === 'single'
              ? activeExec.name || DIRECT_ASSISTANT_NAME
              : isMentionClaude
              ? 'Claude Code'
              : isMentionQA
              ? 'Codex · 测试'
              : activeExec.name;

          const responderIcon =
            effectiveMode === 'router'
              ? 'architect'
              : isMentionClaude
              ? 'architect'
              : isMentionQA
              ? 'qa'
              : 'fe';

          const fallbackContent =
            effectiveMode === 'router'
              ? projType === 'business'
                ? `已完成业务目标分析与任务拆解：\n\n1. **业务目标对齐**：聚焦项目「${currentProject.name}」，已将需求拆解为策略规划、内容产出与合规核验三个阶段。\n2. **用量评估**：本轮团队协作预计消耗 \`${dispatchPlan?.totalEstimatedTokens} Tokens\`（约 \`¥${dispatchPlan?.totalEstimatedCostRmb.toFixed(2)}\`），已在下方展开派发流向卡片。\n3. **交付物沉淀**：各执行者完成后，产出方案将归档至存证中心供您核验。`
                : `已完成工程意图拆解与任务派发：\n\n1. **代码基线校验**：当前聚焦在 \`${currentProject.name}\` (\`${currentProject.branch} @ ${currentProject.commit}\`)。\n2. **执行者派发方案**：已将「${content.slice(0, 32)}」拆解派发给 \`Claude Code\`、\`Codex\` 与 \`Codex · 测试\`（详见上方派发卡片）。\n3. **用量估算**：本轮预计消耗 \`${dispatchPlan?.totalEstimatedTokens} Tokens\`（约 \`¥${dispatchPlan?.totalEstimatedCostRmb.toFixed(2)}\`）。`
              : effectiveMode === 'single'
              ? projType === 'business'
                ? `已结合工作区 **${currentProject.name}** 的业务上下文完成梳理：\n\n- 针对「${content.slice(0, 36)}」，已对齐当前目标与最近执行记录，可直接展开上方工作日志查看检索明细。`
                : `已检查工作区 **${currentProject.name}**（分支 \`${currentProject.branch}\`）的上下文与脚本输出：\n\n- 针对「${content.slice(0, 36)}」，核心检查均已完成且类型校验无异常。如需进一步修改代码或运行回归命令，请直接继续说明。`
              : `已收到指令并分析完毕：\n\n1. **项目上下文**：当前聚焦在 \`${currentProject.name}\`。\n2. **执行方案**：针对任务「${content.slice(0, 36)}...」，相关执行者协作链条已就绪。\n3. **存证留痕**：本轮执行记录已写入审计总线。`;

          const directToolCalls =
            projType === 'business'
              ? [
                  {
                    id: `tc-${Date.now()}`,
                    title: '读取 workspace-brief.md',
                    toolName: '文件读取',
                    duration: '0.4s',
                    status: 'completed' as const,
                    command: 'cat docs/workspace-brief.md',
                    output: `Workspace: ${currentProject.name}\nGoal: ${currentProject.businessGoal || '业务指标梳理与转化优化'}`,
                  },
                ]
              : [
                  {
                    id: `tc-read-${Date.now()}`,
                    title: '读取 package.json',
                    toolName: '文件读取',
                    duration: '0.3s',
                    status: 'completed' as const,
                    command: 'cat package.json',
                    output: '{\n  "name": "nexus-workspace",\n  "scripts": {\n    "typecheck": "tsc --noEmit",\n    "test": "vitest run"\n  }\n}',
                  },
                  {
                    id: `tc-cmd-${Date.now() + 1}`,
                    title: '检查工作区分支与类型状态',
                    toolName: 'Shell 沙箱',
                    duration: '1.1s',
                    status: 'completed' as const,
                    command: 'git status --short && pnpm typecheck',
                    output: `On branch ${currentProject.branch}\n✓ tsc --noEmit passed (0 errors)`,
                  },
                ];

          return {
            ...c,
            mode: effectiveMode,
            updatedAt: '刚刚',
            messages: [
              ...c.messages,
              {
                id: replyId,
                senderType: 'agent',
                agentId: activeExec.id,
                agentName: responderName,
                agentRoleIcon: responderIcon,
                timestamp: nowStr,
                reasoningSummary:
                  effectiveMode === 'router'
                    ? `团队协作拆解 · 预估消耗 ¥${(dispatchPlan?.totalEstimatedCostRmb || 0.08).toFixed(2)} · 拆解派发给 3 个执行者`
                    : effectiveMode === 'single'
                    ? `已读取工作区 ${currentProject.name} 上下文并校验当前状态。`
                    : `调用 ${modelName} 分析项目 ${currentProject.name}`,
                routerDispatch: dispatchPlan,
                content: aiText || fallbackContent,
                toolCallTimestamp: nowStr,
                durationSec: effectiveMode === 'single' ? 12 : undefined,
                toolCalls:
                  effectiveMode === 'single'
                    ? directToolCalls
                    : projType === 'business'
                    ? [
                        {
                          id: `tc-${Date.now()}`,
                          title: `检索 ${currentProject.name} 业务知识库与增长指标`,
                          toolName: '业务知识引擎',
                          duration: '0.8s',
                          status: 'completed',
                          command: 'nexus-kb query --project="business" --topK=5',
                          output: '✓ 已命中 5 份行业竞品基准与 Q4 渠道转化率历史样本',
                        },
                      ]
                    : [
                        {
                          id: `tc-${Date.now()}`,
                          title: `检查 ${currentProject.name} 代码仓库状态`,
                          toolName: '代码检视器',
                          duration: '1.1s',
                          status: 'completed',
                          command: 'git status --short && pnpm typecheck',
                          output: 'M src/components/ChatPanel.tsx\nM src/routes/chat.ts\n✓ tsc --noEmit passed (0 errors)',
                        },
                      ],
              },
            ],
          };
        })
      );
      addToast(
        effectiveMode === 'router'
          ? '已生成目标拆解方案'
          : effectiveMode === 'single'
          ? `${executors[0]?.name || DIRECT_ASSISTANT_NAME} 已响应`
          : '执行者已响应',
        `模型 ${modelName} 处理完毕`
      );
    },
    [executors, currentProject, isBudgetPaused, recordCostUsage, addToast, isRealMode]
  );

  const submitStartPagePrompt = useCallback(
    async (
      prompt: string,
      modelName = selectedModel,
      autoDispatch = true,
      divisionModeOverride?: GoalDivisionMode
    ) => {
      const trimmed = prompt.trim();
      if (!trimmed) return;
      if (isRealMode) {
        const st = realStateRef.current;
        try {
          const out = await realApi.createGoal({
            projectId: st.activeProjectId,
            prompt: trimmed,
            divisionMode: divisionModeOverride ?? st.goalDivisionMode,
            providerId: st.activeProviderId,
            model: modelName,
            autoDispatch,
          });
          await refreshRealSnapshot();
          setActiveConversationId(out.goal.id);
          setIsStartPage(false);
          setActiveModule('chat');
        } catch (err) {
          const e = err as RealApiError;
          addToast('创建目标未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
        }
        return;
      }
      if (isBudgetPaused) {
        addToast('今日预算已达上限 · 已暂停', '请在设置 → 偏好设置调整每日预算后继续', 'danger');
        return;
      }

      const id = `conv-${Date.now()}`;
      const title = trimmed.length > 28 ? `${trimmed.slice(0, 28)}…` : trimmed;
      const now = new Date();
      const nowStr = `${(now.getMonth() + 1).toString().padStart(2, '0')}-${now
        .getDate()
        .toString()
        .padStart(2, '0')} ${now.getHours().toString().padStart(2, '0')}:${now
        .getMinutes()
        .toString()
        .padStart(2, '0')}`;
      const primaryExecutor = executors[0] || { id: 'exec-codex', name: 'Codex' };

      // 阶段 7：起草客户回复专用目标模板（固定独立完成，永不自动发送，生成带依据草稿卡）
      if (isCustomerReplyPrompt(trimmed)) {
        const draft = generateCustomerReplyDraft(trimmed);
        const taskId = `task-reply-${Date.now()}`;
        const replyTask: TaskNode = {
          id: taskId,
          number: `${tasks.length + 1}.`,
          title: `起草客户回复：${draft.customerMessage.slice(0, 18)}`,
          description: '独立完成起草客户回复草稿（人工复核复制，不自动发送）',
          goalTitle: '起草客户回复',
          status: '待审批',
          ownerId: primaryExecutor.id,
          ownerName: primaryExecutor.name,
          branch: currentProject.isGit === false ? '无 Git' : currentProject.branch || 'main',
          startedAt: '刚刚',
          duration: '约 10s',
          progress: 90,
          fileCount: 1,
          primaryFile: '客户回复草稿.md',
          additions: 0,
          deletions: 0,
          latestCommitMsg: '已生成带依据的客户回复草稿',
          latestCommitHash: currentProject.commit || 'HEAD',
          latestCommitTime: '刚刚',
          nextStep: '人工核对草稿后点击「复制回复」归档存证',
          notes: draft.sensitiveMatches.length > 0 ? `命中敏感词：${draft.sensitiveMatches.join('、')}` : '常规售后回复草稿',
          dependencies: [],
        };
        setTasks((prev) => [replyTask, ...prev]);

        const replyConv: Conversation = {
          id,
          projectId: activeProjectId,
          title: `起草客户回复 · ${draft.customerMessage.slice(0, 14)}`,
          subtitle: '独立完成 · 仅生成草稿，不会自动发送',
          pinned: false,
          updatedAt: '刚刚',
          mode: 'single',
          goalKind: 'single',
          goalAutoClassified: false,
          goalTaskIds: [taskId],
          primaryAgentId: primaryExecutor.id,
          threadStatus: 'idle',
          messages: [
            {
              id: `msg-u-${Date.now()}`,
              senderType: 'user',
              timestamp: nowStr,
              content: trimmed,
            },
            {
              id: `msg-draft-${Date.now() + 1}`,
              senderType: 'agent',
              agentId: primaryExecutor.id,
              agentName: primaryExecutor.name,
              timestamp: nowStr,
              reasoningSummary:
                draft.sensitiveMatches.length > 0
                  ? `已按规范起草回复，检测到敏感词（${draft.sensitiveMatches.join('、')}），建议人工确认后再复制使用。`
                  : '已结合项目演示规范起草回复草稿，供人工审阅复制。',
              content: '已为您整理回复草稿与参考依据，请审阅后再决定是否复制使用：',
              customerReplyDraft: draft,
              durationSec: 4,
            },
          ],
        };

        setConversations((prev) => [replyConv, ...prev]);
        setActiveConversationId(id);
        setIsStartPage(false);
        setActiveModule('chat');
        recordCostUsage(0.02);
        addToast(
          '已生成客户回复草稿',
          draft.sensitiveMatches.length > 0
            ? '命中敏感词，请人工确认后再复制（不会自动发送）'
            : '仅生成草稿，不会自动发送'
        );
        return;
      }

      const modeChoice = divisionModeOverride ?? goalDivisionMode;
      const classification = classifyGoal(trimmed, { isGit: currentProject.isGit });
      const strategy = resolveGoalSubmitStrategy(modeChoice, classification);

      // 显式选择「团队协作」：直接拆分并进入目标视图
      if (strategy === 'direct_collab') {
        const dispatchPlan = buildRouterDispatchPlan(
          trimmed,
          modelName,
          currentProject.projectType || 'dev',
          autoDispatch,
          executors
        );
        const createdTaskIds: string[] = [];
        const newTasks: TaskNode[] = dispatchPlan.steps.map((step, idx) => {
          const tid = `task-goal-${Date.now()}-${idx + 1}`;
          createdTaskIds.push(tid);
          return {
            id: tid,
            number: `${tasks.length + idx + 1}.`,
            title: step.taskSummary,
            description: `目标「${title}」团队协作拆解子任务`,
            goalTitle: title,
            status: idx === 0 ? '进行中' : idx === 1 ? '待开始' : '待审批',
            ownerId: step.agentId,
            ownerName: step.agentName,
            branch: currentProject.isGit === false ? '无 Git' : currentProject.branch || 'main',
            startedAt: '刚刚',
            duration: idx === 0 ? '约 15m' : '待排期',
            progress: idx === 0 ? 35 : 0,
            fileCount: idx === 0 ? 2 : 0,
            primaryFile: idx === 0 ? 'src/index.ts' : '待产出',
            additions: idx === 0 ? 24 : 0,
            deletions: idx === 0 ? 6 : 0,
            latestCommitMsg: step.taskSummary,
            latestCommitHash: currentProject.commit || 'HEAD',
            latestCommitTime: '刚刚',
            nextStep: '等待执行者产出并提交验收',
            notes: step.taskSummary,
            dependencies: idx === 0 ? [] : [createdTaskIds[idx - 1]],
          };
        });

        setTasks((prev) => [...newTasks, ...prev]);

        const newGoal: Conversation = {
          id,
          projectId: activeProjectId,
          title,
          subtitle: `已拆成 ${newTasks.length} 个任务 · ${dispatchPlan.steps.length} 个执行者`,
          pinned: false,
          updatedAt: '刚刚',
          mode: 'router',
          goalKind: 'collab',
          goalAutoClassified: false,
          goalTaskIds: createdTaskIds,
          primaryAgentId: primaryExecutor.id,
          threadStatus: 'running',
          messages: [
            {
              id: `msg-u-${Date.now()}`,
              senderType: 'user',
              timestamp: nowStr,
              content: trimmed,
            },
            {
              id: `msg-g-${Date.now() + 1}`,
              senderType: 'agent',
              agentId: primaryExecutor.id,
              agentName: '团队协作调度',
              timestamp: nowStr,
              content: `已将目标「${title}」拆解为 ${newTasks.length} 项子任务并分配至对应执行者。`,
              routerDispatch: dispatchPlan,
            },
          ],
        };

        setConversations((prev) => [newGoal, ...prev]);
        setActiveConversationId(id);
        setIsStartPage(false);
        setActiveModule('chat');
        recordCostUsage(dispatchPlan.totalEstimatedCostRmb);
        addToast('已按团队协作拆解', '已进入目标视图查看任务与待决策事项');
        return;
      }

      // 「自动」遇复杂任务（先出拆分建议卡，不直接拆）或「独立完成」：
      // 先创建 1 个任务，以独立完成模式进入线程页
      const taskId = `task-single-${Date.now()}`;
      const singleTask: TaskNode = {
        id: taskId,
        number: `${tasks.length + 1}.`,
        title,
        description: trimmed,
        goalTitle: title,
        status: '进行中',
        ownerId: primaryExecutor.id,
        ownerName: primaryExecutor.name,
        branch: currentProject.isGit === false ? '无 Git' : currentProject.branch || 'main',
        startedAt: '刚刚',
        duration: '进行中',
        progress: 20,
        fileCount: 1,
        primaryFile: 'README.md',
        additions: 4,
        deletions: 2,
        latestCommitMsg: title,
        latestCommitHash: currentProject.commit || 'HEAD',
        latestCommitTime: '刚刚',
        nextStep: '等待执行者输出改动',
        notes: trimmed,
        dependencies: [],
      };
      setTasks((prev) => [singleTask, ...prev]);

      if (strategy === 'single_with_split_suggestion') {
        const previewPlan = buildRouterDispatchPlan(
          trimmed,
          modelName,
          currentProject.projectType || 'dev',
          false,
          executors
        );
        const stepCount = previewPlan.steps.length;
        const uniqueExecCount = new Set(previewPlan.steps.map((s) => s.agentName)).size || stepCount;

        const suggestedConv: Conversation = {
          id,
          projectId: activeProjectId,
          title,
          subtitle: '已先由 1 个执行者开始 · 等待确认是否拆分',
          pinned: false,
          updatedAt: '刚刚',
          mode: 'single',
          goalKind: 'single',
          goalAutoClassified: true,
          goalTaskIds: [taskId],
          primaryAgentId: primaryExecutor.id,
          threadStatus: 'idle',
          messages: [
            {
              id: `msg-u-${Date.now()}`,
              senderType: 'user',
              timestamp: nowStr,
              content: trimmed,
            },
            {
              id: `msg-suggest-${Date.now() + 1}`,
              senderType: 'agent',
              agentId: primaryExecutor.id,
              agentName: primaryExecutor.name,
              timestamp: nowStr,
              reasoningSummary: `已先由 ${primaryExecutor.name} 独立开始处理；${classification.reason}，如需多执行者并行可点击下方同意拆分。`,
              content: `我已先以**独立完成**方式接手「${title}」并检查工作区 **${currentProject.name}** 上下文。由于该目标涉及多个阶段，下方给出团队协作拆分建议，请确认是否拆分：`,
              splitSuggestion: {
                id: `split-${Date.now()}`,
                taskCount: stepCount,
                executorCount: uniqueExecCount,
                usageMultiplier: stepCount,
                reason: classification.reason,
                proposedPlan: previewPlan,
                status: 'pending',
              },
              durationSec: 6,
            },
          ],
        };

        setConversations((prev) => [suggestedConv, ...prev]);
        setActiveConversationId(id);
        setIsStartPage(false);
        setActiveModule('chat');
        recordCostUsage(0.04);
        addToast(
          '已先按独立完成启动，并生成拆分建议',
          `任务较大，可在对话中确认是否拆成 ${stepCount} 个任务`
        );
        return;
      }

      const newConv: Conversation = {
        id,
        projectId: activeProjectId,
        title,
        pinned: false,
        updatedAt: '刚刚',
        mode: 'single',
        goalKind: 'single',
        goalAutoClassified: modeChoice === 'auto',
        goalTaskIds: [taskId],
        primaryAgentId: primaryExecutor.id,
        threadStatus: 'idle',
        messages: [],
      };
      setConversations((prev) => [newConv, ...prev]);
      setActiveConversationId(id);
      setIsStartPage(false);
      setActiveModule('chat');
      await sendMessage(id, trimmed, modelName, 'single', autoDispatch);
    },
    [
      activeProjectId,
      currentProject,
      executors,
      goalDivisionMode,
      isBudgetPaused,
      selectedModel,
      tasks.length,
      addToast,
      recordCostUsage,
      sendMessage,
      setActiveModule,
    ]
  );

  const respondToSplitSuggestion = useCallback(
    (convId: string, messageId: string, decision: 'accept' | 'continue') => {
      const target = conversations.find((c) => c.id === convId);
      if (!target) return;
      const targetMsg = target.messages.find((m) => m.id === messageId);
      if (!targetMsg?.splitSuggestion || targetMsg.splitSuggestion.status !== 'pending') return;
      if (isRealMode) {
        const suggestionId = targetMsg.splitSuggestion.id;
        void realAction(
          () => realApi.decideSplit(convId, { decision, suggestionId }),
          decision === 'accept' ? '已确认拆分' : '已选择继续独立完成',
          decision === 'accept' ? '任务已创建；尚未接入真实执行者，任务处于待开始' : undefined
        );
        return;
      }

      const outcome = applySplitSuggestionDecision(targetMsg.splitSuggestion, decision);

      if (outcome.shouldSplitTasks) {
        const dispatchPlan = {
          ...targetMsg.splitSuggestion.proposedPlan,
          dispatched: true,
          steps: targetMsg.splitSuggestion.proposedPlan.steps.map((s, idx) => ({
            ...s,
            status: (idx === 0 ? 'running' : 'pending') as 'running' | 'pending',
          })),
        };
        const createdTaskIds: string[] = [];
        const newTasks: TaskNode[] = dispatchPlan.steps.map((step, idx) => {
          const tid = `task-split-${Date.now()}-${idx + 1}`;
          createdTaskIds.push(tid);
          return {
            id: tid,
            number: `${tasks.length + idx + 1}.`,
            title: step.taskSummary,
            description: `由目标「${target.title}」确认拆分生成`,
            goalTitle: target.title,
            status: idx === 0 ? '进行中' : '待开始',
            ownerId: step.agentId,
            ownerName: step.agentName,
            branch: currentProject.isGit === false ? '无 Git' : currentProject.branch || 'main',
            startedAt: '刚刚',
            duration: '约 15m',
            progress: idx === 0 ? 30 : 0,
            fileCount: 0,
            primaryFile: '待产出',
            additions: 0,
            deletions: 0,
            latestCommitMsg: step.taskSummary,
            latestCommitHash: currentProject.commit || 'HEAD',
            latestCommitTime: '刚刚',
            nextStep: '等待执行者接手',
            notes: step.taskSummary,
            dependencies: idx === 0 ? [] : [createdTaskIds[idx - 1]],
          };
        });

        setTasks((prev) => [...newTasks, ...prev]);
        setConversations((prev) =>
          prev.map((c) => {
            if (c.id !== convId) return c;
            return {
              ...c,
              mode: 'router',
              goalKind: 'collab',
              goalTaskIds: [...(c.goalTaskIds || []), ...createdTaskIds],
              subtitle: `已拆成 ${createdTaskIds.length} 个任务 · ${dispatchPlan.steps.length} 个执行者`,
              messages: [
                ...c.messages.map((m) =>
                  m.id === messageId
                    ? { ...m, splitSuggestion: outcome.updatedSuggestion }
                    : m
                ),
                {
                  id: `msg-split-ok-${Date.now()}`,
                  senderType: 'agent',
                  agentName: '团队协作调度',
                  timestamp: '刚刚',
                  content: `已确认拆分为 ${createdTaskIds.length} 项任务并进入团队协作目标视图。`,
                  routerDispatch: dispatchPlan,
                },
              ],
            };
          })
        );
        recordCostUsage(dispatchPlan.totalEstimatedCostRmb);
        addToast('已同意拆分并转为团队协作', `已生成 ${createdTaskIds.length} 项子任务`);
        return;
      }

      // 继续独立完成：关闭建议卡、收起上方拆分提示句，且本目标不再提示
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== convId) return c;
          return {
            ...c,
            splitSuggestionDismissed: true,
            subtitle: '独立完成',
            messages: c.messages.map((m) =>
              m.id === messageId
                ? {
                    ...m,
                    reasoningSummary: `已由 ${m.agentName || '当前执行者'} 继续以独立完成方式推进处理。`,
                    content: `我已继续以**独立完成**方式推进「${c.title}」，不再拆分为团队协作任务。`,
                    splitSuggestion: outcome.updatedSuggestion,
                  }
                : m
            ),
          };
        })
      );
      addToast('已继续独立完成', '本目标不再弹出拆分建议');
    },
    [conversations, currentProject, tasks.length, recordCostUsage, addToast]
  );

  const recordCustomerReplyEvidence = useCallback(
    (convId: string, messageId: string, finalDraftText: string, customerMessage: string) => {
      const now = new Date();
      const stamp = `${(now.getMonth() + 1).toString().padStart(2, '0')}-${now
        .getDate()
        .toString()
        .padStart(2, '0')} ${now.getHours().toString().padStart(2, '0')}:${now
        .getMinutes()
        .toString()
        .padStart(2, '0')}`;
      const evId = `ev-reply-${Date.now()}`;
      const snippet = (customerMessage || '客户咨询').slice(0, 14);
      const newEvidence: EvidenceFile = {
        id: evId,
        name: `客户回复草稿-${snippet}.md`,
        size: `${Math.max(1, Math.ceil(finalDraftText.length / 512))} KB`,
        type: '客户回复',
        taskGroup: '客户回复草稿',
        taskGroupCompleteness: '1/1',
        taskId: convId,
        taskTitle: `起草客户回复：${snippet}`,
        submitter: executors[0]?.name || 'Codex',
        updatedAt: stamp,
        status: '已核验',
        branch: currentProject.isGit === false ? '无 Git' : currentProject.branch || 'main',
        commit: currentProject.commit || 'HEAD',
        hash: `${Date.now().toString(16)}${'a7c9e2f14b8d0635'.repeat(3)}`.slice(0, 64),
        previewContent: `# 客户回复草稿（已人工复制）\n\n## 客户原消息\n${customerMessage}\n\n## 最终复制回复\n${finalDraftText}\n\n---\n> 说明：本平台仅生成草稿，由操作者人工核对并手动复制，未自动对外发送。`,
        chain: [
          { id: 'c1', title: '收到客户消息', description: `原文摘要：${snippet}`, timestamp: stamp, status: 'completed' },
          { id: 'c2', title: '生成带依据草稿', description: '按项目演示规范起草回复并完成敏感词规则校验', timestamp: stamp, status: 'completed' },
          { id: 'c3', title: '人工复核并复制', description: '已复制到剪贴板并写入存证记录（未自动发送）', timestamp: stamp, status: 'completed' },
        ],
      };

      setEvidenceFiles((prev) => [newEvidence, ...prev]);
      setActiveEvidenceId(evId);
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== convId) return c;
          return {
            ...c,
            messages: c.messages.map((m) =>
              m.id === messageId && m.customerReplyDraft
                ? {
                    ...m,
                    customerReplyDraft: {
                      ...m.customerReplyDraft,
                      draftText: finalDraftText,
                      status: 'copied',
                      evidenceId: evId,
                    },
                  }
                : m
            ),
          };
        })
      );
      addToast('已复制回复并写入存证', '可在左侧「存证 → 客户回复」中查看记录');
    },
    [currentProject, executors, addToast]
  );

  const discardCustomerReplyDraft = useCallback(
    (convId: string, messageId: string) => {
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== convId) return c;
          return {
            ...c,
            messages: c.messages.map((m) =>
              m.id === messageId && m.customerReplyDraft
                ? {
                    ...m,
                    customerReplyDraft: {
                      ...m.customerReplyDraft,
                      status: 'discarded',
                    },
                  }
                : m
            ),
          };
        })
      );
      addToast('已丢弃回复草稿', '不会发送或写入存证', 'warning');
    },
    [addToast]
  );

  const switchGoalToCollab = useCallback(
    (convId: string) => {
      const target = conversations.find((c) => c.id === convId);
      if (!target) return;
      const firstUserText =
        target.messages.find((m) => m.senderType === 'user')?.content || target.title;
      const dispatchPlan = buildRouterDispatchPlan(
        firstUserText,
        selectedModel,
        currentProject.projectType || 'dev',
        true,
        executors
      );
      const createdTaskIds: string[] = [];
      const newTasks: TaskNode[] = dispatchPlan.steps.map((step, idx) => {
        const tid = `task-upgrade-${Date.now()}-${idx + 1}`;
        createdTaskIds.push(tid);
        return {
          id: tid,
          number: `${tasks.length + idx + 1}.`,
          title: step.taskSummary,
          description: `由目标「${target.title}」转为团队协作拆分`,
          goalTitle: target.title,
          status: idx === 0 ? '进行中' : '待开始',
          ownerId: step.agentId,
          ownerName: step.agentName,
          branch: currentProject.isGit === false ? '无 Git' : currentProject.branch || 'main',
          startedAt: '刚刚',
          duration: '约 15m',
          progress: idx === 0 ? 30 : 0,
          fileCount: 0,
          primaryFile: '待产出',
          additions: 0,
          deletions: 0,
          latestCommitMsg: step.taskSummary,
          latestCommitHash: currentProject.commit || 'HEAD',
          latestCommitTime: '刚刚',
          nextStep: '等待执行者接手',
          notes: step.taskSummary,
          dependencies: idx === 0 ? [] : [createdTaskIds[idx - 1]],
        };
      });
      setTasks((prev) => [...newTasks, ...prev]);
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== convId) return c;
          return {
            ...c,
            mode: 'router',
            goalKind: 'collab',
            goalTaskIds: [...(c.goalTaskIds || []), ...createdTaskIds],
            subtitle: `已拆成 ${createdTaskIds.length} 个任务 · ${dispatchPlan.steps.length} 个执行者`,
            messages: [
              ...c.messages,
              {
                id: `msg-collab-${Date.now()}`,
                senderType: 'agent',
                agentName: '团队协作调度',
                timestamp: '刚刚',
                content: `已将该目标切换为团队协作模式，并拆分为 ${createdTaskIds.length} 项子任务。`,
                routerDispatch: dispatchPlan,
              },
            ],
          };
        })
      );
      addToast('已转为团队协作目标', '可在目标视图中查看拆分任务与审批进度');
    },
    [conversations, currentProject, executors, selectedModel, tasks.length, addToast]
  );

  const createNewConversation = useCallback(
    (mode: 'router' | 'single' | 'multi' = 'router', agentId = 'exec-codex') => {
      const id = `conv-${Date.now()}`;
      const primaryExec = executors[0] || { id: 'exec-codex', name: 'Codex' };
      const newConv: Conversation = {
        id,
        projectId: activeProjectId,
        title:
          mode === 'router'
            ? '团队协作任务拆解'
            : mode === 'multi'
            ? '多执行者联调会话'
            : '新对话',
        subtitle:
          mode === 'router'
            ? '交代目标后，拆成多个任务分配给执行者团队协作'
            : mode === 'multi'
            ? 'Claude Code、Codex、Codex · 测试 联合会话'
            : undefined,
        pinned: false,
        updatedAt: '刚刚',
        mode,
        primaryAgentId: agentId,
        threadStatus: mode === 'single' ? 'idle' : undefined,
        messages: [
          {
            id: `m-init-${Date.now()}`,
            senderType: 'agent',
            agentId,
            agentName:
              mode === 'router'
                ? '团队协作调度'
                : mode === 'single'
                ? primaryExec.name || DIRECT_ASSISTANT_NAME
                : executors.find((e) => e.id === agentId)?.name || primaryExec.name,
            agentRoleIcon: 'architect',
            timestamp: '刚刚',
            content:
              mode === 'router'
                ? `当前关联项目 **${currentProject.name}**。直接描述今天的目标，系统将评估拆解方案并分配至已接入的执行者。`
                : mode === 'single'
                ? `已连接工作区 **${currentProject.name}**${currentProject.projectType !== 'business' ? `（分支 \`${currentProject.branch}\`）` : ''}。请直接输入需要处理的任务或问题。`
                : `已加载项目 **${currentProject.name}**。请在下方输入需求或任务描述。`,
          },
        ],
      };
      setConversations((prev) => [newConv, ...prev]);
      setActiveConversationId(id);
      setIsStartPage(false);
      setActiveModule('chat');
      if (mode !== 'single') {
        addToast('新会话已创建', `当前模式：${mode === 'router' ? '团队协作' : '多执行者频道'}`);
      }
    },
    [activeProjectId, executors, currentProject, addToast]
  );

  const toggleConversationMode = useCallback((convId: string, mode: 'router' | 'single' | 'multi') => {
    setConversations((prev) =>
      prev.map((c) => (c.id === convId ? { ...c, mode } : c))
    );
  }, []);

  const createTaskFromInput = useCallback(
    (text: string) => {
      if (!text.trim()) return;
      if (isBudgetPaused) {
        addToast('今日预算已达上限 · 已暂停', '当前已阻塞创建新任务，请先提高预算上限', 'danger');
        return;
      }
      const primaryExec = executors[0] || { id: 'exec-codex', name: 'Codex' };
      const newId = `task-${Date.now()}`;
      const newTask: TaskNode = {
        id: newId,
        number: `${tasks.length + 1}.`,
        title: text.trim(),
        description: `由用户快速指派生成: ${text.trim()}`,
        status: '进行中',
        ownerId: primaryExec.id,
        ownerName: primaryExec.name,
        upstreamName: '代码合并 (4.)',
        branch: currentProject.isGit === false ? '无 Git' : currentProject.branch || 'main',
        startedAt: '刚刚',
        duration: '预计 30m',
        progress: 0,
        fileCount: 1,
        primaryFile: '执行计划.md',
        additions: 12,
        deletions: 0,
        latestCommitMsg: '自动创建子研发任务节点',
        latestCommitHash: '99c1d2e',
        latestCommitTime: '刚刚',
        nextStep: '分发代码实现',
        notes: text.trim(),
        dependencies: ['task-4'],
      };
      setTasks((prev) => [...prev, newTask]);
      setActiveTaskId(newId);
      addToast('新任务已加入任务列表', `节点 ${newTask.number} ${newTask.title}`);
    },
    [currentProject.branch, currentProject.isGit, executors, isBudgetPaused, tasks.length, addToast]
  );

  const resolveBlockerTask = useCallback(
    (taskId: string) => {
      setTasks((prev) =>
        prev.map((t) =>
          t.id === taskId
            ? {
                ...t,
                status: '进行中',
                progress: 75,
                notes: '管理员已授权注入 LLM_API_KEY 环境变量，阻断已消除，任务自动恢复执行。',
              }
            : t
        )
      );
      addToast('卡点已解除', '已为执行者注入凭证，任务继续执行');
    },
    [addToast]
  );

  const advanceTaskStatus = useCallback(
    (taskId: string, targetStatus?: TaskNode['status']) => {
      if (isRealMode) {
        const t = realStateRef.current.tasks.find((x) => x.id === taskId);
        if (!t) return;
        const next = targetStatus || nextTaskStatus(t.status);
        void realAction(() => realApi.patchTaskStatus(taskId, next, t.version ?? 1), '任务状态已更新', `${t.status} → ${next}`);
        return;
      }
      setTasks((prev) =>
        prev.map((t) => {
          if (t.id !== taskId) return t;
          let nextStatus: TaskNode['status'] = targetStatus || '进行中';
          let nextProgress = t.progress;
          if (!targetStatus) {
            if (t.status === '待开始') {
              nextStatus = '进行中';
              nextProgress = 45;
            } else if (t.status === '进行中') {
              nextStatus = '待审批';
              nextProgress = 90;
            } else if (t.status === '待审批' || t.status === '已阻塞') {
              nextStatus = '已完成';
              nextProgress = 100;
            } else if (t.status === '已完成') {
              nextStatus = '进行中';
              nextProgress = 50;
            }
          } else {
            nextStatus = targetStatus;
            nextProgress = targetStatus === '已完成' ? 100 : targetStatus === '待开始' ? 0 : 60;
          }
          return {
            ...t,
            status: nextStatus,
            progress: nextProgress,
          };
        })
      );
      addToast('任务状态已推进', '拓扑关联状态已同步更新');
    },
    [addToast]
  );

  const autoSimulateAllTasks = useCallback(() => {
    addToast('开始自动模拟全拓扑流转', '智能体协同依次完成各任务节点');
    setTasks((prev) =>
      prev.map((t) => ({
        ...t,
        status: '已完成',
        progress: 100,
      }))
    );
  }, [addToast]);

  const verifyEvidence = useCallback(
    (
      fileId: string,
      status: '已核验' | '待归档' | '驳回',
      note?: string,
      silentToast?: boolean
    ) => {
      if (isRealMode) {
        const f = realStateRef.current.evidenceFiles.find((x) => x.id === fileId);
        if (!f) return;
        // OQ-06：核验需二次确认
        if (typeof window !== 'undefined' && !window.confirm(`二次确认：将存证「${f.name}」标记为「${status}」？`)) return;
        void realAction(
          () => realApi.verifyEvidence(fileId, { status, note: note || `${status}（工作台操作）`, expectedVersion: f.version ?? 1 }),
          '存证状态已更新',
          `${f.name} → ${status}`
        );
        return;
      }
      setEvidenceFiles((prev) =>
        prev.map((f) => {
          if (f.id !== fileId) return f;
          const updatedChain = [...f.chain];
          const lastIdx = updatedChain.length - 1;
          if (lastIdx >= 0) {
            updatedChain[lastIdx] = {
              ...updatedChain[lastIdx],
              title:
                status === '已核验'
                  ? '人工双签核验通过'
                  : status === '待归档'
                  ? '转入待归档队列'
                  : '存证复核驳回',
              description:
                note ||
                (status === '已核验'
                  ? '技术负责人校验 SHA-256 签名一致'
                  : status === '待归档'
                  ? '等待归档确认'
                  : '存证链条信息不全'),
              timestamp: '10-10 14:32',
              status: status === '已核验' ? 'completed' : 'warning',
            };
          }
          return {
            ...f,
            status,
            updatedAt: '刚刚',
            chain: updatedChain,
          };
        })
      );
      if (!silentToast) {
        addToast(
          status === '已核验' ? '存证已核验固化' : status === '待归档' ? '已标记待归档' : '存证已驳回',
          status === '已核验'
            ? 'SHA-256 签名校验一致，已锁定防篡改'
            : status === '待归档'
            ? '存证已移入待归档列表'
            : '已通知提交人补齐存证材料',
          status === '已核验' ? 'success' : 'warning'
        );
      }
    },
    [addToast]
  );

  const addEvidenceFile = useCallback(
    (name: string, type: EvidenceFile['type'], taskTitle: string): string => {
      const id = `ev-${Date.now()}`;
      const newFile: EvidenceFile = {
        id,
        name,
        size: '14 KB',
        type,
        taskGroup: '前端流式组件开发',
        taskGroupCompleteness: '9/10',
        taskId: 'task-3a',
        taskTitle,
        submitter: executors[0]?.name || 'Codex',
        updatedAt: '刚刚',
        status: '待归档',
        branch: 'work/integration',
        commit: 'f6e7d8c',
        hash: 'a9b8c7d6e5f40123456789abcdef0123456789abcdef0123456789abcdef0123',
        previewContent: `# ${name}\n\n该存证文件已通过自动化流水线校验，关联任务：${taskTitle}`,
        chain: [
          { id: 'c1', title: '任务触发', description: `关联任务：${taskTitle}`, timestamp: '刚刚', status: 'completed' },
          { id: 'c2', title: '计算指纹', description: `计算 ${name} 的 SHA-256 哈希值`, timestamp: '刚刚', status: 'completed' },
          { id: 'c3', title: '复核校验', description: '等待人工终审', timestamp: '-', status: 'pending' },
        ],
      };
      setEvidenceFiles((prev) => [newFile, ...prev]);
      setActiveEvidenceId(id);
      addToast('交付物已录入存证', `${name} 已生成防篡改指纹`);
      return id;
    },
    [executors, addToast]
  );

  const deleteEvidenceFile = useCallback(
    (fileId: string) => {
      const target = evidenceFiles.find((f) => f.id === fileId);
      setEvidenceFiles((prev) => prev.filter((f) => f.id !== fileId));
      if (target) {
        addToast('已删除存证（演示数据）', target.name);
      }
    },
    [evidenceFiles, addToast]
  );

  const registerOutputEvidence = useCallback(
    (input: {
      name: string;
      type: EvidenceFile['type'];
      taskTitle: string;
      content?: string;
      existingEvidenceId?: string;
    }): { added: boolean; evidenceId: string } => {
      const matched = evidenceFiles.find(
        (ef) =>
          (input.existingEvidenceId && ef.id === input.existingEvidenceId) ||
          (ef.name.trim() === input.name.trim() && ef.type === input.type)
      );
      if (matched) {
        addToast('已在项目中', `${matched.name} 已登记在存证库中`);
        return { added: false, evidenceId: matched.id };
      }

      const id = `ev-${Date.now()}`;
      const sizeKb = Math.max(1, Math.ceil((input.content || input.name).length / 1024));
      const newFile: EvidenceFile = {
        id,
        name: input.name,
        size: `${sizeKb} KB`,
        type: input.type,
        taskGroup: input.taskTitle || currentProject.name,
        taskGroupCompleteness: '1/1',
        taskId: activeTaskId || 'task-1',
        taskTitle: input.taskTitle || currentProject.name,
        submitter: executors[0]?.name || 'Codex',
        updatedAt: '刚刚',
        status: '待归档',
        branch: currentProject.branch || 'main',
        commit: currentProject.commit || 'HEAD',
        hash: 'c7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a',
        previewContent: input.content || `# ${input.name}`,
        chain: [
          {
            id: 'c1',
            title: '添加到项目',
            description: `从右侧输出面板登记至 ${currentProject.name} 存证库`,
            timestamp: '刚刚',
            status: 'completed',
          },
        ],
      };
      setEvidenceFiles((prev) => [newFile, ...prev]);
      setActiveEvidenceId(id);
      addToast('已添加到项目', `${input.name} 已写入存证列表`);
      return { added: true, evidenceId: id };
    },
    [evidenceFiles, currentProject, activeTaskId, executors, addToast]
  );

  const togglePauseRun = useCallback(
    (runId: string) => {
      setRuns((prev) =>
        prev.map((r) => {
          if (r.id !== runId) return r;
          const nextStatus = r.status === '运行中' ? '等待中' : '运行中';
          addToast(
            nextStatus === '等待中' ? '智能体运行已挂起' : '智能体运行已继续',
            `已将任务 ${r.title} 设为 ${nextStatus}`
          );
          return { ...r, status: nextStatus };
        })
      );
    },
    [addToast]
  );

  const terminateRun = useCallback(
    (runId: string, reason?: string) => {
      setRuns((prev) =>
        prev.map((r) =>
          r.id === runId
            ? {
                ...r,
                status: '已终止',
                currentStepTitle: reason ? `人工终止: ${reason}` : '已被管理员主动终止',
                steps: r.steps.map((s) =>
                  s.status === 'running' ? { ...s, status: 'failed', duration: '终止' } : s
                ),
              }
            : r
        )
      );
      addToast('运行流已终止', '沙箱容器资源已安全释放', 'warning');
    },
    [addToast]
  );

  const sendRunInstruction = useCallback(
    (runId: string, instruction: string) => {
      if (!instruction.trim()) return;
      if (isBudgetPaused) {
        addToast('今日预算已达上限 · 已暂停', '当前已暂停下发沙箱执行指令', 'danger');
        return;
      }
      setRuns((prev) =>
        prev.map((r) => {
          if (r.id !== runId) return r;
          const newStep = {
            id: `rs-${Date.now()}`,
            timestamp: '11:23:05',
            title: `动态指令注入: ${instruction.slice(0, 28)}`,
            description: `管理员实时干预: ${instruction}`,
            category: '发布准备' as const,
            status: 'completed' as const,
            duration: '0.4s',
          };
          return {
            ...r,
            steps: [...r.steps, newStep],
          };
        })
      );
      addToast('指令已下发至沙箱', '正在引导智能体调整执行路径 (steer)');
    },
    [isBudgetPaused, addToast]
  );

  const saveRunStepAsEvidence = useCallback(
    (runId: string, stepId: string) => {
      const run = runs.find((r) => r.id === runId);
      const step = run?.steps.find((s) => s.id === stepId);
      if (!run || !step) return;
      addEvidenceFile(`${step.title}-执行凭证.log`, '测试日志', run.taskTitle);
    },
    [runs, addEvidenceFile]
  );

  const createWorkflowDraft = useCallback(
    (name: string, description: string, fromPresetId?: string, aiGenerated?: boolean) => {
      const preset = workflows.find((w) => w.id === fromPresetId) || workflows[0];
      const id = `wf-${Date.now()}`;
      const newWf: WorkflowItem = {
        id,
        name: name || '自定义研发流水线草稿',
        category: aiGenerated ? 'AI 生成流水线' : '定制研发',
        description:
          description ||
          '根据业务规范定制的多智能体协同流水线，覆盖从代码提交到生产审批全链路。',
        status: '草稿',
        isPreset: false,
        isShared: false,
        nodeCount: 5,
        approvalCount: 1,
        branchCount: 1,
        usageCount: 0,
        updatedAt: '刚刚',
        version: 'v0.1 草稿',
        creator: '当前用户',
        avgDuration: '预计 3m',
        successRate: '-',
        requiredConnectors: preset.requiredConnectors,
        nodes: [
          { id: 'wn-1', type: '触发器', title: '代码分支提交触发', summary: '监听分支 push 事件', workdir: '/workspace' },
          { id: 'wn-2', type: '脚本执行', title: '代码静态检查与扫描', summary: '运行 lint 与安全性测试' },
          {
            id: 'wn-3',
            type: '脚本执行',
            title: '执行全量自动化回归',
            summary: '运行前后端集成测试用例',
            command: 'npm run test:integration',
            workdir: '/workspace',
            timeoutMinutes: 15,
            stopOnFailure: true,
            retryPolicy: '失败重试1次',
            agentName: 'Codex · 测试',
            saveAsEvidence: true,
          },
          { id: 'wn-4', type: '人工审批', title: '安全合规双人终审', summary: '高危发布必须审批' },
          { id: 'wn-5', type: '智能体协同', title: '生产发布与镜像签名', summary: '触发容器灰度上线', command: 'npm run release:prod' },
        ],
      };
      setWorkflows((prev) => [newWf, ...prev]);
      setActiveWorkflowId(id);
      setWorkflowSubView('editor');
      setCreateWorkflowModal('none');
      addToast('工作流草稿已创建', `已进入画布编排 ${newWf.name}`);
    },
    [workflows, addToast]
  );

  const updateWorkflowNode = useCallback(
    (workflowId: string, nodeId: string, updates: Partial<WorkflowItem['nodes'][0]>) => {
      setWorkflows((prev) =>
        prev.map((w) =>
          w.id === workflowId
            ? {
                ...w,
                updatedAt: '刚刚',
                nodes: w.nodes.map((n) => (n.id === nodeId ? { ...n, ...updates } : n)),
              }
            : w
        )
      );
    },
    []
  );

  const deleteWorkflowNode = useCallback(
    (workflowId: string, nodeId: string) => {
      setWorkflows((prev) =>
        prev.map((w) =>
          w.id === workflowId
            ? {
                ...w,
                nodeCount: Math.max(1, w.nodes.length - 1),
                nodes: w.nodes.filter((n) => n.id !== nodeId),
              }
            : w
        )
      );
      addToast('节点已移除', '工作流 DAG 拓扑已更新', 'warning');
    },
    [addToast]
  );

  const addWorkflowNode = useCallback(
    (workflowId: string) => {
      setWorkflows((prev) =>
        prev.map((w) => {
          if (w.id !== workflowId) return w;
          const newNode = {
            id: `wn-${Date.now()}`,
            type: '脚本执行' as const,
            title: '自动化存证归档',
            summary: '计算执行日志哈希并推送到证据中心',
            command: 'pnpm run archive:evidence',
            workdir: '/workspace',
            timeoutMinutes: 5,
            stopOnFailure: true,
          };
          return {
            ...w,
            nodeCount: w.nodes.length + 1,
            nodes: [...w.nodes, newNode],
          };
        })
      );
      addToast('已添加新节点', '可在右侧面板配置指令与参数');
    },
    [addToast]
  );

  const publishWorkflow = useCallback(
    (workflowId: string) => {
      setWorkflows((prev) =>
        prev.map((w) =>
          w.id === workflowId
            ? {
                ...w,
                status: '已发布',
                version: 'v1.4',
                updatedAt: '刚刚',
              }
            : w
        )
      );
      addToast('流水线发布成功', '版本 v1.4 正式生效并开放协同触发');
    },
    [addToast]
  );

  const createAgent = useCallback(
    (data: {
      name: string;
      displayName?: string;
      description?: string;
      runtime: string;
      model: string;
      responseMode?: '流式输出' | '全量批处理' | '严格结构化';
      fastMode?: boolean;
      avatar?: string;
    }) => {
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
      setAgents((prev) => [...prev, newAgent]);
      setActiveAgentId(id);
      addToast('智能体角色已创建', `已配置 ${newAgent.name} (${data.name})，已加入当前 Space #all 频道`);
      return newAgent;
    },
    [addToast]
  );

  const updateAgent = useCallback((agentId: string, updater: (prev: AgentConfig) => AgentConfig) => {
    setAgents((prev) =>
      prev.map((a) => (a.id === agentId ? updater(a) : a))
    );
  }, []);

  const runAgentEvaluation = useCallback(
    (agentId: string, evalId?: string) => {
      setAgents((prev) =>
        prev.map((a) => {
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
        })
      );
      addToast(
        evalId ? '评测用例执行完毕' : '全量自动化基准评测通过',
        '智能体当前版本规范遵守度达到 100%'
      );
    },
    [addToast]
  );

  const publishAgentVersion = useCallback(
    (agentId: string) => {
      setAgents((prev) =>
        prev.map((a) => {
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
        })
      );
      addToast('智能体版本发布成功', '最新变更已推送到各协同模块');
    },
    [addToast]
  );

  const handleApprovalAction = useCallback(
    (approvalId: string, decision: '已批准' | '已拒绝' | '驳回') => {
      const target = approvals.find((a) => a.id === approvalId);
      let comment: string | undefined;
      if (decision === '驳回') {
        const input = typeof window !== 'undefined' ? window.prompt('请填写退回修改意见（发起人修改后可重新提交）') : '';
        comment = (input || '').trim();
        if (!comment) {
          addToast('未退回', '退回修改必须填写意见', 'warning');
          return;
        }
      }
      if (isRealMode) {
        void realAction(
          () => realApi.decideApproval(approvalId, { decision, comment, expectedVersion: target?.version ?? 1 }),
          decision === '已批准' ? '审批通过' : decision === '已拒绝' ? '审批已拒绝' : '审批已退回修改',
          target?.title
        );
        return;
      }
      if (decision === '驳回') {
        // OQ-14：驳回 = 退回修改，写入 已驳回
        setApprovals((prev) =>
          prev.map((a) => (a.id === approvalId ? { ...a, status: '已驳回', decisionComment: comment, timestamp: '刚刚' } : a))
        );
        addToast('审批已退回修改', '发起人修改后可重新提交', 'warning');
        return;
      }
      setApprovals((prev) =>
        prev.map((a) => (a.id === approvalId ? { ...a, status: decision, timestamp: '刚刚' } : a))
      );
      addToast(
        decision === '已批准' ? '审批通过' : '审批已拒绝',
        target ? `针对 ${target.title} 的申请已标记为 ${decision}` : undefined,
        decision === '已批准' ? 'success' : 'danger'
      );
    },
    [approvals, addToast, isRealMode, realAction]
  );

  const resubmitApproval = useCallback(
    (approvalId: string) => {
      const target = approvals.find((a) => a.id === approvalId);
      if (!target || target.status !== '已驳回') return;
      if (isRealMode) {
        void realAction(() => realApi.resubmitApproval(approvalId, target.version ?? 1), '已重新提交审批', target.title);
        return;
      }
      setApprovals((prev) =>
        prev.map((a) =>
          a.id === approvalId ? { ...a, status: '待审批', revision: (a.revision ?? 1) + 1, decisionComment: null, timestamp: '刚刚' } : a
        )
      );
      addToast('已重新提交审批', target.title);
    },
    [approvals, addToast, isRealMode, realAction]
  );

  const markAllNotificationsRead = useCallback(() => {
    setNotifications((prev) => prev.map((n) => ({ ...n, unread: false })));
    addToast('已全部标记为已读', '通知面板已清空未读标记');
  }, [addToast]);

  const navigateTo = useCallback(
    (target: NavigateTarget) => {
      const { module, focus } = target;
      if (module === 'agents') {
        setActiveModule('settings');
        const tabId: SettingsTabId =
          focus?.type === 'settingsTab' ? (focus.id as SettingsTabId) : 'model-sources';
        setActiveSettingsTab(tabId);
        setNavigationFocus({ type: 'settingsTab', id: tabId });
        return;
      }

      setActiveModule(module);

      if (!focus) {
        setNavigationFocus(null);
        return;
      }

      if (focus.type === 'task') {
        setActiveTaskId(focus.id);
      } else if (focus.type === 'evidence') {
        setActiveEvidenceId(focus.id);
      } else if (focus.type === 'run') {
        setActiveRunId(focus.id);
      } else if (focus.type === 'workflow') {
        setActiveWorkflowId(focus.id);
      } else if (focus.type === 'settingsTab') {
        setActiveSettingsTab(focus.id as SettingsTabId);
      }

      setNavigationFocus(focus);
    },
    [setActiveModule]
  );

  const navigateToEntity = useCallback(
    (module: ModuleId, entityId?: string, subTab?: string) => {
      if (module === 'agents') {
        if (entityId) setActiveAgentId(entityId);
        if (subTab) setActiveAgentTab(subTab as AgentTabId);
        setAgentSubView('detail');
        navigateTo({
          module: 'settings',
          focus: { type: 'settingsTab', id: 'model-sources' },
        });
        return;
      }
      if (module === 'chat') {
        setActiveModule('chat');
        if (entityId) {
          setActiveConversationId(entityId);
          setIsStartPage(false);
        }
        setNavigationFocus(null);
        return;
      }
      if (module === 'tasks') {
        navigateTo({
          module: 'tasks',
          focus: entityId ? { type: 'task', id: entityId } : undefined,
        });
        return;
      }
      if (module === 'files') {
        navigateTo({
          module: 'files',
          focus: entityId ? { type: 'evidence', id: entityId } : undefined,
        });
        return;
      }
      if (module === 'runs') {
        navigateTo({
          module: 'runs',
          focus: entityId ? { type: 'run', id: entityId, subTab } : undefined,
        });
        return;
      }
      if (module === 'workflows') {
        if (subTab === 'editor' || subTab === 'center') setWorkflowSubView(subTab);
        navigateTo({
          module: 'workflows',
          focus: entityId ? { type: 'workflow', id: entityId, subTab } : undefined,
        });
        return;
      }
      if (module === 'settings') {
        if (subTab) setActiveApprovalId(subTab);
        navigateTo({
          module: 'settings',
          focus: entityId ? { type: 'settingsTab', id: entityId } : undefined,
        });
        return;
      }
      navigateTo({ module });
    },
    [navigateTo, setActiveModule]
  );

  const handleNotificationClick = useCallback(
    (notif: NotificationItem) => {
      setNotifications((prev) =>
        prev.map((n) => (n.id === notif.id ? { ...n, unread: false } : n))
      );
      navigateToEntity(notif.targetModule, notif.targetSubId);
    },
    [navigateToEntity]
  );

  return (
    <PlatformContext.Provider
      value={{
        activeModule: activeModuleState,
        setActiveModule,
        previousModule,
        returnFromSettings,
        activeProjectId,
        setActiveProjectId,
        currentProject,
        projects,
        activeConversationId,
        setActiveConversationId,
        conversations,
        sendMessage,
        confirmRouterDispatch,
        createNewConversation,
        toggleConversationMode,
        tasks,
        activeTaskId,
        setActiveTaskId,
        createTaskFromInput,
        resolveBlockerTask,
        advanceTaskStatus,
        autoSimulateAllTasks,
        evidenceFiles,
        activeEvidenceId,
        setActiveEvidenceId,
        verifyEvidence,
        addEvidenceFile,
        deleteEvidenceFile,
        registerOutputEvidence,
        runs,
        activeRunId,
        setActiveRunId,
        togglePauseRun,
        terminateRun,
        sendRunInstruction,
        saveRunStepAsEvidence,
        workflows,
        activeWorkflowId,
        setActiveWorkflowId,
        workflowSubView,
        setWorkflowSubView,
        createWorkflowDraft,
        updateWorkflowNode,
        deleteWorkflowNode,
        addWorkflowNode,
        publishWorkflow,
        createProject,
        updateProjectBranch,
        openLocalProject,
        removeProject,
        isStartPage,
        setIsStartPage,
        localMode,
        setLocalMode,
        goalDivisionMode,
        setGoalDivisionMode,
        startNewChat,
        submitStartPagePrompt,
        switchGoalToCollab,
        respondToSplitSuggestion,
        recordCustomerReplyEvidence,
        discardCustomerReplyDraft,
        showOnboarding,
        completeOnboarding,
        reopenOnboarding,
        modelProviders,
        activeProviderId,
        setActiveProviderId,
        selectedModel,
        setSelectedModel,
        updateModelProvider,
        removeModelProvider,
        addModelProvider,
        createModelVendor,
        deleteModelVendor,
        executors,
        addExecutor,
        updateExecutor,
        deleteExecutor,
        modelOrchestration,
        setModelOrchestration,
        agents,
        activeAgentId,
        setActiveAgentId,
        activeAgentTab,
        setActiveAgentTab,
        agentSubView,
        setAgentSubView,
        createAgent,
        updateAgent,
        runAgentEvaluation,
        publishAgentVersion,
        activeSettingsTab,
        setActiveSettingsTab,
        devSpecsVisible,
        setDevSpecsVisible,
        approvals,
        activeApprovalId,
        setActiveApprovalId,
        handleApprovalAction,
        resubmitApproval,
        isRealDataMode: isRealMode,
        dailyUsedRmb,
        dailyBudgetRmb,
        setDailyBudgetRmb,
        recordCostUsage,
        isBudgetPaused,
        notifications,
        markAllNotificationsRead,
        handleNotificationClick,
        theme,
        setTheme,
        themePreference,
        setThemePreference,
        appearanceTheme,
        setAppearanceTheme,
        fontPreset,
        setFontPreset,
        density,
        setDensity,
        systemStateMode,
        setSystemStateMode,
        isSearchOpen,
        setIsSearchOpen,
        isCreateAgentOpen,
        setIsCreateAgentOpen,
        createWorkflowModal,
        setCreateWorkflowModal,
        confirmDialog,
        setConfirmDialog,
        toasts,
        addToast,
        removeToast,
        userAvatar,
        setUserAvatar,
        currentUser,
        updateUserProfile,
        isUserProfileOpen,
        setIsUserProfileOpen,
        isAuthModalOpen,
        setIsAuthModalOpen,
        authModalMode,
        setAuthModalMode,
        login,
        register,
        logout,
        navigationFocus,
        clearNavigationFocus,
        navigateTo,
        navigateToEntity,
      }}
    >
      {children}
    </PlatformContext.Provider>
  );
};

export const usePlatform = () => {
  const ctx = useContext(PlatformContext);
  if (!ctx) throw new Error('usePlatform must be used within PlatformProvider');
  return ctx;
};
