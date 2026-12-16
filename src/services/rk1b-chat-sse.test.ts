import test from 'node:test';
import assert from 'node:assert/strict';
import { createSseClient } from './sseClient';

function sseResponse(): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('event: ready\ndata: {"replayed":0}\n\n'));
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

function controlledTimer() {
  const scheduled: Array<{ fn: () => void; cancelled: boolean }> = [];
  return {
    scheduled,
    setTimeoutFn: ((fn: () => void) => {
      const entry = { fn, cancelled: false };
      scheduled.push(entry);
      return entry as unknown as ReturnType<typeof setTimeout>;
    }) as (fn: () => void, ms: number) => ReturnType<typeof setTimeout>,
    clearTimeoutFn: (id: ReturnType<typeof setTimeout>) => {
      (id as unknown as { cancelled: boolean }).cancelled = true;
    },
    async flushNext() {
      const next = scheduled.find((entry) => !entry.cancelled);
      assert.ok(next);
      next.cancelled = true;
      next.fn();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

test('RK-1b chat SSE 重连成功时通知监听器按快照重置临时文本', async () => {
  const timers = controlledTimer();
  let calls = 0;
  const client = createSseClient({
    fetchFn: (async () => {
      calls += 1;
      return sseResponse();
    }) as typeof fetch,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });
  let reconnects = 0;
  const unsubscribe = client.subscribe({ onReconnect: () => (reconnects += 1) });

  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls, 1);
  assert.equal(reconnects, 0);

  await timers.flushNext();
  assert.equal(calls, 2);
  assert.equal(reconnects, 1);
  unsubscribe();
});
