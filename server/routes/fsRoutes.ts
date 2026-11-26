import express from 'express';
import { okResponse } from '../../src/shared/apiContracts';
import { listDemoDirectory, listRealLocalDirectory } from '../../src/shared/localFsService';
import type { ServerConfig } from '../config';
import { sendLocalFsError } from '../http';

export function createFsRouter(config: ServerConfig, guard: express.RequestHandler): express.Router {
  const router = express.Router();
  router.get('/api/v1/fs/list', guard, async (req, res) => {
    const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
    const platformHint = req.query.platform === 'win32' ? 'win32' : 'posix';
    try {
      const data =
        config.fsMode === 'real'
          ? await listRealLocalDirectory({ rawPath, allowedRoots: config.allowedRoots })
          : listDemoDirectory(rawPath, platformHint);
      return res.json(okResponse(data));
    } catch (err) {
      return sendLocalFsError(res, err, '读取目录失败');
    }
  });
  return router;
}
