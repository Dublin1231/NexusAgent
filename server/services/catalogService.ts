import type { CustomModelVendor, ExecutorConfig, ModelProviderConfig } from '../../src/types/platform';
import type { SqlDatabase } from '../db/driver';
import { DomainError, notFound, validationFailed, versionConflict } from '../errors';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { newId, nowIso } from '../ids';
import {
  getDefaultMagpieAdminClient,
  type MagpieProviderInput,
  type MagpieVendorSync,
} from '../gateway/magpieAdmin';
import type { SecretStore } from './secretStore';

/** OQ-11：首批只接 Codex CLI + Claude Code；自定义模型走网关（网关本阶段未实现） */
export const DISPATCHABLE_PROVIDERS = new Set(['codex', 'claude-code', 'custom-api']);

export type ExecutorDto = ExecutorConfig & { version: number; createdAt: string; updatedAt: string };

export interface CatalogServiceOptions {
  /** 测试可注入；缺省使用后端单例客户端（由 app 注册网关地址与 Admin Key） */
  magpie?: MagpieVendorSync;
}

interface VendorRow {
  id: string;
  name: string;
  protocol: CustomModelVendor['protocol'];
  base_url: string;
  models_json: string;
  requires_key: number;
  api_key_last4: string | null;
  preset: number;
}

/** 注意：这里的 SELECT 只读 model_vendors，不 JOIN provider_secrets，明文/密文都不会出现在响应里 */
function vendorToDto(r: VendorRow, hasKey: boolean): CustomModelVendor {
  return {
    id: r.id,
    name: r.name,
    protocol: r.protocol,
    baseUrl: r.base_url,
    models: JSON.parse(r.models_json),
    requiresKey: r.requires_key === 1,
    hasKey,
    apiKeyLast4: r.api_key_last4 ?? undefined,
    preset: r.preset === 1,
  };
}

