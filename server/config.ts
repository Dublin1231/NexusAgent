import crypto from 'crypto';
import os from 'os';
import path from 'path';
import { getLocalBindHost } from '../src/shared/localFsService';

export type DataMode = 'demo' | 'real';
export type FsMode = 'demo' | 'real';
export type SqliteDriverPreference = 'auto' | 'better-sqlite3' | 'node:sqlite';
export type AgentAuthMode = 'gateway' | 'cli';
/**
 * fake = FakeAgentAdapter（测试与 demo）；
 * none = 不允许启动任何运行（real 默认）；
 * codex-cli / claude-code / auto = 指定或自动选择真实适配器（auto 自动选择待 BE-325）
 */
export type AdapterMode = 'fake' | 'none' | 'codex-cli' | 'claude-code' | 'auto';

export interface ServerConfig {
  dataMode: DataMode;
  fsMode: FsMode;
  /** 应用数据目录（SQLite 所在目录），与项目工作目录分开 */
  dataDir: string;
  /** SQLite 数据库文件完整路径，仅 real 模式使用 */
  dbFile: string;
  sqliteDriver: SqliteDriverPreference;
  adapterMode: AdapterMode;
  codexAuthMode: AgentAuthMode;
  claudeAuthMode: AgentAuthMode;
  /** 显式指定的托管 CODEX_HOME；由 Codex 适配器构造时做路径校验 */
  codexHome?: string;
  localToken: string;
  allowedRoots?: string[];
  allowCloudPreview: boolean;
  bindHost: string;
}

export class ConfigError extends Error {}

export function resolveCodexAuthMode(env: Record<string, string | undefined>): AgentAuthMode {
  const raw = (env.NEXUS_CODEX_AUTH_MODE || 'gateway').trim();
  if (raw !== 'gateway' && raw !== 'cli') {
    throw new ConfigError(`NEXUS_CODEX_AUTH_MODE 只能是 gateway 或 cli，当前为：${raw}`);
  }
  return raw;
}

export function resolveClaudeAuthMode(env: Record<string, string | undefined>): AgentAuthMode {
  const anthropicBaseUrl = (env.ANTHROPIC_BASE_URL || '').trim();
  const explicit = env.NEXUS_CLAUDE_AUTH_MODE?.trim();
  if (!explicit) {
    return anthropicBaseUrl ? 'gateway' : 'cli';
  }
  if (explicit !== 'gateway' && explicit !== 'cli') {
    throw new ConfigError(`NEXUS_CLAUDE_AUTH_MODE 只能是 gateway 或 cli，当前为：${explicit}`);
  }
  if (explicit === 'gateway' && !anthropicBaseUrl) {
    throw new ConfigError('NEXUS_CLAUDE_AUTH_MODE=gateway 需要同时设置 ANTHROPIC_BASE_URL');
  }
  if (explicit === 'cli' && anthropicBaseUrl) {
    throw new ConfigError('NEXUS_CLAUDE_AUTH_MODE=cli 不能同时设置 ANTHROPIC_BASE_URL');
  }
  return explicit;
}

const LOOPBACK_BIND_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

/** OQ-01：Windows 用 %LOCALAPPDATA%\NexusAgent；NEXUS_DATA_DIR 可覆盖 */
export function resolveDataDir(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir()
): string {
  if (env.NEXUS_DATA_DIR && env.NEXUS_DATA_DIR.trim()) {
    return path.resolve(env.NEXUS_DATA_DIR.trim());
  }
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || path.win32.join(homeDir, 'AppData', 'Local');
    return path.win32.join(base, 'NexusAgent');
  }
  if (platform === 'darwin') {
    return path.posix.join(homeDir, 'Library', 'Application Support', 'NexusAgent');
  }
  const xdg = env.XDG_DATA_HOME || path.posix.join(homeDir, '.local', 'share');
  return path.posix.join(xdg, 'NexusAgent');
}

export function loadServerConfig(
  env: Record<string, string | undefined> = process.env,
  homeDir: string = os.homedir()
): ServerConfig {
  const rawDataMode = (env.NEXUS_DATA_MODE || 'demo').trim();
  if (rawDataMode !== 'demo' && rawDataMode !== 'real') {
    throw new ConfigError(`NEXUS_DATA_MODE 只能是 demo 或 real，当前为：${rawDataMode}`);
  }
  const dataMode: DataMode = rawDataMode;
  const fsMode: FsMode = env.NEXUS_FS_MODE === 'real' ? 'real' : 'demo';

  if (dataMode === 'real' && fsMode !== 'real') {
    throw new ConfigError(
      'NEXUS_DATA_MODE=real 需要同时设置 NEXUS_FS_MODE=real，避免演示目录树写入真实数据库'
    );
  }

  const rawDriver = (env.NEXUS_SQLITE_DRIVER || 'auto').trim();
  if (rawDriver !== 'auto' && rawDriver !== 'better-sqlite3' && rawDriver !== 'node:sqlite') {
    throw new ConfigError(`NEXUS_SQLITE_DRIVER 只能是 auto / better-sqlite3 / node:sqlite，当前为：${rawDriver}`);
  }

  const rawAdapter = (env.NEXUS_ADAPTER || (dataMode === 'demo' ? 'fake' : 'none')).trim();
  const validAdapters: ReadonlySet<string> = new Set(['fake', 'none', 'codex-cli', 'claude-code', 'auto']);
  if (!validAdapters.has(rawAdapter)) {
    throw new ConfigError(
      `NEXUS_ADAPTER 只能是 fake / none / codex-cli / claude-code / auto，当前为：${rawAdapter}`
    );
  }

  // 仅在 demo 数据 + demo 文件系统模式且显式开启云端预览时允许非回环同源预览
  const allowCloudPreview =
    dataMode === 'demo' &&
    fsMode === 'demo' &&
    (env.NEXUS_CLOUD_PREVIEW === '1' || Boolean(env.K_SERVICE));

  const bindHost = getLocalBindHost(env);
  if (dataMode === 'real' && !LOOPBACK_BIND_HOSTS.has(bindHost)) {
    // OQ-10：real 模式只允许回环地址，禁止 0.0.0.0
    throw new ConfigError(`real 模式只允许绑定回环地址，当前为：${bindHost}`);
  }

  const dataDir = resolveDataDir(env);
  const codexAuthMode = resolveCodexAuthMode(env);
  const claudeAuthMode = resolveClaudeAuthMode(env);
  const codexHome = env.NEXUS_CODEX_HOME?.trim() || undefined;
  // BE-101：显式设置时按逗号拆分；real 模式未设置（或只有空白）时默认取用户主目录；demo 模式保持不限制
  const explicitRoots = (env.NEXUS_ALLOWED_ROOTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allowedRoots =
    explicitRoots.length > 0 ? explicitRoots : dataMode === 'real' ? [homeDir] : undefined;

  return {
    dataMode,
    fsMode,
    dataDir,
    dbFile: path.join(dataDir, 'nexus.db'),
    sqliteDriver: rawDriver,
    adapterMode: rawAdapter as AdapterMode,
    codexAuthMode,
    claudeAuthMode,
    codexHome,
    localToken: env.NEXUS_LOCAL_TOKEN || crypto.randomBytes(24).toString('hex'),
    allowedRoots,
    allowCloudPreview,
    bindHost,
  };
}
