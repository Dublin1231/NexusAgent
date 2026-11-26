import type express from 'express';
import { ApiStatusCode, failResponse } from '../../src/shared/apiContracts';
import {
  LOCAL_FS_ERROR_CODE,
  parseCookieValue,
  validateLocalRequestSecurity,
} from '../../src/shared/localFsService';
import type { ServerConfig } from '../config';

/**
 * 本机接口统一鉴权：回环 Host + 同源 Origin + token（请求头或 HttpOnly cookie）。
 * 逻辑与迁移前 server.ts 的 verifyLocalFsRequest 相同；所有新接口复用这一个中间件。
 * 扩展点（OQ-10）：后续"绑定当前 OS 用户"在此处追加校验，不新增旁路。
 */
export function createLocalSecurityMiddleware(config: ServerConfig): express.RequestHandler {
  return (req, res, next) => {
    const headerToken = req.get('x-nexus-local-token');
    const cookieToken = parseCookieValue(req.get('cookie'), 'nexus_local_token');
    const check = validateLocalRequestSecurity({
      host: req.get('host'),
      origin: req.get('origin'),
      token: headerToken || cookieToken,
      expectedToken: config.localToken,
      fsMode: config.fsMode,
      allowSameOriginPreview: config.allowCloudPreview,
    });
    if (!check.ok) {
      return res.status(check.httpStatus || 403).json({
        ...failResponse(
          check.httpStatus === 401 ? ApiStatusCode.UNAUTHORIZED : ApiStatusCode.FORBIDDEN,
          check.reason || '本地接口鉴权未通过'
        ),
        code: check.code || LOCAL_FS_ERROR_CODE.FORBIDDEN,
      });
    }
    next();
  };
}
