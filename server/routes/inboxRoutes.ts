import express from 'express';
import type { AdapterRegistry } from '../agents/registry';
import type { SqlDatabase } from '../db/driver';
import type { EventHub } from '../events/eventHub';
import type { Outbox } from '../events/outbox';
import { validationFailed } from '../errors';
import {
  createInboxService,
  startInboxUpdatedNotifier,
  type InboxService,
} from '../services/inboxService';
import type { DomainService } from '../services/domainService';
import {
  createNotificationService,
  NOTIFICATION_CATEGORIES,
  type NotificationService,
} from '../services/notificationService';
import { Checker, body } from '../validation';
import { handle } from './handler';

export interface InboxRouterDeps {
  db: SqlDatabase;
  registry: AdapterRegistry;
  domain: DomainService;
  notifications?: NotificationService;
  hub?: Pick<EventHub, 'subscribe'>;
  outbox?: Pick<Outbox, 'flush'>;
  now?: () => number;
  debounceMs?: number;
}

export type InboxRouter = express.Router & {
  service: InboxService;
  notifications: NotificationService;
  stop: () => void;
};

function parseLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw validationFailed([{ field: 'limit', rule: 'int:1..200', message: 'limit 必须是 1..200 的整数' }]);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > 200) {
    throw validationFailed([{ field: 'limit', rule: 'int:1..200', message: 'limit 必须是 1..200 的整数' }]);
  }
  return value;
}

export function createInboxRouter(deps: InboxRouterDeps): InboxRouter {
  const notifications = deps.notifications ?? createNotificationService(deps.db);
  const service = createInboxService({
    db: deps.db,
    registry: deps.registry,
    domain: deps.domain,
    notifications,
    now: deps.now,
  });
  const stop =
    deps.hub && deps.outbox
      ? startInboxUpdatedNotifier({
          db: deps.db,
          hub: deps.hub,
          outbox: deps.outbox,
          debounceMs: deps.debounceMs,
          now: deps.now,
        })
      : () => {};

  const router = express.Router() as InboxRouter;
  router.service = service;
  router.notifications = notifications;
  router.stop = stop;

  router.get('/api/v1/inbox', handle(() => service.snapshot()));

  router.get(
    '/api/v1/notifications',
    handle((req) => {
      const c = new Checker(req.query as Record<string, unknown>);
      const category = c.oneOf('category', NOTIFICATION_CATEGORIES);
      const unreadRaw = c.str('unread');
      if (unreadRaw !== undefined && unreadRaw !== 'true' && unreadRaw !== 'false') {
        c.errors.push({ field: 'unread', rule: 'enum:true|false', message: 'unread 只能是 true 或 false' });
      }
      const limit = parseLimit(c.str('limit'));
      c.done();
      return notifications.list({
        category,
        unread: unreadRaw === undefined ? undefined : unreadRaw === 'true',
        limit,
      });
    })
  );

  const readAll = handle((req) => {
    const c = new Checker(body(req));
    const category = c.oneOf('category', NOTIFICATION_CATEGORIES);
    c.done();
    return notifications.markAllRead(category);
  });
  router.post('/api/v1/notifications/read-all', readAll);
  router.patch('/api/v1/notifications/read-all', readAll);

  router.post(
    '/api/v1/tasks/:id/unblock',
    handle((req) => {
      const c = new Checker(body(req));
      const note = c.str('note', { max: 2000 });
      c.done();
      return service.unblockTask(req.params.id, { note });
    })
  );

  return router;
}
