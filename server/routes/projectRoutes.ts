import express from 'express';
import { okResponse } from '../../src/shared/apiContracts';
import type { ProjectService } from '../services/projectService';
import { notFound } from '../errors';
import { sendLocalFsError } from '../http';
import { handle, handleAsync } from './handler';

export function createProjectRouter(projects: ProjectService, guard: express.RequestHandler): express.Router {
  const router = express.Router();
  router.get('/api/v1/projects', (req, res) => {
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';
    res.json(okResponse(projects.list(statusFilter)));
  });
  router.post('/api/v1/projects/open', guard, async (req, res) => {
    const rawPath = typeof req.body?.path === 'string' ? req.body.path : '';
    try {
      return res.json(okResponse(await projects.open(rawPath)));
    } catch (err) {
      return sendLocalFsError(res, err, '打开目录失败');
    }
  });
  router.post(
    '/api/v1/projects/:id/refresh',
    handleAsync(async (req) => {
      const refresh = projects.refresh;
      if (!refresh) throw notFound('项目', req.params.id);
      return refresh.call(projects, req.params.id);
    })
  );
  router.post(
    '/api/v1/projects/:id/archive',
    handle((req) => {
      const archive = projects.archive;
      if (!archive) throw notFound('项目', req.params.id);
      return archive.call(projects, req.params.id);
    })
  );
  return router;
}
