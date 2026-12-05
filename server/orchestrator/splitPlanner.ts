/**
 * 拆分规则判定（BE-330）。
 * 规则从 src/utils/workbenchHelpers.ts 原样迁移；纯同步函数，不调用 AI/LLM，不读写数据库。
 * src/utils/workbenchHelpers.ts 中的副本仅供 demo 使用；修改规则时必须同步两边，
 * 并通过 server/test/splitPlanner.test.ts 的防分叉断言。
 */
export interface GoalClassificationResult {
  kind: 'simple' | 'complex';
  reason: string;
  /** 判定来源：本批只有规则判定，不冒充 AI */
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
