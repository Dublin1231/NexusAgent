import {
  ApprovalItem,
  AgentRun,
  TaskNode,
  WorkflowItem,
  EvidenceFile,
  ExecutorConfig,
  RouterDispatchPlan,
  RouterDispatchStep,
} from '../types/platform';

/**
 * 1. 密码长度与安全规则校验 (严格对齐后端 SPEC 8~32 位，避免联调 422)
 */
export function validatePasswordSpec(password: string): {
  valid: boolean;
  error?: string;
} {
  const raw = typeof password === 'string' ? password : '';
  if (raw.length < 8) {
    return {
      valid: false,
      error: '安全密码长度需在 8 到 32 位字符之间（当前少于 8 位）',
    };
  }
  if (raw.length > 32) {
    return {
      valid: false,
      error: '安全密码长度不能超过 32 位字符',
    };
  }
  return { valid: true };
}

/**
 * 2. 一人公司「今天需要我决策什么」收件箱聚合逻辑
 */
export interface InboxDecisionSummary {
  pendingApprovals: ApprovalItem[];
  interventionRuns: AgentRun[];
  blockedTasks: TaskNode[];
  draftWorkflows: WorkflowItem[];
  pendingEvidence: EvidenceFile[];
  totalActionableCount: number;
  urgentCount: number;
}

export function buildInboxSummary(input: {
  approvals: ApprovalItem[];
  runs: AgentRun[];
  tasks: TaskNode[];
  workflows: WorkflowItem[];
  evidenceFiles: EvidenceFile[];
}): InboxDecisionSummary {
  const pendingApprovals = input.approvals.filter((a) => a.status === '待审批');
  const interventionRuns = input.runs.filter(
    (r) => r.status === '待人工干预' || r.status === '等待中'
  );
  const blockedTasks = input.tasks.filter(
    (t) => t.status === '已阻塞' || t.status === '待审批'
  );
  const draftWorkflows = input.workflows.filter((w) => w.status === '草稿');
  const pendingEvidence = input.evidenceFiles.filter((e) => e.status === '待归档');

  const urgentCount =
    pendingApprovals.length +
    interventionRuns.filter((r) => r.status === '待人工干预').length +
    blockedTasks.filter((t) => t.status === '已阻塞').length;

  const totalActionableCount =
    pendingApprovals.length +
    interventionRuns.length +
    blockedTasks.length +
    draftWorkflows.length +
    pendingEvidence.length;

  return {
    pendingApprovals,
    interventionRuns,
    blockedTasks,
    draftWorkflows,
    pendingEvidence,
    totalActionableCount,
    urgentCount,
  };
}

export type UnifiedDecisionCategory =
  | 'approval'
  | 'run'
  | 'task'
  | 'workflow'
  | 'evidence';

export interface UnifiedDecisionItem {
  key: string;
  id: string;
  category: UnifiedDecisionCategory;
  categoryLabel: string;
  title: string;
  subtitle: string;
  requesterOrOwner: string;
  timestamp: string;
  badgeText: string;
  urgent: boolean;
  targetModule: 'tasks' | 'runs' | 'workflows' | 'files';
  targetId: string;
  approval?: ApprovalItem;
}

/**
 * 统一「待我决策」清单生成器：
 * 顶栏红点数字、顶栏下拉浮层标题与列表项、以及收件箱页面共用此数据源，
 * 保证数字与渲染条目严格一致（例如 6 / 6 / 6）。
 */
