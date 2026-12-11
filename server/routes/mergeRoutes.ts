import express from 'express';
import { ApiStatusCode, failResponse } from '../../src/shared/apiContracts';
import type { MergeConflictOption, MergeService } from '../services/mergeService';
import { DomainError } from '../errors';
import { LOCAL_USER } from '../services/actor';
import { Checker, body } from '../validation';
import { handle, handleAsync } from './handler';

const CONFLICT_OPTIONS: readonly MergeConflictOption[] = ['agent', 'manual', 'abandon'];

function sendMergeFailure(res: express.Response, err: unknown): boolean {
  if (
    err instanceof DomainError &&
    (err.code === ApiStatusCode.MERGE_CONFLICT || err.code === ApiStatusCode.MERGE_PRECHECK_FAILED)
  ) {
    res.status(409).json({
      ...failResponse(err.code, err.message, err.errors),
      ...(err.extra ?? {}),
    });
    return true;
  }
  return false;
}

export interface MergeRoutesDeps {
  merges: MergeService;
}

export function createMergeRouter(deps: MergeRoutesDeps): express.Router {
  const r = express.Router();

  r.post(
    '/api/v1/tasks/:id/merge-request',
    handleAsync(async (req, res) => {
      try {
        return await deps.merges.requestMerge(req.params.id, LOCAL_USER);
      } catch (err) {
        if (sendMergeFailure(res, err)) return undefined;
        throw err;
      }
    })
  );

  r.post(
    '/api/v1/tasks/:id/merge-conflict/resolve',
    handle((req, res) => {
      try {
        const c = new Checker(body(req));
        const mergeId = c.str('mergeId', { required: true, max: 80 })!;
        const option = c.oneOf('option', CONFLICT_OPTIONS, { required: true })!;
        c.done();
        return deps.merges.resolveConflict(req.params.id, { mergeId, option }, LOCAL_USER);
      } catch (err) {
        if (sendMergeFailure(res, err)) return undefined;
        throw err;
      }
    })
  );

  return r;
}
