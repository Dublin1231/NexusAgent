import {
  ApprovalItem,
  Conversation,
  GoalDivisionMode,
  ProjectItem,
  SplitSuggestionData,
  TaskNode,
} from '../types/platform';
import {
  CUSTOMER_REPLY_CHIP_TITLE,
  CUSTOMER_REPLY_GUIDE_TEXT,
} from './customerDraftHelpers';

export const START_TITLE = '今天想做成什么？';

export const RECENT_PROJECTS_STORAGE_KEY = 'nexusagent.recent_projects.v1';
export const ACTIVE_PROJECT_STORAGE_KEY = 'nexusagent.active_project_id.v1';
export const ONBOARDING_STORAGE_KEY = 'nexus_onboarded';

export function readOnboardedFlag(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(ONBOARDING_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeOnboardedFlag(value: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (value) {
      window.localStorage.setItem(ONBOARDING_STORAGE_KEY, '1');
    } else {
      window.localStorage.removeItem(ONBOARDING_STORAGE_KEY);
    }
  } catch {
    // localStorage 不可用时静默降级
  }
}

/**
 * 预算阈值状态：
 * - 未设置预算（budget == null || budget <= 0）：不触发 80%/100% 规则
 * - < 80%: 顶栏不展示预算标签
 * - >= 80% && < 100%: 展示预警标签
 * - >= 100%: 展示「已暂停」并阻止新建运行 / 发起执行指令
 */
export interface BudgetState {
  used: number;
  budget: number | null;
  ratio: number;
  pct: number;
  showPill: boolean;
  isWarning: boolean;
  isPaused: boolean;
  label: string;
}

export function getBudgetState(used: number, budget: number | null | undefined): BudgetState {
  if (budget == null || !Number.isFinite(budget) || budget <= 0) {
    return {
      used,
      budget: null,
      ratio: 0,
      pct: 0,
      showPill: false,
      isWarning: false,
      isPaused: false,
      label: `今日已用 ¥${used.toFixed(2)}`,
    };
  }

  const ratio = Math.max(0, used / budget);
  const pct = Math.min(999, Math.round(ratio * 100));
  const isPaused = ratio >= 1;
  const isWarning = ratio >= 0.8 && !isPaused;
  const showPill = ratio >= 0.8;

  const label = isPaused
    ? `预算已达上限 (${pct}%) · 已暂停`
    : `今日预算 ${pct}% (¥${used.toFixed(2)}/¥${budget.toFixed(0)})`;

  return {
    used,
    budget,
    ratio,
    pct,
    showPill,
    isWarning,
    isPaused,
    label,
  };
}

/**
 * 仅 demo 使用，real 模式以后端 server/orchestrator/splitPlanner 为准。
 * 本副本必须与后端规则保持一致；防分叉测试见 server/test/splitPlanner.test.ts。
 */
export interface GoalClassificationResult {
  kind: 'simple' | 'complex';
  reason: string;
  ruleSource: 'rule';
}

const COMPLEX_GOAL_KEYWORDS = [
  '并且',
  '然后',
  '同时',
  '多个',
  '重构',
  '迁移',
  '上线',
  '发布',
  '拆分',
  '并行',
  '联调',
  '架构',
  '全量',
  '以及',
  '同步更新',
  '并补',
  '并更新',
];

export function classifyGoal(
  text: string,
  context?: { isGit?: boolean; activeTaskCount?: number }
): GoalClassificationResult {
  const trimmed = (text || '').trim();
  if (!trimmed) {
    return { kind: 'simple', reason: '内容为空，默认独立完成（规则判定）', ruleSource: 'rule' };
  }

  const matchedKeyword = COMPLEX_GOAL_KEYWORDS.find((kw) => trimmed.includes(kw));
  if (matchedKeyword) {
    return {
      kind: 'complex',
      reason: `包含多步/大范围关键词「${matchedKeyword}」（规则判定）`,
      ruleSource: 'rule',
    };
  }

  // 检测「先...再...」「1. ... 2. ...」等多阶段句式
  if (/先.+再/.test(trimmed) || /(?:^|\s)[1-9][.、）)].*(?:\n|\s)[2-9][.、）)]/.test(trimmed)) {
    return {
      kind: 'complex',
      reason: '包含多阶段步骤描述（规则判定）',
      ruleSource: 'rule',
    };
  }

  // 多逗号/分号且长度较长，判定为较复杂目标
  const clauseCount = trimmed.split(/[，,；;。\n]+/).filter((s) => s.trim().length > 0).length;
  if (trimmed.length > 48 || clauseCount >= 3) {
    return {
      kind: 'complex',
      reason: '目标包含多个子句或较长上下文（规则判定）',
      ruleSource: 'rule',
    };
  }

  void context;
  return {
    kind: 'simple',
    reason: '简短单一任务，先由一个执行者独立完成（规则判定）',
    ruleSource: 'rule',
  };
}

