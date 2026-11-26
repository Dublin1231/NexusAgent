import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ProjectItem } from '../types/platform';

export interface FsDirectoryEntry {
  name: string;
  path: string;
  type: 'dir';
  isGit: boolean;
  branch?: string | null;
  restricted?: boolean;
  hasChildren?: boolean;
}

export interface FsListResponseData {
  path: string;
  parent: string | null;
  /** 兼容旧前端字段别名 */
  currentPath: string;
  parentPath: string | null;
  entries: FsDirectoryEntry[];
  truncated: boolean;
  isDemoData: boolean;
}

export interface OpenLocalProjectResponseData {
  id: string;
  name: string;
  path: string;
  branch: string;
  isGit: boolean;
  directory_path: string;
  project: ProjectItem;
  warning?: string;
  isDemoData: boolean;
}

export interface LocalFsError {
  httpStatus: number;
  code: number;
  message: string;
  errors: { field: string; rule: string; message: string }[];
}

export const LOCAL_FS_ERROR_CODE = {
  INVALID_OR_NOT_DIR: 40002,
  FORBIDDEN: 40300,
  NOT_FOUND: 40400,
} as const;

export const MAX_FS_LIST_ENTRIES = 500;

/**
 * 默认回环地址：只监听 127.0.0.1，不暴露到 0.0.0.0。
 * 仅在云端预览容器显式设置 NEXUS_BIND_HOST / K_SERVICE 时允许容器反向代理接入。
 */
export function getLocalBindHost(env: Record<string, string | undefined> = process.env): string {
  if (env.NEXUS_BIND_HOST) return env.NEXUS_BIND_HOST;
  if (env.K_SERVICE || env.AISTUDIO_CLOUD_PREVIEW === '1') return '0.0.0.0';
  return '127.0.0.1';
}

export interface RequestSecurityCheckInput {
  host?: string;
  origin?: string;
  token?: string;
  expectedToken: string;
  fsMode?: 'real' | 'demo';
  /** 仅允许在 fsMode === 'demo' 且显式开启云预览时生效；real 模式下恒定忽略 */
  allowSameOriginPreview?: boolean;
}

export interface RequestSecurityCheckResult {
  ok: boolean;
  httpStatus?: number;
  code?: number;
  reason?: string;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function extractHostname(hostHeader?: string): string {
  if (!hostHeader) return '';
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end >= 0 ? trimmed.slice(0, end + 1) : trimmed;
  }
  return trimmed.split(':')[0] || '';
}

function timingSafeTokenEquals(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return undefined;
}

/**
 * 判断页面文档请求（HTML 下发令牌）是否允许携带本地访问令牌
 * real 模式下严格限制回环 Host，防止 DNS 重绑定通过伪造 Host 获取文档内嵌令牌或 Cookie
 */
export function isAllowedDocumentHost(options: {
  host?: string;
  fsMode?: 'real' | 'demo';
  allowSameOriginPreview?: boolean;
}): boolean {
  const fsMode = options.fsMode ?? 'real';
  const hostName = extractHostname(options.host);
  if (LOOPBACK_HOSTS.has(hostName)) return true;
  if (fsMode === 'demo' && options.allowSameOriginPreview) {
    return Boolean(hostName);
  }
  return false;
}

/**
 * 校验本地令牌、Host 与 Origin，拦截 DNS 重绑定与其他网页跨站访问本机目录接口：
 * - real 模式下：Host 必须为 127.0.0.1 / localhost / [::1]，一律忽略 allowSameOriginPreview
 * - 令牌必须与服务端本次启动生成的随机令牌匹配（constant-time 比较）
 * - Origin 缺失时允许（同源无 Origin 请求）；若携带 Origin 则必须与 Host 同源（且 real 模式下必须为回环）
 */
