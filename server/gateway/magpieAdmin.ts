import type { CustomModelProtocol } from '../../src/types/platform';

/**
 * Magpie Admin API 客户端（BE-403）。
 *
 * 边界约定：
 * - baseUrl / adminKey 都由调用方注入，客户端不读取 magpieManager 内部状态；
 * - Admin Key 只进入 Authorization 头，不写入响应、日志、错误或待同步快照；
 * - 网关不可用时只记录待同步状态，方法永不 reject，避免影响厂商增删改的原接口。
 */

export const MAGPIE_ADMIN_PATH = '/v1/magpie/admin';
const DEFAULT_TIMEOUT_MS = 3_000;

export interface MagpieAdminEndpoint {
  baseUrl: string | null;
  adminKey: string | null;
}

export interface MagpieProviderInput {
  id: string;
  name: string;
  protocol: CustomModelProtocol;
  baseUrl: string;
  models: string[];
  key?: string | null;
  /** 新建 provider 时 Magpie 需要 new=true；更新时省略 */
  create: boolean;
}

export interface MagpieSyncResult {
  ok: boolean;
  pending: boolean;
  error?: string;
}

export interface MagpiePendingSync {
  vendorId: string;
  operation: 'save' | 'delete';
  attempts: number;
  lastAttemptAt: string;
  error: string;
}

export interface MagpieAdminClientOptions {
  baseUrl: () => string | null | undefined;
  adminKey: () => string | null | undefined;
  timeoutMs?: number;
  now?: () => Date;
  log?: (message: string, detail: Record<string, unknown>) => void;
  fetchImpl?: typeof fetch;
}

export interface MagpieVendorSync {
  saveProvider(input: MagpieProviderInput): Promise<MagpieSyncResult>;
  deleteProvider(vendorId: string): Promise<MagpieSyncResult>;
}

interface PendingEntry extends MagpiePendingSync {
  /** 私有重试载荷，含 Key；getPending() 永远不返回该字段 */
  provider?: MagpieProviderInput;
}

function redactSecrets(text: string, secrets: Array<string | null | undefined>): string {
  let next = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) next = next.split(secret).join('[REDACTED]');
  }
  return next;
}

function describeFailure(error: unknown, secrets: Array<string | null | undefined>): string {
  if (error instanceof Error) {
    if (error.name === 'AbortError') return '请求超时';
    return redactSecrets(error.message || error.name, secrets).slice(0, 240);
  }
  return redactSecrets(String(error), secrets).slice(0, 240);
}

export class MagpieAdminClient implements MagpieVendorSync {
  private readonly baseUrl: () => string | null | undefined;
  private readonly adminKey: () => string | null | undefined;
  private readonly timeoutMs: number;
  private readonly now: () => Date;
  private readonly log: (message: string, detail: Record<string, unknown>) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly pending = new Map<string, PendingEntry>();
  private queue: Promise<void> = Promise.resolve();