/**
 * 阶段 5.3：自动分工提交策略（纯函数，覆盖「直接独立完成 / 先独立完成并出拆分建议 / 直接团队协作拆分」三条路径）
 */
export type GoalSubmitExecutionStrategy =
  | 'direct_single'
  | 'single_with_split_suggestion'
  | 'direct_collab';

export function resolveGoalSubmitStrategy(
  divisionMode: GoalDivisionMode,
  classification: Pick<GoalClassificationResult, 'kind'>,
  options?: { splitSuggestionDismissed?: boolean; forceSingle?: boolean }
): GoalSubmitExecutionStrategy {
  if (options?.forceSingle || divisionMode === 'single') {
    return 'direct_single';
  }
  if (divisionMode === 'collab') {
    return 'direct_collab';
  }
  // divisionMode === 'auto'
  if (classification.kind === 'complex' && !options?.splitSuggestionDismissed) {
    return 'single_with_split_suggestion';
  }
  return 'direct_single';
}

export function applySplitSuggestionDecision(
  suggestion: SplitSuggestionData,
  decision: 'accept' | 'continue'
): {
  updatedSuggestion: SplitSuggestionData;
  shouldSplitTasks: boolean;
  splitSuggestionDismissed: boolean;
} {
  if (decision === 'accept') {
    return {
      updatedSuggestion: { ...suggestion, status: 'accepted' },
      shouldSplitTasks: true,
      splitSuggestionDismissed: false,
    };
  }
  return {
    updatedSuggestion: { ...suggestion, status: 'dismissed' },
    shouldSplitTasks: false,
    splitSuggestionDismissed: true,
  };
}

/**
 * 阶段 5.2：目标视图「待我决策」严格按目标 ID 或该目标下属任务 ID 过滤，绝不混入无关的全局审批
 */
export function getGoalPendingApprovals(
  goal: Pick<Conversation, 'id' | 'goalTaskIds'>,
  approvals: ApprovalItem[]
): ApprovalItem[] {
  const taskIdSet = new Set(goal.goalTaskIds || []);
  return approvals.filter(
    (item) =>
      item.status === '待审批' &&
      ((item.goalId && item.goalId === goal.id) || (item.taskId && taskIdSet.has(item.taskId)))
  );
}

/**
 * 起始页建议 chip：按项目是否 Git 生成 3 个工作区建议，并始终附带「起草客户回复」模板入口
 */
export interface StartSuggestionItem {
  title: string;
  subtitle: string;
  prompt: string;
  /** true 时点击仅填充输入框而不立即提交（如「起草客户回复」） */
  fillOnly?: boolean;
}

export function getSuggestedPromptsForProject(
  project?: Pick<ProjectItem, 'name' | 'branch' | 'directory' | 'isGit'> | null
): StartSuggestionItem[] {
  const name = project?.name || '当前项目';
  const hasGit = project?.isGit !== false && project?.branch !== '无 Git';
  const branch = hasGit && project?.branch ? project.branch : '当前分支';

  const customerReplyChip: StartSuggestionItem = {
    title: CUSTOMER_REPLY_CHIP_TITLE,
    subtitle: '粘贴客户消息，生成带依据的回复草稿（永不自动发送）',
    prompt: CUSTOMER_REPLY_GUIDE_TEXT,
    fillOnly: true,
  };

  if (hasGit) {
    return [
      {
        title: '梳理项目现状和下一步',
        subtitle: `盘点 ${name} 目录结构与近期优先事项`,
        prompt: `请梳理 ${name} 的项目现状，并给出下一步拆解建议`,
      },
      {
        title: '检查当前分支的问题',
        subtitle: `排查 ${branch} 上的潜在回归与类型隐患`,
        prompt: `检查 ${name} 在 ${branch} 上的代码改动和潜在问题`,
      },
      {
        title: '为最近改动补测试',
        subtitle: '补齐核心链路单元测试与边界断言',
        prompt: `为 ${name} 最近的改动补充单元测试`,
      },
      customerReplyChip,
    ];
  }

  return [
    {
      title: '梳理目录资料与下一步',
      subtitle: `汇总 ${name} 现有文档并提炼待办`,
      prompt: `请梳理 ${name} 目录中的现有文档，总结现状并给出下一步行动建议`,
    },
    {
      title: '制定本周推进计划',
      subtitle: '拆解里程碑、关键交付物与验收标准',
      prompt: `请为 ${name} 制定本周推进计划，拆分具体任务并且明确验收标准`,
    },
    {
      title: '整理会议纪要与交付清单',
      subtitle: '生成结构化摘要，方便后续跟进与存证',
      prompt: `请基于 ${name} 整理一份结构化交付清单与待决策项`,
    },
    customerReplyChip,
  ];
}

/**
 * 平台检测：macOS / Windows
 */
