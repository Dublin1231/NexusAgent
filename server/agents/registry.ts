import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdapterMode } from '../config';
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentTaskInput,
  CapabilityVerificationEntry,
} from './types';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CAPABILITIES_PATH = path.resolve(MODULE_DIR, 'capabilities.json');

export const CAPABILITY_GATE_ERROR_CODE = 42230 as const;

export const AGENT_CAPABILITY_KEYS = [
  'headless',
  'customGateway',
  'structuredEvents',
  'approvalControl',
  'loginDetection',
  'worktreeCompatible',
  'processTreeKill',
  'steer',
  'usage',
  'resume',
] as const satisfies readonly (keyof AgentCapabilities)[];

export const WRITE_REQUIRED_CAPABILITIES = [
  'approvalControl',
  'processTreeKill',
  'worktreeCompatible',
] as const satisfies readonly (keyof AgentCapabilities)[];

export type PermissionEnforcement = 'native' | 'client-boundary';

export interface CapabilityPolicyFlags {
  supportsNativeResume: boolean;
  approvalCallbacksAreLiveOnly: boolean;
  enforcement: PermissionEnforcement;
}

export interface CapabilityStatusEntry extends CapabilityVerificationEntry {
  rawStatus?: string;
  variants?: Record<string, CapabilityVerificationEntry>;
}

export type CapabilityStatusMap = Record<keyof AgentCapabilities, CapabilityStatusEntry>;

export interface AdapterCapabilityProfile {
  adapterId: string;
  version?: string;
  preferredProtocol?: string;
  capabilities: AgentCapabilities;
  capabilityStatus: CapabilityStatusMap;
  policy: CapabilityPolicyFlags;
}

export interface CapabilityGateCheckInput {
  adapterId: string;
  permission: AgentTaskInput['permission'];
  /** 会执行命令的只读任务（架构 §5.7：VR-212 Codex 通过前拦截所有会执行命令的任务） */
  willExecuteCommand?: boolean;
}

export type CapabilityGateResult =
  | {
      allowed: true;
      code: null;
      adapterId: string;
      missingCapabilities: [];
      reason: null;
      policy: CapabilityPolicyFlags;
    }
  | {
      allowed: false;
      code: typeof CAPABILITY_GATE_ERROR_CODE;
      adapterId: string;
      missingCapabilities: Array<keyof AgentCapabilities>;
      reason: string;
      policy: CapabilityPolicyFlags;
    };

export interface AdapterRegistryOptions {
  capabilitiesPath?: string;
  rawCapabilities?: Record<string, unknown>;
}

const ADAPTER_ALIASES: Record<string, string> = {
  codex: 'codex-cli',
  'codex-cli': 'codex-cli',
  claude: 'claude-code',
  'claude-code': 'claude-code',
  fake: 'fake',
};

