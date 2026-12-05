import type { RouterDispatchPlan, SplitSuggestionData } from '../../src/types/platform';
import { newId } from '../ids';

/**
 * 规则生成的建议派发计划（不是 AI 规划，也不代表真实执行）。
 * Token 用 DOMAIN_MODEL 6.5 的估算公式；价格表未配置，金额一律记 0，不编造。
 * 执行者注册表在 M3 接入前，步骤的 agentId 只能填目标选择的模型来源。
 */
const STEP_TEMPLATES: { role: string; summary: (goal: string) => string }[] = [
  { role: '方案梳理与评审', summary: (g) => `梳理「${g}」的实现方案与验收标准` },
  { role: '编码实现', summary: (g) => `实现「${g}」的代码改动` },
  { role: '测试与验证', summary: (g) => `为「${g}」补充并执行回归测试` },
];

export function estimateStepTokens(text: string): number {
  return text ? Math.max(850, text.length * 28 + 900) : 1200;
}

export function buildDispatchPlan(prompt: string, providerId: string): RouterDispatchPlan {
  const short = prompt.length > 40 ? `${prompt.slice(0, 40)}…` : prompt;
  const steps = STEP_TEMPLATES.map((t) => {
    const taskSummary = t.summary(short);
    return {
      id: newId('rds'),
      agentId: providerId,
      agentName: providerId,
      agentRole: t.role,
      taskSummary,
      estimatedTokens: estimateStepTokens(taskSummary),
      estimatedCostRmb: 0,
      status: 'pending' as const,
    };
  });
  return {
    id: newId('plan'),
    intentSummary: prompt,
    totalEstimatedTokens: steps.reduce((s, x) => s + x.estimatedTokens, 0),
    totalEstimatedCostRmb: 0,
    dispatched: false,
    steps,
  };
}

export function buildSplitSuggestion(plan: RouterDispatchPlan, reason: string): SplitSuggestionData {
  const normalizedReason = reason.replace(/演示规则/g, '规则判定');
  return {
    id: newId('split'),
    taskCount: plan.steps.length,
    executorCount: new Set(plan.steps.map((s) => s.agentId)).size,
    usageMultiplier: null,
    reason: normalizedReason.includes('规则判定') ? normalizedReason : `${normalizedReason}（规则判定）`,
    proposedPlan: plan,
    status: 'pending',
  };
}
