import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentEvent } from '../agents/types';
import { createClaudeProtocolDecoder } from '../agents/claude/claudeProtocol';
import { createRunEventSink, type ProjectedRunUsage } from '../orchestrator/runEventSink';

const FIXED_CLOCK = () => '2026-12-12T00:00:00.000Z';

function decode(records: unknown[]) {
  const decoder = createClaudeProtocolDecoder('stream-json', { clock: FIXED_CLOCK });
  const events: AgentEvent[] = [];
  for (const record of records) {
    events.push(...decoder.push(record).events);
  }
  events.push(...decoder.finish(0).events);
  return { events, state: decoder.getState() };
}

function usageCounts(event: AgentEvent) {
  return {
    inputTokens: Number(event.payload.inputTokens ?? 0),
    cachedInputTokens: Number(event.payload.cachedInputTokens ?? 0),
    cacheCreationInputTokens: Number(event.payload.cacheCreationInputTokens ?? 0),
    outputTokens: Number(event.payload.outputTokens ?? 0),
  };
}

function sumUsage(events: AgentEvent[]) {
  return events
    .filter((event) => event.type === 'usage.delta')
    .reduce(
      (total, event) => {
        const usage = usageCounts(event);
        total.inputTokens += usage.inputTokens;
        total.cachedInputTokens += usage.cachedInputTokens;
        total.cacheCreationInputTokens += usage.cacheCreationInputTokens;
        total.outputTokens += usage.outputTokens;
        return total;
      },
      {
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationInputTokens: 0,
        outputTokens: 0,
      }
    );
}

function streamMessage(model: string, id: string) {
  return {
    type: 'assistant',
    message: {
      id,
      model,
      content: [{ type: 'text', text: id }],
    },
  };
}

function messageDelta(inputTokens: number, cachedInputTokens: number, outputTokens: number) {
  return {
    type: 'stream_event',
    event: {
      type: 'message_delta',
      usage: {
        input_tokens: inputTokens,
        cache_read_input_tokens: cachedInputTokens,
        output_tokens: outputTokens,
      },
    },
  };
}

function result(modelUsage: Record<string, unknown>) {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    modelUsage,
  };
}

test('RB-1D a) 有增量时逐模型补差，所有 usage.delta 加总等于权威终值', () => {
  const decoded = decode([
    streamMessage('model-a', 'msg-a'),
    messageDelta(80, 40, 10),
    messageDelta(20, 0, 5),
    result({
      'model-a': {
        inputTokens: 120,
        cacheReadInputTokens: 50,
        cacheCreationInputTokens: 0,
        outputTokens: 25,
        canonicalModel: 'model-a',
        costUSD: 1.25,
      },
    }),
  ]);

  const usageEvents = decoded.events.filter((event) => event.type === 'usage.delta');
  const finalEvents = usageEvents.filter((event) => event.payload.isFinalAdjustment === true);
  assert.equal(usageEvents.length, 3);
  assert.equal(finalEvents.length, 1);
  assert.deepEqual(usageCounts(finalEvents[0]), {
    inputTokens: 20,
    cachedInputTokens: 10,
    cacheCreationInputTokens: 0,
    outputTokens: 10,
  });
  assert.deepEqual(sumUsage(decoded.events), {
    inputTokens: 120,
    cachedInputTokens: 50,
    cacheCreationInputTokens: 0,
    outputTokens: 25,
  });
});

test('RB-1D b) RunEventSink cumulative 等于权威总量，不发生双计', () => {
  const decoded = decode([
    streamMessage('model-a', 'msg-b'),
    messageDelta(80, 40, 10),
    messageDelta(20, 0, 5),
    result({
      'model-a': {
        inputTokens: 120,
        cacheReadInputTokens: 50,
        cacheCreationInputTokens: 0,
        outputTokens: 25,
        canonicalModel: 'model-a',
        costUSD: 1.25,
      },
    }),
  ]);

  const usages: ProjectedRunUsage[] = [];
  const sink = createRunEventSink({ emitUsage: (_runId, usage) => usages.push(usage) });
  for (const event of decoded.events) {
    sink.consume('run-b', event);
  }
  const last = usages[usages.length - 1];
  assert.ok(last);
  assert.deepEqual(last.cumulative, {
    inputTokens: 120,
    cachedInputTokens: 50,
    outputTokens: 25,
    totalTokens: 145,
  });
});

test('RB-1D c) cli-stream 无增量时 final 是全量并保留 costUsd', () => {
  const decoded = decode([
    result({
      'model-c': {
        inputTokens: 10,
        cacheReadInputTokens: 2,
        cacheCreationInputTokens: 0,
        outputTokens: 5,
        canonicalModel: 'model-c',
        costUSD: 0.125,
      },
    }),
  ]);

  const usageEvents = decoded.events.filter((event) => event.type === 'usage.delta');
  assert.equal(usageEvents.length, 1);
  assert.equal(usageEvents[0].payload.isFinalAdjustment, true);
  assert.deepEqual(usageCounts(usageEvents[0]), {
    inputTokens: 10,
    cachedInputTokens: 2,
    cacheCreationInputTokens: 0,
    outputTokens: 5,
  });
  assert.equal(usageEvents[0].payload.costUsd, 0.125);
  assert.equal(decoded.state.usageReconciliation.checked, false);
});

