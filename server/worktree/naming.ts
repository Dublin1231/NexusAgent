import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDataDir } from '../config';
import { WorktreePathSecurityError } from './errors';

export const MAX_BRANCH_NAME_LENGTH = 32;
const BRANCH_PREFIX = 'nexus/';

/**
 * 默认 worktree 根目录：
 * Windows 为 `%LOCALAPPDATA%\NexusAgent\worktrees`，其他平台位于应用数据目录下。
 */
export function resolveDefaultWorktreesRoot(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir()
): string {
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || path.win32.join(homeDir, 'AppData', 'Local');
    return path.win32.join(base, 'NexusAgent', 'worktrees');
  }
  return path.join(resolveDataDir(env, platform, homeDir), 'worktrees');
}

function shortHash(value: string, len = 6): string {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, len);
}

/**
 * 只保留字母、数字与 `-_`，连续分隔符折叠；若纯非 ASCII 导致结果为空，回退到确定性短哈希。
 */
export function sanitizeSegment(raw: string, fallbackPrefix: string, maxLen: number): string {
  const cleaned = raw
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');

  if (!cleaned) {
    return `${fallbackPrefix}-${shortHash(raw || fallbackPrefix, 6)}`.slice(0, maxLen);
  }
  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  const hash = shortHash(raw, 4);
  const headLen = Math.max(1, maxLen - hash.length - 1);
  const head = cleaned.slice(0, headLen).replace(/[-_]+$/g, '') || fallbackPrefix.slice(0, headLen);
  return `${head}-${hash}`.slice(0, maxLen);
}

/**
 * 生成短路径：`<rootDir>\<projectSlug>-<id短>\<taskShort>`。
 * 生成后立即校验严格位于 `rootDir` 内（防止 `..` 穿越与符号链接逃逸）。
 */
export function buildWorktreePath(input: {
  rootDir: string;
  projectId: string;
  projectSlug: string;
  taskId: string;
  taskShort: string;
}): string {
  const projSlug = sanitizeSegment(input.projectSlug, 'proj', 16);
  const projShortId = sanitizeSegment(input.projectId, 'id', 6);
  const projectDir = `${projSlug}-${projShortId}`;
  const taskDir = sanitizeSegment(input.taskShort || input.taskId, 'task', 20);
  const candidate = path.join(path.resolve(input.rootDir), projectDir, taskDir);
  return assertPathInsideRoot(candidate, input.rootDir);
}

function hasParentTraversal(rawPath: string): boolean {
  return rawPath.split(/[\\/]+/).some((seg) => seg === '..');
}

/**
 * 向上找到最近存在的祖先并做 `realpathSync`，再拼接未创建的尾段，
 * 即使叶子目录尚不存在也能拦截经由目录符号链接 / Junction 的逃逸。
 */
function resolveRealWithMissingTail(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const missingTail: string[] = [];
  let cursor = resolved;

  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    missingTail.unshift(path.basename(cursor));
    cursor = parent;
  }

  const realBase = fs.existsSync(cursor) ? fs.realpathSync(cursor) : cursor;
  return missingTail.length > 0 ? path.join(realBase, ...missingTail) : realBase;
}

function normalizeForCompare(p: string, platform: NodeJS.Platform = process.platform): string {
  const clean = p.replace(/[\\/]+$/, '');
  return platform === 'win32' ? clean.toLowerCase() : clean;
}

/**
 * 校验目标路径严格位于 `rootDir` 内部（禁止等同于 `rootDir` 本身、禁止 `..` 穿越与符号链接逃逸）。
 */
export function assertPathInsideRoot(targetPath: string, rootDir: string): string {
  if (!targetPath || typeof targetPath !== 'string' || targetPath.includes('\0')) {
    throw new WorktreePathSecurityError('worktree 路径非法或为空', String(targetPath), rootDir);
  }
  if (hasParentTraversal(targetPath)) {
    throw new WorktreePathSecurityError(`worktree 路径禁止包含 .. 穿越：${targetPath}`, targetPath, rootDir);
  }

  const resolvedRoot = path.resolve(rootDir);
  const realRoot = resolveRealWithMissingTail(resolvedRoot);
  const resolvedTarget = path.resolve(targetPath);
  const realTarget = resolveRealWithMissingTail(resolvedTarget);

  const normRoot = normalizeForCompare(realRoot);
  const normTarget = normalizeForCompare(realTarget);
  const expectedPrefix = `${normRoot}${path.sep}`;

  if (normTarget === normRoot || !normTarget.startsWith(expectedPrefix)) {
    throw new WorktreePathSecurityError(
      `worktree 路径越出根目录（${resolvedRoot}）：${resolvedTarget}`,
      resolvedTarget,
      resolvedRoot
    );
  }
  return resolvedTarget;
}

/**
 * 生成基础分支名：`nexus/<taskShort>-<slug>`，只保留字母、数字、`-` 与 `_`，总长度不超过 32 字符。
 */
export function buildBaseBranchName(taskShort: string, slug: string): string {
  const maxBodyLen = MAX_BRANCH_NAME_LENGTH - BRANCH_PREFIX.length;
  const cleanTask = sanitizeSegment(taskShort, 'task', 10);
  const remaining = Math.max(4, maxBodyLen - cleanTask.length - 1);
  const cleanSlug = sanitizeSegment(slug, 'work', remaining);
  let body = `${cleanTask}-${cleanSlug}`.replace(/-+/g, '-').replace(/^[-_]+|[-_]+$/g, '');
  if (body.length > maxBodyLen) {
    body = body.slice(0, maxBodyLen).replace(/[-_]+$/g, '');
  }
  if (!body) body = shortHash(`${taskShort}:${slug}`, 8);
  return `${BRANCH_PREFIX}${body}`;
}

/**
 * 若分支已存在，按 `-2`、`-3`……追加后缀，同时保持总长度 <= 32 字符。
 */
export async function resolveUniqueBranchName(
  taskShort: string,
  slug: string,
  exists: (branch: string) => Promise<boolean> | boolean
): Promise<string> {
  const base = buildBaseBranchName(taskShort, slug);
  if (!(await exists(base))) {
    return base;
  }
  const baseBody = base.slice(BRANCH_PREFIX.length);
  const maxBodyLen = MAX_BRANCH_NAME_LENGTH - BRANCH_PREFIX.length;

  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const tag = `-${suffix}`;
    const trimmed = baseBody.slice(0, Math.max(1, maxBodyLen - tag.length)).replace(/[-_]+$/g, '') || 't';
    const candidate = `${BRANCH_PREFIX}${trimmed}${tag}`;
    if (!(await exists(candidate))) {
      return candidate;
    }
  }
  throw new Error(`无法为 ${base} 分配不重复的分支名`);
}
