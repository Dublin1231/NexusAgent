import {
  AgentAdapterError,
  type AgentAdapter,
  type AgentCapabilities,
  type AgentDetectResult,
  type AgentEvent,
  type AgentStartOptions,
} from './types';

/**
 * FakeAgentAdapter：只用于契约测试与 demo（NEXUS_ADAPTER=fake）。不启动任何子进程。
 * 默认输出确定性的事件序列：开始 → 步骤 → 产物 → 存证 → 结束。
 * 可通过 script 注入异常序列（乱序、重复结束、未知事件、非 0 退出码），用于验证事件校验。
 */
export type FakeScript = (task: AgentStartOptions['task']) => Omit<AgentEvent, 'at'>[];

export const DEFAULT_FAKE_SCRIPT: FakeScript = (task) => [
  { sequence: 1, type: 'turn.status', payload: { status: 'started' } },
  { sequence: 2, type: 'item.text.delta', payload: { text: `分析任务：${task.prompt.slice(0, 40)}` } },
  { sequence: 3, type: 'item.completed', payload: { summary: '步骤完成' } },
  {
    sequence: 4,
    type: 'artifact.created',
    payload: { name: 'fake-output.patch', kind: 'diff', content: `--- a/README.md\n+++ b/README.md\n@@\n+fake change for ${task.taskId}\n` },
  },
  {
    sequence: 5,
    type: 'evidence.created',
    payload: { name: 'fake-test-log.txt', type: '测试日志', content: `fake run for ${task.taskId}: 3 passed, 0 failed\n` },
  },
  { sequence: 6, type: 'turn.status', payload: { status: 'completed', exitCode: 0 } },
];

const FAKE_CAPABILITIES: AgentCapabilities = {
  headless: true,
  customGateway: false,
  structuredEvents: true,
  approvalControl: false,
  loginDetection: false,
  worktreeCompatible: false,
  processTreeKill: false,
  steer: false,
};

export class FakeAgentAdapter implements AgentAdapter {
  readonly id = 'fake' as const;
  readonly displayName = 'Fake Agent（测试用）';
  readonly capabilities = FAKE_CAPABILITIES;

  private task: AgentStartOptions['task'] | null = null;
  private stopped = false;

  constructor(
    private readonly opts: { script?: FakeScript; stepDelayMs?: number; clock?: () => string } = {}
  ) {}

  async detect(): Promise<AgentDetectResult> {
    return { installed: true, loginState: 'unknown', detail: '测试替身，不代表任何真实 Agent' };
  }

  async start(options: AgentStartOptions) {
    if (this.task) throw new AgentAdapterError('AGENT_START_FAILED', 'FakeAgentAdapter 实例只能启动一次');
    this.task = options.task;
    return { pid: 0, startedAt: (this.opts.clock ?? (() => new Date().toISOString()))() };
  }

  async *events(): AsyncIterable<AgentEvent> {
    if (!this.task) throw new AgentAdapterError('AGENT_START_FAILED', '尚未 start');
    const clock = this.opts.clock ?? (() => new Date().toISOString());
    for (const ev of (this.opts.script ?? DEFAULT_FAKE_SCRIPT)(this.task)) {
      if (this.stopped) return;
      if (this.opts.stepDelayMs) await new Promise((r) => setTimeout(r, this.opts.stepDelayMs));
      if (this.stopped) return;
      yield { ...ev, at: clock() };
    }
  }

  async steer(_text: string): Promise<void> {
    throw new AgentAdapterError('AGENT_UNSUPPORTED', 'FakeAgentAdapter 不支持 steer');
  }

  async stop(): Promise<void> {
    this.stopped = true;
  }
}
