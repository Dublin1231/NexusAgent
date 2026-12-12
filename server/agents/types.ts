import type { ApprovalActionKind, PolicyLevel } from '../orchestrator/policyRules';

/**
 * 与 docs/ARCHITECTURE.md §5.1、§5.2 一致的适配器抽象（Adapter + Session）与平台归一化事件契约。
 * 接口需同时承载 Codex（app-server / exec-json）与 Claude（Agent SDK / stream-json）两种形态，
 * 不为其中一家写死私有字段；事件流经 RunEventValidator 校验 sequence 严格递增与必填字段。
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
  /**
   * 派发阶段推断的任务是否会执行一般命令（VR-212 Codex 能力门禁依据）。
   * Dispatcher 派发的运行必须与能力门禁使用同一个值；未传表示派发阶段未给定结论。
   */
  willExecuteCommand?: boolean;
  timeoutMs?: number;
}

export interface AgentStartOptions {
  task: AgentTaskInput;
  env: Record<string, string>;
  args?: string[];
  /** S-13 续接已有线程/会话时传入原 sessionRef（BE-314 / BE-316） */
  resumeSessionRef?: string;
  /** 权限模式（架构 §5.5）；未传时由上层按目标默认值决定 */
  approvalMode?: 'on_request' | 'full_access';
  /** 可选协议偏好（如 app-server / exec-json / agent-sdk / stream-json） */
  protocolPreference?: string;
}

export type AgentEnvInjectionAdapterId = 'codex-cli' | 'claude-code';

export interface AgentEnvInjectionRequest {
  adapterId: AgentEnvInjectionAdapterId;
  baseEnv: NodeJS.ProcessEnv;
  callerEnv: Record<string, string>;
  model?: string;
  taskId?: string;
  platform?: NodeJS.Platform;
}

export type AgentEnvInjection =
  | {
      kind: 'codex-cli';
      env: Record<string, string>;
      codexHome: string;
      codexConfigToml: string;
    }
  | {
      kind: 'claude-code';
      env: Record<string, string>;
      settingSources: string[];
    };

/**
 * 纯数据注入边界：实现不得启动 CLI、写文件或读取 Agent 的真实 home。
 * 网关配置由 createEnvInjector() 闭包持有，forRun() 只做 env/config 数据生成。
 */
export interface AgentEnvInjector {
  forRun(request: AgentEnvInjectionRequest): AgentEnvInjection;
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
  usage: boolean;
  resume: boolean;
}

export interface CapabilityVerificationEntry {
  status: 'verified' | 'unverified';
  evidence?: string;
  note?: string;
}

/** 已知归一化事件类型（架构 §5.2）；其他类型一律视为未知，保留原文并标记 unknown，不丢弃 */
export const KNOWN_AGENT_EVENT_TYPES = [
  'turn.status',
  'item.text.delta',
  'item.started',
  'item.completed',
  'permission.requested',
  'permission.resolved',
  'usage.delta',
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

export type ItemTextChannel = 'assistant' | 'reasoning_summary';

export interface ItemTextDeltaPayload {
  channel?: ItemTextChannel;
  text: string;
  itemId?: string;
}

export type AgentItemKind = 'command' | 'file_change' | 'tool' | 'message';

export interface ItemStartedPayload {
  itemId: string;
  kind: AgentItemKind;
  title?: string;
  detail?: unknown;
}

export interface ItemCompletedPayload {
  itemId: string;
  kind: AgentItemKind;
  title?: string;
  detail?: unknown;
  summary?: string;
  status?: 'completed' | 'failed';
}

export interface PermissionRequestedPayload {
  callId: string;
  tool: string;
  command?: string;
  paths?: string[];
  urls?: string[];
  raw?: unknown;
}

export type PermissionResolvedDecision = 'allow' | 'deny' | 'auto';

export interface PermissionResolvedPayload {
  callId: string;
  decision: PermissionResolvedDecision | PermissionDecision;
  message?: string;
  interrupt?: boolean;
}

export interface UsageDeltaPayload {
  model: string;
  inputTokens: number;
  cachedInputTokens?: number;
  outputTokens: number;
  source: 'agent_event' | 'gateway' | 'estimate' | string;
  /** 本条 payload 始终是增量；true 表示按权威终值（如 Claude result.modelUsage）对已发增量做补差 */
  isFinalAdjustment?: boolean;
  costUsd?: number;
}

export type StopReason = 'user' | 'timeout' | 'budget' | 'shutdown' | 'protocol_error';

export interface PermissionRequest {
  callId: string;
  tool: string;
  command?: string;
  paths?: string[];
  urls?: string[];
  /**
   * 适配器侧的策略结论。runService 以此为准，并与其本地重算结果取更严的一方；
   * 未携带时由 runService 自行调用 evaluatePolicy。
   */
  policy?: {
    decision: PolicyLevel;
    ruleId: string;
    reason: string;
    actionKind?: ApprovalActionKind;
    autoApproved?: boolean;
  };
  raw: unknown;
}

export type PermissionDecision =
  | { behavior: 'allow' }
  | { behavior: 'deny'; message: string; interrupt?: boolean };

export interface SessionHooks {
  /** Agent 请求执行工具或命令时调用；返回的 Promise 在用户或策略做出决定前一直挂起 */
  onPermissionRequest(req: PermissionRequest): Promise<PermissionDecision>;
}

export interface AgentSession {
  readonly pid: number | null;
  readonly sessionRef: string | null;
  /** 统一归一化事件流；流结束 = 运行结束 */
  events(): AsyncIterable<AgentEvent>;
  /** 运行中注入引导文本；不支持时抛 AgentAdapterError('AGENT_UNSUPPORTED') */
  steer(text: string): Promise<void>;
  /** 协议层软中断；对于忽略中断的会话，由上层调用 stop(reason, graceMs) 强杀 */
  interrupt(): Promise<void>;
  /** 停止会话（先协议中断，等待 graceMs 后强杀进程树），返回未能清理的残留 pid */
  stop(reason: StopReason, graceMs: number): Promise<{ leaked: number[] }>;
}

export interface AgentAdapter {
  readonly id: AgentAdapterId;
  readonly displayName: string;
  readonly capabilities: AgentCapabilities;
  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
  detect(opts?: { timeoutMs?: number }): Promise<AgentDetectResult>;
  createSession(opts: AgentStartOptions & { hooks: SessionHooks }): Promise<AgentSession>;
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