export function isMacPlatform(userAgentOrPlatform?: string): boolean {
  const raw =
    userAgentOrPlatform ??
    (typeof navigator !== 'undefined' ? navigator.platform || navigator.userAgent : '');
  return /mac|iphone|ipad|ipod/i.test(raw);
}

export function isWindowsPlatform(userAgentOrPlatform?: string): boolean {
  const raw =
    userAgentOrPlatform ??
    (typeof navigator !== 'undefined' ? navigator.platform || navigator.userAgent : '');
  return /win/i.test(raw);
}

export function formatShortcut(key: 'K' | 'N' | 'Esc', macOverride?: boolean): string {
  if (key === 'Esc') return 'Esc';
  const isMac = macOverride ?? isMacPlatform();
  return isMac ? `⌘${key}` : `Ctrl+${key}`;
}

/**
 * 仅保留 API Key 末四位用于前端脱敏展示
 */
export function maskApiKeyLast4(rawKey: string): string {
  const trimmed = (rawKey || '').trim();
  if (!trimmed) return '';
  const tail = trimmed.slice(-4);
  return `••••${tail}`;
}

/**
 * 任务行唯一主动作与二级菜单动作
 */
export interface TaskActionDescriptor {
  primaryLabel: string;
  primaryKind: 'start' | 'submit' | 'unblock' | 'approve' | 'evidence';
  secondaryActions: { id: 'review' | 'detail' | 'reopen'; label: string }[];
}

export function getTaskContextualAction(task: Pick<TaskNode, 'status'>): TaskActionDescriptor {
  switch (task.status) {
    case '待开始':
      return {
        primaryLabel: '开始',
        primaryKind: 'start',
        secondaryActions: [
          { id: 'detail', label: '查看详情' },
          { id: 'review', label: '指派复查' },
        ],
      };
    case '进行中':
      return {
        primaryLabel: '提交验收',
        primaryKind: 'submit',
        secondaryActions: [
          { id: 'review', label: '复查' },
          { id: 'detail', label: '查看详情' },
        ],
      };
    case '已阻塞':
      return {
        primaryLabel: '解除阻塞',
        primaryKind: 'unblock',
        secondaryActions: [
          { id: 'detail', label: '查看详情' },
          { id: 'review', label: '复查原因' },
        ],
      };
    case '待审批':
      return {
        primaryLabel: '去审批',
        primaryKind: 'approve',
        secondaryActions: [
          { id: 'detail', label: '查看详情' },
          { id: 'reopen', label: '退回修改' },
        ],
      };
    case '已完成':
    default:
      return {
        primaryLabel: '查看存证',
        primaryKind: 'evidence',
        secondaryActions: [
          { id: 'detail', label: '查看详情' },
          { id: 'reopen', label: '重新打开' },
        ],
      };
  }
}

/**
 * 本地目录路径中间截断，保留首尾关键目录名（兼容 / 与 \）
 */
export function middleTruncatePath(rawPath: string, maxLen = 36): string {
  const path = (rawPath || '').trim();
  if (path.length <= maxLen) return path;
  const sep = path.includes('\\') && !path.includes('/') ? '\\' : '/';
  const parts = path.split(/[/\\]+/).filter(Boolean);
  if (parts.length <= 2) {
    const half = Math.max(6, Math.floor((maxLen - 1) / 2));
    return `${path.slice(0, half)}…${path.slice(-half)}`;
  }
  const first = parts[0];
  const last = parts[parts.length - 1];
  const prefix = path.startsWith('/') ? `/${first}` : first;
  const candidate = `${prefix}${sep}…${sep}${last}`;
  if (candidate.length <= maxLen) return candidate;
  const keepTail = Math.max(8, maxLen - prefix.length - 3);
  return `${prefix}${sep}…${last.slice(-keepTail)}`;
}

export function normalizeProjectBasename(rawPath: string): string {
  const cleaned = (rawPath || '').trim().replace(/[\\/]+$/, '');
  if (!cleaned) return '未命名项目';
  if (/^[A-Za-z]:$/.test(cleaned)) return `${cleaned}\\`;
  const segments = cleaned.split(/[\\/]+/).filter(Boolean);
  return segments[segments.length - 1] || cleaned;
}

/**
 * 本地最近项目持久化（带 try/catch 降级，localStorage 不可用时不抛错）
 */
export function loadRecentProjectsFromStorage(fallback: ProjectItem[]): ProjectItem[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(RECENT_PROJECTS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return fallback;
    return parsed.filter(
      (item: unknown): item is ProjectItem =>
        Boolean(item) &&
        typeof (item as ProjectItem).id === 'string' &&
        typeof (item as ProjectItem).name === 'string' &&
        typeof (item as ProjectItem).directory === 'string'
    );
  } catch {
    return fallback;
  }
}

export function saveRecentProjectsToStorage(projects: ProjectItem[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(RECENT_PROJECTS_STORAGE_KEY, JSON.stringify(projects.slice(0, 20)));
  } catch {
    // 隐私模式或配额不足时静默降级
  }
}