export function validateLocalRequestSecurity(
  input: RequestSecurityCheckInput
): RequestSecurityCheckResult {
  const {
    host,
    origin,
    token,
    expectedToken,
    fsMode = 'real',
    allowSameOriginPreview = false,
  } = input;

  const effectiveCloudPreview = fsMode === 'demo' && Boolean(allowSameOriginPreview);
  const hostName = extractHostname(host);
  const isLoopbackHost = LOOPBACK_HOSTS.has(hostName);

  // 1. 先校验 Host（real 模式下任何非回环 Host 一律 403，彻底封堵 DNS 重绑定）
  if (!isLoopbackHost && !effectiveCloudPreview) {
    return {
      ok: false,
      httpStatus: 403,
      code: LOCAL_FS_ERROR_CODE.FORBIDDEN,
      reason: `拒绝非本机回环 Host 访问：${host || 'unknown'}`,
    };
  }

  // 2. 校验 Origin（缺失允许；存在时必须与当前 Host 同源，且非云预览时必须是回环）
  if (origin) {
    try {
      const originUrl = new URL(origin);
      const originHost = originUrl.hostname.toLowerCase();
      const originFullHost = originUrl.host.toLowerCase();
      const normalizedHost = (host || '').trim().toLowerCase();

      const originIsLoopback =
        LOOPBACK_HOSTS.has(originHost) || originHost === '::1';
      const originMatchesHost = Boolean(normalizedHost) && originFullHost === normalizedHost;

      if (!originMatchesHost) {
        return {
          ok: false,
          httpStatus: 403,
          code: LOCAL_FS_ERROR_CODE.FORBIDDEN,
          reason: `拒绝跨源 Origin 请求：${origin}（Host: ${host || 'unknown'}）`,
        };
      }

      if (!effectiveCloudPreview && !originIsLoopback) {
        return {
          ok: false,
          httpStatus: 403,
          code: LOCAL_FS_ERROR_CODE.FORBIDDEN,
          reason: `拒绝非本机回环 Origin 请求：${origin}`,
        };
      }
    } catch {
      return {
        ok: false,
        httpStatus: 403,
        code: LOCAL_FS_ERROR_CODE.FORBIDDEN,
        reason: `Origin 格式无效：${origin}`,
      };
    }
  }

  // 3. 校验会话令牌（支持 Header X-Nexus-Local-Token 或 HttpOnly SameSite=Strict Cookie）
  if (!timingSafeTokenEquals(token, expectedToken)) {
    return {
      ok: false,
      httpStatus: 401,
      code: 40100,
      reason: '缺少或无效的本地访问令牌',
    };
  }

  return { ok: true };
}

/**
 * 跨平台路径规范化：兼容 Windows 盘符与反斜杠（如 H:\项目\NexusAgent、C:\）、中文与空格、POSIX 路径
 */
export function isWindowsStylePath(rawPath: string): boolean {
  return /^[A-Za-z]:([\\/]|$)/.test((rawPath || '').trim());
}

export function normalizeFsPath(rawPath: string): string {
  const trimmed = (rawPath || '').trim();
  if (!trimmed) return '';

  if (isWindowsStylePath(trimmed)) {
    const drive = trimmed[0].toUpperCase();
    const rest = trimmed.slice(2).replace(/[\\/]+/g, '\\');
    const normalizedRest = path.win32.normalize(rest || '\\');
    let full = `${drive}:${normalizedRest.startsWith('\\') ? normalizedRest : `\\${normalizedRest}`}`;
    if (full.length > 3 && full.endsWith('\\')) {
      full = full.replace(/\\+$/, '');
    }
    return full;
  }

  const unified = trimmed.replace(/\\/g, '/');
  const norm = path.posix.normalize(unified);
  if (norm.length > 1 && norm.endsWith('/')) {
    return norm.replace(/\/+$/, '');
  }
  return norm;
}

