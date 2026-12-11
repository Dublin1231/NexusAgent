import test from 'node:test';
import assert from 'node:assert/strict';
import { stopRuntimeServices } from '../app';
import type { SqlDatabase } from '../db/driver';
import type { StreamEvent } from '../events/eventHub';
import { createConversationCards } from '../services/conversationCards';
import { createEvidenceAutoRegistrar } from '../services/evidenceAutoRegistrar';
import type { EvidenceService } from '../services/evidenceService';

function createCountingDatabase(): { database: SqlDatabase; accessCount: () => number } {
  let accesses = 0;
  const database = new Proxy(
    {},
    {
      get() {
        accesses += 1;
        throw new Error('停止后不得访问数据库');
      },
    }
  ) as unknown as SqlDatabase;
  return { database, accessCount: () => accesses };
}

function createCapturingHub(): {
  hub: { subscribe(callback: (event: StreamEvent) => void): () => void };
  emit(event: StreamEvent): void;
} {
  let listener: ((event: StreamEvent) => void) | null = null;
  return {
    hub: {
      subscribe(callback) {
        listener = callback;
        return () => {};
      },
    },
    emit(event) {
      listener?.(event);
    },
  };
}

test('M1-3 关闭后事件不再访问数据库', () => {
  const { database, accessCount } = createCountingDatabase();
  const evidenceHub = createCapturingHub();
  const cardHub = createCapturingHub();
  const evidence = {
    create() {
      throw new Error('停止后不得创建存证');
    },
  } as unknown as Pick<EvidenceService, 'create'>;
  const registrar = createEvidenceAutoRegistrar({
    db: database,
    hub: evidenceHub.hub,
    evidence,
  });
  const cards = createConversationCards({ db: database, hub: cardHub.hub });

  registrar.start();
  cards.start();
  registrar.stop();
  cards.stop();

  const event = {
    aggregateType: 'run',
    aggregateId: 'run-after-stop',
    eventType: 'run.succeeded',
  } as StreamEvent;
  evidenceHub.emit(event);
  cardHub.emit(event);

  assert.equal(accessCount(), 0);
});

test('M1-3 三个 stop 均早于 db.close', () => {
  const calls: string[] = [];
  stopRuntimeServices({
    inboxRouter: { stop: () => calls.push('inbox') },
    evidenceAutoRegistrar: { stop: () => calls.push('evidence') },
    conversationCards: { stop: () => calls.push('conversations') },
    db: { close: () => calls.push('db') },
  });

  assert.deepEqual(calls, ['inbox', 'evidence', 'conversations', 'db']);
});
