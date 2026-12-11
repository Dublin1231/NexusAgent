import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MERGE_CONFLICT_OPTIONS,
  extractErrorExtra,
  mergeApi,
  mergeConflictOption,
  planMergeRequest,
  type MergeApiError,
  type MergeRequestResult,
} from './mergeApi';

interface FetchCall {
  url: string;
  method: string;
  body?: unknown;
}

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function stubFetch(responses: Array<() => Response>) {
  const original = globalThis.fetch;
  const calls: FetchCall[] = [];
  let index = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return responses[index++]();
  }) as typeof fetch;
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

const mergeResult: MergeRequestResult = {
  mergeId: 'merge-1',
  approvalId: 'appr-1',
  approval: {
    id: 'appr-1',
    title: '合并任务',
    type: '敏感发布',
    requester: '本地用户',
    project: 'demo',
    timestamp: '2026-12-11 10:00',
    status: '待审批',
    actionSummary: 'git merge --no-ff',
    impacts: [],
    evidenceSummary: [],
    reason: '预检通过',
    validityNote: '预期目标 HEAD abc',
    commitHash: 'abc',
    actionKind: 'merge',
    commandText: 'git merge --no-ff nexus/task-1',
  },
  merge: {
    id: 'merge-1',
    taskId: 'task/1',
    approvalId: 'appr-1',
    targetBranch: 'main',
    sourceBranch: 'nexus/task-1',
    strategy: 'merge',
    status: 'pending',
    mergeCommit: null,
    conflicts: [],
    expectedTargetHead: 'abc',
    expectedSourceHead: 'def',
    preMergeRef: null,
    reason: null,
    resolvedOption: null,
    createdAt: '2026-12-11T10:00:00.000Z',
    finishedAt: null,
  },
  precheck: {
    worktreeDirty: false,
    targetDirty: false,
    rebased: false,
    targetBranch: 'main',
    targetHead: 'abc',
    sourceBranch: 'nexus/task-1',
    sourceHead: 'def',
    diff: { totalFiles: 2, totalAdditions: 8, totalDeletions: 1, files: [] },
    diffError: null,
    hooks: { entries: [], issues: [], highRisk: false },
  },
};

test('mergeApi.requestMerge：POST 路径编码正确，成功返回审批与预检信息', async () => {
  const stub = stubFetch([() => jsonResponse(200, { code: 0, data: mergeResult })]);
  try {
    const result = await mergeApi.requestMerge('task/1');
    assert.equal(stub.calls[0].method, 'POST');
    assert.equal(stub.calls[0].url, '/api/v1/tasks/task%2F1/merge-request');
    assert.deepEqual(stub.calls[0].body, {});
    assert.equal(result.approvalId, 'appr-1');
    assert.equal(result.approval.status, '待审批');
    assert.equal(result.precheck?.targetBranch, 'main');
  } finally {
    stub.restore();
  }
});

test('mergeApi.requestMerge：40910 保留顶层 extra 与后端 message 原文', async () => {
  const payload = {
    code: 40910,
    message: '合并预检发现 1 个冲突文件',
    data: null,
    mergeId: 'merge-conflict-1',
    taskId: 'task/1',
    reason: 'merge-tree-conflict',
    conflicts: ['src/conflict.ts'],
    options: ['agent', 'manual', 'abandon'],
  };
  const stub = stubFetch([() => jsonResponse(409, payload)]);
  try {
    await assert.rejects(
      () => mergeApi.requestMerge('task/1'),
      (err: MergeApiError) => {
        assert.equal(err.status, 409);
        assert.equal(err.code, 40910);
        assert.equal(err.message, '合并预检发现 1 个冲突文件');
        assert.deepEqual(err.extra?.conflicts, ['src/conflict.ts']);
        assert.equal(err.extra?.mergeId, 'merge-conflict-1');
        assert.equal(err.extra?.reason, 'merge-tree-conflict');
        return true;
      }
    );
  } finally {
    stub.restore();
  }
});

test('mergeApi.requestMerge：40911 保留预检 reason 与当前分支 extra', async () => {
  const stub = stubFetch([
    () =>
      jsonResponse(409, {
        code: 40911,
        message: '主仓库当前在 feature/x，必须先切到目标分支 main',
        data: null,
        reason: 'target-not-checked-out',
        currentBranch: 'feature/x',
      }),
  ]);
  try {
    await assert.rejects(
      () => mergeApi.requestMerge('task-1'),
      (err: MergeApiError) => {
        assert.equal(err.code, 40911);
        assert.equal(err.message, '主仓库当前在 feature/x，必须先切到目标分支 main');
        assert.equal(err.extra?.reason, 'target-not-checked-out');
        assert.equal(err.extra?.currentBranch, 'feature/x');
        return true;
      }
    );
  } finally {
    stub.restore();
  }
});

test('mergeApi.resolveConflict：三个冲突选项均提交到真实路由', async () => {
  const stub = stubFetch([
    () => jsonResponse(200, { code: 0, data: { option: 'agent' } }),
    () => jsonResponse(200, { code: 0, data: { option: 'manual' } }),
    () => jsonResponse(200, { code: 0, data: { option: 'abandon' } }),
  ]);
  try {
    await mergeApi.resolveConflict('task/1', { mergeId: 'merge-1', option: 'agent' });
    await mergeApi.resolveConflict('task/1', { mergeId: 'merge-1', option: 'manual' });
    await mergeApi.resolveConflict('task/1', { mergeId: 'merge-1', option: 'abandon' });

    assert.equal(stub.calls.length, 3);
    for (const call of stub.calls) {
      assert.equal(call.method, 'POST');
      assert.equal(call.url, '/api/v1/tasks/task%2F1/merge-conflict/resolve');
    }
    assert.deepEqual(
      stub.calls.map((call) => call.body),
      [
        { mergeId: 'merge-1', option: 'agent' },
        { mergeId: 'merge-1', option: 'manual' },
        { mergeId: 'merge-1', option: 'abandon' },
      ]
    );
  } finally {
    stub.restore();
  }
});

test('冲突三选项映射与合并确认计划固定', () => {
  assert.deepEqual(
    MERGE_CONFLICT_OPTIONS.map((option) => option.id),
    ['agent', 'manual', 'abandon']
  );
  assert.equal(mergeConflictOption('agent').label, '让 Agent 解决');
  assert.equal(mergeConflictOption('manual').label, '我自己处理');
  assert.equal(mergeConflictOption('abandon').label, '放弃合并');

  assert.deepEqual(planMergeRequest(true, 'task-1'), {
    requiresConfirmation: true,
    taskId: 'task-1',
  });
  assert.equal(planMergeRequest(false, 'task-1'), null);
  assert.equal(planMergeRequest(true, null), null);
});

test('extractErrorExtra：剔除标准响应包络字段', () => {
  const extra = extractErrorExtra({
    code: 40911,
    message: 'precheck failed',
    data: null,
    traceId: 'nx-1',
    timestamp: 1,
    revision: 2,
    reason: 'target-dirty',
    conflicts: ['a.ts'],
  });

  assert.deepEqual(extra, { reason: 'target-dirty', conflicts: ['a.ts'] });
  assert.equal(extractErrorExtra({ code: 0, message: 'OK', data: {} }), undefined);
});