export function getParentFsPath(normalizedPath: string): string | null {
  if (!normalizedPath) return null;
  if (isWindowsStylePath(normalizedPath)) {
    if (/^[A-Za-z]:\\$/.test(normalizedPath)) {
      return 'DRIVES://';
    }
    const parent = path.win32.dirname(normalizedPath);
    return parent === normalizedPath ? 'DRIVES://' : parent;
  }
  if (normalizedPath === '/') return null;
  const parent = path.posix.dirname(normalizedPath);
  return parent || '/';
}

export function getPathBaseName(normalizedPath: string): string {
  if (isWindowsStylePath(normalizedPath)) {
    if (/^[A-Za-z]:\\$/.test(normalizedPath)) return normalizedPath;
    return path.win32.basename(normalizedPath) || normalizedPath;
  }
  if (normalizedPath === '/') return '/';
  return path.posix.basename(normalizedPath) || normalizedPath;
}

/**
 * 直接读取 .git/HEAD（支持 .git 文件中的 gitdir: 指针，例如 worktree），不启动 shell 子进程
 */
export async function detectGitInfo(dirPath: string): Promise<{ isGit: boolean; branch: string }> {
  try {
    const dotGitPath = path.join(dirPath, '.git');
    const stat = await fs.promises.stat(dotGitPath);
    let gitDir = dotGitPath;

    if (stat.isFile()) {
      const content = await fs.promises.readFile(dotGitPath, 'utf8');
      const match = content.match(/^gitdir:\s*(.+)$/m);
      if (!match) {
        return { isGit: false, branch: '无 Git' };
      }
      const rawTarget = match[1].trim();
      gitDir = path.isAbsolute(rawTarget) ? rawTarget : path.resolve(dirPath, rawTarget);
    } else if (!stat.isDirectory()) {
      return { isGit: false, branch: '无 Git' };
    }

    const headPath = path.join(gitDir, 'HEAD');
    const headContent = (await fs.promises.readFile(headPath, 'utf8')).trim();
    if (headContent.startsWith('ref:')) {
      const ref = headContent.slice(4).trim();
      const branch = ref.replace(/^refs\/heads\//, '');
      return { isGit: true, branch: branch || 'HEAD' };
    }
    if (/^[0-9a-f]{7,40}$/i.test(headContent)) {
      return { isGit: true, branch: `detached@${headContent.slice(0, 7)}` };
    }
    return { isGit: true, branch: 'main' };
  } catch {
    return { isGit: false, branch: '无 Git' };
  }
}

/**
 * 校验 realpath 是否落在 allowedRoots 白名单之内（防符号链接逃逸）
 */
export async function assertWithinAllowedRoots(
  targetPath: string,
  allowedRoots?: string[]
): Promise<string> {
  let realTarget: string;
  try {
    realTarget = await fs.promises.realpath(targetPath);
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      throw {
        httpStatus: 404,
        code: LOCAL_FS_ERROR_CODE.NOT_FOUND,
        message: `路径不存在：${targetPath}`,
        errors: [{ field: 'path', rule: 'exists', message: '目标目录不存在，请检查路径拼写' }],
      } as LocalFsError;
    }
    if (err?.code === 'EACCES' || err?.code === 'EPERM') {
      throw {
        httpStatus: 403,
        code: LOCAL_FS_ERROR_CODE.FORBIDDEN,
        message: `无权限访问路径：${targetPath}`,
        errors: [{ field: 'path', rule: 'permission', message: '当前系统用户无权访问该路径' }],
      } as LocalFsError;
    }
    throw {
      httpStatus: 400,
      code: LOCAL_FS_ERROR_CODE.INVALID_OR_NOT_DIR,
      message: `无法解析路径：${targetPath}`,
      errors: [{ field: 'path', rule: 'invalid', message: err?.message || '路径无效' }],
    } as LocalFsError;
  }

  if (allowedRoots && allowedRoots.length > 0) {
    const resolvedRoots = await Promise.all(
      allowedRoots.map(async (root) => {
        try {
          return await fs.promises.realpath(root);
        } catch {
          return path.resolve(root);
        }
      })
    );

    const allowed = resolvedRoots.some((root) => {
      const rel = path.relative(root, realTarget);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    });

    if (!allowed) {
      throw {
        httpStatus: 403,
        code: LOCAL_FS_ERROR_CODE.FORBIDDEN,
        message: `无权限访问允许目录之外的路径：${targetPath}`,
        errors: [
          {
            field: 'path',
            rule: 'allowed_roots',
            message: '目标路径（或符号链接解析后的真实路径）不在 allowedRoots 白名单内',
          },
        ],
      } as LocalFsError;
    }
  }

  return realTarget;
}

