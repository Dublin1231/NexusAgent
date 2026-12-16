import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { DomainError } from '../errors';
import { createDomainService } from '../services/domainService';
import { makeTempDir, removeTempDirWithRetry, startTestServer } from './helpers';

const REAL_FAKE = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' } as const;
const CHAT_FAKE_CAPABILITIES = {
  processTreeKill: true,
  worktreeCompatible: true,
  approvalControl: true,
};

function initGitRepo(dir: string): void {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RK-1e Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'rk1e@example.invalid'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# RK-1e fixture\n', 'utf8');
  execFileSync('git', ['-C', dir, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--quiet', '-m', 'init'], { stdio: 'ignore' });
}

async function openProject(srv: Awaited<ReturnType<typeof startTestServer>>, dir: string) {
  const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return opened.body.data as { id: string; commit: string };
}

test('RK-1e chat 变更可见、手动申请合并、USER 批准后合入目标分支', async () => {
  const repo = makeTempDir('rk1e-chat-merge-');
  const fakeAdapter = {
    script: 'chat-stream',
    chatStreamChunks: 3,
    stepDelayMs: 0,
    capabilities: CHAT_FAKE_CAPABILITIES,
    worktreeWrite: {
      path: 'rk1e-generated.txt',
      content: 'chat run generated this file\n',
    },
  };
  const srv = await startTestServer(REAL_FAKE, { fakeAdapter: fakeAdapter as any });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const created = await srv.api('/api/v1/goals', {
      method: 'POST',
      json: {
        projectId: project.id,
        prompt: '生成一个待合并的文件',
        divisionMode: 'single',
        providerId: 'fake',
        model: 'fake-model-v1',
      },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const goalId = created.body.data.goal.id as string;
    const taskIds = created.body.data.goal.goalTaskIds as string[];
    assert.equal(taskIds.length, 1);
    const taskId = taskIds[0];
    assert.equal(
      srv.db!.prepare('SELECT status FROM tasks WHERE id = ?').get<{ status: string }>(taskId)?.status,
      '待开始'
    );

    const sent = await srv.api(`/api/v1/conversations/${goalId}/messages`, {
      method: 'POST',
      json: { content: '生成一个待合并的文件' },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.data.delivery, 'chat_run');
    const runId = sent.body.data.runId as string;
    await srv.runs.waitFor(runId);
    assert.equal(srv.runs.get(runId).outcome, 'succeeded');
    assert.equal(
      srv.db!.prepare('SELECT status FROM tasks WHERE id = ?').get<{ status: string }>(taskId)?.status,
      '进行中'
    );

    const changes = await srv.api(`/api/v1/tasks/${taskId}/changes`);
    assert.equal(changes.status, 200, JSON.stringify(changes.body));
    assert.equal(changes.body.data.taskId, taskId);
    assert.ok(changes.body.data.worktreeId);
    assert.ok(
      changes.body.data.files.some((file: { path: string }) => file.path === 'rk1e-generated.txt'),
      JSON.stringify(changes.body.data)
    );

    const pendingApprovals = await srv.api(`/api/v1/approvals?taskId=${taskId}&status=${encodeURIComponent('待审批')}`);
    assert.equal(pendingApprovals.status, 200, JSON.stringify(pendingApprovals.body));
    assert.equal(pendingApprovals.body.data.items.length, 0, 'chat run 不得自动生成合并审批');

    const requested = await srv.api(`/api/v1/tasks/${taskId}/merge-request`, {
      method: 'POST',
      json: {},
    });
    assert.equal(requested.status, 200, JSON.stringify(requested.body));
    assert.equal(requested.body.data.approval.actionKind, 'merge');
    assert.equal(requested.body.data.approval.status, '待审批');
    assert.equal(
      srv.db!.prepare('SELECT status FROM tasks WHERE id = ?').get<{ status: string }>(taskId)?.status,
      '待审批'
    );

    const domain = createDomainService(srv.db!);
    assert.throws(
      () =>
        domain.decideApproval(
          requested.body.data.approvalId,
          { decision: '已批准', expectedVersion: Number(requested.body.data.approval.version) },
          { type: 'AGENT', id: 'rk1e-agent', name: 'RK-1e Agent' }
        ),
      (err: unknown) => err instanceof DomainError && err.code === ApiStatusCode.FORBIDDEN
    );

    const approved = await srv.api(`/api/v1/approvals/${requested.body.data.approvalId}/decision`, {
      method: 'POST',
      json: {
        decision: '已批准',
        expectedVersion: Number(requested.body.data.approval.version),
      },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.data.status, '已批准');
    assert.equal(approved.body.data.merge.status, 'succeeded');
    assert.equal(approved.body.data.merge.taskStatus, '已完成');
    assert.equal(approved.body.data.merge.worktreeStatus, 'merged');
    assert.equal(
      fs.readFileSync(path.join(repo, 'rk1e-generated.txt'), 'utf8'),
      'chat run generated this file\n'
    );

    const merge = srv.db!
      .prepare('SELECT status, merge_commit FROM merges WHERE id = ?')
      .get<{ status: string; merge_commit: string | null }>(requested.body.data.mergeId);
    assert.equal(merge?.status, 'succeeded');
    assert.ok(merge?.merge_commit);
    assert.equal(
      srv.db!.prepare('SELECT status FROM tasks WHERE id = ?').get<{ status: string }>(taskId)?.status,
      '已完成'
    );
    assert.equal(
      srv.db!.prepare('SELECT status FROM worktrees WHERE task_id = ?').get<{ status: string }>(taskId)?.status,
      'merged'
    );
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rk1e-chat-merge');
  }
});
