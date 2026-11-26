import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validatePasswordSpec,
  buildInboxSummary,
  selectPendingDecisionItems,
  validateCreateProjectByType,
  getQuickPromptsForProjectType,
  estimatePromptCost,
  buildRouterDispatchPlan,
} from './soloCompanyHelpers';

test('validatePasswordSpec enforces 8 to 32 characters strictly', () => {
  assert.equal(validatePasswordSpec('123456').valid, false);
  assert.equal(validatePasswordSpec('1234567').valid, false);
  assert.equal(validatePasswordSpec('12345678').valid, true);
  assert.equal(validatePasswordSpec('a'.repeat(32)).valid, true);
  assert.equal(validatePasswordSpec('a'.repeat(33)).valid, false);
});

test('validateCreateProjectByType requires directory for dev projects but not business projects', () => {
  const devMissingDir = validateCreateProjectByType({
    name: '支付网关重构',
    projectType: 'dev',
    directory: '   ',
  });
  assert.equal(devMissingDir.valid, false);

  const devValid = validateCreateProjectByType({
    name: '支付网关重构',
    projectType: 'dev',
    directory: '/workspace/pay',
    branch: 'main',
  });
  assert.equal(devValid.valid, true);
  assert.equal(devValid.normalized.projectType, 'dev');

  const bizValid = validateCreateProjectByType({
    name: 'Q4 海外增长黑客战役',
    projectType: 'business',
  });
  assert.equal(bizValid.valid, true);
  assert.equal(bizValid.normalized.projectType, 'business');
  assert.equal(bizValid.normalized.branch, '业务主线');
});

test('getQuickPromptsForProjectType switches prompts between dev and business projects', () => {
  const devPrompts = getQuickPromptsForProjectType('dev');
  const bizPrompts = getQuickPromptsForProjectType('business');
  assert.equal(devPrompts[0].label, '架构演进审查');
  assert.equal(bizPrompts[0].label, '拆解今日业务目标');
});

test('estimatePromptCost and buildRouterDispatchPlan compute deterministic cost and steps', () => {
  const est = estimatePromptCost('帮我梳理新版本的增长漏斗并生成落地页代码', 'GPT-4o', 'router');
  assert.ok(est.estimatedTokens >= 850);
  assert.ok(est.estimatedCostRmb > 0);

  const plan = buildRouterDispatchPlan('执行新渠道投放方案', 'GPT-4o', 'business', true);
  assert.equal(plan.steps.length, 3);
  assert.equal(plan.dispatched, true);
  assert.equal(plan.steps[0].agentName, 'Claude Code');
});

test('buildInboxSummary aggregates pending approvals, intervention runs, blocked tasks, and drafts', () => {
  const summary = buildInboxSummary({
    approvals: [{ id: 'a1', status: '待审批', title: '发布审批', actionSummary: '部署', requester: 'Codex', timestamp: '10:00', type: '发布' } as any, { id: 'a2', status: '已批准' } as any],
    runs: [{ id: 'r1', status: '待人工干预', title: '后端压测', currentStepTitle: '等待凭证', agentName: 'Codex', startedAt: '10:01' } as any, { id: 'r2', status: '已完成' } as any],
    tasks: [{ id: 't1', status: '已阻塞', number: '3b', title: '事件存储', ownerName: 'Codex', notes: '缺少密钥', latestCommitTime: '10:02' } as any, { id: 't2', status: '进行中' } as any],
    workflows: [{ id: 'w1', status: '草稿', name: '发布流', description: '草稿描述', version: 'v1.0', updatedAt: '10:03' } as any],
    evidenceFiles: [{ id: 'e1', status: '待归档', name: 'test.log', taskTitle: '压测', submitter: 'Codex', updatedAt: '10:04' } as any],
  });
  assert.equal(summary.pendingApprovals.length, 1);
  assert.equal(summary.interventionRuns.length, 1);
  assert.equal(summary.blockedTasks.length, 1);
  assert.equal(summary.draftWorkflows.length, 1);
  assert.equal(summary.pendingEvidence.length, 1);
  assert.equal(summary.totalActionableCount, 5);
  assert.equal(summary.urgentCount, 3);

  const unified = selectPendingDecisionItems(summary);
  assert.equal(unified.length, summary.totalActionableCount);
  assert.deepEqual(
    unified.map((i) => i.category),
    ['approval', 'run', 'task', 'workflow', 'evidence']
  );
});
