import React, { createContext, useContext } from 'react';
import { bootstrapApi } from '../services/api/bootstrapApi';
import { budgetApi } from '../services/api/budgetApi';
import { readDataMode, type RealApiError } from '../services/api/http';
import { settingsApi } from '../services/api/settingsApi';
import { useStoreSelector, type Store } from './createStore';
import { createUiStore, type UiStoreState } from './uiStore';
import { createBudgetStore, type BudgetStoreState } from './budgetStore';
import { createSettingsStore, INITIAL_MODEL_PROVIDERS, type SettingsStoreState } from './settingsStore';
import { createGoalsStore, type GoalsStoreState } from './goalsStore';
import { createRunsStore, type RunsStoreState } from './runsStore';
import { createEvidenceStore, type EvidenceStoreState } from './evidenceStore';
import { createInboxStore, type InboxStoreState } from './inboxStore';
import { loadRecentProjectsFromStorage } from '../utils/workbenchHelpers';
import { INITIAL_PROJECTS } from '../data/initialData';

export interface PlatformStoresRegistry {
  isRealMode: boolean;
  apiBackedStores: {
    budgetStore: boolean;
    settingsStore: boolean;
    goalsStore: boolean;
    runsStore: boolean;
    evidenceStore: boolean;
    inboxStore: boolean;
  };
  uiStore: Store<UiStoreState>;
  budgetStore: Store<BudgetStoreState>;
  settingsStore: Store<SettingsStoreState>;
  goalsStore: Store<GoalsStoreState>;
  runsStore: Store<RunsStoreState>;
  evidenceStore: Store<EvidenceStoreState>;
  inboxStore: Store<InboxStoreState>;
  refreshRealSnapshot: () => Promise<void>;
  refreshApiBackedStores: () => Promise<void>;
  realAction: (fn: () => Promise<unknown>, okTitle: string, okDesc?: string) => Promise<boolean>;
}

export const DEMO_API_BACKED_DEFAULTS: Readonly<PlatformStoresRegistry['apiBackedStores']> = {
  budgetStore: true,
  settingsStore: true,
  goalsStore: true,
  runsStore: true,
  evidenceStore: true,
  inboxStore: true,
};

const REAL_API_BACKED_ALL: PlatformStoresRegistry['apiBackedStores'] = {
  budgetStore: true,
  settingsStore: true,
  goalsStore: true,
  runsStore: true,
  evidenceStore: true,
  inboxStore: true,
};

export interface CreatePlatformStoresOptions {
  apiBackedOverrides?: Partial<PlatformStoresRegistry['apiBackedStores']>;
}

export function hasAnyApiBacked(flags: PlatformStoresRegistry['apiBackedStores']): boolean {
  return (
    flags.budgetStore ||
    flags.settingsStore ||
    flags.goalsStore ||
    flags.runsStore ||
    flags.evidenceStore ||
    flags.inboxStore
  );
}

