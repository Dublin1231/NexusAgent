import test from 'node:test';
import assert from 'node:assert/strict';
import {
  START_TITLE,
  applySplitSuggestionDecision,
  classifyGoal,
  formatShortcut,
  getBudgetState,
  getGoalPendingApprovals,
  getSuggestedPromptsForProject,
  getTaskContextualAction,
  maskApiKeyLast4,
  middleTruncatePath,
  normalizeProjectBasename,
  resolveGoalSubmitStrategy,
} from './workbenchHelpers';
import { ApprovalItem } from '../types/platform';

test('START_TITLE matches confirmed product copy', () => {
  assert.equal(START_TITLE, '今天想做成什么？');
});

test('classifyGoal classifies short single-action prompts as simple and multi-step/broad prompts as complex', () => {
  const simple = classifyGoal('把 README 里的错别字改了');
  assert.equal(simple.kind, 'simple');
  assert.equal(simple.ruleSource, 'rule');

  const complex1 = classifyGoal('重构支付模块并补测试，然后更新文档');
  assert.equal(complex1.kind, 'complex');

  const complex2 = classifyGoal('先排查登录接口报错，再修复并上线');
  assert.equal(complex2.kind, 'complex');

  const complex3 = classifyGoal('同时处理多个分支的依赖升级');
  assert.equal(complex3.kind, 'complex');
});

test('resolveGoalSubmitStrategy emits split suggestion card in auto+complex mode instead of splitting immediately', () => {
  assert.equal(
    resolveGoalSubmitStrategy('auto', classifyGoal('把 README 错别字改了')),
    'direct_single'
  );
  assert.equal(
    resolveGoalSubmitStrategy('auto', classifyGoal('重构支付模块并补测试，然后更新文档')),
    'single_with_split_suggestion'
  );
  assert.equal(
    resolveGoalSubmitStrategy('auto', classifyGoal('重构支付模块并补测试，然后更新文档'), {
      splitSuggestionDismissed: true,
    }),
    'direct_single'
  );
  assert.equal(
    resolveGoalSubmitStrategy('single', classifyGoal('重构支付模块并补测试，然后更新文档')),
    'direct_single'
  );
  assert.equal(
    resolveGoalSubmitStrategy('collab', classifyGoal('把 README 错别字改了')),
    'direct_collab'
  );
});

test('applySplitSuggestionDecision supports accepting split (团队协作) and continuing single (独立完成)', () => {
  const suggestion = {
    id: 'split-test-1',
    taskCount: 3,
    executorCount: 3,
    usageMultiplier: null,
    reason: '包含多阶段关键词',
    proposedPlan: {
      id: 'plan-test-1',
      intentSummary: '测试拆分方案',
      totalEstimatedTokens: 3000,
      totalEstimatedCostRmb: 0.12,
      dispatched: false,
      steps: [],
    },
    status: 'pending' as const,
  };

  const accepted = applySplitSuggestionDecision(suggestion, 'accept');
  assert.equal(accepted.updatedSuggestion.status, 'accepted');
  assert.equal(accepted.shouldSplitTasks, true);
  assert.equal(accepted.splitSuggestionDismissed, false);

  const continued = applySplitSuggestionDecision(suggestion, 'continue');
  assert.equal(continued.updatedSuggestion.status, 'dismissed');
  assert.equal(continued.shouldSplitTasks, false);
  assert.equal(continued.splitSuggestionDismissed, true);
});

test('getGoalPendingApprovals returns only approvals bound to the target goal or its tasks', () => {
  const baseApproval = {
    requester: 'Codex',
    project: '客服智能平台',
    timestamp: '10:00',
    actionSummary: '摘要',
    impacts: [],
    evidenceSummary: [],
    reason: '原因',
    validityNote: '有效',
    commitHash: 'abc1234',
  };
  const approvals: ApprovalItem[] = [
    {
      ...baseApproval,
      id: 'app-1',
      title: '合并主分支',
      type: '敏感发布',
      status: '待审批',
      goalId: 'conv-1',
      taskId: 'task-1',
    },
    {
      ...baseApproval,
      id: 'app-2',
      title: '无关全局审批',
      type: '外部通知',
      status: '待审批',
      goalId: 'conv-other',
      taskId: 'task-other',
    },
    {
      ...baseApproval,
      id: 'app-3',
      title: '已完成审批',
      type: '批量删除',
      status: '已批准',
      goalId: 'conv-1',
    },
  ];

  // Goal with matching approval
  const matched = getGoalPendingApprovals({ id: 'conv-1', goalTaskIds: ['task-1'] }, approvals);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 'app-1');

  // Newly created goal without approvals must show empty (no unrelated global approvals)
  const empty = getGoalPendingApprovals({ id: 'conv-new-123', goalTaskIds: ['task-new-1'] }, approvals);
  assert.equal(empty.length, 0);
});

