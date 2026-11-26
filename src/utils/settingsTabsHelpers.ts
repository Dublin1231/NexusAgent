import { SettingsTabId } from '../types/platform';

export const DEFAULT_SETTINGS_TAB: SettingsTabId = 'preferences';

export const CORE_SETTINGS_TABS: readonly SettingsTabId[] = [
  'profile',
  'preferences',
  'shortcuts',
  'project-storage',
  'model-sources',
  'executors',
  'model-orchestration',
  'pre-auth',
  'worktree',
  'about',
];

export const DEV_ONLY_SETTINGS_TABS: readonly SettingsTabId[] = [
  'friends',
  'voice',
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
  'api-contracts',
  'system-states',
  'dialogs-spec',
  'ui-spec',
];

export function resolveEffectiveSettingsTab(
  activeSettingsTab: SettingsTabId,
  devSpecsVisible: boolean
): SettingsTabId {
  const validTabs = devSpecsVisible
    ? [...CORE_SETTINGS_TABS, ...DEV_ONLY_SETTINGS_TABS]
    : CORE_SETTINGS_TABS;
  if (validTabs.includes(activeSettingsTab)) return activeSettingsTab;
  if (activeSettingsTab === 'models' || activeSettingsTab === 'agent-access') {
    return 'model-sources';
  }
  if (activeSettingsTab === 'approvals') return 'pre-auth';
  return DEFAULT_SETTINGS_TAB;
}
