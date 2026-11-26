import crypto from 'crypto';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { SqlDatabase } from '../db/driver';
import { DomainError, validationFailed } from '../errors';
import { nowIso } from '../ids';

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((v as any)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/**
 * 契约 3.4：同一 Key + 同一请求体返回首次结果（replayed）；同一 Key + 不同请求体返回 40901。
 * 业务写入与幂等记录在同一事务内，失败时都不落库。
 */
export function runIdempotent<T>(
  db: SqlDatabase,
  scope: string,
  key: string | undefined,
  requestBody: unknown,
  fn: () => T
): { data: T; replayed: boolean } {
  if (key === undefined) return { data: fn(), replayed: false };
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) {
    throw validationFailed([{ field: 'Idempotency-Key', rule: 'pattern', message: 'Idempotency-Key 需为 8..128 位字母数字或 ._:-' }]);
  }
  const hash = crypto.createHash('sha256').update(stableStringify(requestBody)).digest('hex');
  return db.transaction(() => {
    const row = db
      .prepare('SELECT request_hash, response_json FROM idempotency_keys WHERE scope = ? AND idem_key = ?')
      .get<{ request_hash: string; response_json: string }>(scope, key);
    if (row) {
      if (row.request_hash !== hash) {
        throw new DomainError(ApiStatusCode.IDEMPOTENCY_CONFLICT, '同一 Idempotency-Key 对应了不同的请求体');
      }
      return { data: JSON.parse(row.response_json) as T, replayed: true };
    }
    const data = fn();
    db.prepare(
      'INSERT INTO idempotency_keys (scope, idem_key, request_hash, response_status, response_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(scope, key, hash, 200, JSON.stringify(data), nowIso());
    return { data, replayed: false };
  });
}
