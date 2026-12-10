import express from 'express';
import { ApiStatusCode, failResponse, okResponse } from '../../src/shared/apiContracts';
import type { SettingsService } from '../services/settingsService';
import {
  WorktreeNotFoundError,
  WorktreePrecheckError,
  WorktreeStateConflictError,
  type WorktreeService,
} from '../worktree';
import { createWorktreeAdminService } from '../services/worktreeAdminService';
import { handle, handleAsync } from './handler';

function sendWorktreeFailure(res: express.Response, err: unknown): boolean {
  if (err instanceof WorktreePrecheckError) {
    res.status(409).json({
      ...failResponse(ApiStatusCode.WORKTREE_PRECHECK_FAILED, err.message),
      ...(err.extra ?? {}),
      reason: err.reason,
    });
    return true;
  }
  if (err instanceof WorktreeNotFoundError) {
    res.status(404).json(failResponse(ApiStatusCode.NOT_FOUND, err.message));
    return true;
  }
  if (err instanceof WorktreeStateConflictError) {
    res.status(409).json({
      ...failResponse(ApiStatusCode.INVALID_STATE_TRANSITION, err.message),
      ...(err.extra ?? {}),
    });
    return true;
  }
  return false;
}

export interface WorktreeRoutesDeps {
  worktrees: WorktreeService;
  settings: SettingsService;
}

export function createWorktreeRouter(deps: WorktreeRoutesDeps): express.Router {
  const admin = createWorktreeAdminService(deps);
  const router = express.Router();

  router.get('/api/v1/worktrees', handle(() => admin.list()));

  router.post(
    '/api/v1/worktrees/cleanup',
    handleAsync(async () => admin.cleanup())
  );

  router.delete(
    '/api/v1/worktrees/:id',
    handleAsync(async (req, res) => {
      try {
        return await admin.remove(req.params.id);
      } catch (err) {
        if (sendWorktreeFailure(res, err)) return undefined;
        throw err;
      }
    })
  );

  return router;
}
