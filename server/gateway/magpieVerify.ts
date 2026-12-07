import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MANIFEST_FILENAME = 'SHA256SUMS';
const MANIFEST_LINE = /^([0-9a-fA-F]{64})  (.+)$/;

export type MagpieVerifyIssueCode =
  | 'RESOURCE_DIR_MISSING'
  | 'RESOURCE_DIR_NOT_DIRECTORY'
  | 'RESOURCE_DIR_UNREADABLE'
  | 'MANIFEST_MISSING'
  | 'MANIFEST_UNREADABLE'
  | 'MANIFEST_EMPTY'
  | 'MANIFEST_INVALID_LINE'
  | 'MANIFEST_INVALID_PATH'
  | 'MANIFEST_DUPLICATE_ENTRY'
  | 'FILE_MISSING'
  | 'FILE_NOT_REGULAR'
  | 'CHECKSUM_MISMATCH'
  | 'UNEXPECTED_FILE'
  | 'FILE_UNREADABLE';

export interface MagpieVerifyIssue {
  code: MagpieVerifyIssueCode;
  detail: string;
  file?: string;
  line?: number;
  expected?: string;
  actual?: string;
}

export interface MagpieVerifyResult {
  resourceDir: string;
  verifiedFiles: string[];
}

export class MagpieVerifyError extends Error {
  readonly code = 'MAGPIE_VERIFY_FAILED';
  readonly resourceDir: string;
  readonly issues: MagpieVerifyIssue[];

  constructor(resourceDir: string, issues: MagpieVerifyIssue[]) {
    super(
      `Magpie 资源校验失败（${resourceDir}）：\n` +
        issues.map((issue) => `- [${issue.code}] ${issue.detail}`).join('\n')
    );
    this.name = 'MagpieVerifyError';
    this.resourceDir = resourceDir;
    this.issues = issues;
  }
}

interface ManifestEntry {
  name: string;
  expected: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeManifestName(raw: string): string | null {
  const portable = raw.replace(/\\/g, '/');
  if (!portable || portable.includes('\0') || portable.startsWith('/') || /^[A-Za-z]:/.test(portable)) {
    return null;
  }
  const segments = portable.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    return null;
  }
  return segments.join('/');
}

function parseManifest(text: string): { entries: ManifestEntry[]; issues: MagpieVerifyIssue[] } {
  const entries = new Map<string, ManifestEntry>();
  const issues: MagpieVerifyIssue[] = [];

  text.split('\n').forEach((rawLine, index) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line) return;
    const lineNumber = index + 1;
    const match = MANIFEST_LINE.exec(line);
    if (!match) {
      issues.push({
        code: 'MANIFEST_INVALID_LINE',
        line: lineNumber,
        detail: `第 ${lineNumber} 行格式非法，应为 "<64 位 hex sha256>  <相对文件名>"：${line}`,
      });
      return;
    }

    const name = normalizeManifestName(match[2]);
    if (!name) {
      issues.push({
        code: 'MANIFEST_INVALID_PATH',
        line: lineNumber,
        file: match[2],
        detail: `第 ${lineNumber} 行登记了非法或越界的相对路径：${match[2]}`,
      });
      return;
    }

    if (entries.has(name)) {
      issues.push({
        code: 'MANIFEST_DUPLICATE_ENTRY',
        line: lineNumber,
        file: name,
        detail: `第 ${lineNumber} 行重复登记文件：${name}`,
      });
      return;
    }

    entries.set(name, { name, expected: match[1].toLowerCase() });
  });

  return { entries: [...entries.values()], issues };
}

async function collectFiles(rootDir: string): Promise<string[]> {
  const files: string[] = [];

  const walk = async (absDir: string, relDir: string): Promise<void> => {
    const dirents = await fs.promises.readdir(absDir, { withFileTypes: true });
    for (const dirent of dirents) {
      const relPath = relDir ? `${relDir}/${dirent.name}` : dirent.name;
      const absPath = path.join(absDir, dirent.name);
      if (dirent.isDirectory()) {
        await walk(absPath, relPath);
      } else {
        files.push(relPath);
      }
    }
  };

  await walk(rootDir, '');
  return files.sort();
}

