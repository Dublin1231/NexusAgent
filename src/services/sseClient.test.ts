import test from 'node:test';
import assert from 'node:assert/strict';
import { createSseClient, DEFAULT_SSE_BACKOFF_MS, type SseEventMessage } from './sseClient';

function makeSseStreamResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

function makeControlledTimer() {
  const scheduled: { delay: number; fn: () => void; cancelled: boolean }[] = [];
  const setTimeoutFn = ((fn: () => void, delay: number) => {
    const entry = { delay, fn, cancelled: false };
    scheduled.push(entry);
    return entry as unknown as ReturnType<typeof setTimeout>;
  }) as (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  const clearTimeoutFn = (id: ReturnType<typeof setTimeout>) => {
    const entry = id as unknown as { cancelled: boolean };
    entry.cancelled = true;
  };
  return {
    scheduled,
    setTimeoutFn,
    clearTimeoutFn,
    async flushNext() {
      const next = scheduled.find((s) => !s.cancelled);
      assert.ok(next, 'expected a scheduled reconnect timer');
      next.cancelled = true;
      next.fn();
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

test('sseClient 行为 1：断线按 1→2→5→10→30 秒指数退避重连且不限次数', async () => {
  const timers = makeControlledTimer();
  let calls = 0;
  const client = createSseClient({
    fetchFn: (async () => {
      calls += 1;
      throw new Error('network down');
    }) as typeof fetch,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  const unsub = client.subscribe(() => {});
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls, 1);

  for (let i = 0; i < 6; i++) {
    await timers.flushNext();
  }

  assert.equal(calls, 7);
  assert.deepEqual(
    timers.scheduled.map((s) => s.delay),
    [
      DEFAULT_SSE_BACKOFF_MS[0],
      DEFAULT_SSE_BACKOFF_MS[1],
      DEFAULT_SSE_BACKOFF_MS[2],
      DEFAULT_SSE_BACKOFF_MS[3],
      DEFAULT_SSE_BACKOFF_MS[4],
      DEFAULT_SSE_BACKOFF_MS[4],
      DEFAULT_SSE_BACKOFF_MS[4],
    ]
  );
  unsub();
});

test('sseClient 行为 2：重连时自动带上 lastEventId（Header 与 Query）', async () => {
  const timers = makeControlledTimer();
  const requests: { url: string; headers: Record<string, string> }[] = [];
  let attempt = 0;

  const client = createSseClient({
    url: '/api/v1/stream',
    fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
      attempt += 1;
      requests.push({
        url: String(input),
        headers: (init?.headers as Record<string, string>) ?? {},
      });
      if (attempt === 1) {
        return makeSseStreamResponse([
          'event: ready\ndata: {"latestRevision":42}\n\n',
          'id: 42\nevent: task.status_changed\ndata: {"revision":42,"aggregateType":"task","aggregateId":"t-1"}\n\n',
        ]);
      }
      return makeSseStreamResponse(['event: ready\ndata: {"latestRevision":43}\n\n']);
    }) as typeof fetch,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  const events: SseEventMessage[] = [];
  const unsub = client.subscribe((e) => events.push(e));
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(events.length, 1);
  assert.equal(client.getLastEventId(), '42');
  assert.equal(requests[0].url, '/api/v1/stream');
  assert.equal(requests[0].headers['last-event-id'], undefined);

  await timers.flushNext();
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(requests[1].url, '/api/v1/stream?lastEventId=42');
  assert.equal(requests[1].headers['last-event-id'], '42');
  unsub();
});

test('sseClient 行为 3：收到 40903 REVISION_GAP 时触发快照刷新并清空旧 lastEventId', async () => {
  const timers = makeControlledTimer();
  const requests: { url: string; headers: Record<string, string> }[] = [];
  let attempt = 0;
  let refreshCount = 0;
  let refreshReason = '';

  const client = createSseClient({
    url: '/api/v1/stream',
    fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
      attempt += 1;
      requests.push({
        url: String(input),
        headers: (init?.headers as Record<string, string>) ?? {},
      });
      if (attempt === 1) {
        return makeSseStreamResponse([
          'id: 5\nevent: task.created\ndata: {"revision":5,"aggregateType":"task","aggregateId":"t-1"}\n\n',
        ]);
      }
      if (attempt === 2) {
        return new Response(
          JSON.stringify({ code: 40903, message: '续传位置超出重放窗口', latestRevision: 100 }),
          { status: 409, headers: { 'content-type': 'application/json' } }
        );
      }
      return makeSseStreamResponse([
        'id: 101\nevent: task.created\ndata: {"revision":101,"aggregateType":"task","aggregateId":"t-2"}\n\n',
      ]);
    }) as typeof fetch,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  const events: SseEventMessage[] = [];
  const unsub = client.subscribe({
    onEvent: (e) => events.push(e),
    onSnapshotRefresh: (reason) => {
      refreshCount += 1;
      refreshReason = reason;
    },
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(client.getLastEventId(), '5');

  // 第 2 次重连命中 409 + 40903
  await timers.flushNext();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(refreshCount, 1);
  assert.equal(refreshReason, 'revision_gap');
  assert.equal(client.getLastEventId(), null);

  // 第 3 次重连不再带过期 lastEventId
  await timers.flushNext();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(requests[2].url, '/api/v1/stream');
  assert.equal(requests[2].headers['last-event-id'], undefined);
  assert.equal(events.length, 2);
  unsub();
});

test('sseClient 行为 4：重复或回退的 version 事件被丢弃', async () => {
  const timers = makeControlledTimer();
  const client = createSseClient({
    fetchFn: (async () =>
      makeSseStreamResponse([
        'id: 1\nevent: task.status_changed\ndata: {"aggregateType":"task","aggregateId":"t-1","version":2}\n\n',
        'id: 2\nevent: task.status_changed\ndata: {"aggregateType":"task","aggregateId":"t-1","version":2}\n\n',
        'id: 3\nevent: task.status_changed\ndata: {"aggregateType":"task","aggregateId":"t-1","version":1}\n\n',
        'id: 4\nevent: task.status_changed\ndata: {"aggregateType":"task","aggregateId":"t-2","version":2}\n\n',
        'id: 5\nevent: task.status_changed\ndata: {"aggregateType":"task","aggregateId":"t-1","version":3}\n\n',
      ])) as typeof fetch,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  const received: { id: string | null; aggregateId: string; version: number | null }[] = [];
  const unsub = client.subscribe((e) => {
    received.push({ id: e.id, aggregateId: e.data.aggregateId, version: e.version });
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(received, [
    { id: '1', aggregateId: 't-1', version: 2 },
    { id: '4', aggregateId: 't-2', version: 2 },
    { id: '5', aggregateId: 't-1', version: 3 },
  ]);
  assert.equal(client.getLastEventId(), '5');
  unsub();
});
