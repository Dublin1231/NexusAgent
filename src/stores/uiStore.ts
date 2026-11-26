import type {
  AgentTabId,
  AppearanceTheme,
  FontPreset,
  ModuleId,
  NavigateTarget,
  NavigationFocus,
  SettingsTabId,
  SystemStateMode,
  ToastItem,
  UserProfile,
} from '../types/platform';
import { generateNotionistAvatar } from '../utils/avatarGenerator';
import { readOnboardedFlag, writeOnboardedFlag } from '../utils/workbenchHelpers';
import { createStore, type Store } from './createStore';

export interface ConfirmDialogState {
  type: 'none' | 'delete_files' | 'publish_workflow' | 'terminate_run' | 'clear_memory' | 'remove_project';
  targetId?: string;
  title?: string;
  version?: string;
  changesCount?: number;
}

export interface UiStoreDeps {
  setIsStartPage: (v: boolean) => void;
  setActiveConversationId: (id: string) => void;
  setActiveTaskId: (id: string) => void;
  setActiveEvidenceId: (id: string) => void;
  setActiveRunId: (id: string) => void;
  setActiveWorkflowId: (id: string) => void;
  setWorkflowSubView: (v: 'center' | 'editor') => void;
  setActiveAgentId: (id: string) => void;
  setActiveAgentTab: (tab: AgentTabId) => void;
  setAgentSubView: (v: 'detail' | 'table') => void;
  setActiveSettingsTab: (tab: SettingsTabId) => void;
  setActiveApprovalId: (id: string) => void;
  startTransition?: (cb: () => void) => void;
}

export interface UiStoreState {
  activeModule: ModuleId;
  previousModule: ModuleId;
  showOnboarding: boolean;
  theme: 'light' | 'dark';
  themePreference: 'light' | 'dark' | 'system';
  appearanceTheme: AppearanceTheme;
  fontPreset: FontPreset;
  density: '标准' | '紧凑';
  systemStateMode: SystemStateMode;
  isSearchOpen: boolean;
  isCreateAgentOpen: boolean;
  createWorkflowModal: 'none' | 'choose' | 'ai';
  confirmDialog: ConfirmDialogState;
  toasts: ToastItem[];
  currentUser: UserProfile;
  userAvatar: string;
  isUserProfileOpen: boolean;
  isAuthModalOpen: boolean;
  authModalMode: 'login' | 'register';
  navigationFocus: NavigationFocus | null;

  setActiveModule: (m: ModuleId) => void;
  returnFromSettings: () => void;
  startNewChat: () => void;
  completeOnboarding: () => void;
  reopenOnboarding: () => void;
  setTheme: (t: 'light' | 'dark') => void;
  setThemePreference: (pref: 'light' | 'dark' | 'system') => void;
  setAppearanceTheme: (preset: AppearanceTheme) => void;
  setFontPreset: (preset: FontPreset) => void;
  setDensity: (d: '标准' | '紧凑') => void;
  setSystemStateMode: (mode: SystemStateMode) => void;
  setIsSearchOpen: (open: boolean) => void;
  setIsCreateAgentOpen: (open: boolean) => void;
  setCreateWorkflowModal: (m: 'none' | 'choose' | 'ai') => void;
  setConfirmDialog: (d: ConfirmDialogState) => void;
  addToast: (title: string, description?: string, type?: ToastItem['type']) => void;
  removeToast: (id: string) => void;
  setUserAvatar: (avatar: string) => void;
  updateUserProfile: (patch: Partial<UserProfile>) => void;
  setIsUserProfileOpen: (open: boolean) => void;
  setIsAuthModalOpen: (open: boolean) => void;
  setAuthModalMode: (mode: 'login' | 'register') => void;
  login: (email: string, name?: string, role?: string, teamTemplateName?: string) => void;
  register: (data: { email: string; name: string; password?: string; role?: string }) => void;
  logout: () => void;
  clearNavigationFocus: () => void;
  navigateTo: (target: NavigateTarget) => void;
  navigateToEntity: (module: ModuleId, entityId?: string, subTab?: string) => void;
}

function loadInitialUser(): UserProfile {
  try {
    const savedUser = typeof localStorage !== 'undefined' ? localStorage.getItem('nexus_user_profile') : null;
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
}

function loadInitialAppearanceTheme(): AppearanceTheme {
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('nexus_appearance_theme_v1') : null;
    if (saved === 'ivory' || saved === 'ivory-clean' || saved === 'default') return saved;
  } catch {}
  return 'default';
}

function loadInitialFontPreset(): FontPreset {
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('nexus_font_preset_v1') : null;
    if (saved === 'claude-serif' || saved === 'default') return saved;
  } catch {}
  return 'default';
}

