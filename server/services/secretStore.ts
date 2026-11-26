import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

/**
 * API Key 只存后端（OQ / 契约 10.2）：AES-256-GCM 加密后写入 provider_secrets，主密钥放在应用数据目录 secret.key。
 * 注意：这不是 Windows DPAPI，主密钥与数据库同目录，只防“数据库文件单独泄露”，不防本机同用户读取。
 * 任何接口、日志都不返回明文；只返回 hasKey 与 apiKeyLast4。
 */
export interface SecretStore {
  encrypt(plain: string): string;
  decrypt(ciphertext: string): string;
}

export function createSecretStore(dataDir: string | null): SecretStore {
  let key: Buffer;
  if (dataDir) {
    const file = path.join(dataDir, 'secret.key');
    if (fs.existsSync(file)) {
      key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
    } else {
      fs.mkdirSync(dataDir, { recursive: true });
      key = crypto.randomBytes(32);
      fs.writeFileSync(file, key.toString('base64'), { mode: 0o600 });
    }
  } else {
    key = crypto.randomBytes(32); // demo：进程内临时密钥
  }
  return {
    encrypt(plain) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
    },
    decrypt(ciphertext) {
      const [iv, tag, enc] = ciphertext.split('.').map((s) => Buffer.from(s, 'base64'));
      const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
      d.setAuthTag(tag);
      return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
    },
  };
}
