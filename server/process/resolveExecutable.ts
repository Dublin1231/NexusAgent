import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveWindowsCommand } from '../../scripts/lib/resolveWindowsCommand.mjs';
import { ExecutableResolutionError } from './errors';

export type ShimTarget =
  | { kind: 'exe'; path: string }
  | { kind: 'node-script'; path: string };

const resolvedCache = new Map<string, string>();

export function clearExecutableCache(): void {
  resolvedCache.clear();
}

function hasExeMagic(file: string): boolean {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(2);
      fs.readSync(fd, buf, 0, 2, 0);
      return buf[0] === 0x4d && buf[1] === 0x5a;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function assertNativeExe(file: string, origin: string): string {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new ExecutableResolutionError(`已安装但无法定位可执行文件：${file}（来源 ${origin}）`);
  }
  if (!hasExeMagic(file)) {
    throw new ExecutableResolutionError(
      `已安装但无法定位可执行文件：${file} 不是原生 PE 可执行文件（来源 ${origin}）`
    );
  }
  return path.resolve(file);
}

/** 解析 .cmd/.bat 中的实际调用目标（只做静态解析，不执行 shim）。 */
export function parseWindowsShim(content: string, shimDir: string): ShimTarget {
  const expand = (token: string): string => {
    const replaced = token.replace(/%~?dp0%/gi, shimDir.endsWith(path.sep) ? shimDir : shimDir + path.sep);
    return path.win32.normalize(path.win32.isAbsolute(replaced) ? replaced : path.win32.join(shimDir, replaced));
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^@?(echo|set|if|call|goto|title|rem|exit)\b/i.test(line) || line.startsWith(':')) continue;
    const tokens = (line.match(/"[^"]+"|[^\s&|<>]+/g) ?? []).map((t) => t.replace(/^"|"$/g, ''));
    const script = tokens.find((t) => /\.(?:c|m)?js$/i.test(t));
    if (script) return { kind: 'node-script', path: expand(script) };
    const exe = tokens.find((t) => /\.exe$/i.test(t));
    if (exe) return { kind: 'exe', path: expand(exe) };
  }
  throw new ExecutableResolutionError(`已安装但无法定位可执行文件：无法从 shim 内容解析目标（${shimDir}）`);
}

function findFilesNamed(root: string, fileName: string, maxDepth: number): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase() === fileName.toLowerCase()) {
        found.push(full);
      }
    }
  };
  walk(root, 0);
  return found;
}

function archScore(candidate: string, arch: string): number {
  const lower = candidate.toLowerCase();
  const hints = arch === 'arm64' ? ['arm64', 'aarch64'] : ['x64', 'x86_64'];
  return hints.some((hint) => lower.includes(hint)) ? 0 : 1;
}

/**
 * npm 的 .cmd 常把真实入口交给 node 脚本（如 @openai/codex/bin/codex.js），
 * 该脚本再按平台包定位原生 exe。这里按同样的目录布局静态查找，不执行脚本。
 */
function resolveNodeScriptNative(scriptPath: string): string {
  const scriptDir = path.dirname(scriptPath);
  const packageRoot = path.dirname(scriptDir);
  const exeName = path.basename(scriptPath).replace(/\.(?:c|m)?js$/i, '.exe');
  const roots = [
    path.join(packageRoot, 'vendor'),
    path.join(packageRoot, 'node_modules'),
    path.join(path.dirname(packageRoot), 'node_modules'),
  ];
  for (const root of roots) {
    const candidates = findFilesNamed(root, exeName, 7).sort(
      (a, b) => archScore(a, process.arch) - archScore(b, process.arch)
    );
    for (const candidate of candidates) {
      if (hasExeMagic(candidate)) return path.resolve(candidate);
    }
  }
  throw new ExecutableResolutionError(
    `已安装但无法定位可执行文件：node 脚本 ${scriptPath} 未找到对应原生 ${exeName}`
  );
}

function resolveFromFile(file: string): string {
  const ext = path.win32.extname(file).toLowerCase();
  if (ext === '.exe') return assertNativeExe(file, 'path');
  if (ext === '.cmd' || ext === '.bat') {
    const target = parseWindowsShim(fs.readFileSync(file, 'utf8'), path.win32.dirname(file));
    if (target.kind === 'exe') return assertNativeExe(target.path, file);
    return resolveNodeScriptNative(target.path);
  }
  throw new ExecutableResolutionError(
    `已安装但无法定位可执行文件：${file} 不是 .exe/.cmd/.bat（拒绝 shell 执行）`
  );
}

function whereOutput(command: string): string | null {
  try {
    return execFileSync('where.exe', [command], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10_000,
    });
  } catch {
    return null;
  }
}

function resolvePosix(command: string): string {
  if (command.includes('/')) {
    const file = path.resolve(command);
    if (!fs.existsSync(file)) {
      throw new ExecutableResolutionError(`已安装但无法定位可执行文件：${file}`);
    }
    return fs.realpathSync(file);
  }
  try {
    return execFileSync('which', [command], { encoding: 'utf8', timeout: 10_000 }).trim();
  } catch {
    throw new ExecutableResolutionError(`已安装但无法定位可执行文件：PATH 中未找到 ${command}`);
  }
}

/**
 * `command` 可以是命令名（走 where/PATH）或明确的 shim/exe 路径。
 * 解析结果缓存；失败抛 ExecutableResolutionError，绝不返回需要 shell 的路径。
 */
export function resolveNativeExecutable(
  command: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform !== 'win32') return resolvePosix(command);
  const cacheKey = command.trim().toLowerCase();
  const cached = resolvedCache.get(cacheKey);
  if (cached) return cached;

  let entry: string;
  const looksLikePath = /[\\/]/.test(command) || /\.(exe|cmd|bat|ps1)$/i.test(command);
  if (looksLikePath) {
    entry = path.win32.resolve(command);
    if (!fs.existsSync(entry)) {
      throw new ExecutableResolutionError(`已安装但无法定位可执行文件：${entry}`);
    }
  } else {
    const output = whereOutput(command);
    const best = output ? resolveWindowsCommand(output) : null;
    if (!best) {
      throw new ExecutableResolutionError(`已安装但无法定位可执行文件：PATH 中未找到 ${command}`);
    }
    entry = best;
  }

  const resolved = resolveFromFile(entry);
  resolvedCache.set(cacheKey, resolved);
  return resolved;
}