// ============================================================================
// 演示目录树（阶段 1 浏览器预览演示数据，兼容 Windows 盘符与 POSIX 路径）
// ============================================================================

export const DEMO_FS_TREE: Record<string, FsDirectoryEntry[]> = {
  'DRIVES://': [
    { name: 'C:\\', path: 'C:\\', type: 'dir', isGit: false, hasChildren: true },
    { name: 'D:\\', path: 'D:\\', type: 'dir', isGit: false, hasChildren: true },
    { name: 'H:\\', path: 'H:\\', type: 'dir', isGit: false, hasChildren: true },
    { name: '/Users/alex/Projects', path: '/Users/alex/Projects', type: 'dir', isGit: false, hasChildren: true },
    { name: '/workspace', path: '/workspace', type: 'dir', isGit: false, hasChildren: true },
  ],
  'C:\\': [
    { name: 'Users', path: 'C:\\Users', type: 'dir', isGit: false, hasChildren: true },
    { name: 'Windows', path: 'C:\\Windows', type: 'dir', isGit: false, restricted: true, hasChildren: false },
  ],
  'C:\\Users': [
    { name: 'alex', path: 'C:\\Users\\alex', type: 'dir', isGit: false, hasChildren: true },
  ],
  'C:\\Users\\alex': [
    { name: 'Projects', path: 'C:\\Users\\alex\\Projects', type: 'dir', isGit: false, hasChildren: true },
  ],
  'C:\\Users\\alex\\Projects': [
    { name: 'desktop-agent', path: 'C:\\Users\\alex\\Projects\\desktop-agent', type: 'dir', isGit: true, branch: 'main', hasChildren: false },
  ],
  'D:\\': [
    { name: 'Workspace', path: 'D:\\Workspace', type: 'dir', isGit: false, hasChildren: true },
  ],
  'D:\\Workspace': [
    { name: 'billing-gateway', path: 'D:\\Workspace\\billing-gateway', type: 'dir', isGit: true, branch: 'main', hasChildren: false },
  ],
  'H:\\': [
    { name: '项目', path: 'H:\\项目', type: 'dir', isGit: false, hasChildren: true },
    { name: '资料归档', path: 'H:\\资料归档', type: 'dir', isGit: false, hasChildren: false },
  ],
  'H:\\项目': [
    { name: 'NexusAgent', path: 'H:\\项目\\NexusAgent', type: 'dir', isGit: true, branch: 'feat/goal-first', hasChildren: true },
    { name: '客户运营手册', path: 'H:\\项目\\客户运营手册', type: 'dir', isGit: false, branch: null, hasChildren: false },
  ],
  'H:\\项目\\NexusAgent': [
    { name: 'src', path: 'H:\\项目\\NexusAgent\\src', type: 'dir', isGit: false, hasChildren: false },
    { name: 'public', path: 'H:\\项目\\NexusAgent\\public', type: 'dir', isGit: false, hasChildren: false },
  ],
  '/': [
    { name: 'Users', path: '/Users', type: 'dir', isGit: false, hasChildren: true },
    { name: 'workspace', path: '/workspace', type: 'dir', isGit: false, hasChildren: true },
    { name: 'root', path: '/root', type: 'dir', isGit: false, restricted: true, hasChildren: false },
  ],
  '/Users': [
    { name: 'alex', path: '/Users/alex', type: 'dir', isGit: false, hasChildren: true },
  ],
  '/Users/alex': [
    { name: 'Projects', path: '/Users/alex/Projects', type: 'dir', isGit: false, hasChildren: true },
    { name: 'Documents', path: '/Users/alex/Documents', type: 'dir', isGit: false, hasChildren: true },
    { name: 'private-restricted', path: '/Users/alex/private-restricted', type: 'dir', isGit: false, restricted: true },
  ],
  '/Users/alex/Projects': [
    { name: 'nexus-workbench', path: '/Users/alex/Projects/nexus-workbench', type: 'dir', isGit: true, branch: 'feat/codex-shell', hasChildren: true },
    { name: 'billing-gateway', path: '/Users/alex/Projects/billing-gateway', type: 'dir', isGit: true, branch: 'main', hasChildren: true },
    { name: 'scratch-notes', path: '/Users/alex/Projects/scratch-notes', type: 'dir', isGit: false, branch: null, hasChildren: true },
  ],
  '/Users/alex/Projects/nexus-workbench': [
    { name: 'src', path: '/Users/alex/Projects/nexus-workbench/src', type: 'dir', isGit: false, hasChildren: false },
  ],
  '/Users/alex/Projects/billing-gateway': [
    { name: 'cmd', path: '/Users/alex/Projects/billing-gateway/cmd', type: 'dir', isGit: false, hasChildren: false },
  ],
  '/Users/alex/Projects/scratch-notes': [],
  '/Users/alex/Documents': [
    { name: 'specs-draft', path: '/Users/alex/Documents/specs-draft', type: 'dir', isGit: false, branch: null, hasChildren: false },
  ],
  '/workspace': [
    { name: 'ai-company', path: '/workspace/ai-company', type: 'dir', isGit: true, branch: 'main', hasChildren: true },
    { name: 'apk_analysis', path: '/workspace/apk_analysis', type: 'dir', isGit: true, branch: 'main', hasChildren: false },
    { name: 'kith-space', path: '/workspace/kith-space', type: 'dir', isGit: true, branch: 'main', hasChildren: false },
    { name: 'dashi-taskboard', path: '/workspace/dashi-taskboard', type: 'dir', isGit: true, branch: 'main', hasChildren: false },
  ],
  '/workspace/ai-company': [
    { name: 'src', path: '/workspace/ai-company/src', type: 'dir', isGit: false, hasChildren: false },
    { name: 'config', path: '/workspace/ai-company/config', type: 'dir', isGit: false, hasChildren: false },
  ],
};