const DEFAULT_POLICY: CapabilityPolicyFlags = {
  supportsNativeResume: false,
  approvalCallbacksAreLiveOnly: false,
  enforcement: 'client-boundary',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveAdapterAlias(adapterId: string): string {
  const trimmed = adapterId.trim();
  return ADAPTER_ALIASES[trimmed] ?? trimmed;
}

function normalizeEnforcement(raw: unknown): PermissionEnforcement {
  return raw === 'native' ? 'native' : 'client-boundary';
}

function parseVariants(rawVariants: unknown): Record<string, CapabilityVerificationEntry> | undefined {
  if (!isPlainObject(rawVariants)) return undefined;
  const out: Record<string, CapabilityVerificationEntry> = {};
  for (const [k, v] of Object.entries(rawVariants)) {
    if (!isPlainObject(v)) continue;
    const rawStatus = typeof v.status === 'string' ? v.status : 'unverified';
    out[k] = {
      status: /^verified(?:\s|\(|$)/i.test(rawStatus.trim()) ? 'verified' : 'unverified',
      ...(typeof v.evidence === 'string' ? { evidence: v.evidence } : {}),
      ...(typeof v.note === 'string' ? { note: v.note } : {}),
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseCapabilityEntry(raw: unknown, key: keyof AgentCapabilities): CapabilityStatusEntry {
  if (!isPlainObject(raw)) {
    return {
      status: 'unverified',
      note: `capabilities.json 未声明 ${key}`,
    };
  }

  const rawStatus = typeof raw.status === 'string' ? raw.status.trim() : 'unverified';
  const variants = parseVariants(raw.variants);

  // 若存在 managed_unelevated 变体（例如 Codex worktreeCompatible），产品侧不排期 elevated，以托管 unelevated 实测口径为准
  let effectiveStatus: 'verified' | 'unverified';
  if (variants?.managed_unelevated) {
    effectiveStatus = variants.managed_unelevated.status;
  } else {
    effectiveStatus = /^verified(?:\s|\(|$)/i.test(rawStatus) ? 'verified' : 'unverified';
  }

  return {
    status: effectiveStatus,
    ...(typeof raw.evidence === 'string' ? { evidence: raw.evidence } : {}),
    ...(typeof raw.note === 'string' ? { note: raw.note } : {}),
    ...(rawStatus !== effectiveStatus ? { rawStatus } : {}),
    ...(variants ? { variants } : {}),
  };
}

function buildCapabilityFlags(statusMap: CapabilityStatusMap): AgentCapabilities {
  const caps = {} as AgentCapabilities;
  for (const key of AGENT_CAPABILITY_KEYS) {
    caps[key] = statusMap[key].status === 'verified';
  }
  return caps;
}

function parseProfile(adapterId: string, rawEntry: unknown): AdapterCapabilityProfile | null {
  if (!isPlainObject(rawEntry) || !isPlainObject(rawEntry.capabilities)) {
    return null;
  }
  const rawCaps = rawEntry.capabilities;
  const statusMap = {} as CapabilityStatusMap;
  for (const key of AGENT_CAPABILITY_KEYS) {
    statusMap[key] = parseCapabilityEntry(rawCaps[key], key);
  }

  // 兼容从 capabilities 内或条目根读取三个策略声明字段；enforcement 未声明时一律按 client-boundary
  const rawSupportsNativeResume = rawCaps.supportsNativeResume ?? rawEntry.supportsNativeResume;
  const rawLiveOnly = rawCaps.approvalCallbacksAreLiveOnly ?? rawEntry.approvalCallbacksAreLiveOnly;
  const rawEnforcement = rawCaps.enforcement ?? rawEntry.enforcement;

  return {
    adapterId,
    ...(typeof rawEntry.version === 'string' ? { version: rawEntry.version } : {}),
    ...(typeof rawEntry.preferredProtocol === 'string' ? { preferredProtocol: rawEntry.preferredProtocol } : {}),
    capabilities: buildCapabilityFlags(statusMap),
    capabilityStatus: statusMap,
    policy: {
      supportsNativeResume: rawSupportsNativeResume === true,
      approvalCallbacksAreLiveOnly: rawLiveOnly === true,
      enforcement: normalizeEnforcement(rawEnforcement),
    },
  };
}

/**
 * 解析 NEXUS_ADAPTER 配置对应的候选适配器列表（纯配置解析，不探测 CLI，不拉起子进程）。
 */
export function resolveAdapterModeTargets(mode: AdapterMode): string[] {
  switch (mode) {
    case 'none':
      return [];
    case 'fake':
      return ['fake'];
    case 'codex-cli':
      return ['codex-cli'];
    case 'claude-code':
      return ['claude-code'];
    case 'auto':
      return ['claude-code', 'codex-cli'];
  }
}

/**
 * 适配器能力注册表与门禁纯判断（BE-311 / 架构 §5.7）：
 * - 读取 server/agents/capabilities.json，如实暴露已验证 / 未验证状态与证据；
 * - 未声明 enforcement 的适配器一律按 client-boundary 处理；
 * - 只做纯能力查询与门禁判定，不启动子进程、不执行 detect、不派发任务。
 */
export class AdapterRegistry {
  private readonly profiles = new Map<string, AdapterCapabilityProfile>();
  private readonly adapters = new Map<string, AgentAdapter>();

  constructor(options: AdapterRegistryOptions = {}) {
    let raw: Record<string, unknown> = {};
    if (options.rawCapabilities) {
      raw = options.rawCapabilities;
    } else {
      const capPath = options.capabilitiesPath ?? DEFAULT_CAPABILITIES_PATH;
      if (fs.existsSync(capPath)) {
        const parsed = JSON.parse(fs.readFileSync(capPath, 'utf8'));
        if (isPlainObject(parsed)) {
          raw = parsed;
        }
      }
    }

    for (const [key, value] of Object.entries(raw)) {
      const profile = parseProfile(key, value);
      if (profile) {
        this.profiles.set(key, profile);
      }
    }
  }

  registerAdapter(adapter: AgentAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  getAdapter(adapterId: string): AgentAdapter | null {
    const resolved = resolveAdapterAlias(adapterId);
    return this.adapters.get(resolved) ?? null;
  }

  listAdapterIds(): string[] {
    const ids = new Set<string>(this.profiles.keys());
    for (const id of this.adapters.keys()) {
      ids.add(id);
    }
    return [...ids];
  }

  has(adapterId: string): boolean {
    const resolved = resolveAdapterAlias(adapterId);
    return this.profiles.has(resolved) || this.adapters.has(resolved);
  }

  getCapabilities(adapterId: string): AgentCapabilities | null {
    const resolved = resolveAdapterAlias(adapterId);
    const profile = this.profiles.get(resolved);
    if (profile) {
      return { ...profile.capabilities };
    }
    const adapter = this.adapters.get(resolved);
    return adapter ? { ...adapter.capabilities } : null;
  }

  getCapabilityStatus(adapterId: string): CapabilityStatusMap | null {
    const resolved = resolveAdapterAlias(adapterId);
    const profile = this.profiles.get(resolved);
    if (profile) {
      return structuredClone(profile.capabilityStatus);
    }
    const adapter = this.adapters.get(resolved);
    if (!adapter) return null;
    const rawStatus = adapter.capabilityStatus();
    const out = {} as CapabilityStatusMap;
    for (const key of AGENT_CAPABILITY_KEYS) {
      const entry = rawStatus[key];
      out[key] = entry ? { ...entry } : { status: 'unverified' };
    }
    return out;
  }

  getPolicy(adapterId: string): CapabilityPolicyFlags {
    const resolved = resolveAdapterAlias(adapterId);
    const profile = this.profiles.get(resolved);
    if (profile) {
      return { ...profile.policy };
    }
    const adapter = this.adapters.get(resolved);
    if (adapter) {
      return {
        supportsNativeResume: Boolean(adapter.capabilities.resume),
        approvalCallbacksAreLiveOnly: true,
        enforcement: 'client-boundary',
      };
    }
    return { ...DEFAULT_POLICY };
  }

  getProfile(adapterId: string): AdapterCapabilityProfile | null {
    const resolved = resolveAdapterAlias(adapterId);
    const profile = this.profiles.get(resolved);
    if (profile) {
      return structuredClone(profile);
    }
    const adapter = this.adapters.get(resolved);
    if (!adapter) return null;
    const capabilityStatus = this.getCapabilityStatus(resolved)!;
    return {
      adapterId: resolved,
      capabilities: { ...adapter.capabilities },
      capabilityStatus,
      policy: this.getPolicy(resolved),
    };
  }

  /**
   * 能力门禁判断（供 Dispatcher 使用，纯判断无副作用）：
   * - 可写 / 需审批任务要求 approvalControl、processTreeKill、worktreeCompatible 三项均为 verified；
   * - 只读且会执行命令的任务（willExecuteCommand=true）要求 processTreeKill 为 verified；
   * - 不满足时返回 allowed=false 与 code=42230 及明确原因。
   */
  checkCapabilityGate(input: CapabilityGateCheckInput): CapabilityGateResult {
    const resolvedId = resolveAdapterAlias(input.adapterId);
    const statusMap = this.getCapabilityStatus(resolvedId);
    const policy = this.getPolicy(resolvedId);

    const requiredKeys: Array<keyof AgentCapabilities> =
      input.permission === '可写' || input.permission === '需审批'
        ? [...WRITE_REQUIRED_CAPABILITIES]
        : input.willExecuteCommand
          ? ['processTreeKill']
          : [];

    if (!statusMap) {
      const missing = requiredKeys.length > 0 ? requiredKeys : [...WRITE_REQUIRED_CAPABILITIES];
      return {
        allowed: false,
        code: CAPABILITY_GATE_ERROR_CODE,
        adapterId: resolvedId,
        missingCapabilities: missing,
        reason: `未知适配器 ${resolvedId}，缺少能力声明（能力门禁 42230）`,
        policy,
      };
    }

    const missingCapabilities = requiredKeys.filter((key) => statusMap[key]?.status !== 'verified');
    if (missingCapabilities.length > 0) {
      const details = missingCapabilities.map((key) => {
        const entry = statusMap[key];
        const hint = entry?.rawStatus ? `（当前口径：${entry.rawStatus}，托管模式未验证）` : '';
        return `${key}=${entry?.status ?? 'unverified'}${hint}`;
      });
      return {
        allowed: false,
        code: CAPABILITY_GATE_ERROR_CODE,
        adapterId: resolvedId,
        missingCapabilities,
        reason: `适配器 ${resolvedId} 无法派发「${input.permission}」任务：未通过能力门禁（${details.join('，')}）`,
        policy,
      };
    }

    return {
      allowed: true,
      code: null,
      adapterId: resolvedId,
      missingCapabilities: [],
      reason: null,
      policy,
    };
  }
}

export function createAdapterRegistry(options?: AdapterRegistryOptions): AdapterRegistry {
  return new AdapterRegistry(options);
}