export function createCatalogService(db: SqlDatabase, secrets: SecretStore, options: CatalogServiceOptions = {}) {
  const magpie = options.magpie ?? getDefaultMagpieAdminClient();
  const readSecret = (vendorId: string): string | null => {
    const r = db.prepare('SELECT ciphertext FROM provider_secrets WHERE vendor_id = ?').get<{ ciphertext: string }>(vendorId);
    return r ? secrets.decrypt(r.ciphertext) : null;
  };
  const scheduleMagpieSync = (task: () => Promise<unknown>) => {
    db.afterCommit(() => {
      void task().catch(() => undefined);
    });
  };
  const vendorSyncInput = (row: VendorRow, apiKey: string | null, create: boolean): MagpieProviderInput => ({
    id: row.id,
    name: row.name,
    protocol: row.protocol,
    baseUrl: row.base_url,
    models: JSON.parse(row.models_json) as string[],
    key: apiKey,
    create,
  });
  const execRow = (id: string) => {
    const r = db.prepare('SELECT * FROM executors WHERE id = ? AND archived_at IS NULL').get<any>(id);
    if (!r) throw notFound('执行者', id);
    return r;
  };
  const execToDto = (r: any): ExecutorDto => ({
    id: r.id,
    name: r.name,
    providerId: r.provider_id,
    model: r.model,
    roleTag: r.role_tag,
    permission: r.permission,
    vendorId: r.vendor_id ?? null,
    version: Number(r.version),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });
  const assertDispatchable = (providerId: string) => {
    if (!DISPATCHABLE_PROVIDERS.has(providerId)) {
      throw new DomainError(ApiStatusCode.AGENT_UNAVAILABLE, `模型来源 ${providerId} 尚未验证，暂不可用于执行者（首批只接 Codex CLI 与 Claude Code）`);
    }
  };
  const vendorHasStoredKey = (vendorId: string) => Boolean(db.prepare('SELECT 1 FROM provider_secrets WHERE vendor_id = ?').get(vendorId));
  const assertVendorAssignable = (providerId: string, vendorId: string | null | undefined): string | null => {
    const v = vendorId?.trim() || null;
    if (!v) return null;
    if (providerId !== 'custom-api') {
      throw validationFailed([
        { field: 'vendorId', rule: 'only-for-custom-api', message: '只有 providerId=custom-api 的执行者可以绑定自定义厂商' },
      ]);
    }
    if (!db.prepare('SELECT 1 FROM model_vendors WHERE id = ? AND deleted_at IS NULL').get(v)) {
      throw validationFailed([{ field: 'vendorId', rule: 'not-found-or-deleted', message: `自定义厂商不存在或已删除：${v}` }]);
    }
    return v;
  };
  const listVendors = () =>
    db
      .prepare('SELECT * FROM model_vendors WHERE deleted_at IS NULL ORDER BY preset DESC, created_at, id')
      .all<VendorRow>()
      .map((r) => vendorToDto(r, vendorHasStoredKey(r.id) || (r.preset === 1 && r.api_key_last4 !== null)));

  return {
    // ---------------- executors ----------------
    listExecutors(filter: { providerId?: string; permission?: string }): ExecutorDto[] {
      const where = ['archived_at IS NULL'];
      const params: unknown[] = [];
      if (filter.providerId) (where.push('provider_id = ?'), params.push(filter.providerId));
      if (filter.permission) (where.push('permission = ?'), params.push(filter.permission));
      return db.prepare(`SELECT * FROM executors WHERE ${where.join(' AND ')} ORDER BY created_at, id`).all(...params).map(execToDto);
    },
    getExecutor: (id: string) => execToDto(execRow(id)),
    createExecutor(input: Omit<ExecutorConfig, 'id'>): ExecutorDto {
      assertDispatchable(input.providerId);
      const vendorId = assertVendorAssignable(input.providerId, input.vendorId);
      const id = newId('exec');
      const now = nowIso();
      db.prepare(
        'INSERT INTO executors (id, name, provider_id, model, role_tag, permission, vendor_id, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)'
      ).run(id, input.name, input.providerId, input.model, input.roleTag, input.permission, vendorId, now, now);
      return execToDto(execRow(id));
    },
    updateExecutor(id: string, patch: Partial<Omit<ExecutorConfig, 'id'>>, expectedVersion: number): ExecutorDto {
      return db.transaction(() => {
        const r = execRow(id);
        if (patch.providerId && patch.providerId !== r.provider_id) assertDispatchable(patch.providerId);
        const hasVendorPatch = Object.prototype.hasOwnProperty.call(patch, 'vendorId');
        const providerId = patch.providerId ?? r.provider_id;
        const vendorId =
          hasVendorPatch || providerId !== r.provider_id
            ? assertVendorAssignable(providerId, hasVendorPatch ? patch.vendorId : r.vendor_id)
            : (r.vendor_id ?? null);
        const next = {
          name: patch.name ?? r.name,
          provider_id: providerId,
          model: patch.model ?? r.model,
          role_tag: patch.roleTag ?? r.role_tag,
          permission: patch.permission ?? r.permission,
          vendor_id: vendorId,
        };
        const same = Object.entries(next).every(([k, v]) => r[k] === v);
        if (same) return execToDto(r); // PATCH 同一内容幂等
        if (Number(r.version) !== expectedVersion) throw versionConflict('执行者', expectedVersion, Number(r.version));
        db.prepare(
          'UPDATE executors SET name = ?, provider_id = ?, model = ?, role_tag = ?, permission = ?, vendor_id = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?'
        ).run(next.name, next.provider_id, next.model, next.role_tag, next.permission, next.vendor_id, nowIso(), id, expectedVersion);
        return execToDto(execRow(id));
      });
    },

    // ---------------- providers / vendors ----------------
    listProviders(base: ModelProviderConfig[]): ModelProviderConfig[] {
      const vendors = listVendors();
      return base.map((p) =>
        p.kind === 'custom-api'
          ? { ...p, gatewayVendors: vendors, models: vendors.flatMap((v) => v.models.map((m) => `${v.name}/${m}`)), configured: vendors.length > 0 }
          : p
      );
    },
    createVendor(input: { name: string; protocol: CustomModelVendor['protocol']; baseUrl: string; models: string[]; requiresKey: boolean; apiKey?: string }): CustomModelVendor {
      return db.transaction(() => {
        const id = newId('vendor');
        const now = nowIso();
        const last4 = input.apiKey ? input.apiKey.slice(-4) : null;
        const models = [...new Set(input.models)];
        db.prepare(
          'INSERT INTO model_vendors (id, name, protocol, base_url, models_json, requires_key, api_key_last4, preset, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)'
        ).run(id, input.name, input.protocol, input.baseUrl, JSON.stringify(models), input.requiresKey ? 1 : 0, last4, now, now);
        if (input.apiKey) {
          db.prepare('INSERT INTO provider_secrets (vendor_id, ciphertext, created_at) VALUES (?, ?, ?)').run(id, secrets.encrypt(input.apiKey), now);
        }
        const row = db.prepare('SELECT * FROM model_vendors WHERE id = ?').get<VendorRow>(id)!;
        scheduleMagpieSync(() => magpie.saveProvider(vendorSyncInput(row, input.apiKey ?? null, true)));
        return vendorToDto(row, Boolean(input.apiKey));
      });
    },
    updateVendor(id: string, patch: {
      name?: string;
      protocol?: CustomModelVendor['protocol'];
      baseUrl?: string;
      models?: string[];
      requiresKey?: boolean;
      /** undefined=保持原密钥；null/空串=清除；字符串=替换 */
      apiKey?: string | null;
    }): CustomModelVendor {
      return db.transaction(() => {
        const row = db.prepare('SELECT * FROM model_vendors WHERE id = ? AND deleted_at IS NULL').get<VendorRow>(id);
        if (!row) throw notFound('模型厂商', id);
        const hasApiKeyPatch = Object.prototype.hasOwnProperty.call(patch, 'apiKey');
        const currentKey = readSecret(id);
        const nextKey = hasApiKeyPatch ? (patch.apiKey ? patch.apiKey : null) : currentKey;
        const models = patch.models ? [...new Set(patch.models)] : (JSON.parse(row.models_json) as string[]);
        const now = nowIso();
        db.prepare(
          'UPDATE model_vendors SET name = ?, protocol = ?, base_url = ?, models_json = ?, requires_key = ?, api_key_last4 = ?, updated_at = ? WHERE id = ?'
        ).run(
          patch.name ?? row.name,
          patch.protocol ?? row.protocol,
          patch.baseUrl ?? row.base_url,
          JSON.stringify(models),
          (patch.requiresKey ?? (row.requires_key === 1)) ? 1 : 0,
          hasApiKeyPatch ? (nextKey ? nextKey.slice(-4) : null) : row.api_key_last4,
          now,
          id
        );
        if (hasApiKeyPatch) {
          db.prepare('DELETE FROM provider_secrets WHERE vendor_id = ?').run(id);
          if (nextKey) {
            db.prepare('INSERT INTO provider_secrets (vendor_id, ciphertext, created_at) VALUES (?, ?, ?)').run(id, secrets.encrypt(nextKey), now);
          }
        }
        const updated = db.prepare('SELECT * FROM model_vendors WHERE id = ?').get<VendorRow>(id)!;
        scheduleMagpieSync(() => magpie.saveProvider(vendorSyncInput(updated, nextKey, false)));
        return vendorToDto(updated, Boolean(nextKey));
      });
    },
    deleteVendor(id: string): { id: string; deleted: true } {
      return db.transaction(() => {
        const row = db.prepare('SELECT id, deleted_at FROM model_vendors WHERE id = ?').get<{ id: string; deleted_at: string | null }>(id);
        if (!row) throw notFound('模型厂商', id);
        if (!row.deleted_at) {
          db.prepare('UPDATE model_vendors SET deleted_at = ?, updated_at = ? WHERE id = ?').run(nowIso(), nowIso(), id);
          db.prepare('DELETE FROM provider_secrets WHERE vendor_id = ?').run(id); // 删除厂商时同时销毁密钥
        }
        scheduleMagpieSync(() => magpie.deleteProvider(id));
        return { id, deleted: true };
      });
    },
    /** 仅后端内部使用（以后网关注入子进程环境变量）；不暴露给任何路由 */
    readSecretForInternalUse: readSecret,
  };
}

export type CatalogService = ReturnType<typeof createCatalogService>;
