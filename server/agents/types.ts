/**
 * 与 docs/AGENT_ADAPTER_INTERFACE.md 第二节一致的适配器接口（后端版本）。
 * AgentEvent 在文档中只给了事件名，这里补上信封：sequence 严格递增，由适配器产生、由 RunEventValidator 校验。
 */
export type AgentAdapterId =
  | 'codex-cli'
  | 'claude-code'
  | 'codex-desktop'
  | 'gemini-cli'
  | 'cursor'
  | 'antigravity'
  | 'qoder'
  | 'trae'
  | 'kiro'
  | 'opencode'
  /** 仅测试与 demo：NEXUS_ADAPTER=fake */
  | 'fake';

export interface AgentDetectResult {
  installed: boolean;
  executablePath?: string;
  version?: string;
  loginState: 'detected' | 'not_detected' | 'unknown';
  detail?: string;
}

export interface AgentTaskInput {
  taskId: string;
  goalId: string;
  prompt: string;
  workdir: string;
  model?: string;
  permission: '只读' | '可写' | '需审批';
  timeoutMs?: number;
}

export interface AgentStartOptions {
  task: AgentTaskInput;
  env: Record<string, string>;
  args?: string[];
}

export interface AgentCapabilities {
  headless: boolean;
  customGateway: boolean;
  structuredEvents: boolean;
  approvalControl: boolean;
  loginDetection: boolean;
  worktreeCompatible: boolean;
  processTreeKill: boolean;
  steer: boolean;
}

/** 已知事件类型；其他类型一律视为未知，只记诊断 */
export const KNOWN_AGENT_EVENT_TYPES = [
  'turn.status',
  'item.text.delta',
  'item.completed',
  'artifact.created',
  'evidence.created',
  'heartbeat',
] as const;
export type KnownAgentEventType = (typeof KNOWN_AGENT_EVENT_TYPES)[number];

export interface AgentEvent {
  sequence: number;
  type: string;
  at: string;
  payload: Record<string, unknown>;
}

/** 结束事件：turn.status 且 status 为 completed / failed；exitCode 非 0 一律不算成功 */
export interface TurnStatusPayload {
  status: 'started' | 'running' | 'completed' | 'failed';
  exitCode?: number | null;
  message?: string;
}

export interface AgentAdapter {
  readonly id: AgentAdapterId;
  readonly displayName: string;
  readonly capabilities: AgentCapabilities;
  detect(): Promise<AgentDetectResult>;
  start(options: AgentStartOptions): Promise<{ pid: number; startedAt: string }>;
  events(): AsyncIterable<AgentEvent>;
  steer(text: string): Promise<void>;
  stop(options?: { reason?: string; timeoutMs?: number }): Promise<void>;
}

export class AgentAdapterError extends Error {
  constructor(
    public readonly code:
      | 'AGENT_NOT_INSTALLED'
      | 'AGENT_NOT_LOGGED_IN'
      | 'AGENT_START_FAILED'
      | 'AGENT_UNSUPPORTED'
      | 'AGENT_TIMEOUT'
      | 'AGENT_EXIT_NONZERO'
      | 'AGENT_PROCESS_TREE_LEAK'
      | 'GATEWAY_UNREACHABLE',
    message: string
  ) {
    super(message);
  }
}
