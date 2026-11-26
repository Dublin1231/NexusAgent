import crypto from 'crypto';

/** 后端生成 ID：前缀 + 毫秒时间戳 + 随机后缀，客户端不得自造主键 */
export function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
}

export const nowIso = () => new Date().toISOString();
