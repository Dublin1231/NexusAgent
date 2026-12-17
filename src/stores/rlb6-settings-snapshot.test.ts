import test from 'node:test';
import assert from 'node:assert/strict';
import { createSettingsStore } from './settingsStore';
import type { ModelProviderConfig } from '../types/platform';

function provider(
  id: ModelProviderConfig['id'],
  models: string[],
  overrides: Partial<ModelProviderConfig> = {}
): ModelProviderConfig {
  return {
    id,
    name: id,
    shortBadge: id,
    kind: id === 'custom-api' ? 'custom-api' : 'subscription',
    enabled: true,
    configured: true,
    models,
    ...overrides,
  };
}

function makeStore(isRealMode = true, apiBacked = isRealMode) {
  return createSettingsStore(
    isRealMode,
    () => ({
      isRealMode,
      addToast: () => {},
      refreshRealSnapshot: async () => {},
    }),
    apiBacked
  );
}

test('applySettingsSnapshot：来源在且当前模型在列表内时保持不变', () => {
  const store = makeStore();
  store.setState({ activeProviderId: 'codex', selectedModel: 'model-b' });

  store.getState().applySettingsSnapshot([provider('codex', ['model-a', 'model-b'])], [], 'gateway');

  assert.equal(store.getState().activeProviderId, 'codex');
  assert.equal(store.getState().selectedModel, 'model-b');
  assert.equal(store.getState().codexAuthMode, 'gateway');
});

test('applySettingsSnapshot：来源在但当前模型不在列表内时切到该来源第一个模型', () => {
  const store = makeStore();
  store.setState({ activeProviderId: 'codex', selectedModel: 'stale-model' });

  store.getState().applySettingsSnapshot([provider('codex', ['model-a', 'model-b'])], []);

  assert.equal(store.getState().selectedModel, 'model-a');
});

test('applySettingsSnapshot：来源被移除时切到可用来源并选第一个模型', () => {
  const store = makeStore();
  store.setState({ activeProviderId: 'codex', selectedModel: 'model-b' });

  store.getState().applySettingsSnapshot([provider('claude-code', ['claude-x'])], []);

  assert.equal(store.getState().activeProviderId, 'claude-code');
  assert.equal(store.getState().selectedModel, 'claude-x');
});

test('applySettingsSnapshot：来源无可用模型时 selectedModel 置空', () => {
  const store = makeStore();
  store.setState({ activeProviderId: 'codex', selectedModel: 'model-b' });

  store.getState().applySettingsSnapshot([provider('codex', [])], []);

  assert.equal(store.getState().selectedModel, '');
});

test('applySettingsSnapshot：real 初始不写死模型名，demo 保持原默认值', () => {
  assert.equal(makeStore(true).getState().selectedModel, '');
  assert.equal(makeStore(false, true).getState().selectedModel, 'gpt-5.3-codex');
});

test('applySettingsSnapshot：real 快照只有未配置来源时不落伪造模型名', () => {
  const store = makeStore();

  store.getState().applySettingsSnapshot(
    [provider('codex', ['gpt-5.3-codex'], { configured: false, enabled: false })],
    []
  );

  assert.equal(store.getState().selectedModel, '');
});

test('applySettingsSnapshot：无已配置来源但当前来源仍在时保留当前来源', () => {
  const store = makeStore();
  store.setState({ activeProviderId: 'codex', selectedModel: 'model-b' });

  store.getState().applySettingsSnapshot(
    [
      provider('claude-code', ['claude-x'], { configured: false, enabled: false }),
      provider('codex', ['gpt-5.3-codex'], { configured: false, enabled: false }),
    ],
    []
  );

  assert.equal(store.getState().activeProviderId, 'codex');
  assert.equal(store.getState().selectedModel, '');
});

test('applySettingsSnapshot：无已配置来源且当前来源被移除时取列表首项', () => {
  const store = makeStore();
  store.setState({ activeProviderId: 'codex', selectedModel: 'model-b' });

  store.getState().applySettingsSnapshot(
    [provider('claude-code', ['claude-x'], { configured: false, enabled: false })],
    []
  );

  assert.equal(store.getState().activeProviderId, 'claude-code');
  assert.equal(store.getState().selectedModel, '');
});
