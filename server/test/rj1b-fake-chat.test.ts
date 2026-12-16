import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_FAKE_SCRIPT,
  FakeAgentAdapter,
  ManualFakeClock,
} from '../agents/fakeAgentAdapter';
import { RunEventValidator } from '../agents/runEventValidator';
import type {
  AgentEvent,
  AgentStartOptions,
  SessionHooks,
} from '../agents/types';

const noopHooks: SessionHooks = {
  onPermissionRequest: async () => ({ behavior: 'deny', message: 'unexpected permission request' }),
};

const makeTask = (
  workdir: string,
  prompt = 'chat prompt'
): AgentStartOptions['task'] => ({
  taskId: 'task-rj1b',
  goalId: 'goal-rj1b',
  prompt,
  workdir,
  permission: '可写',
});

const makeStartOptions = (
  task: AgentStartOptions['task'],
  resumeSessionRef?: string
): AgentStartOptions & { hooks: SessionHooks } => ({
  task,
  env: {},
  resumeSessionRef,
  hooks: noopHooks,
});

const collectEvents = async (session: {
  events(): AsyncIterable<AgentEvent>;
}): Promise<AgentEvent[]> => {
  const events: AgentEvent[] = [];
  const validator = new RunEventValidator();
  for await (const event of session.events()) {
    assert.equal(validator.accept(event).kind, 'accept');
    events.push(event);
  }
  return events;
};

const makeTempWorktree = (t: { after(fn: () => void): void }) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-rj1b-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const worktree = path.join(root, 'worktree');
  fs.mkdirSync(worktree);
  return { root, worktree };
};

const deltaTexts = (events: AgentEvent[]): string[] =>
  events
    .filter((event) => event.type === 'item.text.delta')
    .map((event) => String(event.payload.text));

test('RJ-1b 默认预设事件序列与默认能力保持不变', async () => {
  const clock = new ManualFakeClock('2026-12-16T00:00:00.000Z');
  const task = makeTask('H:\\tmp\\rj1b-default');
  const adapter = new FakeAgentAdapter({ clock });
  const session = await adapter.createSession(makeStartOptions(task));

  const events = await collectEvents(session);
  const expected = DEFAULT_FAKE_SCRIPT(task).map((event) => ({
    ...event,
    at: clock.nowIso(),
  }));

  assert.deepEqual(events, expected);
  assert.equal(adapter.capabilities.resume, false);
  assert.equal(adapter.capabilities.worktreeCompatible, false);
});

test('RJ-1b chat-stream 按 stepDelayMs 发出 N 段 assistant delta 后完成', async () => {
  const clock = new ManualFakeClock('2026-12-16T00:00:00.000Z');
  const adapter = new FakeAgentAdapter({
    script: 'chat-stream',
    chatStreamChunks: 4,
    stepDelayMs: 25,
    clock,
  });
  const session = await adapter.createSession(makeStartOptions(makeTask('H:\\tmp\\rj1b-chat')));
  const events: AgentEvent[] = [];
  const validator = new RunEventValidator();
  let done = false;

  const consumePromise = (async () => {
    for await (const event of session.events()) {
      const outcome = validator.accept(event);
      assert.equal(outcome.kind, 'accept');
      events.push(event);
    }
    done = true;
  })();

  for (let expectedIndex = 0; expectedIndex < 7; expectedIndex += 1) {
    for (let spin = 0; spin < 20 && clock.pendingWaiterCount === 0; spin += 1) {
      await Promise.resolve();
    }
    assert.equal(clock.pendingWaiterCount, 1);
    await clock.advance(25);
  }
  await consumePromise;

  assert.equal(done, true);
  assert.equal(validator.hasEnded, true);
  assert.deepEqual(
    events.map((event) => event.type),
    [
      'turn.status',
      'item.text.delta',
      'item.text.delta',
      'item.text.delta',
      'item.text.delta',
      'item.completed',
      'turn.status',
    ]
  );
  const deltas = events.filter((event) => event.type === 'item.text.delta');
  assert.equal(deltas.length, 4);
  for (const delta of deltas) {
    assert.equal(delta.payload.channel, 'assistant');
    assert.match(String(delta.payload.text), /turn 1/);
  }
  assert.equal(events[0].at, '2026-12-16T00:00:00.025Z');
  assert.equal(events[6].at, '2026-12-16T00:00:00.175Z');
  assert.deepEqual(events[6].payload, { status: 'completed', exitCode: 0 });
});

