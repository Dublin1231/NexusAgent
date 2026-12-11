import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationsApi, dispatchReasons } from '../services/api/conversationsApi';
import { buildRouterDispatchSummary } from '../components/modules/RouterDispatchCard';

test('派发卡摘要包含项目、分支、执行者、权限、超时档与预算余额', () => {
  const summary = buildRouterDispatchSummary({
    project: 'NexusAgent',
    branch: 'work/g1',
    executors: ['Codex', 'Claude'],
    approvalMode: '完全访问',
    timeoutClass: '默认超时档',
    budgetUsedRmb: 3,
    budgetLimitRmb: 10,
  });
  assert.equal(summary.project, 'NexusAgent');
  assert.equal(summary.branch, 'work/g1');
  assert.equal(summary.executor, 'Codex、Claude');
  assert.equal(summary.approvalMode, '完全访问');
  assert.equal(summary.timeoutClass, '默认超时档');
  assert.equal(summary.budgetBalance, '剩余 ¥7.00 / ¥10');
});

test('派发卡摘要在无预算上限时只展示真实已用金额', () => {
  const summary = buildRouterDispatchSummary({
    project: 'NexusAgent',
    branch: null,
    executors: [],
    approvalMode: '按需确认',
    budgetUsedRmb: 1.25,
  });
  assert.equal(summary.branch, '未分配');
  assert.equal(summary.executor, '未指定');
  assert.equal(summary.timeoutClass, '默认超时档');
  assert.equal(summary.budgetBalance, '今日已用 ¥1.25');
});

test('对话 API 保留 42210 reasons 原文，供派发失败卡片跳转展示', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        code: 42210,
        message: '派发前校验失败',
        data: { reasons: [{ reason: 'not_git', message: '当前项目不是 Git 仓库' }] },
      }),
      { status: 422, headers: { 'content-type': 'application/json' } }
    )) as typeof fetch;
  try {
    await assert.rejects(
      conversationsApi.dispatch('g1', { willExecuteCommand: true }),
      (error: unknown) => {
        assert.deepEqual(dispatchReasons(error), ['当前项目不是 Git 仓库']);
        return true;
      }
    );
  } finally {
    globalThis.fetch = original;
  }
});
