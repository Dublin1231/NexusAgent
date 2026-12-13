/**
 * NexusAgent Workbench 领域模型与接口契约类型（前端共享层）。
 *
 * 设计原则：
 * 1. 以 `src/types/platform.ts` 为唯一事实来源，本文件只做聚合、别名与少量契约补充，
 *    不复制字段、不另造一套与前端冲突的实体定义。
 * 2. 目标（Goal）当前没有独立实体类型，由 `Conversation` + `goalKind/goalTaskIds/threadStatus`
 *    投影而来；这里用类型别名明确表达这一现状。
 * 3. 工作树（Worktree）与用量（Usage）当前只有设置项 / 派生字段，没有持久化实例实体；
 *    这里保留同名类型但注明其真实来源，避免后端误以为前端已有完整实体。
 * 4. SSE 事件类型只覆盖 mock 中已出现的三个事件名；payload 中未在 mock 展示的字段
 *    标注为“目标契约 / 待确认”，不得当作已实现能力。
 */

import type {
  AgentConfig,
  AgentRun,
  ApprovalItem,
  ApprovalMode,
  Conversation,
  CustomModelVendor,
  EvidenceFile,
  ExecutorConfig,
  ModelGatewayPort,
  ModelGatewayStatus,
  ModelProviderConfig,
  NotificationItem,
  ProjectItem,
  RouterDispatchPlan,
  RouterDispatchStep,
  TaskNode,
  WorkflowItem,
} from '../types/platform';
import type {
  ChangeScope,
  GoalChangeFileItem,
  GoalContextData,
  GoalOutputItem,
  GoalProgressItem,
  GoalSubAgentItem,
  NewTabSearchResult,
  RightPanelTab,
  RightPanelTabKind,
  SubAgentStatus,
} from '../utils/sidebarHelpers';
import type {
  EvidencePanelTab,
  EvidencePanelTabKind,
} from '../utils/evidencePanelHelpers';
import type {
  RunsPanelTab,
  RunsPanelTabKind,
} from '../utils/runsPanelHelpers';
import type {
  TasksPanelTab,
  TasksPanelTabKind,
} from '../utils/tasksPanelHelpers';
import type {
  WorkflowsPanelTab,
  WorkflowsPanelTabKind,
} from '../utils/workflowsPanelHelpers';
import type {
  DirectMessageThread,
  SpaceChannel,
} from '../utils/spaceHelpers';
import type {
  ApiResponse,
  BootstrapSnapshot,
  ModelGatewayStatusPayload,
  PaginatedPayload,
  ValidationFieldError,
} from './apiContracts';

// ============================================================================
// 1. 直接复用前端现有类型（re-export，不复制字段）
// ============================================================================

export type * from '../types/platform';

export type {
  ChangeScope,
  GoalChangeFileItem,
  GoalContextData,
  GoalOutputItem,
  GoalProgressItem,
  GoalSubAgentItem,
  NewTabSearchResult,
  RightPanelTab,
  RightPanelTabKind,
  SubAgentStatus,
} from '../utils/sidebarHelpers';

export type {
  DirectMessageThread,
  SpaceChannel,
} from '../utils/spaceHelpers';

export type {
  EvidencePanelTab,
  EvidencePanelTabKind,
} from '../utils/evidencePanelHelpers';

export type {
  RunsPanelTab,
  RunsPanelTabKind,
} from '../utils/runsPanelHelpers';

export type {
  TasksPanelTab,
  TasksPanelTabKind,
} from '../utils/tasksPanelHelpers';

export type {
  WorkflowsPanelTab,
  WorkflowsPanelTabKind,
} from '../utils/workflowsPanelHelpers';

export type {
  ApiResponse,
  BootstrapSnapshot,
  ModelGatewayStatusPayload,
  PaginatedPayload,
  ValidationFieldError,
} from './apiContracts';

// ============================================================================
// 2. 领域实体别名（与前端类型保持同一份定义）
// ============================================================================

/** 项目 / 工程工作空间。对应 `ProjectItem`。 */
export type Project = ProjectItem;

/**
 * 目标。当前前端没有独立 Goal 实体，目标由会话投影：
 * `Conversation.goalKind`、`goalTaskIds`、`threadStatus` 共同描述目标视图。
 */
export type Goal = Conversation;

/** 任务节点。对应 `TaskNode`。 */
export type Task = TaskNode;

/** 执行者（Agent 来源 + 模型 + 职责 + 权限）。对应 `ExecutorConfig`。 */
export type Executor = ExecutorConfig;

/** Agent 角色配置。与 Executor 不是同一层：Executor 是“派发实例”，AgentConfig 是“角色定义”。 */
export type AgentProfile = AgentConfig;

/** 子智能体 / 派发单元。对应右侧面板的 `GoalSubAgentItem`。 */
export type SubAgent = GoalSubAgentItem;

/** 派发计划。对应 `RouterDispatchPlan`。 */
export type Dispatch = RouterDispatchPlan;

