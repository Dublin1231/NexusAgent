import type express from 'express';
import { ApiStatusCode, failResponse, okResponse } from '../../src/shared/apiContracts';
import { DomainError, HTTP_STATUS_BY_CODE } from '../errors';

function sendResult(res: express.Response, out: unknown): void {
  if (res.headersSent) return;
  if (out && typeof out === 'object' && 'replayed' in (out as object)) {
    const { replayed, ...rest } = out as { replayed?: boolean } & Record<string, unknown>;
    const data = 'data' in rest && Object.keys(rest).length === 1 ? rest.data : rest;
    res.json(okResponse(data, replayed ? 'OK (replayed)' : 'OK'));
    return;
  }
  res.json(okResponse(out));
}

function sendError(res: express.Response, err: unknown): boolean {
  if (!(err instanceof DomainError)) return false;
  const status = HTTP_STATUS_BY_CODE[err.code] ?? 400;
  res.status(status).json({ ...failResponse(err.code, err.message, err.errors), ...(err.extra ?? {}) });
  return true;
}

/** 统一把 service 返回值包成信封，把 DomainError 映射成对应 HTTP 状态；其他异常交给兜底错误处理 */
export function handle(fn: (req: express.Request, res: express.Response) => unknown): express.RequestHandler {
  return (req, res, next) => {
    try {
      sendResult(res, fn(req, res));
    } catch (err) {
      if (!sendError(res, err)) next(err);
    }
  };
}

/** 异步版 handle：Dispatcher 的登录/网关探测是异步的，但错误映射保持一致 */
export function handleAsync(
  fn: (req: express.Request, res: express.Response) => Promise<unknown>
): express.RequestHandler {
  return async (req, res, next) => {
    try {
      sendResult(res, await fn(req, res));
    } catch (err) {
      if (!sendError(res, err)) next(err);
    }
  };
}

export { ApiStatusCode };