export function selectPendingDecisionItems(
  summary: InboxDecisionSummary
): UnifiedDecisionItem[] {
  const items: UnifiedDecisionItem[] = [];

  for (const app of summary.pendingApprovals) {
    items.push({
      key: `approval:${app.id}`,
      id: app.id,
      category: 'approval',
      categoryLabel: '高危待审批',
      title: app.title,
      subtitle: app.actionSummary,
      requesterOrOwner: app.requester,
      timestamp: app.timestamp,
      badgeText: app.type,
      urgent: true,
      targetModule: 'tasks',
      targetId: app.id,
      approval: app,
    });
  }

  for (const run of summary.interventionRuns) {
    items.push({
      key: `run:${run.id}`,
      id: run.id,
      category: 'run',
      categoryLabel: '待人工干预运行',
      title: run.title,
      subtitle: `当前步骤：${run.currentStepTitle}`,
      requesterOrOwner: run.agentName,
      timestamp: run.startedAt,
      badgeText: run.status,
      urgent: run.status === '待人工干预',
      targetModule: 'runs',
      targetId: run.id,
    });
  }

  for (const task of summary.blockedTasks) {
    items.push({
      key: `task:${task.id}`,
      id: task.id,
      category: 'task',
      categoryLabel: task.status === '已阻塞' ? '阻塞任务' : '任务待审批',
      title: `${task.number} ${task.title}`,
      subtitle: task.notes || task.description,
      requesterOrOwner: task.ownerName,
      timestamp: task.latestCommitTime,
      badgeText: task.status,
      urgent: task.status === '已阻塞',
      targetModule: 'tasks',
      targetId: task.id,
    });
  }

  for (const wf of summary.draftWorkflows) {
    items.push({
      key: `workflow:${wf.id}`,
      id: wf.id,
      category: 'workflow',
      categoryLabel: '编排待发布',
      title: wf.name,
      subtitle: wf.description || `草稿流水线 · ${wf.version}`,
      requesterOrOwner: '工作流编排',
      timestamp: wf.updatedAt,
      badgeText: '待发布',
      urgent: false,
      targetModule: 'workflows',
      targetId: wf.id,
    });
  }

  for (const ev of summary.pendingEvidence) {
    items.push({
      key: `evidence:${ev.id}`,
      id: ev.id,
      category: 'evidence',
      categoryLabel: '存证待归档',
      title: ev.name,
      subtitle: `${ev.taskTitle} · ${ev.submitter}`,
      requesterOrOwner: ev.submitter,
      timestamp: ev.updatedAt,
      badgeText: ev.status,
      urgent: false,
      targetModule: 'files',
      targetId: ev.id,
    });
  }

  return items;
}

/**
 * 3. 项目类型解耦校验（研发项目需要仓库目录与分支，业务项目无需绑定代码仓库）
 */
export interface CreateProjectTypedInput {
  name: string;
  projectType: 'dev' | 'business';
  directory?: string;
  branch?: string;
  businessGoal?: string;
}

export function validateCreateProjectByType(input: CreateProjectTypedInput): {
  valid: boolean;
  error?: string;
  normalized: {
    name: string;
    projectType: 'dev' | 'business';
    directory: string;
    branch: string;
    businessGoal: string;
  };
} {
  const name = (input.name || '').trim();
  if (!name) {
    return {
      valid: false,
      error: '请输入项目名称',
      normalized: {
        name: '',
        projectType: input.projectType,
        directory: '',
        branch: '',
        businessGoal: '',
      },
    };
  }

  if (input.projectType === 'dev') {
    const directory = (input.directory || '').trim();
    if (!directory) {
      return {
        valid: false,
        error: '研发项目必须填写代码仓库地址或本地工作区目录',
        normalized: {
          name,
          projectType: 'dev',
          directory: '',
          branch: input.branch || 'main',
          businessGoal: '',
        },
      };
    }
    return {
      valid: true,
      normalized: {
        name,
        projectType: 'dev',
        directory,
        branch: (input.branch || 'main').trim() || 'main',
        businessGoal: (input.businessGoal || '').trim(),
      },
    };
  }

  // 业务项目不强制代码仓库，directory 与 branch 自动赋予业务空间标识
  return {
    valid: true,
    normalized: {
      name,
      projectType: 'business',
      directory: `business://${name}`,
      branch: '业务主线',
      businessGoal:
        (input.businessGoal || '').trim() ||
        '围绕核心业务指标自动协同调研、撰写方案与复盘跟进',
    },
  };
}

