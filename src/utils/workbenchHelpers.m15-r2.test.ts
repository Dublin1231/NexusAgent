import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyGoal, resolveGoalSubmitStrategy } from './workbenchHelpers';

test('原失败路径复现：短目标走独立完成，复杂目标才进入拆分/派发前置', () => {
  const oldPrompt = 'E2E 旅程B 派发 1796982328954';
  assert.equal(classifyGoal(oldPrompt).kind, 'simple');
  assert.equal(resolveGoalSubmitStrategy('auto', classifyGoal(oldPrompt)), 'direct_single');

  const complexPrompt = '重构 E2E 派发链路并补测试，然后更新文档';
  assert.equal(classifyGoal(complexPrompt).kind, 'complex');
  assert.equal(
    resolveGoalSubmitStrategy('auto', classifyGoal(complexPrompt)),
    'single_with_split_suggestion'
  );
});
