import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isProtectedOrNeverTouchPath } from '../process/aclCleanup';

export interface TightenMagpieAclOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  currentUserSid?: string;
  runIcacls?: (args: string[]) => string;
  skipVerify?: boolean;
}

export interface TightenMagpieAclResult {
  targetPath: string;
  currentUserSid: string | null;
  applied: boolean;
}

export class MagpieAclError extends Error {
  readonly code = 'MAGPIE_ACL_FAILED';
  readonly targetPath: string;

  constructor(targetPath: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'MagpieAclError';
    this.targetPath = targetPath;
  }
}

const SID_RE = /S-1-\d+(?:-\d+)+/i;

function normalizeWinPath(value: string): string {
  return path.win32.resolve(value).replace(/[\\/]+$/, '').toLowerCase();
}

function isSameOrAncestor(candidate: string, target: string): boolean {
  const left = normalizeWinPath(candidate);
  const right = normalizeWinPath(target);
  return right === left || right.startsWith(`${left}\\`);
}

interface CurrentUserIdentity {
  sid: string;
  accountName: string | null;
}

function resolveCurrentUserIdentity(): CurrentUserIdentity {
  const output = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const sid = SID_RE.exec(output)?.[0];
  if (!sid) {
    throw new Error(`无法从 whoami 输出解析当前用户 SID：${output.trim()}`);
  }
  const accountName = /^"([^"]+)"/.exec(output.trim())?.[1] ?? null;
  return { sid, accountName };
}

function defaultRunIcacls(args: string[]): string {
  return execFileSync('icacls.exe', args, {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function assertSafeMagpieAclTarget(
  targetPath: string,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = 'win32'
): string {
  if (!targetPath || !targetPath.trim()) {
    throw new MagpieAclError('', 'Magpie ACL 目标路径为空');
  }

  if (platform !== 'win32') {
    const resolved = path.resolve(targetPath);
    if (resolved === path.parse(resolved).root) {
      throw new MagpieAclError(resolved, `拒绝操作文件系统根目录：${resolved}`);
    }
    return resolved;
  }

  const resolved = path.win32.resolve(targetPath);
  const userProfile = env.USERPROFILE || os.homedir();
  const localAppData =
    env.LOCALAPPDATA || (userProfile ? path.win32.join(userProfile, 'AppData', 'Local') : '');
  const nexusDataDir = localAppData ? path.win32.join(localAppData, 'NexusAgent') : '';

  if (isProtectedOrNeverTouchPath(resolved, env)) {
    throw new MagpieAclError(resolved, `拒绝操作受保护路径：${resolved}`);
  }
  if (userProfile && isSameOrAncestor(resolved, userProfile)) {
    throw new MagpieAclError(resolved, `拒绝对 %USERPROFILE% 或其祖先执行 ACL：${resolved}`);
  }
  if (nexusDataDir && normalizeWinPath(resolved) === normalizeWinPath(nexusDataDir)) {
    throw new MagpieAclError(resolved, `拒绝直接对 NexusAgent 数据根目录执行 ACL：${resolved}`);
  }

  return resolved;
}

export function tightenMagpieDataDirAcl(
  targetPath: string,
  options: TightenMagpieAclOptions = {}
): TightenMagpieAclResult {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const resolved = assertSafeMagpieAclTarget(targetPath, env, platform);

  if (!fs.existsSync(resolved)) {
    fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  }
  if (!fs.statSync(resolved).isDirectory()) {
    throw new MagpieAclError(resolved, `Magpie ACL 目标不是目录：${resolved}`);
  }

  if (platform !== 'win32') {
    fs.chmodSync(resolved, 0o700);
    return { targetPath: resolved, currentUserSid: null, applied: true };
  }

  const identity = options.currentUserSid
    ? { sid: options.currentUserSid, accountName: null }
    : resolveCurrentUserIdentity();
  const runIcacls = options.runIcacls ?? defaultRunIcacls;
  try {
    runIcacls([resolved, '/inheritance:r', '/grant:r', `*${identity.sid}:(OI)(CI)F`]);
    if (!options.skipVerify) {
      const after = runIcacls([resolved]);
      const afterUpper = after.toUpperCase();
      const sidMatched = afterUpper.includes(identity.sid.toUpperCase());
      const accountMatched = identity.accountName
        ? afterUpper.includes(identity.accountName.toUpperCase())
        : false;
      if (!sidMatched && !accountMatched) {
        throw new Error(`icacls 结果中未找到当前用户 SID 或账号名：${identity.sid}`);
      }
      if (/\(I\)/i.test(after)) {
        throw new Error('icacls 结果仍包含继承 ACE');
      }
    }
  } catch (error) {
    throw new MagpieAclError(
      resolved,
      `收紧 Magpie 数据目录 ACL 失败：${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }

  return { targetPath: resolved, currentUserSid: identity.sid, applied: true };
}
