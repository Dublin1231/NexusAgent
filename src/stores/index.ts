export { createStore, shallowEqual, useStoreSelector } from './createStore';
export type { Store, StoreUpdater } from './createStore';
export type { ConfirmDialogState, UiStoreState } from './uiStore';
export type { BudgetStoreState } from './budgetStore';
export type { SettingsStoreState } from './settingsStore';
export type { GoalsStoreState } from './goalsStore';
export type { RunsStoreState } from './runsStore';
export type { EvidenceStoreState } from './evidenceStore';
export type { InboxStoreState } from './inboxStore';
export {
  createPlatformStores,
  PlatformStoresContext,
  usePlatformStores,
  useUiStore,
  useBudgetStore,
  useSettingsStore,
  useGoalsStore,
  useRunsStore,
  useEvidenceStore,
  useInboxStore,
} from './platformStores';
export type { PlatformStoresRegistry } from './platformStores';
