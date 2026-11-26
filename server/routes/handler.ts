import type express from 'express';
import { ApiStatusCode, failResponse, okResponse } from '../../src/shared/apiContracts';
import { DomainError, HTTP_STATUS_BY_CODE } from '../errors';

/** 统一把 service 返回值包成信封，把 DomainError 映射成对应 HTTP 状态；其他异常交给兜底错误处理 */
export function handle(fn: (req: express.Request, res: express.Response) => unknown): express.RequestHandler {
  return (req, res, next) => {
    try {
      const out = fn(req, res);
      if (res.headersSent) return;
      if (out && typeof out === 'object' && 'replayed' in (out as object)) {
        const { replayed, ...rest } = out as { replayed?: boolean } & Record<string, unknown>;
        const data = 'data' in rest && Object.keys(rest).length === 1 ? rest.data : rest;
        return void res.json(okResponse(data, replayed ? 'OK (replayed)' : 'OK'));
      }
      res.json(okResponse(out));
    } catch (err) {
      if (err instanceof DomainError) {
        const status = HTTP_STATUS_BY_CODE[err.code] ?? 400;
        return void res.status(status).json({ ...failResponse(err.code, err.message, err.errors), ...(err.extra ?? {}) });
      }
      next(err);
    }
  };
}

export { ApiStatusCode };
