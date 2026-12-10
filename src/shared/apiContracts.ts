import {
  ProjectItem,
  Conversation,
  TaskNode,
  EvidenceFile,
  AgentRun,
  WorkflowItem,
  AgentConfig,
  ApprovalItem,
  NotificationItem,
  UserProfile,
  CustomModelProtocol,
  ModelGatewayStatus,
  ModelGatewayPort,
} from '../types/platform';

// ============================================================================
// 1. 统一接口响应规范 (Standardized API Response Envelope)
// ============================================================================

export enum ApiStatusCode {
  OK = 0,
  BAD_REQUEST = 40001,
  VALIDATION_FAILED = 40002,
  UNAUTHORIZED = 40100,
  FORBIDDEN = 40300,
  NOT_FOUND = 40400,
  CONFLICT = 40900,
  /** 领域状态不允许该转换（v3.0 契约 1.3） */
  INVALID_STATE_TRANSITION = 40003,
  IDEMPOTENCY_CONFLICT = 40901,
  COMMIT_SHA_MISMATCH = 40902,
  REVISION_GAP = 40903,
  BUDGET_PAUSED = 40904,
  /** 合并冲突（架构 §6.4 ★40910），data.conflicts[] 给出冲突文件与三个处理选项 */
  MERGE_CONFLICT = 40910,
  /** 合并前检查失败（目标分支前进 / 工作区不干净 / 不在目标分支） */
  MERGE_PRECHECK_FAILED = 40911,
  WORKTREE_PRECHECK_FAILED = 40920,
  /** BE-325：派发前校验失败（架构 ★42210） */
  DISPATCH_PRECHECK_FAILED = 42210,
  AGENT_UNAVAILABLE = 42201,
  /** BE-325：能力门禁未通过（架构 ★42230） */
  CAPABILITY_GATE_FAILED = 42230,
  RATE_LIMITED = 42900,
  INTERNAL_ERROR = 50000,
  UPSTREAM_TIMEOUT = 50400,
}

export interface ValidationFieldError {
  field: string;
  rule: string;
  message: string;
}

export interface ApiResponse<T = unknown> {
  /** 业务状态码：0 表示成功，非 0 表示受控业务异常 */
  code: ApiStatusCode;
  /** 可读状态描述 */
  message: string;
  /** 响应数据载荷 */
  data: T;
  /** 全链路追踪 ID */
  traceId: string;
  /** 服务端 UTC 毫秒时间戳 */
  timestamp: number;
  /** EventStore 单调递增版本号 */
  revision: number;
  /** 字段级参数校验错误明细（仅在 40002 时返回） */
  errors?: ValidationFieldError[];
}

export interface PaginatedPayload<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

let globalRevisionCounter = 1024;

export function nextRevision(): number {
  globalRevisionCounter += 1;
  return globalRevisionCounter;
}