async function sha256File(filePath: string): Promise<string> {
  return await new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * 校验 Magpie 资源目录：SHA256SUMS 登记的文件必须全部存在且哈希一致，
 * 目录内除 SHA256SUMS 外不得出现未登记文件。
 */
export async function verifyMagpieResources(resourceDir: string): Promise<MagpieVerifyResult> {
  const rootDir = path.resolve(resourceDir);

  let rootStat: fs.Stats;
  try {
    rootStat = await fs.promises.stat(rootDir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new MagpieVerifyError(rootDir, [
      {
        code: code === 'ENOENT' ? 'RESOURCE_DIR_MISSING' : 'RESOURCE_DIR_UNREADABLE',
        detail: `无法读取资源目录：${errorMessage(error)}`,
      },
    ]);
  }
  if (!rootStat.isDirectory()) {
    throw new MagpieVerifyError(rootDir, [
      { code: 'RESOURCE_DIR_NOT_DIRECTORY', detail: '资源路径不是目录' },
    ]);
  }

  let manifestBytes: Buffer;
  try {
    manifestBytes = await fs.promises.readFile(path.join(rootDir, MANIFEST_FILENAME));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new MagpieVerifyError(rootDir, [
      {
        code: code === 'ENOENT' ? 'MANIFEST_MISSING' : 'MANIFEST_UNREADABLE',
        file: MANIFEST_FILENAME,
        detail: `无法读取 ${MANIFEST_FILENAME}：${errorMessage(error)}`,
      },
    ]);
  }

  const parsed = parseManifest(manifestBytes.toString('utf8'));
  if (parsed.issues.length > 0) {
    throw new MagpieVerifyError(rootDir, parsed.issues);
  }
  if (parsed.entries.length === 0) {
    throw new MagpieVerifyError(rootDir, [
      {
        code: 'MANIFEST_EMPTY',
        file: MANIFEST_FILENAME,
        detail: 'SHA256SUMS 未登记任何文件，不能视为校验通过',
      },
    ]);
  }

  let files: string[];
  try {
    files = await collectFiles(rootDir);
  } catch (error) {
    throw new MagpieVerifyError(rootDir, [
      { code: 'RESOURCE_DIR_UNREADABLE', detail: `遍历资源目录失败：${errorMessage(error)}` },
    ]);
  }

  const issues: MagpieVerifyIssue[] = [];
  const listedNames = new Set(parsed.entries.map((entry) => entry.name));

  for (const entry of parsed.entries) {
    const filePath = path.join(rootDir, ...entry.name.split('/'));
    let fileStat: fs.Stats;
    try {
      fileStat = await fs.promises.stat(filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      issues.push({
        code: code === 'ENOENT' ? 'FILE_MISSING' : 'FILE_UNREADABLE',
        file: entry.name,
        detail:
          code === 'ENOENT'
            ? `SHA256SUMS 登记的文件不存在：${entry.name}`
            : `无法读取文件 ${entry.name}：${errorMessage(error)}`,
      });
      continue;
    }

    if (!fileStat.isFile()) {
      issues.push({
        code: 'FILE_NOT_REGULAR',
        file: entry.name,
        detail: `登记路径不是普通文件：${entry.name}`,
      });
      continue;
    }

    let actual: string;
    try {
      actual = await sha256File(filePath);
    } catch (error) {
      issues.push({
        code: 'FILE_UNREADABLE',
        file: entry.name,
        detail: `计算 SHA256 失败（${entry.name}）：${errorMessage(error)}`,
      });
      continue;
    }

    if (actual !== entry.expected) {
      issues.push({
        code: 'CHECKSUM_MISMATCH',
        file: entry.name,
        expected: entry.expected,
        actual,
        detail: `SHA256 不一致：${entry.name}（期望 ${entry.expected}，实际 ${actual}）`,
      });
    }
  }

  for (const file of files) {
    if (file === MANIFEST_FILENAME || listedNames.has(file)) continue;
    issues.push({
      code: 'UNEXPECTED_FILE',
      file,
      detail: `发现未登记的多余文件：${file}`,
    });
  }

  if (issues.length > 0) {
    throw new MagpieVerifyError(rootDir, issues);
  }

  return {
    resourceDir: rootDir,
    verifiedFiles: parsed.entries.map((entry) => entry.name),
  };
}
