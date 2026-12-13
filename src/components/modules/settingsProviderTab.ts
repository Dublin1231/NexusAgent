import type { ModelProviderConfig, ModelProviderId } from '../../types/platform';

/**
 * 选择设置页「模型来源」的初始 tab。
 * 优先级：已启用且已配置项 → 当前激活来源 → 列表首项 → codex。
 * 不依赖接口返回顺序。
 */
export function pickInitialProviderTab(
  providers: ModelProviderConfig[],
  activeProviderId: ModelProviderId
): ModelProviderId {
  const enabled = providers.find((p) => p.configured && p.enabled);
  if (enabled) return enabled.id;
  if (providers.some((p) => p.id === activeProviderId)) return activeProviderId;
  return providers[0]?.id ?? 'codex';
}