export function generateTraceId(): string {
  return `nx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function okResponse<T>(data: T, message = 'OK'): ApiResponse<T> {
  return {
    code: ApiStatusCode.OK,
    message,
    data,
    traceId: generateTraceId(),
    timestamp: Date.now(),
    revision: nextRevision(),
  };
}

export function failResponse(
  code: ApiStatusCode,
  message: string,
  errors?: ValidationFieldError[]
): ApiResponse<null> {
  return {
    code,
    message,
    data: null,
    traceId: generateTraceId(),
    timestamp: Date.now(),
    revision: globalRevisionCounter,
    ...(errors && errors.length > 0 ? { errors } : {}),
  };
}

// ============================================================================
// 2. 零防御性编程的声明式参数校验器 (Declarative Schema Validators)
//    在系统边界（API 入口）一次性完成强类型转换与契约校验，内部业务层直接使用纯净类型。
// ============================================================================

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: ValidationFieldError[] };

export interface SendMessageReq {
  conversationId: string;
  content: string;
  modelName: string;
  mode: 'single' | 'multi';
  projectName: string;
}

export function validateSendMessageReq(input: Record<string, unknown>): ValidationResult<SendMessageReq> {
  const errors: ValidationFieldError[] = [];
  const conversationId = typeof input.conversationId === 'string' ? input.conversationId.trim() : '';
  const content = typeof input.content === 'string' ? input.content.trim() : '';
  const modelName = typeof input.modelName === 'string' && input.modelName.trim() ? input.modelName.trim() : 'GPT-4o';
  const mode = input.mode === 'multi' ? 'multi' : 'single';
  const projectName = typeof input.projectName === 'string' && input.projectName.trim() ? input.projectName.trim() : '客服智能平台';

  if (!conversationId) {
    errors.push({ field: 'conversationId', rule: 'required|string', message: '会话 ID 不能为空' });
  }
  if (!content) {
    errors.push({ field: 'content', rule: 'required|min:1|max:8000', message: '消息内容不能为空' });
  } else if (content.length > 8000) {
    errors.push({ field: 'content', rule: 'max:8000', message: '单条消息长度不能超过 8000 字符' });
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { conversationId, content, modelName, mode, projectName },
  };
}

export interface CreateTaskReq {
  title: string;
  ownerId: string;
  branch: string;
  dependencies: string[];
}

export function validateCreateTaskReq(input: Record<string, unknown>): ValidationResult<CreateTaskReq> {
  const errors: ValidationFieldError[] = [];
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const ownerId = typeof input.ownerId === 'string' && input.ownerId.trim() ? input.ownerId.trim() : 'agent-arch';
  const branch = typeof input.branch === 'string' && input.branch.trim() ? input.branch.trim() : 'work/integration';
  const dependencies = Array.isArray(input.dependencies)
    ? input.dependencies.filter((d): d is string => typeof d === 'string')
    : ['task-4'];

  if (title.length < 2 || title.length > 120) {
    errors.push({
      field: 'title',
      rule: 'required|length:2..120',
      message: '任务标题长度需在 2 到 120 字符之间',
    });
  }
  if (!/^[a-zA-Z0-9._/-]+$/.test(branch)) {
    errors.push({
      field: 'branch',
      rule: 'git_branch_format',
      message: 'Git 分支名仅允许字母、数字及 ._/- 字符',
    });
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { title, ownerId, branch, dependencies } };
}

export interface VerifyEvidenceReq {
  fileId: string;
  status: '已核验' | '待归档' | '驳回';
  note?: string;
}

const VALID_EVIDENCE_STATUSES: ReadonlyArray<VerifyEvidenceReq['status']> = ['已核验', '待归档', '驳回'];

export function validateVerifyEvidenceReq(input: Record<string, unknown>): ValidationResult<VerifyEvidenceReq> {
  const errors: ValidationFieldError[] = [];
  const fileId = typeof input.fileId === 'string' ? input.fileId.trim() : '';
  const status = input.status as VerifyEvidenceReq['status'];
  const note = typeof input.note === 'string' ? input.note.trim() : undefined;

  if (!fileId) {
    errors.push({ field: 'fileId', rule: 'required', message: '存证文件 ID 不能为空' });
  }
  if (!VALID_EVIDENCE_STATUSES.includes(status)) {
    errors.push({
      field: 'status',
      rule: 'enum:已核验|待归档|驳回',
      message: '核验状态必须为 已核验、待归档 或 驳回',
    });
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { fileId, status, note } };
}

export interface ApprovalDecisionReq {
  approvalId: string;
  decision: '已批准' | '已拒绝' | '驳回';
  comment?: string;
}

const VALID_APPROVAL_DECISIONS: ReadonlyArray<ApprovalDecisionReq['decision']> = ['已批准', '已拒绝', '驳回'];

export function validateApprovalDecisionReq(input: Record<string, unknown>): ValidationResult<ApprovalDecisionReq> {
  const errors: ValidationFieldError[] = [];
  const approvalId = typeof input.approvalId === 'string' ? input.approvalId.trim() : '';
  const decision = input.decision as ApprovalDecisionReq['decision'];
  const comment = typeof input.comment === 'string' ? input.comment.trim() : undefined;

  if (!approvalId) {
    errors.push({ field: 'approvalId', rule: 'required', message: '审批单 ID 不能为空' });
  }
  if (!VALID_APPROVAL_DECISIONS.includes(decision)) {
    errors.push({
      field: 'decision',
      rule: 'enum:已批准|已拒绝|驳回',
      message: '审批决定必须为 已批准、已拒绝 或 驳回',
    });
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { approvalId, decision, comment } };
}

export interface CreateAgentReq {
  name: string;
  displayName?: string;
  description?: string;
  runtime: string;
  model: string;
  fastMode?: boolean;
  avatar?: string;
}

export function validateCreateAgentReq(input: Record<string, unknown>): ValidationResult<CreateAgentReq> {
  const errors: ValidationFieldError[] = [];
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const runtime = typeof input.runtime === 'string' ? input.runtime.trim() : '';
  const model = typeof input.model === 'string' ? input.model.trim() : '';

  if (!name || !/^[a-z0-9-_]+$/i.test(name)) {
    errors.push({
      field: 'name',
      rule: 'required|slug',
      message: '智能体唯一标识名仅允许字母、数字、下划线与连字符',
    });
  }
  if (!runtime) {
    errors.push({ field: 'runtime', rule: 'required', message: '必须指定运行时环境 (Runtime)' });
  }
  if (!model) {
    errors.push({ field: 'model', rule: 'required', message: '必须指定主模型 (Model)' });
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      displayName: typeof input.displayName === 'string' ? input.displayName.trim() : undefined,
      description: typeof input.description === 'string' ? input.description.trim() : undefined,
      runtime,
      model,
      fastMode: Boolean(input.fastMode),
      avatar: typeof input.avatar === 'string' ? input.avatar : undefined,
    },
  };
}

export interface CreateModelProviderReq {
  name: string;
  protocol: CustomModelProtocol;
  baseUrl: string;
  /** 仅作为边界入参传给后端；前端保存后只保留末四位 */
  apiKey: string;
  models: string[];
  requiresKey: boolean;
}

export function validateCreateModelProviderReq(
  input: Record<string, unknown>
): ValidationResult<CreateModelProviderReq> {
  const errors: ValidationFieldError[] = [];
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const protocol = input.protocol === 'anthropic' ? 'anthropic' : 'openai';
  const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '';
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  const requiresKey = input.requiresKey !== false;
  const models = Array.isArray(input.models)
    ? Array.from(
        new Set(
          input.models
            .filter((model): model is string => typeof model === 'string')
            .map((model) => model.trim())
            .filter(Boolean)
        )
      )
    : [];

  if (!name) {
    errors.push({ field: 'name', rule: 'required|string', message: '厂商名称不能为空' });
  } else if (name.length > 40) {
    errors.push({ field: 'name', rule: 'max:40', message: '厂商名称不能超过 40 个字符' });
  }

  if (!/^https?:\/\//i.test(baseUrl)) {
    errors.push({
      field: 'baseUrl',
      rule: 'url|http(s)',
      message: 'Base URL 必须以 http:// 或 https:// 开头',
    });
  } else {
    try {
      new URL(baseUrl);
    } catch {
      errors.push({ field: 'baseUrl', rule: 'url', message: 'Base URL 格式不正确' });
    }
  }

  if (requiresKey && !apiKey) {
    errors.push({ field: 'apiKey', rule: 'required|string', message: 'API Key 不能为空' });
  }

  if (models.length === 0) {
    errors.push({ field: 'models', rule: 'required|string[]', message: '至少填写一个模型名' });
  } else if (models.length > 32) {
    errors.push({ field: 'models', rule: 'max:32', message: '单个厂商最多配置 32 个模型' });
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { name, protocol, baseUrl, apiKey, models, requiresKey },
  };
}

export interface ModelProviderTestResult {
  ok: boolean;
  protocol: CustomModelProtocol;
  status: number;
  message: string;
  latencyMs: number;
}

export interface ModelGatewayStatusPayload {
  status: ModelGatewayStatus;
  port: ModelGatewayPort;
  actualPort?: number | null;
  error?: string;
}

// ============================================================================
// 3. 全量 Mock 数据源与后端接口契约映射表 (Mock-to-Backend API Contract Registry)
// ============================================================================

export interface EndpointContractSpec {
  id: string;
  mockSourceConstant: string;
  entityName: string;
  moduleName: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  summary: string;
  slaTargetMs: number;
  cacheStrategy: string;
  validationRules: { field: string; type: string; required: boolean; constraint: string }[];
  requestExample: string;
  responseExample: string;
}

export const API_CONTRACT_SPECIFICATIONS: EndpointContractSpec[] = [
  {
    id: 'contract-projects',
    mockSourceConstant: 'INITIAL_PROJECTS (ProjectItem[])',
    entityName: 'ProjectItem (工程工作空间)',
    moduleName: '全局顶栏 / 项目切换器',
    method: 'GET',
    path: '/api/v1/projects',
    summary: '获取当前租户下已挂载的研发工程列表、主干分支 SHA 与候选集成状态',
    slaTargetMs: 45,
    cacheStrategy: 'SWR (Stale-While-Revalidate) 30s + WebSocket git.push 增量失效',
    validationRules: [
      { field: 'status', type: "'正常运行' | '构建中' | '需关注'", required: false, constraint: '按工程运行状态过滤' },
      { field: 'keyword', type: 'string', required: false, constraint: '长度 <= 64，匹配项目名称或目录' },
    ],
    requestExample: 'GET /api/v1/projects?status=正常运行',
    responseExample: JSON.stringify(
      {
        code: 0,
        message: 'OK',
        traceId: 'nx-m9x8a1-7f2c11',
        timestamp: 1760087280000,
        revision: 1025,
        data: [
          {
            id: 'proj-cs',
            name: '客服智能平台',
            status: '正常运行',
            branch: 'main',
            commit: 'a1b2c3d',
            candidateBranch: 'work/integration',
            candidateCommit: 'f6e7d8c',
            updatedAt: '2026-10-10 14:28',
            directory: '/workspace/ai-company',
          },
        ],
      },
      null,
      2
    ),
  },
  {
    id: 'contract-conversations',
    mockSourceConstant: 'INITIAL_CONVERSATIONS (Conversation[])',
    entityName: 'Conversation & ChatMessage (多角色协同会话)',
    moduleName: '对话模块 (ChatModule)',
    method: 'POST',
    path: '/api/v1/conversations/:id/messages',
    summary: '向指定会话发送用户指令并触发单角色或多智能体协同 SSE 流式推理',
    slaTargetMs: 120,
    cacheStrategy: 'EventStore 内存序列 + Last-Event-ID 断点续传 (Revision 强一致)',
    validationRules: [
      { field: 'conversationId', type: 'string', required: true, constraint: '非空，匹配 /^conv-[a-zA-Z0-9-]+$/' },
      { field: 'content', type: 'string', required: true, constraint: 'trim 后长度 1..8000 字符，严禁空串' },
      { field: 'modelName', type: 'string', required: true, constraint: '白名单模型标识 (GPT-4o / DeepSeek-R1 / Claude 3.5 Sonnet)' },
      { field: 'mode', type: "'single' | 'multi'", required: true, constraint: '单角色模式或多角色协同群聊模式' },
    ],
    requestExample: JSON.stringify(
      {
        conversationId: 'conv-1',
        content: '@系统架构师 请评审 SSE 断网重连方案',
        modelName: 'GPT-4o',
        mode: 'multi',
        projectName: '客服智能平台',
      },
      null,
      2
    ),
    responseExample: JSON.stringify(
      {
        code: 0,
        message: 'OK',
        traceId: 'nx-m9x8b2-9c3d44',
        timestamp: 1760087300000,
        revision: 1026,
        data: {
          userMessageId: 'msg-1760087300000',
          replyMessage: {
            id: 'msg-reply-1760087300001',
            senderType: 'agent',
            agentId: 'agent-arch',
            agentName: '系统架构师',
            timestamp: '10-10 14:30',
            content: '已收到指令并完成分支基线校验...',
          },
        },
      },
      null,
      2
    ),
  },
  {
    id: 'contract-tasks',
    mockSourceConstant: 'INITIAL_TASKS (TaskNode[])',
    entityName: 'TaskNode (DAG 任务拓扑节点)',
    moduleName: '任务模块 (TasksModule)',
    method: 'POST',
    path: '/api/v1/tasks',
    summary: '在项目 DAG 拓扑流中创建子任务节点或推进任务状态流转',
    slaTargetMs: 60,
    cacheStrategy: '乐观更新 (Optimistic UI) + DAG 拓扑环路检测校验',
    validationRules: [
      { field: 'title', type: 'string', required: true, constraint: '长度 2..120 字符' },
      { field: 'ownerId', type: 'string', required: true, constraint: '关联有效 Agent ID' },
      { field: 'branch', type: 'string', required: true, constraint: 'Git 分支名正则 /^[a-zA-Z0-9._/-]+$/' },
      { field: 'dependencies', type: 'string[]', required: false, constraint: '前置任务 ID 数组，禁止循环依赖' },
    ],
    requestExample: JSON.stringify(
      {
        title: '补充断网重连自动化回归测试',
        ownerId: 'agent-qa',
        branch: 'work/integration',
        dependencies: ['task-4'],
      },
      null,
      2
    ),
    responseExample: JSON.stringify(
      {
        code: 0,
        message: 'OK',
        traceId: 'nx-m9x8c3-1a2b3c',
        timestamp: 1760087320000,
        revision: 1027,
        data: {
          id: 'task-7',
          number: '7.',
          title: '补充断网重连自动化回归测试',
          status: '进行中',
          progress: 0,
        },
      },
      null,
      2
    ),
  },
  {
    id: 'contract-evidence',
    mockSourceConstant: 'INITIAL_EVIDENCE_FILES (EvidenceFile[])',
    entityName: 'EvidenceFile (防篡改存证文件与哈希链)',
    moduleName: '存证中心 (FilesModule)',
    method: 'PATCH',
    path: '/api/v1/evidence/:fileId/verify',
    summary: '核验或驳回研发交付物存证，校验 SHA-256 哈希签名并追加审计链节点',
    slaTargetMs: 80,
    cacheStrategy: '按任务组聚合索引 + SHA-256 不可变内容寻址缓存',
    validationRules: [
      { field: 'fileId', type: 'string', required: true, constraint: '非空，存证记录唯一 ID' },
      { field: 'status', type: "'已核验' | '待归档' | '驳回'", required: true, constraint: '目标核验状态枚举' },
      { field: 'note', type: 'string', required: false, constraint: '驳回时必填原因说明，长度 <= 500' },
    ],
    requestExample: JSON.stringify(
      {
        fileId: 'ev-5',
        status: '已核验',
        note: '技术负责人校验 SHA-256 签名一致',
      },
      null,
      2
    ),
    responseExample: JSON.stringify(
      {
        code: 0,
        message: 'OK',
        traceId: 'nx-m9x8d4-4e5f6a',
        timestamp: 1760087350000,
        revision: 1028,
        data: {
          id: 'ev-5',
          status: '已核验',
          hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        },
      },
      null,
      2
    ),
  },
  {
    id: 'contract-runs',
    mockSourceConstant: 'INITIAL_RUNS (AgentRun[])',
    entityName: 'AgentRun & RunStep (沙箱运行流实例)',
    moduleName: '运行流模块 (RunsModule)',
    method: 'POST',
    path: '/api/v1/runs/:runId/steer',
    summary: '向正在执行的沙箱容器注入实时引导指令 (Steer) 或切换挂起/终止状态',
    slaTargetMs: 50,
    cacheStrategy: 'SSE 增量日志流 + 环形缓冲区 (RingBuffer) 限制内存峰值',
    validationRules: [
      { field: 'runId', type: 'string', required: true, constraint: '运行实例 ID' },
      { field: 'instruction', type: 'string', required: true, constraint: '非空，长度 1..1000 字符' },
    ],
    requestExample: JSON.stringify(
      {
        runId: 'run-1',
        instruction: '优先执行 ChatPanel 组件快照对比测试',
      },
      null,
      2
    ),
    responseExample: JSON.stringify(
      {
        code: 0,
        message: 'OK',
        traceId: 'nx-m9x8e5-7b8c9d',
        timestamp: 1760087380000,
        revision: 1029,
        data: {
          stepId: 'rs-1760087380000',
          title: '动态指令注入: 优先执行 ChatPanel 组件快照对比测试',
          status: 'completed',
        },
      },
      null,
      2
    ),
  },
  {
    id: 'contract-workflows',
    mockSourceConstant: 'INITIAL_WORKFLOWS (WorkflowItem[])',
    entityName: 'WorkflowItem & WorkflowNode (研发自动化工作流)',
    moduleName: '工作流模块 (WorkflowsModule)',
    method: 'POST',
    path: '/api/v1/workflows',
    summary: '创建、编排或发布 DAG 自动化流水线，支持 AI 自然语言生成节点拓扑',
    slaTargetMs: 90,
    cacheStrategy: '版本快照缓存 (Immutable Version Snapshot)',
    validationRules: [
      { field: 'name', type: 'string', required: true, constraint: '流水线名称，长度 2..80 字符' },
      { field: 'nodes', type: 'WorkflowNode[]', required: true, constraint: '至少包含 1 个触发器节点与 1 个执行节点' },
      { field: 'timeoutMinutes', type: 'number', required: false, constraint: '整数 1..120 分钟' },
    ],
    requestExample: JSON.stringify(
      {
        name: 'PR 自动化校验与安全发布流水线',
        description: '拉取分支代码并执行静态检测与回归测试',
        fromPresetId: 'wf-1',
      },
      null,
      2
    ),
    responseExample: JSON.stringify(
      {
        code: 0,
        message: 'OK',
        traceId: 'nx-m9x8f6-0a1b2c',
        timestamp: 1760087400000,
        revision: 1030,
        data: {
          id: 'wf-custom-1',
          version: 'v0.1 草稿',
          status: '草稿',
        },
      },
      null,
      2
    ),
  },
  {
    id: 'contract-agents',
    mockSourceConstant: 'INITIAL_AGENTS (AgentConfig[])',
    entityName: 'AgentConfig (智能体角色与模型/工具/权限配置)',
    moduleName: '智能体模块 (AgentsModule)',
    method: 'POST',
    path: '/api/v1/agents',
    summary: '注册新智能体角色、更新 System Prompt 指令集、配置主备模型容灾及沙箱权限边界',
    slaTargetMs: 70,
    cacheStrategy: '配置变更写穿缓存 (Write-Through) + 版本 Diff 历史归档',
    validationRules: [
      { field: 'name', type: 'string', required: true, constraint: '唯一标识 slug，匹配 /^[a-z0-9-_]+$/i' },
      { field: 'runtime', type: 'string', required: true, constraint: '已安装的本地或远程 Runner 标识' },
      { field: 'model', type: 'string', required: true, constraint: '主模型不得与备用模型完全相同' },
      { field: 'temperature', type: 'number', required: false, constraint: '浮点数 0.0 <= temp <= 1.0' },
    ],
    requestExample: JSON.stringify(
      {
        name: 'fullstack-dev',
        displayName: '全栈开发工程师',
        runtime: 'Codex',
        model: 'gpt-6.1-sol',
        fastMode: true,
      },
      null,
      2
    ),
    responseExample: JSON.stringify(
      {
        code: 0,
        message: 'OK',
        traceId: 'nx-m9x8g7-3d4e5f',
        timestamp: 1760087420000,
        revision: 1031,
        data: {
          id: 'agent-1760087420000',
          name: '全栈开发工程师',
          status: '就绪',
          currentVersion: 'v1.0',
        },
      },
      null,
      2
    ),
  },
  {
    id: 'contract-approvals',
    mockSourceConstant: 'INITIAL_APPROVALS (ApprovalItem[])',
    entityName: 'ApprovalItem (高危操作与发布人工审批单)',
    moduleName: '设置与治理中心 (SettingsModule - 审批中心)',
    method: 'POST',
    path: '/api/v1/approvals/:approvalId/decision',
    summary: '对敏感生产发布、批量文件清理、高危命令提权执行人工批准、拒绝或驳回操作',
    slaTargetMs: 55,
    cacheStrategy: '强一致性事务写入 (No-Cache)，绑定 Commit SHA 校验时效',
    validationRules: [
      { field: 'approvalId', type: 'string', required: true, constraint: '审批单唯一 ID' },
      { field: 'decision', type: "'已批准' | '已拒绝' | '驳回'", required: true, constraint: '审批结论枚举' },
      { field: 'commitHash', type: 'string', required: true, constraint: '必须与当前候选分支最新 Commit SHA 一致，防止过期审批' },
    ],
    requestExample: JSON.stringify(
      {
        approvalId: 'app-1',
        decision: '已批准',
        commitHash: 'a1b2c3d',
      },
      null,
      2
    ),
    responseExample: JSON.stringify(
      {
        code: 0,
        message: 'OK',
        traceId: 'nx-m9x8h8-6f7a8b',
        timestamp: 1760087450000,
        revision: 1032,
        data: {
          id: 'app-1',
          status: '已批准',
          timestamp: '刚刚',
        },
      },
      null,
      2
    ),
  },
  {
    id: 'contract-notifications',
    mockSourceConstant: 'INITIAL_NOTIFICATIONS (NotificationItem[]) & UserProfile',
    entityName: 'NotificationItem & UserProfile (系统通知与开发者身份)',
    moduleName: '全局导航栏 / 个人中心 / 通知设置',
    method: 'PATCH',
    path: '/api/v1/notifications/read-all',
    summary: '批量已读系统告警/审批通知，以及同步当前登录开发者的在线状态与偏好设置',
    slaTargetMs: 35,
    cacheStrategy: '本地 LocalStorage 乐观同步 + 服务端异步落盘',
    validationRules: [
      { field: 'category', type: "'审批通知' | '告警异常' | '连接状态'", required: false, constraint: '可选按通知分类批量已读' },
    ],
    requestExample: JSON.stringify({ category: '审批通知' }, null, 2),
    responseExample: JSON.stringify(
      {
        code: 0,
        message: 'OK',
        traceId: 'nx-m9x8i9-9c0d1e',
        timestamp: 1760087480000,
        revision: 1033,
        data: { unreadCount: 0 },
      },
      null,
      2
    ),
  },
];

export interface BootstrapSnapshot {
  projects: ProjectItem[];
  conversations: Conversation[];
  tasks: TaskNode[];
  evidenceFiles: EvidenceFile[];
  runs: AgentRun[];
  workflows: WorkflowItem[];
  agents: AgentConfig[];
  approvals: ApprovalItem[];
  notifications: NotificationItem[];
  currentUser?: UserProfile;
}
