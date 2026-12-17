import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeAgentAdapter } from '../agents/fakeAgentAdapter';
import type {
  AgentEvent,
  AgentStartOptions,
  PermissionDecision,
  PermissionRequest,
  SessionHooks,
} from '../agents/types';

const CAPABILITIES = {
  processTreeKill: true,
  worktreeCompatible: true,
  approvalControl: true,
  resume: true,
};

function makeOpts(
  workdir: string,
  hooks: SessionHooks,
  resumeSessionRef?: string
): AgentStartOptions & { hooks: SessionHooks } {
  return {
    task: {
      taskId: 'task-rm1f',
      goalId: 'goal-rm1f',
      prompt: 'MVP-0a 验收',
      workdir,
      model: '',
      permission: '需审批',
    },
    env: {},
    resumeSessionRef,
    approvalMode: 'on_request',
    hooks,
  };
}

async function collect(session: { events(): AsyncIterable<AgentEvent> }): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const ev of session.events()) events.push(ev);
  return events;
}

function makeWorkdir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rm1f-fake-'));
}

test('chat-mvp0a turn 1：流式文字、turn 完成并写入 worktree 文件', async () => {
  const workdir = makeWorkdir();
  const adapter = new FakeAgentAdapter({
    script: 'chat-mvp0a',
    stepDelayMs: 0,
    capabilities: CAPABILITIES,
    turnCounts: new Map(),
    worktreeWrites: [
      { path: 'rm1f-turn-1.txt', content: 'turn 1\n' },
      { path: 'rm1f-turn-2.txt', content: 'turn 2\n' },
    ],
  });
  try {
    const session = await adapter.createSession(
      makeOpts(workdir, { onPermissionRequest: async () => ({ behavior: 'deny', message: 'unexpected' }) })
    );
    const events = await collect(session);

    assert.deepEqual(
      events.map((ev) => ev.type),
      [
        'turn.status',
        'item.text.delta',
        'item.text.delta',
        'item.text.delta',
        'item.completed',
        'turn.status',
      ]
    );
    const texts = events
      .filter((ev) => ev.type === 'item.text.delta')
      .map((ev) => ev.payload.text as string);
    assert.deepEqual(texts, ['turn 1 · chunk 1/3', 'turn 1 · chunk 2/3', 'turn 1 · chunk 3/3']);
    assert.equal(events.at(-1)?.payload.status, 'completed');
    assert.equal(fs.readFileSync(path.join(workdir, 'rm1f-turn-1.txt'), 'utf8'), 'turn 1\n');
    assert.equal(fs.existsSync(path.join(workdir, 'rm1f-turn-2.txt')), false);
  } finally {
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});

test('chat-mvp0a turn 2：审批挂起与恢复、usage、写文件', async () => {
  const workdir = makeWorkdir();
  const requests: PermissionRequest[] = [];
  const hooks: SessionHooks = {
    onPermissionRequest: async (req): Promise<PermissionDecision> => {
      requests.push(req);
      return { behavior: 'allow' };
    },
  };
  const adapter = new FakeAgentAdapter({
    script: 'chat-mvp0a',
    stepDelayMs: 0,
    capabilities: CAPABILITIES,
    turnCounts: new Map(),
    worktreeWrites: [
      { path: 'rm1f-turn-1.txt', content: 'turn 1\n' },
      { path: 'rm1f-turn-2.txt', content: 'turn 2\n' },
    ],
  });
  try {
    const first = await adapter.createSession(makeOpts(workdir, hooks));
    await collect(first);
    const second = await adapter.createSession(makeOpts(workdir, hooks, first.sessionRef ?? undefined));
    const events = await collect(second);

    assert.equal(requests.length, 1);
    assert.equal(requests[0].command, 'rm -rf dist');

    const requested = events.find((ev) => ev.type === 'permission.requested');
    assert.equal(requested?.payload.command, 'rm -rf dist');
    const resolved = events.find((ev) => ev.type === 'permission.resolved');
    assert.equal(resolved?.payload.decision, 'allow');

    const texts = events
      .filter((ev) => ev.type === 'item.text.delta')
      .map((ev) => ev.payload.text as string);
    assert.deepEqual(texts, ['turn 2 · chunk 1/2', 'turn 2 · chunk 2/2']);

    const usages = events.filter((ev) => ev.type === 'usage.delta');
    assert.equal(usages.length, 2);
    assert.equal(usages[0].payload.model, 'gpt-5.3-codex');
    assert.equal(usages[1].payload.isFinalAdjustment, true);

    const completed = events.filter((ev) => ev.type === 'item.completed');
    assert.equal(completed.at(0)?.payload.itemId, 'item-chat-mvp0a-approval');
    assert.equal(completed.at(-1)?.payload.summary, 'turn 2 完成');
    assert.equal(events.at(-1)?.payload.status, 'completed');

    assert.equal(fs.readFileSync(path.join(workdir, 'rm1f-turn-2.txt'), 'utf8'), 'turn 2\n');
  } finally {
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});

test('chat-mvp0a turn 2 拒绝：不产生 usage、turn 失败', async () => {
  const workdir = makeWorkdir();
  const hooks: SessionHooks = {
    onPermissionRequest: async () => ({ behavior: 'deny', message: '拒绝执行', interrupt: true }),
  };
  const adapter = new FakeAgentAdapter({
    script: 'chat-mvp0a',
    stepDelayMs: 0,
    capabilities: CAPABILITIES,
    turnCounts: new Map(),
    worktreeWrites: [{ path: 'rm1f-turn-1.txt', content: 'turn 1\n' }],
  });
  try {
    const first = await adapter.createSession(makeOpts(workdir, hooks));
    await collect(first);
    const second = await adapter.createSession(makeOpts(workdir, hooks, first.sessionRef ?? undefined));
    const events = await collect(second);

    assert.equal(events.some((ev) => ev.type === 'usage.delta'), false);
    assert.equal(events.at(-1)?.type, 'turn.status');
    assert.equal(events.at(-1)?.payload.status, 'failed');
  } finally {
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});
