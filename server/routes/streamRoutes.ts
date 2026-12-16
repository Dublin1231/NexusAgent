import express from 'express';
import { ApiStatusCode, failResponse } from '../../src/shared/apiContracts';
import { EventHub, RevisionGapError, type StreamEvent } from '../events/eventHub';
import { subscribeRunTextStream } from '../orchestrator/runEventSink';

/**
 * SSE 骨架（契约 8.3 + OQ-07）：
 * - GET /api/v1/stream            全局事件流
 * - GET /api/v1/conversations/:id/stream  只推该目标（goalId = conversationId）相关事件
 * 心跳为 `event: heartbeat`（不带 id，不影响 Last-Event-ID）；续传超出窗口返回 409 + 40903 + latestRevision。
 */
export function createStreamRouter(hub: EventHub, opts: { heartbeatMs?: number } = {}): express.Router {
  const r = express.Router();
  const heartbeatMs = opts.heartbeatMs ?? 15_000;

  const open = (filter: (e: StreamEvent) => boolean) => (req: express.Request, res: express.Response) => {
    const raw = req.get('last-event-id') ?? (typeof req.query.lastEventId === 'string' ? req.query.lastEventId : undefined);
    let lastEventId: number | null = null;
    if (raw !== undefined && raw !== '') {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0) {
        return res.status(400).json(failResponse(ApiStatusCode.VALIDATION_FAILED, 'Last-Event-ID 必须是非负整数'));
      }
      lastEventId = n;
    }

    let backlog: StreamEvent[] = [];
    let replaySource = 'none';
    if (lastEventId !== null) {
      try {
        const out = hub.replaySince(lastEventId, filter);
        backlog = out.events;
        replaySource = out.source;
      } catch (err) {
        if (err instanceof RevisionGapError) {
          return res.status(409).json({
            ...failResponse(ApiStatusCode.REVISION_GAP, '续传位置超出重放窗口，请重新拉取快照'),
            latestRevision: err.latestRevision,
            oldestAvailable: err.oldestAvailable,
          });
        }
        throw err;
      }
    }

    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    const write = (e: StreamEvent) => {
      res.write(`id: ${e.revision}\nevent: ${e.eventType}\ndata: ${JSON.stringify(e)}\n\n`);
    };
    // 先订阅再写积压，避免重放与实时之间漏事件；用 revision 去重
    let lastSent = lastEventId ?? hub.latestRevision;
    const queue: StreamEvent[] = [];
    let replaying = true;
    const unsubscribe = hub.subscribe((e) => {
      if (!filter(e)) return;
      if (replaying) return void queue.push(e);
      if (e.revision > lastSent) {
        lastSent = e.revision;
        write(e);
      }
    });
    res.write(`retry: 3000\nevent: ready\ndata: ${JSON.stringify({ latestRevision: hub.latestRevision, replayed: backlog.length, replaySource })}\n\n`);
    for (const e of [...backlog, ...queue].sort((a, b) => a.revision - b.revision)) {
      if (e.revision > lastSent) {
        write(e);
        lastSent = e.revision;
      }
    }
    replaying = false;

    const hb = setInterval(() => res.write(`event: heartbeat\ndata: {"at":"${new Date().toISOString()}"}\n\n`), heartbeatMs);
    req.on('close', () => {
      clearInterval(hb);
      unsubscribe();
    });
  };

  r.get('/api/v1/stream', open(() => true));
  r.get('/api/v1/conversations/:id/stream', (req, res) => open((e) => e.goalId === req.params.id)(req, res));
  r.get('/api/v1/runs/:id/text-stream', (req, res) => {
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    const unsubscribe = subscribeRunTextStream((message) => {
      if (message.data.runId !== req.params.id) return;
      res.write(`event: ${message.event}\ndata: ${JSON.stringify(message.data)}\n\n`);
    });
    res.write(`retry: 3000\nevent: ready\ndata: ${JSON.stringify({ replayed: 0 })}\n\n`);

    const hb = setInterval(() => res.write(`event: heartbeat\ndata: {"at":"${new Date().toISOString()}"}\n\n`), heartbeatMs);
    req.on('close', () => {
      clearInterval(hb);
      unsubscribe();
    });
  });
  return r;
}
