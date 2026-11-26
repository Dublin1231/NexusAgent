import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CORE_SETTINGS_TABS,
  DEFAULT_SETTINGS_TAB,
  DEV_ONLY_SETTINGS_TABS,
  resolveEffectiveSettingsTab,
} from './settingsTabsHelpers';

test('profile is restored to core settings tabs while friends stays dev-only', () => {
  assert.equal(DEFAULT_SETTINGS_TAB, 'preferences');
  assert.equal(CORE_SETTINGS_TABS.includes('profile'), true);
  assert.equal(DEV_ONLY_SETTINGS_TABS.includes('profile'), false);
  assert.equal(DEV_ONLY_SETTINGS_TABS.includes('friends'), true);
});

test('resolveEffectiveSettingsTab allows profile in default mode and gates friends to dev mode', () => {
  assert.equal(resolveEffectiveSettingsTab('profile', false), 'profile');
  assert.equal(resolveEffectiveSettingsTab('preferences', false), 'preferences');
  assert.equal(resolveEffectiveSettingsTab('friends', false), 'preferences');
  assert.equal(resolveEffectiveSettingsTab('friends', true), 'friends');
  // Legacy tab aliases still resolve cleanly
  assert.equal(resolveEffectiveSettingsTab('models', false), 'model-sources');
  assert.equal(resolveEffectiveSettingsTab('approvals', false), 'pre-auth');
  assert.equal(resolveEffectiveSettingsTab('general', false), 'preferences');
});