test('getBudgetState does not trigger when daily budget is unset, warns at 80%-99%, and pauses at >=100%', () => {
  const unset = getBudgetState(120, null);
  assert.equal(unset.showPill, false);
  assert.equal(unset.isWarning, false);
  assert.equal(unset.isPaused, false);

  const under = getBudgetState(79, 100);
  assert.equal(under.showPill, false);
  assert.equal(under.isWarning, false);
  assert.equal(under.isPaused, false);

  const warn = getBudgetState(80, 100);
  assert.equal(warn.showPill, true);
  assert.equal(warn.isWarning, true);
  assert.equal(warn.isPaused, false);

  const paused = getBudgetState(100, 100);
  assert.equal(paused.showPill, true);
  assert.equal(paused.isWarning, false);
  assert.equal(paused.isPaused, true);
});

test('getSuggestedPromptsForProject returns 4 chips including 起草客户回复 (fillOnly) for both git and non-git projects', () => {
  const gitChips = getSuggestedPromptsForProject({
    name: 'nexus-workbench',
    branch: 'feat/codex-shell',
    directory: 'H:\\项目\\nexus-workbench',
    isGit: true,
  });
  assert.equal(gitChips.length, 4);
  assert.equal(gitChips[0].title, '梳理项目现状和下一步');
  assert.equal(gitChips[1].title, '检查当前分支的问题');
  assert.equal(gitChips[2].title, '为最近改动补测试');
  assert.equal(gitChips[3].title, '起草客户回复');
  assert.equal(gitChips[3].fillOnly, true);

  const nonGitChips = getSuggestedPromptsForProject({
    name: 'scratch-notes',
    branch: '无 Git',
    directory: 'H:\\项目\\scratch-notes',
    isGit: false,
  });
  assert.equal(nonGitChips.length, 4);
  assert.ok(!nonGitChips.some((c) => c.title.includes('分支')));
  assert.equal(nonGitChips[3].title, '起草客户回复');
  assert.equal(nonGitChips[3].fillOnly, true);
});

test('formatShortcut displays platform-appropriate symbols', () => {
  assert.equal(formatShortcut('K', true), '⌘K');
  assert.equal(formatShortcut('N', true), '⌘N');
  assert.equal(formatShortcut('K', false), 'Ctrl+K');
  assert.equal(formatShortcut('N', false), 'Ctrl+N');
  assert.equal(formatShortcut('Esc', true), 'Esc');
});

test('maskApiKeyLast4 masks secret leaving only last 4 characters', () => {
  assert.equal(maskApiKeyLast4('sk-live-abcdef1234'), '••••1234');
  assert.equal(maskApiKeyLast4(''), '');
});

test('getTaskContextualAction returns 1 primary action per task status and secondary menu items', () => {
  assert.equal(getTaskContextualAction({ status: '待开始' }).primaryLabel, '开始');
  assert.equal(getTaskContextualAction({ status: '进行中' }).primaryLabel, '提交验收');
  assert.equal(getTaskContextualAction({ status: '已阻塞' }).primaryLabel, '解除阻塞');
  assert.equal(getTaskContextualAction({ status: '待审批' }).primaryLabel, '去审批');
  assert.equal(getTaskContextualAction({ status: '已完成' }).primaryLabel, '查看存证');
});

test('middleTruncatePath and normalizeProjectBasename handle POSIX and Windows paths', () => {
  const truncated = middleTruncatePath('/Users/alex/Projects/enterprise/nexus-agent-workbench', 32);
  assert.ok(truncated.length <= 32);
  assert.ok(truncated.includes('…'));
  assert.equal(normalizeProjectBasename('/Users/alex/Projects/billing-gateway/'), 'billing-gateway');
  assert.equal(normalizeProjectBasename('H:\\项目\\NexusAgent\\'), 'NexusAgent');
  assert.equal(normalizeProjectBasename('C:\\'), 'C:\\');
});
