import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PlatformStoresContext, createPlatformStores } from '../../stores/platformStores';
import { CodexComposer, resolveModelSelectorView } from './DirectThreadComponents';

function renderComposer(isRealMode: boolean, configure?: (stores: ReturnType<typeof createPlatformStores>) => void) {
  const stores = createPlatformStores(isRealMode);
  configure?.(stores);
  return renderToStaticMarkup(
    React.createElement(
      PlatformStoresContext.Provider,
      { value: stores },
      React.createElement(CodexComposer, {
        value: '',
        onChange: () => {},
        onSend: () => {},
        approvalMode: 'full_access',
        onApprovalModeChange: () => {},
        selectedModel: stores.settingsStore.getState().selectedModel,
        onModelChange: () => {},
        reasoningEffort: '高',
        onReasoningEffortChange: () => {},
      })
    )
  );
}

test('cli 模式选择器显示「由 Codex CLI 默认决定」，且不展示伪造模型名', () => {
  const html = renderComposer(true, (stores) => {
    stores.settingsStore.setState({ codexAuthMode: 'cli', modelProviders: [], selectedModel: '' });
  });

  assert.match(html, /data-testid="direct-model-label">由 Codex CLI 默认决定</);
  assert.doesNotMatch(html, /gpt-5\.3-codex/);
});

test('real 模式没有可用模型时如实显示「暂无可用模型」', () => {
  const html = renderComposer(true, (stores) => {
    stores.settingsStore.setState({
      codexAuthMode: 'gateway',
      modelProviders: [
        {
          id: 'codex',
          name: 'Codex CLI',
          shortBadge: 'C',
          kind: 'subscription',
          enabled: false,
          configured: false,
          models: ['gpt-5.3-codex'],
        },
      ],
      selectedModel: '',
    });
  });

  assert.match(html, /data-testid="direct-model-label">暂无可用模型</);
  assert.doesNotMatch(html, /gpt-5\.3-codex/);
});

test('demo 模式仍显示原默认模型 gpt-5.3-codex', () => {
  const html = renderComposer(false);

  assert.match(html, /data-testid="direct-model-label">gpt-5\.3-codex</);
});

test('resolveModelSelectorView：cli 只返回空模型值，不落任何模型名', () => {
  const view = resolveModelSelectorView({
    isRealDataMode: true,
    availableModels: ['gpt-5.3-codex'],
    selectedModel: 'gpt-5.3-codex',
    codexAuthMode: 'cli',
  });

  assert.equal(view.value, '');
  assert.equal(view.label, '由 Codex CLI 默认决定');
  assert.deepEqual(view.options, []);
});