const DEMO_FILES = new Set([
  '/Users/alex/.zshrc',
  '/Users/alex/Projects/README.md',
  'H:\\项目\\NexusAgent\\package.json',
]);

function findDemoNode(normalized: string): FsDirectoryEntry | null {
  if (normalized === 'DRIVES://') {
    return { name: '此电脑 / 盘符与根目录', path: 'DRIVES://', type: 'dir', isGit: false, hasChildren: true };
  }
  if (normalized === '/') {
    return { name: '/', path: '/', type: 'dir', isGit: false, hasChildren: true };
  }
  for (const entries of Object.values(DEMO_FS_TREE)) {
    const hit = entries.find((e) => e.path === normalized);
    if (hit) return hit;
  }
  return null;
}

export function listDemoDirectory(
  rawPath?: string,
  platformHint?: 'win32' | 'posix'
): FsListResponseData {
  const defaultPath = platformHint === 'win32' ? 'H:\\项目' : '/Users/alex/Projects';
  const target =
    !rawPath || !rawPath.trim()
      ? defaultPath
      : rawPath.trim() === 'DRIVES://'
      ? 'DRIVES://'
      : normalizeFsPath(rawPath);

  if (DEMO_FILES.has(target)) {
    throw {
      httpStatus: 400,
      code: LOCAL_FS_ERROR_CODE.INVALID_OR_NOT_DIR,
      message: `目标路径不是目录：${target}`,
      errors: [{ field: 'path', rule: 'directory', message: '请选择文件夹而不是单个文件' }],
    } as LocalFsError;
  }

  const node = findDemoNode(target);
  if (!node) {
    throw {
      httpStatus: 404,
      code: LOCAL_FS_ERROR_CODE.NOT_FOUND,
      message: `路径不存在：${target}`,
      errors: [{ field: 'path', rule: 'exists', message: '目标目录不存在，请检查路径拼写' }],
    } as LocalFsError;
  }

  if (node.restricted) {
    throw {
      httpStatus: 403,
      code: LOCAL_FS_ERROR_CODE.FORBIDDEN,
      message: `无权限访问目录：${target}`,
      errors: [{ field: 'path', rule: 'permission', message: '当前本机服务无权读取该系统目录' }],
    } as LocalFsError;
  }

  let rawEntries = DEMO_FS_TREE[target] || [];
  if (target === 'DRIVES://' && platformHint === 'win32') {
    rawEntries = rawEntries.filter((e) => /^[A-Za-z]:\\$/.test(e.path));
  }
  const entries = rawEntries
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const parent = target === 'DRIVES://' ? null : target === '/' ? 'DRIVES://' : getParentFsPath(target);

  return {
    path: target,
    parent,
    currentPath: target,
    parentPath: parent,
    entries,
    truncated: false,
    isDemoData: true,
  };
}