export function createPlatformStores(
  isRealMode = readDataMode() === 'real',
  options: CreatePlatformStoresOptions = {}
): PlatformStoresRegistry {
  let registry: PlatformStoresRegistry;
  const apiBackedStores: PlatformStoresRegistry['apiBackedStores'] = isRealMode
    ? { ...REAL_API_BACKED_ALL }
    : { ...DEMO_API_BACKED_DEFAULTS, ...options.apiBackedOverrides };

  const uiStore = createUiStore(
    {
      hasEnabledProvider: INITIAL_MODEL_PROVIDERS.some((p) => p.configured && p.enabled),
      hasProjects: (isRealMode ? [] : loadRecentProjectsFromStorage(INITIAL_PROJECTS)).length > 0,
    },
    () => ({
      setIsStartPage: (v) => goalsStore.getState().setIsStartPage(v),
      setActiveConversationId: (id) => goalsStore.getState().setActiveConversationId(id),
      setActiveTaskId: (id) => goalsStore.getState().setActiveTaskId(id),
      setActiveEvidenceId: (id) => evidenceStore.getState().setActiveEvidenceId(id),
      setActiveRunId: (id) => runsStore.getState().setActiveRunId(id),
      setActiveWorkflowId: (id) => runsStore.getState().setActiveWorkflowId(id),
      setWorkflowSubView: (v) => runsStore.getState().setWorkflowSubView(v),
      setActiveAgentId: (id) => settingsStore.getState().setActiveAgentId(id),
      setActiveAgentTab: (tab) => settingsStore.getState().setActiveAgentTab(tab),
      setAgentSubView: (v) => settingsStore.getState().setAgentSubView(v),
      setActiveSettingsTab: (tab) => settingsStore.getState().setActiveSettingsTab(tab),
      setActiveApprovalId: (id) => inboxStore.getState().setActiveApprovalId(id),
      startTransition: React.startTransition,
    })
  );

  const budgetStore = createBudgetStore(
    isRealMode,
    () => ({
      isRealMode,
      addToast: uiStore.getState().addToast,
    }),
    apiBackedStores.budgetStore
  );

  const refreshFlaggedSnapshot = async () => {
    const flags = apiBackedStores;
    const needsBootstrap = flags.goalsStore || flags.inboxStore || flags.evidenceStore;
    const inboxOnly = !isRealMode && !hasAnyApiBacked({ ...flags, inboxStore: false });
    try {
      const [snap, providers, executorList, budgetStatus] = await Promise.all([
        needsBootstrap ? bootstrapApi.bootstrap() : Promise.resolve(null),
        flags.settingsStore ? settingsApi.listModelProviders() : Promise.resolve(null),
        flags.settingsStore ? settingsApi.listExecutors() : Promise.resolve(null),
        flags.budgetStore ? budgetApi.getBudget() : Promise.resolve(null),
      ]);
      if (snap && flags.goalsStore) {
        goalsStore.getState().applyGoalsSnapshot({
          projects: snap.projects,
          conversations: snap.conversations,
          tasks: snap.tasks,
        });
      }
      if (snap && flags.inboxStore) {
        inboxStore.getState().applyInboxSnapshot(snap.approvals);
      }
      if (snap && flags.evidenceStore) {
        evidenceStore.getState().applyEvidenceSnapshot(snap.evidenceFiles);
      }
      if (providers && executorList) {
        settingsStore.getState().applySettingsSnapshot(providers, executorList);
      }
      if (budgetStatus) {
        budgetStore
          .getState()
          .applyBudgetSnapshot(budgetStatus.usedRmb, budgetStatus.dailyBudgetRmb);
      }
    } catch (err) {
      const apiError = err as RealApiError;
      const description = inboxOnly ? apiError.message || '请求失败' : apiError.message;
      uiStore
        .getState()
        .addToast(inboxOnly ? '读取收件箱数据失败' : '读取后端数据失败', description, 'danger');
    }
  };

  const refreshRealSnapshot = refreshFlaggedSnapshot;

  const realAction = async (
    fn: () => Promise<unknown>,
    okTitle: string,
    okDesc?: string
  ): Promise<boolean> => {
    try {
      await fn();
      uiStore.getState().addToast(okTitle, okDesc);
      await refreshFlaggedSnapshot();
      return true;
    } catch (err) {
      const e = err as RealApiError;
      uiStore.getState().addToast('操作未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
      await refreshFlaggedSnapshot();
      return false;
    }
  };

  const settingsStore = createSettingsStore(
    isRealMode,
    () => ({
      isRealMode,
      addToast: uiStore.getState().addToast,
      refreshRealSnapshot,
    }),
    apiBackedStores.settingsStore
  );

  const evidenceStore = createEvidenceStore(
    isRealMode,
    () => ({
      isRealMode,
      getExecutors: () => settingsStore.getState().executors,
      getCurrentProject: () => goalsStore.getState().currentProject,
      getActiveTaskId: () => goalsStore.getState().activeTaskId,
      addToast: uiStore.getState().addToast,
      realAction,
    }),
    apiBackedStores.evidenceStore
  );

  const goalsStore = createGoalsStore(
    isRealMode,
    () => ({
      isRealMode,
      getExecutors: () => settingsStore.getState().executors,
      getActiveProviderId: () => settingsStore.getState().activeProviderId,
      getSelectedModel: () => settingsStore.getState().selectedModel,
      isBudgetPaused: () => budgetStore.getState().isBudgetPaused,
      recordCostUsage: (cost) => budgetStore.getState().recordCostUsage(cost),
      setActiveModule: (m) => uiStore.getState().setActiveModule(m),
      addToast: uiStore.getState().addToast,
      prependEvidence: (file) => evidenceStore.getState().prependEvidence(file),
      refreshRealSnapshot,
      realAction,
    }),
    apiBackedStores.goalsStore
  );

  const runsStore = createRunsStore(() => ({
    isBudgetPaused: () => budgetStore.getState().isBudgetPaused,
    addToast: uiStore.getState().addToast,
    addEvidenceFile: (name, type, taskTitle) =>
      evidenceStore.getState().addEvidenceFile(name, type, taskTitle),
    refreshEvidenceList: () => evidenceStore.getState().refreshEvidenceList(),
    closeCreateWorkflowModal: () => uiStore.getState().setCreateWorkflowModal('none'),
  }), {
    isRealMode,
    apiBacked: apiBackedStores.runsStore,
  });

  const inboxStore = createInboxStore(
    isRealMode,
    () => ({
      isRealMode,
      addToast: uiStore.getState().addToast,
      realAction,
      navigateToEntity: uiStore.getState().navigateToEntity,
    }),
    apiBackedStores.inboxStore
  );

  const refreshApiBackedStores = async () => {
    await refreshFlaggedSnapshot();
    if (apiBackedStores.inboxStore) {
      await Promise.all([
        inboxStore.getState().refreshInbox(),
        inboxStore.getState().refreshNotifications(),
      ]);
    }
  };

  registry = {
    isRealMode,
    apiBackedStores,
    uiStore,
    budgetStore,
    settingsStore,
    goalsStore,
    runsStore,
    evidenceStore,
    inboxStore,
    refreshRealSnapshot,
    refreshApiBackedStores,
    realAction,
  };

  return registry;
}

export const PlatformStoresContext = createContext<PlatformStoresRegistry | null>(null);

export function usePlatformStores(): PlatformStoresRegistry {
  const ctx = useContext(PlatformStoresContext);
  if (!ctx) throw new Error('usePlatformStores must be used within PlatformProvider');
  return ctx;
}

const identity = <T,>(state: T): T => state;

export function useUiStore(): UiStoreState;
export function useUiStore<T>(
  selector: (state: UiStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T;
export function useUiStore<T = UiStoreState>(
  selector: (state: UiStoreState) => T = identity as unknown as (state: UiStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T {
  const { uiStore } = usePlatformStores();
  return useStoreSelector(uiStore, selector, isEqual);
}

export function useBudgetStore(): BudgetStoreState;
export function useBudgetStore<T>(
  selector: (state: BudgetStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T;
export function useBudgetStore<T = BudgetStoreState>(
  selector: (state: BudgetStoreState) => T = identity as unknown as (state: BudgetStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T {
  const { budgetStore } = usePlatformStores();
  return useStoreSelector(budgetStore, selector, isEqual);
}

export function useSettingsStore(): SettingsStoreState;
export function useSettingsStore<T>(
  selector: (state: SettingsStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T;
export function useSettingsStore<T = SettingsStoreState>(
  selector: (state: SettingsStoreState) => T = identity as unknown as (state: SettingsStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T {
  const { settingsStore } = usePlatformStores();
  return useStoreSelector(settingsStore, selector, isEqual);
}

export function useGoalsStore(): GoalsStoreState;
export function useGoalsStore<T>(
  selector: (state: GoalsStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T;
export function useGoalsStore<T = GoalsStoreState>(
  selector: (state: GoalsStoreState) => T = identity as unknown as (state: GoalsStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T {
  const { goalsStore } = usePlatformStores();
  return useStoreSelector(goalsStore, selector, isEqual);
}

export function useRunsStore(): RunsStoreState;
export function useRunsStore<T>(
  selector: (state: RunsStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T;
export function useRunsStore<T = RunsStoreState>(
  selector: (state: RunsStoreState) => T = identity as unknown as (state: RunsStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T {
  const { runsStore } = usePlatformStores();
  return useStoreSelector(runsStore, selector, isEqual);
}

export function useEvidenceStore(): EvidenceStoreState;
export function useEvidenceStore<T>(
  selector: (state: EvidenceStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T;
export function useEvidenceStore<T = EvidenceStoreState>(
  selector: (state: EvidenceStoreState) => T = identity as unknown as (state: EvidenceStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T {
  const { evidenceStore } = usePlatformStores();
  return useStoreSelector(evidenceStore, selector, isEqual);
}

export function useInboxStore(): InboxStoreState;
export function useInboxStore<T>(
  selector: (state: InboxStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T;
export function useInboxStore<T = InboxStoreState>(
  selector: (state: InboxStoreState) => T = identity as unknown as (state: InboxStoreState) => T,
  isEqual?: (a: T, b: T) => boolean
): T {
  const { inboxStore } = usePlatformStores();
  return useStoreSelector(inboxStore, selector, isEqual);
}
