import { createLogger, type StructuredLogger } from '../logging';
import { createClaudeCodeAdapter } from './claude/claudeAdapter';
import { createCodexCliAdapter } from './codex/codexAdapter';
import { FakeAgentAdapter, type FakeAgentAdapterOptions } from './fakeAgentAdapter';
import type { AgentAdapter } from './types';

/** 每次调用都返回新实例；同一 mode 下实例 id 稳定。 */
export type AdapterFactory = () => AgentAdapter;

export interface AdapterFactoryOptions {
  mode: 'fake' | 'none' | 'codex-cli' | 'claude-code' | 'auto';
  /** 仅 fake 模式使用 */
  fakeOptions?: FakeAgentAdapterOptions;
  /** 可注入，测试用；默认取 config.dataDir */
  dataDir?: string;
  logger?: StructuredLogger;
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
      // CodexCliAdapterOptions 目前未声明 dataDir；此处只透传给实例，BE-324b 消费运行时目录时再收紧类型。
      const codexOptions = { dataDir: options.dataDir } as NonNullable<
        Parameters<typeof createCodexCliAdapter>[0]
      > & { dataDir?: string };
      return () => createCodexCliAdapter(codexOptions);
    }
    case 'claude-code': {
      const { dataDir } = options;
      return () => createClaudeCodeAdapter({ dataDir });
    }
  }
}
