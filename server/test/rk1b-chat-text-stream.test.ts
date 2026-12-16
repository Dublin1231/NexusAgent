import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { FakeScript } from '../agents/fakeAgentAdapter';
import { makeTempDir, openStream, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const REAL_FAKE = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' } as const;
const CHAT_FAKE_CAPABILITIES = {
  processTreeKill: true,
  worktreeCompatible: true,
  approvalControl: true,
};

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RK-1B Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'rk1b@example.invalid'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# RK-1B fixture\n', 'utf8');
  execFileSync('git', ['-C', dir, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

async function openProject(srv: TestServer, dir: string): Promise<{ id: string }> {
  const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return { id: opened.body.data.id as string };
}

async function createGoal(
  srv: TestServer,
  projectId: string,
  prompt: string
): Promise<{ goalId: string; taskIds: string[] }> {
  const created = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: {
      projectId,
      prompt,
      divisionMode: 'single',
      providerId: 'fake',
      model: 'fake-model-v1',
    },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  return {
    goalId: created.body.data.goal.id as string,
    taskIds: (created.body.data.goal.goalTaskIds ?? []) as string[],
  };
}

const STREAM_SCRIPT: FakeScript = () => [
  { sequence: 1, type: 'turn.status', payload: { status: 'started' } },
  {
    sequence: 2,
    type: 'item.text.delta',
    payload: { itemId: 'reason-1', channel: 'reasoning_summary', text: '内部思考' },
  },
  {
    sequence: 3,
    type: 'item.text.delta',
    payload: { itemId: 'msg-1', channel: 'assistant', text: '第一段' },
  },
  {
    sequence: 4,
    type: 'item.text.delta',
    payload: { itemId: 'msg-1', channel: 'assistant', text: '第二段' },
  },
  {
    sequence: 5,
    type: 'item.text.delta',
    payload: { itemId: 'msg-1', channel: 'assistant', text: '第三段' },
  },
  {
    sequence: 6,
    type: 'item.completed',
    payload: {
      itemId: 'msg-1',
      kind: 'message',
      title: 'assistant',
      summary: '最终回答',
      status: 'completed',
      detail: { rawType: 'agentMessage' },
    },
  },
  { sequence: 7, type: 'turn.status', payload: { status: 'completed', exitCode: 0 } },
];

test('RK-1b chat run 的 3 段 assistant delta 经 SSE 按序到达，reasoning 被过滤', async () => {
  const repo = makeTempDir('rk1b-chat-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: { script: STREAM_SCRIPT, stepDelayMs: 100, capabilities: CHAT_FAKE_CAPABILITIES },
  });
  let stream: Awaited<ReturnType<typeof openStream>> | null = null;
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const goal = await createGoal(srv, project.id, '流式回答测试');

    const sent = await srv.api(`/api/v1/conversations/${goal.goalId}/messages`, {
      method: 'POST',
      json: { content: '请分三段回答' },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.data.delivery, 'chat_run');
    const runId = sent.body.data.runId as string;
    assert.ok(runId);

    stream = await openStream(srv.baseUrl, `/api/v1/runs/${runId}/text-stream`);
    await stream.waitFor(
      (events) => events.filter((event) => event.event === 'chat.text.delta').length === 3,
      5000
    );
    await srv.runs.waitFor(runId);
    await stream.waitFor(
      (events) => events.some((event) => event.event === 'chat.text.finished'),
      5000
    );

    const deltas = stream.events.filter((event) => event.event === 'chat.text.delta');
    assert.deepEqual(
      deltas.map((event) => event.data.text),
      ['第一段', '第二段', '第三段']
    );
    assert.deepEqual(
      deltas.map((event) => event.data.sequence),
      [3, 4, 5]
    );
    assert.ok(deltas.every((event) => event.data.runId === runId));
    assert.ok(deltas.every((event) => event.data.goalId === goal.goalId));

    const finished = stream.events.find((event) => event.event === 'chat.text.finished');
    assert.equal(finished?.data.runId, runId);
    assert.equal(finished?.data.goalId, goal.goalId);
    assert.equal(finished?.data.outcome, 'succeeded');
    assert.equal(finished?.data.hasFinalMessage, true);
  } finally {
    await stream?.close();
    await srv.close();
    await removeTempDirWithRetry(repo, 'rk1b-chat');
  }
});

test('RK-1b 非 chat run 不向 run text stream 推送 delta', async () => {
  const repo = makeTempDir('rk1b-nonchat-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: { script: STREAM_SCRIPT, stepDelayMs: 20, capabilities: CHAT_FAKE_CAPABILITIES },
  });
  let stream: Awaited<ReturnType<typeof openStream>> | null = null;
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const goal = await createGoal(srv, project.id, '普通派发运行');

    const dispatched = await srv.api(`/api/v1/goals/${goal.goalId}/dispatch`, {
      method: 'POST',
      json: { willExecuteCommand: true },
    });
    assert.equal(dispatched.status, 200, JSON.stringify(dispatched.body));
    const runId = dispatched.body.data.runId as string;
    assert.ok(runId);

    stream = await openStream(srv.baseUrl, `/api/v1/runs/${runId}/text-stream`);
    await srv.runs.waitFor(runId);
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.equal(
      stream.events.filter((event) => event.event === 'chat.text.delta').length,
      0
    );
    assert.equal(
      stream.events.filter((event) => event.event === 'chat.text.finished').length,
      0
    );
  } finally {
    await stream?.close();
    await srv.close();
    await removeTempDirWithRetry(repo, 'rk1b-nonchat');
  }
});
