import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSseClient,
  type SseEventMessage,
  type SseListener,
} from '../services/sseClient';
import type { TaskChanges } from '../services/api/changesApi';
import { createChangesStore } from './changesStore';

function makeChanges(taskId: string, totalFiles: number): TaskChanges {
  return {
    taskId,
    worktreeId: null,
    worktreePath: null,
    branch: null,
    baseRef: null,
    baseCommit: null,
    headCommit: null,
    totalFiles,
    totalAdditions: totalFiles,
    totalDeletions: 0,
    files: [],
  };
}

function makeEvent(taskId: string, revision: number): SseEventMessage {
  return {
    id: String(revision),
    event: 'change.updated',
    data: {
      revision,
      aggregateType: 'task',
      aggregateId: taskId,
      eventType: 'change.updated',
    },
    rawData: '',
    version: revision,
  };
}

function makeSseStreamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

function makeRealClient(chunks: string[]) {
  return createSseClient({
    fetchFn: (async () => makeSseStreamResponse(chunks)) as typeof fetch,
    setTimeoutFn: (() => 0 as unknown as ReturnType<typeof setTimeout>) as (
      fn: () => void,
      ms: number
    ) => ReturnType<typeof setTimeout>,
    clearTimeoutFn: (() => {}) as (id: ReturnType<typeof setTimeout>) => void,
  });
}

function makeManualClient() {
  let listener: SseListener | null = null;
  return {
    client: {
      subscribe(input: SseListener | ((message: SseEventMessage) => void)) {
        listener = typeof input === 'function' ? { onEvent: input } : input;
        return () => {
          listener = null;
        };
      },
    },
    emit(message: SseEventMessage) {
      listener?.onEvent?.(message);
    },
  };
}

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

test('changesStore：同任务 change.updated 触发刷新', async () => {
  const manual = makeManualClient();
  const loads: string[] = [];
  const store = createChangesStore({
    client: manual.client,
    loadTaskChanges: async (taskId) => {
      loads.push(taskId);
      return makeChanges(taskId, loads.length);
    },
    debounceMs: 0,
  });

  store.getState().setActiveTask('t-1');
  await tick(5);
  assert.deepEqual(loads, ['t-1']);

  manual.emit(makeEvent('t-1', 2));
  await tick(10);

  assert.deepEqual(loads, ['t-1', 't-1']);
  assert.equal(store.getState().data?.totalFiles, 2);
  store.getState().setActiveTask(null);
});

test('changesStore：其他任务 change.updated 不刷新', async () => {
  const manual = makeManualClient();
  const loads: string[] = [];
  const store = createChangesStore({
    client: manual.client,
    loadTaskChanges: async (taskId) => {
      loads.push(taskId);
      return makeChanges(taskId, loads.length);
    },
    debounceMs: 0,
  });

  store.getState().setActiveTask('t-1');
  await tick(5);
  manual.emit(makeEvent('t-2', 2));
  await tick(10);

  assert.deepEqual(loads, ['t-1']);
  store.getState().setActiveTask(null);
});

test('changesStore：重复 change.updated 沿用 sseClient revision 去重，只刷新一次', async () => {
  const frame =
    'id: 1\nevent: change.updated\ndata: {"revision":1,"aggregateType":"task","aggregateId":"t-1"}\n\n';
  const client = makeRealClient([frame, frame]);
  const loads: string[] = [];
  const store = createChangesStore({
    client,
    loadTaskChanges: async (taskId) => {
      loads.push(taskId);
      return makeChanges(taskId, loads.length);
    },
    debounceMs: 0,
  });

  store.getState().setActiveTask('t-1');
  await tick(30);

  assert.deepEqual(loads, ['t-1', 't-1']);
  store.getState().setActiveTask(null);
  client.close();
});

test('changesStore：刷新失败写入 error，不保留旧数据', async () => {
  const manual = makeManualClient();
  let failNext = false;
  const store = createChangesStore({
    client: manual.client,
    loadTaskChanges: async (taskId) => {
      if (failNext) throw new Error('读取变更失败');
      return makeChanges(taskId, 1);
    },
    debounceMs: 0,
  });

  store.getState().setActiveTask('t-1');
  await tick(5);
  failNext = true;
  manual.emit(makeEvent('t-1', 2));
  await tick(10);

  const state = store.getState();
  assert.equal(state.loading, false);
  assert.equal(state.data, null);
  assert.equal(state.error?.message, '读取变更失败');
  store.getState().setActiveTask(null);
});
