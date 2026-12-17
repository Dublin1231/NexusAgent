import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { FakeAgentAdapter, type FakeScript } from '../agents/fakeAgentAdapter';
import { makeTempDir, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const REAL_FAKE = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' } as const;
const CHAT_FAKE_CAPABILITIES = {
  processTreeKill: true,
  worktreeCompatible: true,
  approvalControl: true,
};
const FINAL_TEXT = 'RL-1d：审批通过后继续完成';

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RL-1d Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'rl1d@example.invalid'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# RL-1d fixture\n', 'utf8');
  execFileSync('git', ['-C', dir, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

async function openProject(srv: TestServer, dir: string): Promise<string> {
  const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return opened.body.data.id as string;
}

async function createSingleGoal(srv: TestServer, projectId: string): Promise<{ goalId: string; taskId: string }> {
  const created = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: {
      projectId,
      prompt: '准备内联审批测试',
      divisionMode: 'single',
      providerId: 'fake',
      model: 'fake-model-v1',
    },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const goalId = created.body.data.goal.id as string;
  const taskIds = (created.body.data.goal.goalTaskIds ?? []) as string[];
  assert.equal(taskIds.length, 1);
  const taskId = taskIds[0];
  assert.equal(
    srv.db!.prepare('SELECT status FROM tasks WHERE id = ?').get<{ status: string }>(taskId)?.status,
    '待开始'
  );
  return { goalId, taskId };
}

async function waitForPendingApproval(
  srv: TestServer,
  taskId: string,
  timeoutMs = 10_000
): Promise<any> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const listed = await srv.api(
      `/api/v1/approvals?taskId=${encodeURIComponent(taskId)}&status=${encodeURIComponent('待审批')}`
    );
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const items = (listed.body.data.items ?? []) as any[];
    if (items.length > 0) return items[0];
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`等待待审批失败：taskId=${taskId}`);
}

test('RL-1d 集成：待开始 → single goal 首 turn → fake 高危审批 → HTTP 批准 → run 完成并持久化 agent 消息', async () => {
  const originalCreateSession = FakeAgentAdapter.prototype.createSession;
  (FakeAgentAdapter.prototype as any).createSession = async function (
    opts: Parameters<FakeAgentAdapter['createSession']>[0]
  ) {
    const session: any = await originalCreateSession.call(this, opts);
    const originalEvents = session.events.bind(session);
    session.events = async function* () {
      for await (const event of originalEvents()) {
        if (
          event.type === 'turn.status' &&
          (event.payload.status === 'completed' || event.payload.status === 'failed')
        ) {
          yield {
            sequence: event.sequence,
            type: 'item.text.delta',
            payload: { channel: 'assistant', text: FINAL_TEXT },
            at: new Date().toISOString(),
          };
          yield { ...event, sequence: event.sequence + 1 };
          continue;
        }
        yield event;
      }
    };
    return session;
  };

  const repo = makeTempDir('rl1d-chat-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: {
      script: 'approval' as unknown as FakeScript,
      stepDelayMs: 0,
      capabilities: CHAT_FAKE_CAPABILITIES,
    },
  });
  try {
    initGitRepo(repo);
    const projectId = await openProject(srv, repo);
    const { goalId, taskId } = await createSingleGoal(srv, projectId);

    const sent = await srv.api(`/api/v1/conversations/${goalId}/messages`, {
      method: 'POST',
      json: { content: '请继续当前任务' },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.data.delivery, 'chat_run');
    assert.equal(sent.body.data.taskId, taskId);
    const runId = sent.body.data.runId as string;
    assert.ok(runId);
    const runDone = srv.runs.waitFor(runId);

    const approval = await waitForPendingApproval(srv, taskId);
    assert.equal(approval.runId, runId);
    assert.equal(approval.goalId, goalId);
    assert.equal(approval.status, '待审批');
    assert.equal(approval.actionKind, 'delete');
    assert.equal(approval.commandText, 'rm -rf dist');

    const decided = await srv.api(`/api/v1/approvals/${approval.id}/decision`, {
      method: 'POST',
      json: { decision: '已批准', expectedVersion: approval.version },
    });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));

    await runDone;
    const run = srv.db!
      .prepare('SELECT status, outcome FROM runs WHERE id = ?')
      .get<{ status: string; outcome: string | null }>(runId)!;
    assert.equal(run.status, '已完成');
    assert.equal(run.outcome, 'succeeded');

    const messages = await srv.api(`/api/v1/conversations/${goalId}/messages`);
    assert.equal(messages.status, 200, JSON.stringify(messages.body));
    const agentMessages = (messages.body.data.messages as any[]).filter(
      (message) => message.senderType === 'agent'
    );
    assert.equal(agentMessages.length, 1);
    assert.equal(agentMessages[0].content, FINAL_TEXT);
  } finally {
    await srv.close();
    FakeAgentAdapter.prototype.createSession = originalCreateSession;
    await removeTempDirWithRetry(repo, 'rl1d-chat-inline-approval');
  }
});
