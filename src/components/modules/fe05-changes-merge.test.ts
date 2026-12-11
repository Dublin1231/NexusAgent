import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planRevert,
  resolveChangesSource,
  toApiErrorInfo,
} from '../../services/api/changesApi';
import {
  MERGE_CONFLICT_OPTIONS,
  extractErrorExtra,
  mergeConflictOption,
  planMergeRequest,
} from '../../services/api/mergeApi';

test('FE-05 real 行为：绑定任务并从真实 changesApi 拉取', () => {
  const source = resolveChangesSource(true, 'task-42');
  assert.deepEqual(source, { mode: 'real', taskId: 'task-42' });
});

test('FE-05 demo 行为：保持演示数据源，不调用真实 changesApi', () => {
  const source = resolveChangesSource(false, 'task-42');
  assert.deepEqual(source, { mode: 'demo' });
});

test('FE-05 撤销确认：demo 与 real 都必须先确认，real 请求体对应单文件/全部', () => {
  const single = planRevert(true, 'src/a.ts');
  const all = planRevert(true);
  const demo = planRevert(false, 'src/a.ts');

  assert.equal(single.requiresConfirmation, true);
  assert.deepEqual(single.input, { filePath: 'src/a.ts' });
  assert.equal(all.requiresConfirmation, true);
  assert.deepEqual(all.input, { all: true });
  assert.equal(demo.requiresConfirmation, true);
  assert.equal(demo.mode, 'demo');
});

test('FE-05 合并确认：仅 real 且有任务时生成确认计划', () => {
  assert.equal(planMergeRequest(false, 'task-42'), null);
  assert.equal(planMergeRequest(true, null), null);
  assert.deepEqual(planMergeRequest(true, 'task-42'), {
    requiresConfirmation: true,
    taskId: 'task-42',
  });
});

test('FE-05 冲突三选项：id 与文案固定映射', () => {
  assert.deepEqual(
    MERGE_CONFLICT_OPTIONS.map((option) => option.id),
    ['agent', 'manual', 'abandon']
  );
  assert.equal(mergeConflictOption('agent').label, '让 Agent 解决');
  assert.equal(mergeConflictOption('manual').label, '我自己处理');
  assert.equal(mergeConflictOption('abandon').label, '放弃合并');
});

test('FE-05 错误展示：40910/40911 后端原文与 extra 均保留', () => {
  const info = toApiErrorInfo({
    status: 409,
    code: 40911,
    message: '主仓库存在未提交改动，平台不会替你 stash，请先处理后再申请合并',
    extra: { reason: 'target-dirty' },
  });
  assert.equal(info.message, '主仓库存在未提交改动，平台不会替你 stash，请先处理后再申请合并');
  assert.equal(info.code, 40911);
  assert.deepEqual(info.extra, { reason: 'target-dirty' });
  assert.deepEqual(
    extractErrorExtra({
      code: 40910,
      message: '合并预检发现 1 个冲突文件',
      data: null,
      conflicts: ['src/a.ts'],
      options: ['agent', 'manual', 'abandon'],
    }),
    { conflicts: ['src/a.ts'], options: ['agent', 'manual', 'abandon'] }
  );
});
