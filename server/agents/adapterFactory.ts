import { createLogger, type StructuredLogger } from '../logging';
import type { AgentAuthMode } from '../config';
import { createClaudeCodeAdapter } from './claude/claudeAdapter';
import { createCodexCliAdapter } from './codex/codexAdapter';
import { FakeAgentAdapter, type FakeAgentAdapterOptions } from './fakeAgentAdapter';
import type { AgentAdapter, AgentEnvInjector } from './types';

/** 每次调用都返回新实例；同一 mode 下实例 id 稳定。 */
export type AdapterFactory = () => AgentAdapter;

export interface AdapterFactoryOptions {
  mode: 'fake' | 'none' | 'codex-cli' | 'claude-code' | 'auto';
  /** 仅 fake 模式使用 */
  fakeOptions?: FakeAgentAdapterOptions;
  /** 可注入，测试用；默认取 config.dataDir */
  dataDir?: string;
  logger?: StructuredLogger;
  envInjector?: AgentEnvInjector;
  codexAuthMode?: AgentAuthMode;
  claudeAuthMode?: AgentAuthMode;
  /** 显式托管 CODEX_HOME；Codex 适配器构造时校验 */
  codexHome?: string;
}

/**
 * 按 NEXUS_ADAPTER 构造适配器工厂：
 * fake / codex-cli / claude-code 返回工厂，none 返回 null；
 * auto 的自动选择尚未实现（BE-325），打 warn 后按 none 处理。
 */
export function createAdapterFactory(options: AdapterFactoryOptions): AdapterFactory | null {
  switch (options.mode) {
    case 'fake': {
      const fakeOptions = options.fakeOptions ?? {};
      return () => new FakeAgentAdapter(fakeOptions);
    }
    case 'none':
      return null;
    case 'auto': {
      const logger = options.logger ?? createLogger({ defaultFields: { scope: 'adapter-factory' } });
      logger.warn('NEXUS_ADAPTER=auto 的自动选择待 BE-325 实现，当前按 none 处理');
      return null;
    }
    case 'codex-cli': {
      return () =>
        createCodexCliAdapter({
          envInjector: options.envInjector,
          authMode: options.codexAuthMode ?? 'gateway',
          ...(options.codexHome ? { codexHome: options.codexHome } : {}),
        });
    }
    case 'claude-code': {
      const { dataDir, envInjector } = options;
      return () =>
        createClaudeCodeAdapter({
          dataDir,
          envInjector,
          authMode: options.claudeAuthMode ?? 'gateway',
        });
    }
  }
}
