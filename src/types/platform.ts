export type ModuleId = 'inbox' | 'chat' | 'tasks' | 'files' | 'runs' | 'workflows' | 'agents' | 'settings';

export type AppearanceTheme = 'default' | 'ivory-clean' | 'ivory';

export type FontPreset = 'default' | 'claude-serif';

export type GoalDivisionMode = 'auto' | 'single' | 'collab';

export type ModelProviderId =
  | 'codex'
  | 'claude-code'
  | 'gemini-cli'
  | 'cursor'
  | 'antigravity'
  | 'qoder'
  | 'trae'
  | 'kiro'
  | 'opencode'
  | 'custom-api';

export type ExecutorPermission = '只读' | '可写' | '需审批';

/** 该 Agent 是否已验证可以通过本机模型网关（如 Magpie）接入自定义模型 */
export type CustomGatewaySupport = 'verified' | 'unverified' | 'no';

export type CustomModelProtocol = 'openai' | 'anthropic';

export type ModelGatewayStatus = 'running' | 'stopped' | 'failed';

/** 网关端口：动态分配或具体端口号；未运行时为 null */
export type ModelGatewayPort = 'dynamic' | number | null;

export interface ExecutorConfig {
  id: string;
  name: string;
  providerId: ModelProviderId;
  model: string;
  roleTag: string;
  permission: ExecutorPermission;
  /** 仅 providerId = custom-api 时可绑定具体厂商（model_vendors.id），用于厂商专属计价 */
  vendorId?: string | null;
  /** 后端乐观锁版本；演示数据无此字段 */
  version?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface CustomModelVendor {
  id: string;
  name: string;
  protocol: CustomModelProtocol;
  baseUrl: string;
  models: string[];
  /** 本地服务（如 Ollama）可以不需要 Key */
  requiresKey: boolean;
  hasKey: boolean;
  /** 仅保存脱敏后的末四位用于界面展示，绝不持久化明文密钥 */
  apiKeyLast4?: string;
  /** 内置预设厂商；用户添加的自定义 API 为 false */
  preset?: boolean;
}

export interface ModelProviderConfig {
  id: ModelProviderId;
  name: string;
  shortBadge: string;
  icon?: string;
  kind: 'subscription' | 'custom-api';
  cliName?: string;
  integrationStatus?: 'verified' | 'unverified';
  supportsCustomGateway?: CustomGatewaySupport;
  supportsCustomGatewayDetail?: string;
  enabled: boolean;
  configured: boolean;
  /** 订阅类：账号与登录态；real 模式未验证时为 null */
  accountLabel?: string | null;
  loggedIn?: boolean | null;
  loginCheckStatus?: 'idle' | 'detected' | 'not_detected' | null;
  models: string[];
  /** 自定义模型：内置本机模型网关（如 Magpie） */
  gatewayStatus?: ModelGatewayStatus | null;
  gatewayPort?: ModelGatewayPort;
  /** 动态端口下由系统分配的实际端口，仅用于演示展示 */
  gatewayActualPort?: number | null;
  gatewayError?: string;
  gatewayVendors?: CustomModelVendor[];
}

export interface ModelTierAssignment {
  providerId: ModelProviderId | '';
  model: string;
}

export interface ModelOrchestrationConfig {
  orchestrationSource: 'mid' | 'primary' | 'custom';
  orchestrationCustomModel: string;
  autoFallbackToPrimary: boolean;
  tiers: {
    high: ModelTierAssignment;
    mid: ModelTierAssignment;
    low: ModelTierAssignment;
  };
  advisor: {
    enabled: boolean;
    providerId: ModelProviderId | '';
    model: string;
  };
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  role: string;
  department: string;
  avatar: string;
  isLoggedIn: boolean;
  status?: '在线' | '忙碌' | '勿扰' | '离开';
  bio?: string;
  teamTemplateName?: string;
}

export type SettingsTabId =
  | 'profile'
  | 'friends'
  | 'preferences'
  | 'shortcuts'
  | 'voice'
  | 'project-storage'
  | 'worktree'
  | 'desktop-pet'
  | 'import-data'
  | 'archived-chats'
  | 'model-sources'
  | 'executors'
  | 'model-orchestration'
  | 'multimodal'
  | 'web-search'
  | 'pre-auth'
  | 'hooks'
  | 'dream'
  | 'browser-ext'
  | 'computer-use'
  | 'remote-control'
  | 'about'
  | 'general'
  | 'agent-access'
  | 'notifications'
  | 'appearance'
  | 'language'
  | 'models'
  | 'connectors'
  | 'members'
  | 'approvals'
  | 'costs'
  | 'data'
  | 'system-states'
  | 'dialogs-spec'
  | 'ui-spec'
  | 'api-contracts';

export type LocalExecutionMode = 'local' | 'worktree' | 'cloud';

export type AgentTabId =
  | 'overview'
  | 'basic'
  | 'instructions'
  | 'model'
  | 'tools'
  | 'knowledge'
  | 'permissions'
  | 'collaboration'
  | 'evaluation'
  | 'versions';

export type SystemStateMode =
  | 'normal'
  | 'empty'
  | 'loading'
  | 'error'
  | 'offline'
  | 'forbidden'
  | 'service_unavailable';

export interface ProjectItem {
  id: string;
  name: string;
  /** @deprecated 统一本地文件夹工作区模型，UI 不再区分研发/业务表单 */
  projectType?: 'dev' | 'business';
  /** @deprecated */
  businessGoal?: string;
  status: '正常运行' | '构建中' | '需关注';
  branch: string;
  commit: string;
  candidateBranch: string;
  candidateCommit: string;
  updatedAt: string;
  directory: string;
  /** 对应后端落库字段 projects.directory_path */
  directory_path?: string | null;
  isGit?: boolean;
  localMode?: LocalExecutionMode;
  /** 后端 projects.last_opened_at；最近项目排序以此为准 */
  lastOpenedAt?: string | null;
  /** 后端 Git 工作区是否存在未提交变更 */
  dirty?: boolean;
}

export interface OnboardingAppState {
  completed: boolean;
  skipped: boolean;
  step: 1 | 2 | 3;
  unlimitedBudget: boolean;
  budgetRmb: number | null;
  updatedAt: string;
}

export interface ToolCallStep {
  id: string;
  title: string;
  toolName: string;
  duration: string;
  status: 'completed' | 'running' | 'failed';
  command?: string;
  output?: string;
}

export interface DiffLine {
  oldLine?: number;
  newLine?: number;
  type: 'context' | 'add' | 'del';
  content: string;
}

export interface FileDiffItem {
  id: string;
  branch: string;
  filePath: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
}

export interface ChatAttachment {
  id: string;
  title: string;
  size: string;
  fileId?: string;
}

export interface RouterDispatchStep {
  id: string;
  agentId: string;
  agentName: string;
  agentRole: string;
  taskSummary: string;
  estimatedTokens: number;
  estimatedCostRmb: number;
  status: 'pending' | 'running' | 'completed';
}

export interface RouterDispatchPlan {
  id: string;
  intentSummary: string;
  totalEstimatedTokens: number;
  totalEstimatedCostRmb: number;
  dispatched: boolean;
  steps: RouterDispatchStep[];
}

export interface ChatErrorInfo {
  title?: string;
  message: string;
  linkText?: string;
  linkUrl?: string;
  requestId?: string;
}

export interface SplitSuggestionData {
  id: string;
  taskCount: number;
  executorCount: number;
  /** null 表示暂无真实历史估算，显示「暂无法估算」 */
  usageMultiplier: number | null;
  reason: string;
  proposedPlan: RouterDispatchPlan;
  status: 'pending' | 'accepted' | 'dismissed';
}

export interface CustomerReplyDraftData {
  id: string;
  customerMessage: string;
  draftText: string;
  references: { title: string; snippet: string }[];
  sensitiveMatches: string[];
  status: 'ready' | 'copied' | 'discarded';
  evidenceId?: string;
}

export interface ChatMessage {
  id: string;
  senderType: 'user' | 'agent';
  agentId?: string;
  agentName?: string;
  agentRoleIcon?: string;
  timestamp: string;
  reasoningSummary?: string;
  content: string;
  attachments?: ChatAttachment[];
  toolCalls?: ToolCallStep[];
  toolCallTimestamp?: string;
  fileDiffs?: FileDiffItem[];
  routerDispatch?: RouterDispatchPlan;
  splitSuggestion?: SplitSuggestionData;
  customerReplyDraft?: CustomerReplyDraftData;
  durationSec?: number;
  statusText?: string;
  errorInfo?: ChatErrorInfo;
}

/** 目标权限模式（Q-D）：按需确认 / 完全访问 */
export type ApprovalMode = 'on_request' | 'full_access';

export interface Conversation {
  id: string;
  projectId: string;
  title: string;
  subtitle?: string;
  pinned: boolean;
  updatedAt: string;
  mode: 'router' | 'single' | 'multi';
  primaryAgentId: string;
  threadStatus?: 'idle' | 'running' | 'pending_approval' | 'done';
  /** 目标视图标记：独立完成或团队协作目标（演示阶段映射到现有会话） */
  goalKind?: 'single' | 'collab';
  goalAutoClassified?: boolean;
  goalTaskIds?: string[];
  /** 当用户在自动拆分建议卡中选择「继续独立完成」后置为 true，不再重复提示 */
  splitSuggestionDismissed?: boolean;
  /** 目标权限模式；后端 Goal DTO 返回，演示数据可缺省 */
  approvalMode?: ApprovalMode;
  messages: ChatMessage[];
  /** 后端乐观锁版本；演示数据无此字段 */
  version?: number;
}

export interface NavigationFocus {
  type: 'task' | 'evidence' | 'run' | 'workflow' | 'settingsTab';
  id: string;
  subTab?: string;
}

export interface NavigateTarget {
  module: ModuleId;
  focus?: NavigationFocus;
}

export interface TaskNode {
  id: string;
  number: string;
  title: string;
  description: string;
  status: '已完成' | '进行中' | '待审批' | '已阻塞' | '待开始';
  ownerId: string;
  ownerName: string;
  upstreamName?: string;
  goalTitle?: string;
  branch: string;
  startedAt: string;
  duration: string;
  progress: number;
  fileCount: number;
  primaryFile: string;
  additions: number;
  deletions: number;
  latestCommitMsg: string;
  latestCommitHash: string;
  latestCommitTime: string;
  nextStep: string;
  notes: string;
  dependencies: string[];
  parallelGroup?: string;
  /** 后端字段：所属目标（= 会话 ID，OQ-13）；演示数据无此字段 */
  goalId?: string | null;
  /** 后端乐观锁版本；演示数据无此字段 */
  version?: number;
}

export interface EvidenceChainStep {
  id: string;
  title: string;
  description: string;
  timestamp: string;
  status: 'completed' | 'pending' | 'warning';
}

export interface EvidenceFile {
  id: string;
  name: string;
  size: string;
  dimensions?: string;
  type: '设计稿' | '代码Diff' | '测试日志' | '运行报告' | '截屏存证' | '客户回复' | '审批记录';
  taskGroup: string;
  taskGroupCompleteness: string;
  taskId: string;
  taskTitle: string;
  submitter: string;
  updatedAt: string;
  status: '已核验' | '待归档' | '存证中' | '存证缺失' | '驳回';
  branch: string;
  commit: string;
  hash: string;
  additions?: number;
  deletions?: number;
  fileCount?: number;
  previewContent?: string;
  chain: EvidenceChainStep[];
  /** 后端乐观锁版本与核验记录（OQ-06）；演示数据无此字段 */
  version?: number;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  verificationNote?: string | null;
}

export interface RunStep {
  id: string;
  timestamp: string;
  title: string;
  description: string;
  category: '初始化' | '代码检索' | '依赖解析' | '单测执行' | '环境构建' | '发布准备';
  status: 'completed' | 'running' | 'failed';
  duration: string;
  badge?: string;
  additions?: number;
  deletions?: number;
  command?: string;
  commandOutput?: string[];
  outputSummary?: string;
  expanded?: boolean;
}

export interface AgentRun {
  id: string;
  title: string;
  status: '运行中' | '等待中' | '待人工干预' | '已完成' | '已终止';
  taskId: string;
  taskTitle: string;
  agentId: string;
  agentName: string;
  workdir: string;
  branch: string;
  model: string;
  startedAt: string;
  duration: string;
  cost: string;
  contextUsage: string;
  tokens: string;
  toolCallCount: number;
  currentStepTitle: string;
  steps: RunStep[];
}

export interface WorkflowNode {
  id: string;
  type: '触发器' | '分支判断' | '脚本执行' | '人工审批' | '智能体协同';
  title: string;
  summary: string;
  command?: string;
  workdir?: string;
  timeoutMinutes?: number;
  stopOnFailure?: boolean;
  retryPolicy?: string;
  agentName?: string;
  saveAsEvidence?: boolean;
  branchLabel?: '满足' | '异常';
}

export interface WorkflowItem {
  id: string;
  name: string;
  category: string;
  description: string;
  status: '已发布' | '草稿' | '运行中' | '已停用';
  isPreset: boolean;
  isShared: boolean;
  nodeCount: number;
  approvalCount: number;
  branchCount: number;
  usageCount: number;
  updatedAt: string;
  version: string;
  creator: string;
  avgDuration: string;
  successRate: string;
  lastRunTime?: string;
  lastRunStatus?: '成功' | '运行中' | '失败';
  nodes: WorkflowNode[];
  requiredConnectors: { name: string; connected: boolean }[];
}

export interface AgentToolConfig {
  id: string;
  name: string;
  description: string;
  connected: boolean;
  permission: '只读授权' | '按需确认' | '完全授权' | '高危审批' | '已禁用';
}

export interface AgentEvalItem {
  id: string;
  name: string;
  status: '通过' | '未通过' | '运行中';
  lastRunAt: string;
  score?: string;
}

export interface AgentVersionItem {
  version: string;
  status: '已发布' | '草稿' | '历史归档';
  updatedAt: string;
  author: string;
  summary: string;
  changesCount?: number;
  diffPreview: string;
}

export interface AgentConfig {
  id: string;
  name: string;
  displayName?: string;
  roleType: '系统内置' | '自定义角色';
  iconType: 'pm' | 'architect' | 'fe' | 'be' | 'qa' | 'ops' | 'support';
  avatar?: string;
  status: '活跃' | '运行中' | '就绪' | '维护中';
  runtime: '沙箱容器' | '远程执行器' | string;
  responseMode: '流式输出' | '全量批处理' | '严格结构化';
  description: string;
  owner: string;
  currentVersion: string;
  draftVersion: string;
  unpublishedChanges: number;
  updatedAt: string;
  fastMode?: boolean;
  scope: '全局项目' | '限定模块';
  workStyle: string;
  basicRules: string[];
  instructions: {
    role: string;
    goal: string;
    principles: string;
    outputFormat: string;
  };
  modelConfig: {
    primaryModel: string;
    fallbackModel: string;
    reasoningEffort: '低延时' | '中等' | '深度思考';
    contextWindow: '128K' | '64K' | '32K';
    temperature: number;
    autoFallback: boolean;
  };
  tools: AgentToolConfig[];
  knowledge: {
    projectDocs: { enabled: boolean; scope: string };
    archSpecs: { enabled: boolean; scope: string };
    codeIndex: { enabled: boolean; scope: string };
    memoryEnabled: boolean;
    memoryRetention: '7天' | '30天' | '90天' | '永久保留';
  };
  permissions: {
    projectFiles: string;
    terminalCommands: string;
    gitOperations: string;
    browserAccess: string;
    externalMessages: string;
  };
  collaboration: {
    upstream: string;
    downstream: string[];
    reviewer: string;
    handoff: string;
  };
  evaluations: AgentEvalItem[];
  passRate: string;
  versions: AgentVersionItem[];
}

export interface ApprovalItem {
  id: string;
  goalId?: string;
  taskId?: string;
  ruleId?: string | null;
  /** 运行类审批单绑定的运行 id；用户创建的审批单无此值 */
  runId?: string | null;
  title: string;
  type: '敏感发布' | '批量删除' | '外部通知' | '高危脚本';
  requester: string;
  project: string;
  timestamp: string;
  /** `已驳回` = 退回修改，发起人修改后可重新提交（OQ-14，2026-11-24） */
  status: '待审批' | '已批准' | '已拒绝' | '已驳回';
  actionSummary: string;
  impacts: { category: string; detail: string }[];
  evidenceSummary: { label: string; passed: boolean }[];
  reason: string;
  validityNote: string;
  commitHash: string;
  /** 后端审批单版本（重新提交时 +1，历史版本保留）；演示数据无此字段 */
  revision?: number;
  /** 乐观锁版本；演示数据无此字段 */
  version?: number;
  /** 最近一次决策意见（驳回时为退回意见） */
  decisionComment?: string | null;
}

export interface NotificationItem {
  id: string;
  category: '审批通知' | '告警异常' | '连接状态';
  title: string;
  description: string;
  timestamp: string;
  unread: boolean;
  targetModule: ModuleId;
  targetSubId?: string;
}

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  type: 'success' | 'warning' | 'danger';
}