function computeInitialOnboarding(hasEnabledProvider: boolean, hasProjects: boolean): boolean {
  try {
    if (typeof window !== 'undefined' && window.location.search.includes('autostart=1')) {
      return false;
    }
    if (readOnboardedFlag()) return false;
    return !hasEnabledProvider && !hasProjects;
  } catch {
    return false;
  }
}

export function createUiStore(
  initial: { hasEnabledProvider: boolean; hasProjects: boolean },
  getDeps: () => UiStoreDeps
): Store<UiStoreState> {
  const initialUser = loadInitialUser();
  const runTransition = (cb: () => void) => {
    const fn = getDeps().startTransition;
    if (fn) fn(cb);
    else cb();
  };

  const addToast = (title: string, description?: string, type: ToastItem['type'] = 'success') => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    store.setState((prev) => ({
      ...prev,
      toasts: [...prev.toasts.slice(-4), { id, title, description, type }],
    }));
  };

  const setActiveModule = (next: ModuleId) => {
    runTransition(() => {
      store.setState((prev) => ({
        ...prev,
        previousModule: next === 'settings' && prev.activeModule !== 'settings' ? prev.activeModule : prev.previousModule,
        activeModule: next,
      }));
    });
  };

  const navigateTo = (target: NavigateTarget) => {
    const deps = getDeps();
    const { module, focus } = target;
    if (module === 'agents') {
      setActiveModule('settings');
      const tabId: SettingsTabId = focus?.type === 'settingsTab' ? (focus.id as SettingsTabId) : 'model-sources';
      deps.setActiveSettingsTab(tabId);
      store.setState({ navigationFocus: { type: 'settingsTab', id: tabId } });
      return;
    }

    setActiveModule(module);

    if (!focus) {
      store.setState({ navigationFocus: null });
      return;
    }

    if (focus.type === 'task') {
      deps.setActiveTaskId(focus.id);
    } else if (focus.type === 'evidence') {
      deps.setActiveEvidenceId(focus.id);
    } else if (focus.type === 'run') {
      deps.setActiveRunId(focus.id);
    } else if (focus.type === 'workflow') {
      deps.setActiveWorkflowId(focus.id);
    } else if (focus.type === 'settingsTab') {
      deps.setActiveSettingsTab(focus.id as SettingsTabId);
    }

    store.setState({ navigationFocus: focus });
  };

  const store = createStore<UiStoreState>({
    activeModule: 'chat',
    previousModule: 'chat',
    showOnboarding: computeInitialOnboarding(initial.hasEnabledProvider, initial.hasProjects),
    theme: 'light',
    themePreference: 'light',
    appearanceTheme: loadInitialAppearanceTheme(),
    fontPreset: loadInitialFontPreset(),
    density: '标准',
    systemStateMode: 'normal',
    isSearchOpen: false,
    isCreateAgentOpen: false,
    createWorkflowModal: 'none',
    confirmDialog: { type: 'none' },
    toasts: [],
    currentUser: initialUser,
    userAvatar: initialUser.avatar,
    isUserProfileOpen: false,
    isAuthModalOpen: false,
    authModalMode: 'login',
    navigationFocus: null,

    setActiveModule,
    returnFromSettings: () => {
      runTransition(() => {
        store.setState((prev) => ({
          ...prev,
          activeModule: prev.previousModule === 'settings' ? 'chat' : prev.previousModule,
        }));
      });
    },
    startNewChat: () => {
      setActiveModule('chat');
      getDeps().setIsStartPage(true);
    },
    completeOnboarding: () => {
      writeOnboardedFlag(true);
      store.setState({ showOnboarding: false });
    },
    reopenOnboarding: () => {
      store.setState({ showOnboarding: true });
    },
    setTheme: (t) => {
      store.setState({ theme: t, themePreference: t });
    },
    setThemePreference: (pref) => {
      if (pref === 'system') {
        const prefersDark =
          typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
        store.setState({ themePreference: pref, theme: prefersDark ? 'dark' : 'light' });
      } else {
        store.setState({ themePreference: pref, theme: pref });
      }
    },
    setAppearanceTheme: (preset) => {
      try {
        localStorage.setItem('nexus_appearance_theme_v1', preset);
      } catch {}
      store.setState((prev) => ({
        ...prev,
        appearanceTheme: preset,
        ...(preset === 'ivory' || preset === 'ivory-clean' ? { themePreference: 'light', theme: 'light' } : {}),
      }));
    },
    setFontPreset: (preset) => {
      try {
        localStorage.setItem('nexus_font_preset_v1', preset);
      } catch {}
      store.setState({ fontPreset: preset });
    },
    setDensity: (d) => store.setState({ density: d }),
    setSystemStateMode: (mode) => store.setState({ systemStateMode: mode }),
    setIsSearchOpen: (open) => store.setState({ isSearchOpen: open }),
    setIsCreateAgentOpen: (open) => store.setState({ isCreateAgentOpen: open }),
    setCreateWorkflowModal: (m) => store.setState({ createWorkflowModal: m }),
    setConfirmDialog: (d) => store.setState({ confirmDialog: d }),
    addToast,
    removeToast: (id) => {
      store.setState((prev) => ({
        ...prev,
        toasts: prev.toasts.filter((t) => t.id !== id),
      }));
    },
    setUserAvatar: (avatar) => {
      store.setState((prev) => {
        const updated = { ...prev.currentUser, avatar };
        try {
          localStorage.setItem('nexus_user_profile', JSON.stringify(updated));
          localStorage.setItem('nexus_user_avatar', avatar);
        } catch {}
        return { ...prev, currentUser: updated, userAvatar: avatar };
      });
    },
    updateUserProfile: (patch) => {
      store.setState((prev) => {
        const updated = { ...prev.currentUser, ...patch };
        try {
          localStorage.setItem('nexus_user_profile', JSON.stringify(updated));
        } catch {}
        return { ...prev, currentUser: updated, userAvatar: updated.avatar };
      });
    },
    setIsUserProfileOpen: (open) => store.setState({ isUserProfileOpen: open }),
    setIsAuthModalOpen: (open) => store.setState({ isAuthModalOpen: open }),
    setAuthModalMode: (mode) => store.setState({ authModalMode: mode }),
    login: (email, name, role, teamTemplateName) => {
      store.setState((prev) => {
        const updated: UserProfile = {
          ...prev.currentUser,
          email: email.trim() || 'founder@nexus-agent.dev',
          name: name?.trim() || email.split('@')[0] || '一人公司主理人',
          role: role || '主理人 (Founder)',
          teamTemplateName: teamTemplateName || prev.currentUser.teamTemplateName || '全栈产品研发 AI 团队',
          isLoggedIn: true,
        };
        try {
          localStorage.setItem('nexus_user_profile', JSON.stringify(updated));
        } catch {}
        return {
          ...prev,
          currentUser: updated,
          userAvatar: updated.avatar,
          isAuthModalOpen: false,
        };
      });
      setActiveModule('chat');
      getDeps().setIsStartPage(true);
      addToast(
        '已进入 NexusAgent 工作台',
        teamTemplateName ? `已挂载模板「${teamTemplateName}」` : '已就绪，可直接选择本地项目开始'
      );
    },
    register: (data) => {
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
      try {
        localStorage.setItem('nexus_user_profile', JSON.stringify(newUser));
        localStorage.setItem('nexus_user_avatar', newAvatar);
      } catch {}
      store.setState({
        currentUser: newUser,
        userAvatar: newAvatar,
        isAuthModalOpen: false,
      });
      setActiveModule('chat');
      getDeps().setIsStartPage(true);
      addToast('账号创建成功', '已进入工作台起始页');
    },
    logout: () => {
      store.setState((prev) => {
        const updated = { ...prev.currentUser, isLoggedIn: false };
        try {
          localStorage.setItem('nexus_user_profile', JSON.stringify(updated));
        } catch {}
        return {
          ...prev,
          currentUser: updated,
          isUserProfileOpen: false,
          isAuthModalOpen: true,
          authModalMode: 'login',
        };
      });
      addToast('已安全退出登录', '请重新登录或注册账号');
    },
    clearNavigationFocus: () => store.setState({ navigationFocus: null }),
    navigateTo,
    navigateToEntity: (module, entityId, subTab) => {
      const deps = getDeps();
      if (module === 'agents') {
        if (entityId) deps.setActiveAgentId(entityId);
        if (subTab) deps.setActiveAgentTab(subTab as AgentTabId);
        deps.setAgentSubView('detail');
        navigateTo({
          module: 'settings',
          focus: { type: 'settingsTab', id: 'model-sources' },
        });
        return;
      }
      if (module === 'chat') {
        setActiveModule('chat');
        if (entityId) {
          deps.setActiveConversationId(entityId);
          deps.setIsStartPage(false);
        }
        store.setState({ navigationFocus: null });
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
        if (subTab === 'editor' || subTab === 'center') deps.setWorkflowSubView(subTab);
        navigateTo({
          module: 'workflows',
          focus: entityId ? { type: 'workflow', id: entityId, subTab } : undefined,
        });
        return;
      }
      if (module === 'settings') {
        if (subTab) deps.setActiveApprovalId(subTab);
        navigateTo({
          module: 'settings',
          focus: entityId ? { type: 'settingsTab', id: entityId } : undefined,
        });
        return;
      }
      navigateTo({ module });
    },
  });

  return store;
}
