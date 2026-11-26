import type express from 'express';
import { ApiStatusCode, failResponse } from '../src/shared/apiContracts';
import type { LocalFsError } from '../src/shared/localFsService';
import { LOCAL_FS_ERROR_CODE } from '../src/shared/localFsService';

/** 与迁移前 server.ts 完全一致的本地文件系统错误映射 */
export function sendLocalFsError(res: express.Response, err: unknown, fallbackMessage: string) {
  const fsErr = err as LocalFsError;
  const status = fsErr?.httpStatus || 500;
  return res.status(status).json({
    ...failResponse(
      status === 404
        ? ApiStatusCode.NOT_FOUND
        : status === 403
        ? ApiStatusCode.FORBIDDEN
        : ApiStatusCode.VALIDATION_FAILED,
      fsErr?.message || fallbackMessage,
      fsErr?.errors
    ),
    code: fsErr?.code || LOCAL_FS_ERROR_CODE.INVALID_OR_NOT_DIR,
  });
}