  constructor(options: MagpieAdminClientOptions) {
    this.baseUrl = options.baseUrl;
    this.adminKey = options.adminKey;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.now = options.now ?? (() => new Date());
    this.log =
      options.log ??
      ((message, detail) => {
        console.warn(message, detail);
      });
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  saveProvider(input: MagpieProviderInput): Promise<MagpieSyncResult> {
    return this.enqueue(() => this.runSave(input));
  }

  deleteProvider(vendorId: string): Promise<MagpieSyncResult> {
    return this.enqueue(() => this.runDelete(vendorId));
  }

  /** 公开的待同步快照：只含厂商、操作、错误等安全字段，不含 Key 与请求体 */
  getPending(): MagpiePendingSync[] {
    return [...this.pending.values()].map(({ provider: _provider, ...entry }) => ({ ...entry }));
  }

  /** 等待当前队列全部结束；测试与关停前的诊断用 */
  async whenIdle(): Promise<void> {
    await this.queue;
  }

  /** 网关恢复后重试当前待同步项；失败项保留 */
  async retryPending(): Promise<{ attempted: number; succeeded: number; failed: number }> {
    await this.whenIdle();
    const entries = [...this.pending.values()];
    let succeeded = 0;
    for (const entry of entries) {
      const result = entry.provider
        ? await this.saveProvider(entry.provider)
        : await this.deleteProvider(entry.vendorId);
      if (result.ok) succeeded += 1;
    }
    return { attempted: entries.length, succeeded, failed: entries.length - succeeded };
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private resolveEndpoint(): { baseUrl: string; adminKey: string } | null {
    try {
      const rawBase = this.baseUrl();
      const rawKey = this.adminKey();
      if (typeof rawBase !== 'string' || !rawBase.trim()) return null;
      if (typeof rawKey !== 'string' || !rawKey.trim()) return null;
      const baseUrl = rawBase
        .trim()
        .replace(/\/+$/, '')
        .replace(new RegExp(`${MAGPIE_ADMIN_PATH}$`), '');
      return { baseUrl, adminKey: rawKey.trim() };
    } catch {
      return null;
    }
  }

  private async runSave(input: MagpieProviderInput): Promise<MagpieSyncResult> {
    const endpoint = this.resolveEndpoint();
    if (!endpoint) return this.recordPending('save', input, '网关地址或 Admin Key 未配置', false);

    const body: Record<string, unknown> = {
      id: input.id,
      name: input.name,
      models: input.models,
    };
    if (input.protocol === 'openai') body.chat = input.baseUrl;
    else body.anthropic = input.baseUrl;
    if (input.key) body.key = input.key;
    if (input.create) body.new = true;

    return this.post('save', input, '/provider/save', body, endpoint);
  }

  private async runDelete(vendorId: string): Promise<MagpieSyncResult> {
    const endpoint = this.resolveEndpoint();
    if (!endpoint) return this.recordPending('delete', { vendorId }, '网关地址或 Admin Key 未配置', false);
    return this.post('delete', { vendorId }, '/provider/delete', { id: vendorId }, endpoint);
  }

  private async post(
    operation: 'save' | 'delete',
    payload: MagpieProviderInput | { vendorId: string },
    route: string,
    body: Record<string, unknown>,
    endpoint: { baseUrl: string; adminKey: string }
  ): Promise<MagpieSyncResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(`${endpoint.baseUrl}${MAGPIE_ADMIN_PATH}${route}`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${endpoint.adminKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      await response.text().catch(() => '');
      if (!response.ok) {
        return this.recordPending(operation, payload, `HTTP ${response.status}`, true, endpoint.adminKey);
      }
      this.pending.delete(this.vendorIdOf(payload));
      return { ok: true, pending: false };
    } catch (error) {
      const providerKey = 'key' in payload ? payload.key : null;
      const message = describeFailure(error, [providerKey, endpoint.adminKey]);
      return this.recordPending(operation, payload, message, true, endpoint.adminKey);
    } finally {
      clearTimeout(timer);
    }
  }

  private vendorIdOf(payload: MagpieProviderInput | { vendorId: string }): string {
    return 'vendorId' in payload ? payload.vendorId : payload.id;
  }

  private recordPending(
    operation: 'save' | 'delete',
    payload: MagpieProviderInput | { vendorId: string },
    rawError: string,
    logFailure: boolean,
    adminKey?: string
  ): MagpieSyncResult {
    const vendorId = this.vendorIdOf(payload);
    const providerKey = 'key' in payload ? payload.key : null;
    const error = redactSecrets(rawError, [providerKey, adminKey]);
    const previous = this.pending.get(vendorId);
    const entry: PendingEntry = {
      vendorId,
      operation,
      attempts: (previous?.attempts ?? 0) + 1,
      lastAttemptAt: this.now().toISOString(),
      error,
      ...(operation === 'save' ? { provider: payload as MagpieProviderInput } : {}),
    };
    this.pending.set(vendorId, entry);
    if (logFailure) {
      this.log('[magpie-admin] 厂商同步失败，已记录待同步', { vendorId, operation, error });
    }
    return { ok: false, pending: true, error };
  }
}

let runtimeEndpoint: (() => MagpieAdminEndpoint) | null = null;
let defaultClient: MagpieAdminClient | null = null;

/**
 * 由 app 接线方在网关启动/停止时注册动态端口与 Admin Key 来源。
 * 未注册时回退到 NEXUS_MAGPIE_ADMIN_URL / NEXUS_MAGPIE_ADMIN_KEY。
 */
export function configureMagpieAdminRuntime(provider: (() => MagpieAdminEndpoint) | null): void {
  runtimeEndpoint = provider;
}

export function resetMagpieAdminRuntime(): void {
  runtimeEndpoint = null;
  defaultClient = null;
}

export function getDefaultMagpieAdminClient(): MagpieAdminClient {
  if (!defaultClient) {
    defaultClient = new MagpieAdminClient({
      baseUrl: () =>
        runtimeEndpoint ? runtimeEndpoint().baseUrl : (process.env.NEXUS_MAGPIE_ADMIN_URL ?? null),
      adminKey: () =>
        runtimeEndpoint ? runtimeEndpoint().adminKey : (process.env.NEXUS_MAGPIE_ADMIN_KEY ?? null),
    });
  }
  return defaultClient;
}