/**
 * 4. 根据项目类型动态返回聊天输入框的快捷指令
 */
export function getQuickPromptsForProjectType(
  projectType: 'dev' | 'business' = 'dev'
): { label: string; text: string }[] {
  if (projectType === 'business') {
    return [
      {
        label: '拆解今日业务目标',
        text: '请结合当前业务项目阶段，拆解今日最高优先级的 3 项增长动作并分配执行者推进',
      },
      {
        label: '撰写市场推广方案',
        text: '请起草针对核心痛点的全渠道推广文案与投放节奏表',
      },
      {
        label: '汇总竞品分析报告',
        text: '调研行业头部 3 家竞品的最新定价策略与功能矩阵，汇总成结构化对比报告',
      },
      {
        label: '生成运营复盘周报',
        text: '汇总本周各渠道转化率、成本消耗与 ROI 数据，输出决策复盘与下周预算分配建议',
      },
    ];
  }

  return [
    {
      label: '架构演进审查',
      text: '请用 Claude Code 评审当前核心组件拆分与接口契约并输出架构分析',
    },
    {
      label: '生成单元测试',
      text: '请用 Codex · 测试 为当前核心业务逻辑编写覆盖边界条件的自动化单元测试套件',
    },
    {
      label: '接口契约校验',
      text: '检查前后端 API 请求参数与响应类型，排查潜在 422 协议不一致风险',
    },
    {
      label: '安全红线审计',
      text: '执行代码静态安全扫描，检查高危系统调用、密钥暴露与鉴权漏洞',
    },
  ];
}

/**
 * 5. 成本预估与「总管 (Chief Router)」派发计划生成
 */
const MODEL_PRICE_PER_1K_TOKENS_RMB: Record<string, number> = {
  'GPT-4o': 0.045,
  'DeepSeek-R1': 0.016,
  'Claude 3.5 Sonnet': 0.052,
  'GPT-4o-mini': 0.008,
};

export function estimatePromptCost(
  prompt: string,
  modelName = 'GPT-4o',
  mode: 'router' | 'single' | 'multi' = 'router'
): {
  estimatedTokens: number;
  estimatedCostRmb: number;
  formattedTokens: string;
  formattedCost: string;
} {
  const cleanLen = (prompt || '').trim().length;
  const baseTokens = cleanLen === 0 ? 1200 : Math.max(850, cleanLen * 28 + 900);
  const modeMultiplier = mode === 'router' ? 1.6 : mode === 'multi' ? 2.1 : 1.0;
  const estimatedTokens = Math.round(baseTokens * modeMultiplier);
  const unitPrice = MODEL_PRICE_PER_1K_TOKENS_RMB[modelName] ?? 0.04;
  const estimatedCostRmb = Number(((estimatedTokens / 1000) * unitPrice).toFixed(2));

  return {
    estimatedTokens,
    estimatedCostRmb: Math.max(0.01, estimatedCostRmb),
    formattedTokens:
      estimatedTokens >= 1000
        ? `~${(estimatedTokens / 1000).toFixed(1)}k Tokens`
        : `~${estimatedTokens} Tokens`,
    formattedCost: `¥${Math.max(0.01, estimatedCostRmb).toFixed(2)}`,
  };
}

