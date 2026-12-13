import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelProviderConfig, ModelProviderId } from '../../types/platform';
import { pickInitialProviderTab } from './settingsProviderTab';

function provider(
  id: ModelProviderId,
  overrides: Partial<ModelProviderConfig> = {}
): ModelProviderConfig {
  return {
    id,
    name: id,
    shortBadge: id.slice(0, 2),
    kind: 'subscription',
    enabled: false,
    configured: false,
    models: [`${id}-default`],
    ...overrides,
  };
}

test('pickInitialProviderTab 优先返回第一个 configured && enabled 的项', () => {
  const providers = [
    provider('antigravity'),
    provider('claude-code', { configured: true, enabled: true }),
    provider('codex'),
  ];
  assert.equal(pickInitialProviderTab(providers, 'codex'), 'claude-code');
});

test('pickInitialProviderTab 无启用项时按 activeProviderId，不取 id 升序首项', () => {
  const providers = [provider('antigravity'), provider('claude-code'), provider('codex')];
  assert.equal(pickInitialProviderTab(providers, 'codex'), 'codex');
});

test('pickInitialProviderTab 在 activeProviderId 不在列表时回落到第一项', () => {
  const providers = [provider('antigravity'), provider('claude-code')];
  assert.equal(pickInitialProviderTab(providers, 'codex'), 'antigravity');
});

test('pickInitialProviderTab 空列表返回 codex', () => {
  assert.equal(pickInitialProviderTab([], 'antigravity'), 'codex');
});