/**
 * 真实本地文件系统目录列举（阶段 4）：
 * - path 为空时：Windows 返回盘符列表，macOS/Linux 返回用户主目录
 * - 仅返回子目录、默认隐藏以点开头的目录、最多 500 项按名称排序并置 truncated=true
 */
export async function listRealLocalDirectory(options: {
  rawPath?: string;
  allowedRoots?: string[];
  maxEntries?: number;
  platform?: NodeJS.Platform;
}): Promise<FsListResponseData> {
  const platform = options.platform || process.platform;
  const maxEntries = options.maxEntries ?? MAX_FS_LIST_ENTRIES;
  const trimmed = (options.rawPath || '').trim();

  if (!trimmed) {
    if (platform === 'win32') {
      const drives: FsDirectoryEntry[] = [];
      for (let code = 65; code <= 90; code++) {
        const driveRoot = `${String.fromCharCode(code)}:\\`;
        try {
          await fs.promises.access(driveRoot, fs.constants.R_OK);
          drives.push({ name: driveRoot, path: driveRoot, type: 'dir', isGit: false, hasChildren: true });
        } catch {
          // skip unavailable drive
        }
      }
      return {
        path: 'DRIVES://',
        parent: null,
        currentPath: 'DRIVES://',
        parentPath: null,
        entries: drives,
        truncated: false,
        isDemoData: false,
      };
    }
    const homeDir = options.allowedRoots?.[0] || os.homedir();
    return listRealLocalDirectory({ ...options, rawPath: homeDir });
  }

  const normalized = normalizeFsPath(trimmed);
  const realPath = await assertWithinAllowedRoots(normalized, options.allowedRoots);

  const stat = await fs.promises.stat(realPath);
  if (!stat.isDirectory()) {
    throw {
      httpStatus: 400,
      code: LOCAL_FS_ERROR_CODE.INVALID_OR_NOT_DIR,
      message: `目标路径不是目录：${normalized}`,
      errors: [{ field: 'path', rule: 'directory', message: '目标路径是一个文件，请选择文件夹' }],
    } as LocalFsError;
  }

  let dirents: fs.Dirent[];
  try {
    dirents = await fs.promises.readdir(realPath, { withFileTypes: true });
  } catch (err: any) {
    throw {
      httpStatus: 403,
      code: LOCAL_FS_ERROR_CODE.FORBIDDEN,
      message: `无权限读取目录：${normalized}`,
      errors: [{ field: 'path', rule: 'permission', message: err?.message || '无目录读取权限' }],
    } as LocalFsError;
  }

  const dirCandidates: { name: string; fullPath: string }[] = [];
  for (const dirent of dirents) {
    if (dirent.name.startsWith('.')) continue;
    const fullPath = path.join(realPath, dirent.name);
    let isDir = dirent.isDirectory();
    if (!isDir && dirent.isSymbolicLink()) {
      try {
        const targetStat = await fs.promises.stat(fullPath);
        isDir = targetStat.isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (isDir) {
      dirCandidates.push({ name: dirent.name, fullPath });
    }
  }

  dirCandidates.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const truncated = dirCandidates.length > maxEntries;
  const sliced = dirCandidates.slice(0, maxEntries);

  const entries: FsDirectoryEntry[] = await Promise.all(
    sliced.map(async (item) => {
      const gitInfo = await detectGitInfo(item.fullPath);
      return {
        name: item.name,
        path: item.fullPath,
        type: 'dir' as const,
        isGit: gitInfo.isGit,
        branch: gitInfo.isGit ? gitInfo.branch : null,
        hasChildren: true,
      };
    })
  );

  const parent = getParentFsPath(realPath);
  return {
    path: realPath,
    parent,
    currentPath: realPath,
    parentPath: parent,
    entries,
    truncated,
    isDemoData: false,
  };
}

/**
 * 打开本地项目目录（真实模式，供阶段 4 后端接口与单测直接调用）
 */
export async function openRealLocalProject(options: {
  rawPath: string;
  projectsStore: ProjectItem[];
  allowedRoots?: string[];
}): Promise<OpenLocalProjectResponseData> {
  const trimmed = (options.rawPath || '').trim();
  if (!trimmed || (!trimmed.startsWith('/') && !isWindowsStylePath(trimmed))) {
    throw {
      httpStatus: 400,
      code: LOCAL_FS_ERROR_CODE.INVALID_OR_NOT_DIR,
      message: '请输入完整的本地绝对目录路径',
      errors: [{ field: 'path', rule: 'absolute_path', message: '路径必须是绝对目录路径' }],
    } as LocalFsError;
  }

  const normalized = normalizeFsPath(trimmed);
  const realPath = await assertWithinAllowedRoots(normalized, options.allowedRoots);

  const stat = await fs.promises.stat(realPath);
  if (!stat.isDirectory()) {
    throw {
      httpStatus: 400,
      code: LOCAL_FS_ERROR_CODE.INVALID_OR_NOT_DIR,
      message: `目标路径不是目录：${normalized}`,
      errors: [{ field: 'path', rule: 'directory', message: '请选择文件夹路径而非单个文件' }],
    } as LocalFsError;
  }

  // 检查是否可读
  try {
    await fs.promises.access(realPath, fs.constants.R_OK);
  } catch {
    throw {
      httpStatus: 403,
      code: LOCAL_FS_ERROR_CODE.FORBIDDEN,
      message: `无权限读取目录：${normalized}`,
      errors: [{ field: 'path', rule: 'permission', message: '当前系统用户没有读取该目录的权限' }],
    } as LocalFsError;
  }

  const existing = options.projectsStore.find(
    (p) => (p.directory_path || p.directory) === realPath || p.directory === normalized
  );
  if (existing) {
    return {
      id: existing.id,
      name: existing.name,
      path: existing.directory_path || existing.directory,
      branch: existing.branch,
      isGit: existing.isGit ?? true,
      directory_path: existing.directory_path || existing.directory,
      project: existing,
      warning: existing.isGit === false ? '该目录尚未初始化 Git 仓库，隔离工作树功能将不可用' : undefined,
      isDemoData: false,
    };
  }

  const gitInfo = await detectGitInfo(realPath);
  const name = getPathBaseName(realPath);
  const created: ProjectItem = {
    id: `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    status: '正常运行',
    branch: gitInfo.isGit ? gitInfo.branch : '无 Git',
    commit: gitInfo.isGit ? 'HEAD' : 'local',
    candidateBranch: gitInfo.isGit ? gitInfo.branch : '无 Git',
    candidateCommit: gitInfo.isGit ? 'HEAD' : 'local',
    updatedAt: '刚刚',
    directory: realPath,
    directory_path: realPath,
    isGit: gitInfo.isGit,
  };
  options.projectsStore.unshift(created);

  return {
    id: created.id,
    name: created.name,
    path: realPath,
    branch: created.branch,
    isGit: gitInfo.isGit,
    directory_path: realPath,
    project: created,
    warning: !gitInfo.isGit ? '该目录尚未初始化 Git 仓库，仍可打开但隔离工作树不可用' : undefined,
    isDemoData: false,
  };
}

export function openDemoLocalProject(options: {
  rawPath: string;
  projectsStore: ProjectItem[];
}): OpenLocalProjectResponseData {
  const trimmed = (options.rawPath || '').trim();
  if (!trimmed || (!trimmed.startsWith('/') && !isWindowsStylePath(trimmed))) {
    throw {
      httpStatus: 400,
      code: LOCAL_FS_ERROR_CODE.INVALID_OR_NOT_DIR,
      message: '请输入完整的目录路径（如 /Users/alex/Projects 或 H:\\项目\\NexusAgent）',
      errors: [{ field: 'path', rule: 'absolute_path', message: '路径格式不合法，请输入绝对路径' }],
    } as LocalFsError;
  }

  const normalized = normalizeFsPath(trimmed);
  if (DEMO_FILES.has(normalized)) {
    throw {
      httpStatus: 400,
      code: LOCAL_FS_ERROR_CODE.INVALID_OR_NOT_DIR,
      message: `目标路径不是目录：${normalized}`,
      errors: [{ field: 'path', rule: 'directory', message: '请选择文件夹路径而非文件' }],
    } as LocalFsError;
  }

  const node = findDemoNode(normalized);
  if (node?.restricted || normalized.startsWith('/root') || normalized.includes('restricted') || normalized === 'C:\\Windows') {
    throw {
      httpStatus: 403,
      code: LOCAL_FS_ERROR_CODE.FORBIDDEN,
      message: `无权限读取目录：${normalized}`,
      errors: [{ field: 'path', rule: 'permission', message: '没有读取该本地目录的权限' }],
    } as LocalFsError;
  }

  if (!node) {
    throw {
      httpStatus: 404,
      code: LOCAL_FS_ERROR_CODE.NOT_FOUND,
      message: `路径不存在：${normalized}`,
      errors: [
        {
          field: 'path',
          rule: 'exists',
          message: '目标目录不存在（当前为演示目录树，可选 /Users/alex/Projects、/workspace 或 H:\\项目\\NexusAgent）',
        },
      ],
    } as LocalFsError;
  }

  const existing = options.projectsStore.find(
    (p) => (p.directory_path || p.directory) === normalized
  );
  if (existing) {
    return {
      id: existing.id,
      name: existing.name,
      path: normalized,
      branch: existing.branch,
      isGit: existing.isGit ?? true,
      directory_path: normalized,
      project: existing,
      warning: existing.isGit === false ? '该目录尚未初始化 Git 仓库，隔离工作树功能将不可用' : undefined,
      isDemoData: true,
    };
  }

  const isGit = node.isGit ?? false;
  const branch = isGit ? node.branch || 'main' : '无 Git';
  const name = getPathBaseName(normalized);
  const created: ProjectItem = {
    id: `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    status: '正常运行',
    branch,
    commit: isGit ? 'HEAD' : 'local',
    candidateBranch: branch,
    candidateCommit: isGit ? 'HEAD' : 'local',
    updatedAt: '刚刚',
    directory: normalized,
    directory_path: normalized,
    isGit,
  };
  options.projectsStore.unshift(created);

  return {
    id: created.id,
    name: created.name,
    path: normalized,
    branch,
    isGit,
    directory_path: normalized,
    project: created,
    warning: !isGit ? '该目录尚未初始化 Git 仓库，仍可打开但隔离工作树不可用' : undefined,
    isDemoData: true,
  };
}
