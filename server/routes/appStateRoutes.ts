import express from 'express';
import type { SqlDatabase } from '../db/driver';
import { createAppStateService } from '../services/appStateService';
import { body, Checker } from '../validation';
import { validationFailed } from '../errors';
import { handle } from './handler';

const APP_STATE_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;

export function createAppStateRouter({ db }: { db: SqlDatabase }): express.Router {
  const service = createAppStateService(db);
  const router = express.Router();

  const readKey = (raw: string): string => {
    const checker = new Checker({ key: raw });
    const key = checker.str('key', { required: true, pattern: APP_STATE_KEY_PATTERN })!;
    checker.done();
    return key;
  };

  router.get(
    '/api/v1/app-state/:key',
    handle((req) => {
      const key = readKey(req.params.key);
      return service.get(key) ?? { key, value: null, updatedAt: null };
    })
  );

  router.put(
    '/api/v1/app-state/:key',
    handle((req) => {
      const key = readKey(req.params.key);
      const input = body(req);
      if (!Object.prototype.hasOwnProperty.call(input, 'value')) {
        throw validationFailed([{ field: 'value', rule: 'required', message: 'value 不能为空' }]);
      }
      return service.set(key, input.value);
    })
  );

  return router;
}
