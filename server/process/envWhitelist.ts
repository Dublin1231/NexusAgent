/**
 * Agent 子进程只继承运行所必需的系统变量。
 * 任何密钥（OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY 等）默认不传；
 * 适配器需要时通过 `explicit` 显式注入（例如网关模式的假 key、CODEX_HOME）。
 */
export const AGENT_ENV_WHITELIST = [
  'SystemRoot',
  'SystemDrive',
  'windir',
  'ComSpec',
  'PATHEXT',
  'PATH',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'ProgramW6432',
  'CommonProgramFiles',
  'CommonProgramW6432',
  'PUBLIC',
  'ALLUSERSPROFILE',
  'USERNAME',
  'USERDOMAIN',
  'COMPUTERNAME',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_IDENTIFIER',
  'OS',
  'SESSIONNAME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TZ',
] as const;

export const AGENT_ENV_WHITELIST_POSIX = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TZ',
] as const;

/**
 * Windows 环境变量名大小写不敏感，按小写集合匹配。
 * 只保留白名单中实际存在的变量；`explicit` 中的条目原样加入（由调用方负责不泄露密钥）。
 */
export function buildAgentEnv(
  explicit: Record<string, string> = {},
  base: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const allowed =
    platform === 'win32'
      ? new Set<string>(AGENT_ENV_WHITELIST.map((name) => name.toLowerCase()))
      : new Set<string>(AGENT_ENV_WHITELIST_POSIX);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    const comparable = platform === 'win32' ? key.toLowerCase() : key;
    if (allowed.has(comparable)) env[key] = value;
  }
  for (const [key, value] of Object.entries(explicit)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}
