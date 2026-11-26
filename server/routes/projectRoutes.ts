import express from 'express';
import { okResponse } from '../../src/shared/apiContracts';
import type { ProjectService } from '../services/projectService';
import { sendLocalFsError } from '../http';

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
  return router;
}