test('RB-1D d) 被中断时仍不发送 final', () => {
  const decoder = createClaudeProtocolDecoder('stream-json', { clock: FIXED_CLOCK });
  const events: AgentEvent[] = [];
  events.push(...decoder.push(streamMessage('model-d', 'msg-d')).events);
  events.push(...decoder.push(messageDelta(60, 20, 15)).events);
  decoder.markStopRequested();
  events.push(
    ...decoder.push({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      terminal_reason: 'aborted_streaming',
      modelUsage: {
        'model-d': {
          inputTokens: 80,
          cacheReadInputTokens: 30,
          cacheCreationInputTokens: 0,
          outputTokens: 20,
          canonicalModel: 'model-d',
        },
      },
    }).events
  );
  events.push(...decoder.finish(0).events);

  const usageEvents = events.filter((event) => event.type === 'usage.delta');
  assert.equal(usageEvents.length, 1);
  assert.equal(usageEvents[0].payload.isFinalAdjustment, false);
  assert.equal(
    usageEvents.some((event) => event.payload.isFinalAdjustment === true),
    false
  );
  assert.equal(decoder.getState().usageReconciliation.interrupted, true);
});

test('RB-1D e) 增量超过终值时差额下限为 0，并产生 usage_mismatch', () => {
  const decoded = decode([
    streamMessage('model-e', 'msg-e'),
    messageDelta(200, 0, 20),
    result({
      'model-e': {
        inputTokens: 150,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        outputTokens: 25,
        canonicalModel: 'model-e',
        costUSD: 2.5,
      },
    }),
  ]);

  const finalEvent = decoded.events.find(
    (event) => event.type === 'usage.delta' && event.payload.isFinalAdjustment === true
  );
  assert.ok(finalEvent);
  assert.equal(finalEvent.payload.inputTokens, 0);
  assert.equal(finalEvent.payload.outputTokens, 5);
  const mismatch = decoded.state.diagnostics.find(
    (diagnostic) =>
      diagnostic.kind === 'usage_mismatch' && diagnostic.reason.includes('负数差额')
  );
  assert.ok(mismatch);
  const raw = mismatch.raw as {
    final: { inputTokens: number };
    emitted: { inputTokens: number };
    adjustment: { inputTokens: number };
  };
  assert.equal(raw.final.inputTokens, 150);
  assert.equal(raw.emitted.inputTokens, 200);
  assert.equal(raw.adjustment.inputTokens, 0);
});

test('RB-1D f) 多模型按 canonical 模型分别补差', () => {
  const decoded = decode([
    streamMessage('model-a', 'msg-f-a'),
    messageDelta(100, 40, 10),
    streamMessage('model-b', 'msg-f-b'),
    messageDelta(50, 20, 5),
    result({
      'model-a-key': {
        inputTokens: 120,
        cacheReadInputTokens: 45,
        cacheCreationInputTokens: 0,
        outputTokens: 14,
        canonicalModel: 'model-a',
      },
      'model-b-key': {
        inputTokens: 60,
        cacheReadInputTokens: 22,
        cacheCreationInputTokens: 0,
        outputTokens: 6,
        canonicalModel: 'model-b',
      },
    }),
  ]);

  const finalEvents = decoded.events.filter(
    (event) => event.type === 'usage.delta' && event.payload.isFinalAdjustment === true
  );
  assert.deepEqual(
    finalEvents.map((event) => ({
      model: event.payload.model,
      usage: usageCounts(event),
    })),
    [
      {
        model: 'model-a',
        usage: {
          inputTokens: 20,
          cachedInputTokens: 5,
          cacheCreationInputTokens: 0,
          outputTokens: 4,
        },
      },
      {
        model: 'model-b',
        usage: {
          inputTokens: 10,
          cachedInputTokens: 2,
          cacheCreationInputTokens: 0,
          outputTokens: 1,
        },
      },
    ]
  );
});

test('RB-1D g) 已有增量时补差事件不携带累计 costUsd', () => {
  const decoded = decode([
    streamMessage('model-g', 'msg-g'),
    messageDelta(10, 0, 2),
    result({
      'model-g': {
        inputTokens: 12,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        outputTokens: 3,
        canonicalModel: 'model-g',
        costUSD: 3.75,
      },
    }),
  ]);

  const finalEvent = decoded.events.find(
    (event) => event.type === 'usage.delta' && event.payload.isFinalAdjustment === true
  );
  assert.ok(finalEvent);
  assert.equal(finalEvent.payload.costUsd, undefined);
  assert.equal(decoded.state.usageReconciliation.finalModelUsage['model-g'].costUsd, 3.75);
});