/** 派发步骤。对应 `RouterDispatchStep`。 */
export type DispatchStep = RouterDispatchStep;

/** 运行实例。对应 `AgentRun`。 */
export type Run = AgentRun;

/** 审批单。对应 `ApprovalItem`。 */
export type Approval = ApprovalItem;

/** 存证文件。对应 `EvidenceFile`。 */
export type Evidence = EvidenceFile;

/** 文件级变更。对应右侧面板 `GoalChangeFileItem`。 */
export type Change = GoalChangeFileItem;

/** 模型来源（订阅 Agent 或自定义 API 网关）。对应 `ModelProviderConfig`。 */
export type Provider = ModelProviderConfig;

/** 自定义厂商。对应 `CustomModelVendor`。 */
export type Vendor = CustomModelVendor;

/** 工作流。对应 `WorkflowItem`。 */
export type Workflow = WorkflowItem;

/** 通知。对应 `NotificationItem`。 */
export type Notification = NotificationItem;

/** 目标输出项。对应右侧面板 `GoalOutputItem`。 */
export type GoalOutput = GoalOutputItem;

/** 目标进度项。对应右侧面板 `GoalProgressItem`。 */
export type GoalProgress = GoalProgressItem;

/** 目标上下文聚合。对应 `GoalContextData`。 */
export type GoalContext = GoalContextData;

/** 右侧面板标签。对应 `RightPanelTab`。 */
export type PanelTab = RightPanelTab;

/** 右侧面板标签类型。对应 `RightPanelTabKind`。 */
export type PanelTabKind = RightPanelTabKind;

// ============================================================================
// 3. 枚举别名与状态类型
// ============================================================================

export type TaskStatus = TaskNode['status'];
export type RunStatus = AgentRun['status'];
export type EvidenceStatus = EvidenceFile['status'];
export type ApprovalStatus = ApprovalItem['status'];
export type ProjectStatus = ProjectItem['status'];
export type WorkflowStatus = WorkflowItem['status'];
export type AgentStatus = AgentConfig['status'];
export type ExecutorPermission = ExecutorConfig['permission'];

/** 存证核验接口允许写入的状态（是 EvidenceStatus 的子集）。 */
export type EvidenceVerifyStatus = '已核验' | '待归档' | '驳回';

/** 审批接口允许提交的结论。`驳回` 写入状态 `已驳回`（OQ-14，2026-11-24）。 */
export type ApprovalDecision = '已批准' | '已拒绝' | '驳回';

/** 目标分工方式。内部会话 `mode` 仍为 `router | single | multi`，两者不可混用。 */
export type DivisionMode = 'auto' | 'single' | 'collab';

/** 目标提交策略（纯函数 `resolveGoalSubmitStrategy` 的返回值）。 */
export type GoalSubmitStrategy =
  | 'direct_single'
  | 'single_with_split_suggestion'
  | 'direct_collab';

/** 拆分建议。对应 `SplitSuggestionData`。 */
export type SplitSuggestion = import('../types/platform').SplitSuggestionData;

/** 目标线程状态。 */
export type GoalThreadStatus = NonNullable<Conversation['threadStatus']>;

/** 目标类型。 */
export type GoalKind = NonNullable<Conversation['goalKind']>;

/** 目标权限模式。与后端 `goals.approval_mode` 一一对应。 */
export type GoalApprovalMode = ApprovalMode;

const APPROVAL_MODE_LABELS: Record<ApprovalMode, string> = {
  full_access: '完全访问',
  on_request: '按需确认',
};

/** 权限模式的中文展示名；中英文映射只在这里维护。 */
export function approvalModeLabel(mode: ApprovalMode | null | undefined): string {
  return mode === 'full_access' ? APPROVAL_MODE_LABELS.full_access : APPROVAL_MODE_LABELS.on_request;
}

// ============================================================================
// 4. 网关、预授权、工作树、用量等契约补充
// ============================================================================

/** 网关状态载荷（`status/port/actualPort/error`）。 */
export type GatewayStatus = ModelGatewayStatusPayload;

/** 网关状态枚举（`running | stopped | failed`）。 */
export type GatewayState = ModelGatewayStatus;

/** 网关端口（`dynamic | number | null`）。 */
export type GatewayPort = ModelGatewayPort;

export type PreAuthRuleMode = '每次确认' | '自动放行' | '禁止';

/**
 * 预授权规则。
 *
 * 当前仅存在于 `SettingsModule.tsx` 的组件内 state，没有导出类型、没有后端字段；
 * 这里按实际使用的四个字段固化契约，供后端建表时对齐。
 */
export interface PreAuthRule {
  id: string;
  title: string;
  desc: string;
  mode: PreAuthRuleMode;
}

/**
 * 工作树设置。
 *
 * 当前仅存在于 `SettingsExtendedPanels.tsx` 的扩展设置中，没有 Worktree 实例实体。
 */
export interface WorktreeSettings {
  worktreeBaseDir: string;
  worktreeBranchPrefix: string;
  worktreeAutoCleanup: boolean;
  worktreeMaxParallel: number;
}