test('RJ-1b worktreeWrite 写入 session workdir 内的相对路径', async (t) => {
  const { worktree } = makeTempWorktree(t);
  const adapter = new FakeAgentAdapter({
    script: 'chat-stream',
    chatStreamChunks: 2,
    worktreeWrite: {
      path: 'src/generated/note.txt',
      content: 'from fake chat\n',
    },
  });
  const session = await adapter.createSession(makeStartOptions(makeTask(worktree)));

  const events = await collectEvents(session);

  assert.equal(events.at(-1)?.type, 'turn.status');
  assert.equal(events.at(-1)?.payload.status, 'completed');
  assert.equal(
    fs.readFileSync(path.join(worktree, 'src', 'generated', 'note.txt'), 'utf8'),
    'from fake chat\n'
  );
});

test('RJ-1b worktreeWrite 拒绝绝对路径且不产生文件', async (t) => {
  const { worktree } = makeTempWorktree(t);
  const absolutePath = path.join(worktree, 'absolute.txt');
  const adapter = new FakeAgentAdapter({
    script: 'chat-stream',
    worktreeWrite: { path: absolutePath, content: 'no' },
  });
  const session = await adapter.createSession(makeStartOptions(makeTask(worktree)));

  const events = await collectEvents(session);

  assert.equal(events.length, 2);
  assert.equal(events[0].type, 'item.completed');
  assert.equal(events[0].payload.status, 'failed');
  assert.match(String((events[0].payload.detail as Record<string, unknown>).error), /绝对路径/);
  assert.equal(events[1].payload.status, 'failed');
  assert.equal(events[1].payload.exitCode, 1);
  assert.equal(fs.existsSync(absolutePath), false);
});

test('RJ-1b worktreeWrite 拒绝 .. 路径穿越且不产生文件', async (t) => {
  const { root, worktree } = makeTempWorktree(t);
  const escapedPath = path.join(root, 'escaped.txt');
  const adapter = new FakeAgentAdapter({
    script: 'chat-stream',
    worktreeWrite: { path: '../escaped.txt', content: 'no' },
  });
  const session = await adapter.createSession(makeStartOptions(makeTask(worktree)));

  const events = await collectEvents(session);

  assert.equal(events.at(-1)?.payload.status, 'failed');
  assert.match(String(events.at(-1)?.payload.message), /\.\./);
  assert.equal(fs.existsSync(escapedPath), false);
});

test('RJ-1b worktreeWrite 拒绝符号链接越界且不产生文件', async (t) => {
  const { root, worktree } = makeTempWorktree(t);
  const outsideDir = path.join(root, 'outside');
  fs.mkdirSync(outsideDir);
  const linkPath = path.join(worktree, 'linked-out');
  fs.symlinkSync(outsideDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  const outsideFile = path.join(outsideDir, 'escaped.txt');
  const adapter = new FakeAgentAdapter({
    script: 'chat-stream',
    worktreeWrite: { path: 'linked-out/escaped.txt', content: 'no' },
  });
  const session = await adapter.createSession(makeStartOptions(makeTask(worktree)));

  const events = await collectEvents(session);

  assert.equal(events.at(-1)?.type, 'turn.status');
  assert.equal(events.at(-1)?.payload.status, 'failed');
  assert.match(String(events.at(-1)?.payload.message), /越出根目录/);
  assert.equal(fs.existsSync(outsideFile), false);
});

test('RJ-1b resumeSessionRef 沿用 session id 并累计 turn，非续接保持独立', async () => {
  const adapter = new FakeAgentAdapter({
    script: 'chat-stream',
    chatStreamChunks: 2,
  });
  const task = makeTask('H:\\tmp\\rj1b-resume');

  const first = await adapter.createSession(makeStartOptions(task));
  const firstEvents = await collectEvents(first);
  assert.equal(first.sessionRef, 'fake-session-1');
  assert.deepEqual(deltaTexts(firstEvents), [
    'turn 1 · chunk 1/2',
    'turn 1 · chunk 2/2',
  ]);

  const resumed = await adapter.createSession(
    makeStartOptions(task, first.sessionRef ?? undefined)
  );
  const resumedEvents = await collectEvents(resumed);
  assert.equal(resumed.sessionRef, first.sessionRef);
  assert.deepEqual(deltaTexts(resumedEvents), [
    'turn 2 · chunk 1/2',
    'turn 2 · chunk 2/2',
  ]);

  const independent = await adapter.createSession(makeStartOptions(task));
  const independentEvents = await collectEvents(independent);
  assert.equal(independent.sessionRef, 'fake-session-3');
  assert.deepEqual(deltaTexts(independentEvents), [
    'turn 1 · chunk 1/2',
    'turn 1 · chunk 2/2',
  ]);
});
