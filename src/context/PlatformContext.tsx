import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { sseClient } from '../services/sseClient';
import {
  createPlatformStores,
  PlatformStoresContext,
  useBudgetStore,
  useEvidenceStore,
  useGoalsStore,
  useInboxStore,
  useRunsStore,
  useSettingsStore,
  useStoreSelector,
  useUiStore,
  type ConfirmDialogState,
  type PlatformStoresRegistry,
} from '../stores';
import { hasAnyApiBacked } from '../stores/platformStores';
import {
  ACTIVE_PROJECT_STORAGE_KEY,
  saveRecentProjectsToStorage,
} from '../utils/workbenchHelpers';
import { onboardingAppStateApi } from '../services/api/appStateApi';
import type { RealApiError } from '../services/api/http';

export type { ConfirmDialogState };

const PlatformEffects: React.FC<{ stores: PlatformStoresRegistry }> = ({ stores }) => {
  const theme = useStoreSelector(stores.uiStore, (s) => s.theme);
  const appearanceTheme = useStoreSelector(stores.uiStore, (s) => s.appearanceTheme);
  const fontPreset = useStoreSelector(stores.uiStore, (s) => s.fontPreset);

  // Sync projects & activeProjectId to localStorage when they change
  useEffect(() => {
    if (stores.isRealMode) return;
    let prevProjects = stores.goalsStore.getState().projects;
    let prevActiveId = stores.goalsStore.getState().activeProjectId;
    const persist = () => {
      saveRecentProjectsToStorage(prevProjects);
      try {
        window.localStorage?.setItem(ACTIVE_PROJECT_STORAGE_KEY, prevActiveId);
      } catch {}
    };
    persist();
    return stores.goalsStore.subscribe(() => {
      const { projects, activeProjectId } = stores.goalsStore.getState();
      if (projects === prevProjects && activeProjectId === prevActiveId) return;
      prevProjects = projects;
      prevActiveId = activeProjectId;
      persist();
    });
  }, [stores]);

  // real 模式的引导完成状态以服务端 app-state 为准，localStorage 仅作为 demo 与首屏占位
  useEffect(() => {
    if (!stores.isRealMode) return;
    let cancelled = false;
    void onboardingAppStateApi
      .get()
      .then(({ value }) => {
        if (cancelled) return;
        const ui = stores.uiStore.getState();
        const autostart = window.location.search.includes('autostart=1');
        if (value?.completed === true) {
          if (ui.showOnboarding) ui.completeOnboarding();
        } else if (!autostart) {
          ui.reopenOnboarding();
        }
      })
      .catch((err) => {
        if (cancelled) return;
        const e = err as RealApiError;
        stores.uiStore
          .getState()
          .addToast('读取引导状态失败', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
      });
    return () => {
      cancelled = true;
    };
  }, [stores]);

  // 首屏拉取已迁移 store 与统一 SSE 订阅（40903 时刷新快照并提示“已同步最新状态”）
  useEffect(() => {
    if (!stores.isRealMode && !hasAnyApiBacked(stores.apiBackedStores)) return;
    let lastBudgetLevel = stores.budgetStore.getState().budgetLevel;
    const refreshSnapshot = async () => {
      await stores.refreshApiBackedStores();
      const budget = stores.budgetStore.getState();
      if (budget.budgetLevel === 'warning' && lastBudgetLevel !== 'warning') {
        stores.uiStore
          .getState()
          .addToast(
            '今日预算已用 80%',
            `已用 ¥${budget.dailyUsedRmb.toFixed(2)} / ¥${budget.dailyBudgetRmb?.toFixed(2)}，请注意控制消耗`,
            'warning'
          );
      } else if (budget.budgetLevel === 'paused' && lastBudgetLevel !== 'paused') {
        stores.uiStore
          .getState()
          .addToast(
            '今日预算已达上限',
            `已用 ¥${budget.dailyUsedRmb.toFixed(2)} / ¥${budget.dailyBudgetRmb?.toFixed(2)}，新运行已暂停`,
            'danger'
          );
      }
      lastBudgetLevel = budget.budgetLevel;
    };
    void refreshSnapshot();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = sseClient.subscribe({
      onEvent: () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void refreshSnapshot(), 120);
      },
      onSnapshotRefresh: () => {
        if (timer) clearTimeout(timer);
        void refreshSnapshot().then(() => {
          stores.uiStore.getState().addToast('已同步最新状态', '事件重放窗口已重置，已拉取最新快照');
        });
      },
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [stores]);

  // 主题切换瞬间抑制 transition-colors 滞后，确保整页在同一帧同步切换
  const themeSwitchRafRef = useRef<number | null>(null);
  const applyThemeDomMutation = React.useCallback((mutate: (root: HTMLElement) => void) => {
    const root = document.documentElement;
    if (themeSwitchRafRef.current !== null) {
      window.cancelAnimationFrame(themeSwitchRafRef.current);
      themeSwitchRafRef.current = null;
    }
    root.classList.add('theme-switching');
    mutate(root);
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

  // Global keyboard shortcuts: ⌘K / Ctrl+K (search), ⌘N / Ctrl+N (new chat), Esc (close modals)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const ui = stores.uiStore.getState();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        ui.setIsSearchOpen(!ui.isSearchOpen);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        ui.startNewChat();
      } else if (e.key === 'Escape') {
        if (ui.isSearchOpen) ui.setIsSearchOpen(false);
        if (ui.confirmDialog.type !== 'none') ui.setConfirmDialog({ type: 'none' });
        if (ui.isUserProfileOpen) ui.setIsUserProfileOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [stores]);

  return null;
};

export const PlatformProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const storesRef = useRef<PlatformStoresRegistry | null>(null);
  if (!storesRef.current) {
    storesRef.current = createPlatformStores();
  }
  const stores = storesRef.current;

  return (
    <PlatformStoresContext.Provider value={stores}>
      <PlatformEffects stores={stores} />
      {children}
    </PlatformStoresContext.Provider>
  );
};

/**
 * 兼容旧全量聚合 Hook；新代码与已迁移组件请按业务域直接订阅
 * `useGoalsStore` / `useRunsStore` / `useEvidenceStore` / `useInboxStore` / `useBudgetStore` / `useSettingsStore` / `useUiStore`。
 */
export const usePlatform = () => {
  const ui = useUiStore();
  const budget = useBudgetStore();
  const settings = useSettingsStore();
  const goals = useGoalsStore();
  const runs = useRunsStore();
  const evidence = useEvidenceStore();
  const inbox = useInboxStore();

  return {
    ...ui,
    ...budget,
    ...settings,
    ...goals,
    ...runs,
    ...evidence,
    ...inbox,
  };
};
