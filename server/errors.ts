import { ApiStatusCode, type ValidationFieldError } from '../src/shared/apiContracts';

/** service 层抛出的受控业务异常；路由层统一映射为响应信封 */
export class DomainError extends Error {
  constructor(
    public readonly code: ApiStatusCode,
    message: string,
    public readonly errors?: ValidationFieldError[],
    public readonly extra?: Record<string, unknown>
  ) {
    super(message);
  }
}

export const HTTP_STATUS_BY_CODE: Partial<Record<ApiStatusCode, number>> = {
  [ApiStatusCode.BAD_REQUEST]: 400,
  [ApiStatusCode.VALIDATION_FAILED]: 422,
  [ApiStatusCode.INVALID_STATE_TRANSITION]: 409,
  [ApiStatusCode.UNAUTHORIZED]: 401,
  [ApiStatusCode.FORBIDDEN]: 403,
  [ApiStatusCode.NOT_FOUND]: 404,
  [ApiStatusCode.CONFLICT]: 409,
  [ApiStatusCode.IDEMPOTENCY_CONFLICT]: 409,
  [ApiStatusCode.COMMIT_SHA_MISMATCH]: 409,
  [ApiStatusCode.REVISION_GAP]: 409,
  [ApiStatusCode.BUDGET_PAUSED]: 409,
  [ApiStatusCode.DISPATCH_PRECHECK_FAILED]: 422,
  [ApiStatusCode.CAPABILITY_GATE_FAILED]: 422,
  [ApiStatusCode.AGENT_UNAVAILABLE]: 422,
  [ApiStatusCode.INTERNAL_ERROR]: 500,
};

export const notFound = (what: string, id: string) =>
  new DomainError(ApiStatusCode.NOT_FOUND, `${what}不存在：${id}`);

export const invalidTransition = (what: string, from: string, to: string) =>
  new DomainError(ApiStatusCode.INVALID_STATE_TRANSITION, `${what}状态不允许从「${from}」变为「${to}」`, undefined, {
    from,
    to,
  });

export const versionConflict = (what: string, expected: number, latest: number) =>
  new DomainError(ApiStatusCode.CONFLICT, `${what}已被修改，请刷新后重试（期望版本 ${expected}，当前版本 ${latest}）`, undefined, {
    expectedVersion: expected,
    latestVersion: latest,
  });

export const forbidden = (message: string) => new DomainError(ApiStatusCode.FORBIDDEN, message);

export const validationFailed = (errors: ValidationFieldError[], message = '参数校验未通过') =>
  new DomainError(ApiStatusCode.VALIDATION_FAILED, message, errors);
