import express from 'express';
import type { SqlDatabase } from '../db/driver';
import { createChangeService, type ChangeService } from '../services/changeService';
import { Checker, body } from '../validation';
import { validationFailed } from '../errors';
import { handleAsync } from './handler';

export type ChangeRoutesDeps = { changes: ChangeService } | { db: SqlDatabase };

/** 变更查看与撤销；校验只在路由入口做一次 */
export function createChangeRouter(d: ChangeRoutesDeps): express.Router {
  const r = express.Router();
  const changes = 'changes' in d ? d.changes : createChangeService({ db: d.db });

  r.get(
    '/api/v1/tasks/:id/changes',
    handleAsync((req) => changes.getTaskChanges(req.params.id))
  );

  r.get(
    '/api/v1/tasks/:id/changes/file',
    handleAsync((req) => {
      const c = new Checker(req.query as Record<string, unknown>);
      const filePath = c.str('path', { required: true, max: 4096, label: '文件路径' })!;
      c.done();
      return changes.getChangeFile(req.params.id, filePath);
    })
  );

  r.post(
    '/api/v1/tasks/:id/changes/revert',
    handleAsync((req) => {
      const b = body(req);
      const c = new Checker(b);
      const filePath = c.str('filePath', { max: 4096, label: '文件路径' });
      const all = c.bool('all') ?? false;
      c.done();
      if (filePath !== undefined && all) {
        throw validationFailed([
          { field: 'filePath', rule: 'exclusive:all', message: 'filePath 与 all: true 只能指定一个' },
        ]);
      }
      if (filePath === undefined && !all) {
        throw validationFailed([
          { field: 'filePath', rule: 'required|all', message: '必须指定 filePath 或 all: true' },
        ]);
      }
      return changes.revertChange(req.params.id, { filePath, all });
    })
  );

  return r;
}