/**
 * 工作树。
 *
 * 注意：前端当前没有 Worktree 实例类型；此别名只代表“工作树设置”，
 * 不代表某个已创建的 worktree 实例。实例实体（projectId/taskId/path/branch/status）
 * 属于后端待定义范围，见 `docs/DOMAIN_MODEL.md` 的差异一节。
 */
export type Worktree = WorktreeSettings;

/** 单次运行的展示型用量字段（来自 AgentRun）。 */
export type RunUsage = Pick<
  AgentRun,
  'cost' | 'tokens' | 'contextUsage' | 'toolCallCount'
>;

/** 目标上下文中的派生用量。 */
export type GoalUsage = GoalContextData['used']['usage'];

/**
 * 用量。
 *
 * 当前前端没有独立持久化 Usage 实体，只有目标上下文中的派生用量；
 * 这里以 GoalUsage 作为契约别名，避免另造一份冲突定义。
 */
export type Usage = GoalUsage;

// ============================================================================
// 5. API 载荷类型
// ============================================================================

export type ProjectListPayload = PaginatedPayload<Project>;
export type TaskListPayload = PaginatedPayload<Task>;
export type EvidenceListPayload = PaginatedPayload<Evidence>;
export type RunListPayload = PaginatedPayload<Run>;
export type WorkflowListPayload = PaginatedPayload<Workflow>;
export type ApprovalListPayload = PaginatedPayload<Approval>;
export type ProviderListPayload = PaginatedPayload<Provider>;
export type ExecutorListPayload = PaginatedPayload<Executor>;
export type GoalListPayload = PaginatedPayload<Goal>;

/** 存证核验接口响应。 */
export interface EvidenceVerifyResult {
  fileId: string;
  status: EvidenceVerifyStatus;
  note?: string;
  verifiedAt: string;
}

/** 创建任务接口响应（当前 server.ts 返回完整 TaskNode）。 */
export type CreateTaskResult = Task;

/** 创建智能体接口响应。 */
export interface CreateAgentResult {
  id: string;
  name: string;
  displayName?: string;
  description?: string;
  runtime: string;
  model: string;
  fastMode?: boolean;
  avatar?: string;
  status: AgentStatus;
}

/** 创建模型厂商接口响应（不包含完整 API Key）。 */
export type CreateProviderResult = Vendor;

/** 网关启停接口响应。 */
export type GatewayActionResult = GatewayStatus;

// ============================================================================
// 6. SSE 事件契约（仅覆盖 mock 已出现的事件名）
// ============================================================================

/**
 * mock 中出现过的 SSE 事件名：
 * - `turn.status`
 * - `item.text.delta`（channel = reasoning_summary | answer）
 * - `item.completed`
 *
 * 心跳、重连、工具调用、审批请求等事件尚未实现，不在本联合类型中虚构。
 */
export type StreamEventName =
  | 'turn.status'
  | 'item.text.delta'
  | 'item.completed';

/** SSE 事件信封。`id` 与 `revision` 用于 `Last-Event-ID` 断点续传。 */
export interface StreamEventEnvelope<
  TName extends StreamEventName = StreamEventName,
  TData = unknown
> {
  id: string;
  revision: number;
  event: TName;
  data: TData;
}

/**
 * `turn.status` 载荷。
 *
 * mock 仅展示 `status -> running`；其余状态值待后端确认。
 */
export interface TurnStatusEventData {
  status: string;
}

/**
 * `item.text.delta` 载荷。
 *
 * mock 仅展示 `channel`；增量文本字段名（`delta` / `text`）待后端确认。
 */
export interface ItemTextDeltaEventData {
  channel: 'reasoning_summary' | 'answer';
  delta: string;
}

/**
 * `item.completed` 载荷。
 *
 * mock 展示 `latency` 与 `tokens`；字段单位与是否必填待后端确认。
 */
export interface ItemCompletedEventData {
  latencySec?: number;
  tokens?: number;
}

// ============================================================================
// 7. 常用查询类型
// ============================================================================

export interface PageQuery {
  page?: number;
  pageSize?: number;
  sort?: string;
  order?: 'asc' | 'desc';
}

export interface ProjectListQuery extends PageQuery {
  status?: ProjectStatus;
  keyword?: string;
}

export interface TaskListQuery extends PageQuery {
  status?: TaskStatus;
  ownerId?: string;
  goalId?: string;
}

export interface EvidenceListQuery extends PageQuery {
  status?: EvidenceStatus;
  type?: EvidenceFile['type'];
  taskId?: string;
}

export interface RunListQuery extends PageQuery {
  status?: RunStatus;
  taskId?: string;
  agentId?: string;
}

export interface ApprovalListQuery extends PageQuery {
  goalId?: string;
  taskId?: string;
  status?: ApprovalStatus;
}

export interface WorkflowListQuery extends PageQuery {
  status?: WorkflowStatus;
  category?: string;
}

export interface ChangeQuery {
  scope?: ChangeScope;
  subAgentId?: string;
}