export function buildRouterDispatchPlan(
  prompt: string,
  modelName = 'gpt-5.3-codex',
  projectType: 'dev' | 'business' = 'dev',
  autoDispatched = true,
  executors?: Pick<ExecutorConfig, 'id' | 'name' | 'roleTag'>[]
): RouterDispatchPlan {
  const est = estimatePromptCost(prompt, modelName, 'router');
  const trimmed = prompt.trim() || '推进当前项目关键里程碑交付';

  const e1 = executors?.[1] || executors?.[0] || { id: 'exec-claude', name: 'Claude Code', roleTag: '做评审与方案梳理' };
  const e2 = executors?.[0] || { id: 'exec-codex', name: 'Codex', roleTag: '写代码与工程实现' };
  const e3 = executors?.[2] || executors?.[0] || { id: 'exec-codex-qa', name: 'Codex · 测试', roleTag: '跑测试与回归验证' };

  const steps: RouterDispatchStep[] =
    projectType === 'business'
      ? [
          {
            id: `rds-1-${Date.now()}`,
            agentId: e1.id,
            agentName: e1.name,
            agentRole: e1.roleTag || '需求拆解与策略制定',
            taskSummary: `围绕「${trimmed.slice(0, 26)}」提炼核心受众痛点、目标指标与执行框架`,
            estimatedTokens: Math.round(est.estimatedTokens * 0.35),
            estimatedCostRmb: Number((est.estimatedCostRmb * 0.35).toFixed(2)),
            status: autoDispatched ? 'completed' : 'pending',
          },
          {
            id: `rds-2-${Date.now()}`,
            agentId: e2.id,
            agentName: e2.name,
            agentRole: e2.roleTag || '多渠道物料与方案产出',
            taskSummary: '生成可直接发布的落地页文案、宣发脚本与结构化交付清单',
            estimatedTokens: Math.round(est.estimatedTokens * 0.4),
            estimatedCostRmb: Number((est.estimatedCostRmb * 0.4).toFixed(2)),
            status: autoDispatched ? 'running' : 'pending',
          },
          {
            id: `rds-3-${Date.now()}`,
            agentId: e3.id,
            agentName: e3.name,
            agentRole: e3.roleTag || '合规核查与验收',
            taskSummary: '校验文案合规性、预算合理性并归档至项目存证库',
            estimatedTokens: Math.round(est.estimatedTokens * 0.25),
            estimatedCostRmb: Number((est.estimatedCostRmb * 0.25).toFixed(2)),
            status: 'pending',
          },
        ]
      : [
          {
            id: `rds-1-${Date.now()}`,
            agentId: e1.id,
            agentName: e1.name,
            agentRole: e1.roleTag || '做评审与方案梳理',
            taskSummary: `分析「${trimmed.slice(0, 26)}」涉及的模块依赖与接口契约边界`,
            estimatedTokens: Math.round(est.estimatedTokens * 0.32),
            estimatedCostRmb: Number((est.estimatedCostRmb * 0.32).toFixed(2)),
            status: autoDispatched ? 'completed' : 'pending',
          },
          {
            id: `rds-2-${Date.now()}`,
            agentId: e2.id,
            agentName: e2.name,
            agentRole: e2.roleTag || '写代码与工程实现',
            taskSummary: '在隔离工作区编写实现代码，生成可审查的 Git Diff 补丁',
            estimatedTokens: Math.round(est.estimatedTokens * 0.45),
            estimatedCostRmb: Number((est.estimatedCostRmb * 0.45).toFixed(2)),
            status: autoDispatched ? 'running' : 'pending',
          },
          {
            id: `rds-3-${Date.now()}`,
            agentId: e3.id,
            agentName: e3.name,
            agentRole: e3.roleTag || '跑测试与回归验证',
            taskSummary: '运行边界条件单元测试与类型检查，生成验证报告',
            estimatedTokens: Math.round(est.estimatedTokens * 0.23),
            estimatedCostRmb: Number((est.estimatedCostRmb * 0.23).toFixed(2)),
            status: 'pending',
          },
        ];

  return {
    id: `plan-${Date.now()}`,
    intentSummary: trimmed,
    totalEstimatedTokens: est.estimatedTokens,
    totalEstimatedCostRmb: est.estimatedCostRmb,
    dispatched: autoDispatched,
    steps,
  };
}
