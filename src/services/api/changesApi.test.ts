import test from 'node:test';
import assert from 'node:assert/strict';
import {
  changesApi,
  parseUnifiedDiff,
  planRevert,
  resolveChangesSource,
  toApiErrorInfo,
  toRealChangeRows,
  type TaskChanges,
} from './changesApi';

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

const taskChanges: TaskChanges = {
  taskId: 'task/001',
  worktreeId: 'wt-1',
  worktreePath: 'H:/worktrees/task-001',
  branch: 'nexus/task-001',
  baseRef: 'refs/heads/main',
  baseCommit: 'base111',
  headCommit: 'head222',
  totalFiles: 2,
  totalAdditions: 7,
  totalDeletions: 3,
  files: [
    {
      path: 'src/中文 file.ts',
      changeType: 'modified',
      additions: 7,
      deletions: 3,
      binary: false,
    },
    {
      path: 'assets/logo.png',
      changeType: 'added',
      additions: null,
      deletions: null,
      binary: true,
    },
  ],
};

test('changesApi：列表、单文件 diff、撤销路径与参数编码正确', async () => {
  const stub = stubFetch([
    () => jsonResponse(200, { code: 0, data: taskChanges }),
    () =>
      jsonResponse(200, {
        code: 0,
        data: {
          taskId: 'task/001',
          worktreeId: 'wt-1',
          baseCommit: 'base111',
          path: 'src/中文 file.ts',
          changeType: 'modified',
          additions: 7,
          deletions: 3,
          binary: false,
          truncated: false,
          patch: '@@ -1 +1 @@\n-old\n+new\n',
        },
      }),
    () => jsonResponse(200, { code: 0, data: { reverted: [] } }),
    () => jsonResponse(200, { code: 0, data: { reverted: [] } }),
  ]);
  try {
    const list = await changesApi.getTaskChanges('task/001');
    const file = await changesApi.getChangeFile('task/001', 'src/中文 file.ts');
    await changesApi.revertChange('task/001', { filePath: 'src/中文 file.ts' });
    await changesApi.revertChange('task/001', { all: true });

    assert.equal(list.totalFiles, 2);
    assert.equal(file.binary, false);
    assert.deepEqual(
      stub.calls.map((call) => `${call.method} ${call.url}`),
      [
        'GET /api/v1/tasks/task%2F001/changes',
        'GET /api/v1/tasks/task%2F001/changes/file?path=src%2F%E4%B8%AD%E6%96%87%20file.ts',
        'POST /api/v1/tasks/task%2F001/changes/revert',
        'POST /api/v1/tasks/task%2F001/changes/revert',
      ]
    );
    assert.deepEqual(stub.calls[2].body, { filePath: 'src/中文 file.ts' });
    assert.deepEqual(stub.calls[3].body, { all: true });
  } finally {
    stub.restore();
  }
});

test('parseUnifiedDiff：解析二进制之外的统一 diff 行号与增删行', () => {
  const diff = parseUnifiedDiff(
    'src/a.ts',
    'diff --git a/src/a.ts b/src/a.ts\nindex 111..222 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n context\n-old\n+new\n',
    { branch: 'nexus/task-001', additions: 1, deletions: 1 }
  );

  assert.equal(diff.filePath, 'src/a.ts');
  assert.equal(diff.branch, 'nexus/task-001');
  assert.deepEqual(
    diff.lines.map((line) => `${line.type}:${line.content}`),
    ['context:@@ -1,2 +1,2 @@', 'context:context', 'del:old', 'add:new']
  );
  assert.equal(diff.lines[1].oldLine, 1);
  assert.equal(diff.lines[1].newLine, 1);
  assert.equal(diff.lines[2].oldLine, 2);
  assert.equal(diff.lines[3].newLine, 2);
  assert.equal(diff.additions, 1);
  assert.equal(diff.deletions, 1);
});

test('toRealChangeRows：保留二进制、重命名旧路径与空增删行', () => {
  const rows = toRealChangeRows({
    ...taskChanges,
    files: [
      ...taskChanges.files,
      {
        path: 'src/new-name.ts',
        oldPath: 'src/old-name.ts',
        changeType: 'renamed',
        additions: 2,
        deletions: 1,
        binary: false,
      },
    ],
  });

  assert.equal(rows.length, 3);
  assert.equal(rows[1].binary, true);
  assert.equal(rows[1].additions, 0);
  assert.equal(rows[1].deletions, 0);
  assert.equal(rows[2].oldPath, 'src/old-name.ts');
  assert.equal(rows[2].changeType, 'renamed');
});

test('resolveChangesSource：real 绑定任务，demo 保持演示源', () => {
  assert.deepEqual(resolveChangesSource(false, 'task-1'), { mode: 'demo' });
  assert.deepEqual(resolveChangesSource(true, 'task/1'), { mode: 'real', taskId: 'task/1' });
  assert.deepEqual(resolveChangesSource(true, null), { mode: 'real', taskId: null });
});

test('planRevert：demo 与 real 都先要求确认，real 生成正确请求体', () => {
  const realFile = planRevert(true, 'src/a.ts');
  const realAll = planRevert(true);
  const demo = planRevert(false, 'src/a.ts');

  assert.equal(realFile.mode, 'real');
  assert.equal(realFile.requiresConfirmation, true);
  assert.deepEqual(realFile.input, { filePath: 'src/a.ts' });
  assert.deepEqual(realAll.input, { all: true });
  assert.equal(demo.mode, 'demo');
  assert.equal(demo.requiresConfirmation, true);
});

test('toApiErrorInfo：错误码与后端 message 原文不被改写', () => {
  const info = toApiErrorInfo({
    status: 409,
    code: 40911,
    message: '主仓库存在未提交改动，平台不会替你 stash，请先处理后再申请合并',
  });

  assert.equal(info.status, 409);
  assert.equal(info.code, 40911);
  assert.equal(info.message, '主仓库存在未提交改动，平台不会替你 stash，请先处理后再申请合并');
});
