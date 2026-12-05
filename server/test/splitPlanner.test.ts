import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyGoal } from '../orchestrator/splitPlanner';
import { buildDispatchPlan, buildSplitSuggestion } from '../services/dispatchPlan';
import { classifyGoal as classifyGoalForDemo } from '../../src/utils/workbenchHelpers';

const CASES = [
  '',
  '把 README 里的错别字改了',
  '重构支付模块并补测试，然后更新文档',
  '先排查登录接口报错，再修复并上线',
  '同时处理多个分支的依赖升级',
  '整理需求，设计接口，补齐测试',
  '这是一个长度明显超过四十八个字符的目标描述，用来验证长文本会进入复杂拆分判定路径。',
];

test('classifyGoal：空输入与短单任务为 simple，关键词/多阶段/长文本为 complex', () => {
  assert.equal(classifyGoal('').kind, 'simple');
  assert.equal(classifyGoal('把 README 里的错别字改了').kind, 'simple');

  assert.equal(classifyGoal('重构支付模块并补测试，然后更新文档').kind, 'complex');
  assert.equal(classifyGoal('先排查登录接口报错，再修复并上线').kind, 'complex');
  assert.equal(classifyGoal('同时处理多个分支的依赖升级').kind, 'complex');
  assert.equal(classifyGoal('整理需求，设计接口，补齐测试').kind, 'complex');
  assert.equal(
    classifyGoal('这是一个长度明显超过四十八个字符的目标描述，用来验证长文本会进入复杂拆分判定路径。').kind,
    'complex'
  );
});

test('classifyGoal：reason 统一为「规则判定」，不出现「演示规则」', () => {
  for (const prompt of CASES) {
    const result = classifyGoal(prompt);
    assert.equal(result.ruleSource, 'rule');
    assert.match(result.reason, /规则判定/);
    assert.doesNotMatch(result.reason, /演示规则/);
  }
});

test('buildSplitSuggestion：规则标注且 usageMultiplier 为 null', () => {
  const plan = buildDispatchPlan('重构支付模块并补测试，然后更新文档', 'codex');
  const suggestion = buildSplitSuggestion(plan, '包含多步/大范围关键词「重构」（规则判定）');

  assert.equal(suggestion.usageMultiplier, null);
  assert.equal(suggestion.taskCount, plan.steps.length);
  assert.match(suggestion.reason, /规则判定/);
  assert.doesNotMatch(suggestion.reason, /演示规则/);
  assert.equal(suggestion.reason.match(/规则判定/g)?.length, 1);
});

test('demo-only classifyGoal 与后端规则不静默分叉', () => {
  for (const prompt of CASES) {
    assert.deepEqual(classifyGoalForDemo(prompt), classifyGoal(prompt), prompt || '<empty>');
  }
});
