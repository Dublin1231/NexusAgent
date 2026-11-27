export type DiffFileStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U' | 'X';

export interface ParsedNumstatEntry {
  path: string;
  oldPath?: string;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}

export interface ParsedNameStatusEntry {
  status: DiffFileStatus;
  rawStatus: string;
  path: string;
  oldPath?: string;
}

export interface GitLogEntry {
  hash: string;
  shortHash: string;
  authorName: string;
  authorEmail: string;
  authoredAt: string;
  subject: string;
  body: string;
}

export interface MergeTreeConflictMessage {
  paths: string[];
  type: string;
  message: string;
}

export interface MergeTreeResult {
  clean: boolean;
  tree: string;
  conflicts: string[];
  messages: MergeTreeConflictMessage[];
}

const C_ESCAPES: Record<string, number> = {
  a: 0x07,
  b: 0x08,
  f: 0x0c,
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  v: 0x0b,
  '\\': 0x5c,
  '"': 0x22,
};

/**
 * 解码 Git C-style 引号路径（处理八进制 UTF-8 转义如 \344\270\255 及常见转义符）。
 */
export function unquoteGitPath(raw: string): string {
  if (!(raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2)) {
    return raw;
  }
  const inner = raw.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch !== '\\') {
      const encoded = Buffer.from(ch, 'utf8');
      for (const b of encoded) bytes.push(b);
      continue;
    }
    const next = inner[i + 1];
    if (next === undefined) {
      bytes.push(0x5c);
      break;
    }
    if (next >= '0' && next <= '7') {
      const oct = inner.slice(i + 1, i + 4);
      const m = /^[0-7]{1,3}/.exec(oct);
      if (m) {
        bytes.push(parseInt(m[0], 8) & 0xff);
        i += m[0].length;
        continue;
      }
    }
    if (next in C_ESCAPES) {
      bytes.push(C_ESCAPES[next]);
      i += 1;
      continue;
    }
    const encoded = Buffer.from(next, 'utf8');
    for (const b of encoded) bytes.push(b);
    i += 1;
  }
  return Buffer.from(bytes).toString('utf8');
}

function parseStatCount(token: string): number | null {
  if (token === '-') return null;
  const n = Number(token);
  return Number.isFinite(n) ? n : null;
}

/**
 * 解析 `git diff --numstat -M -z` 输出：
 * - 普通/二进制记录：`<add>\t<del>\t<path>\0`
 * - 重命名记录：`<add>\t<del>\t\0<oldPath>\0<newPath>\0`
 */
export function parseNumstatZ(output: string): ParsedNumstatEntry[] {
  if (!output) return [];
  const tokens = output.split('\0');
  const entries: ParsedNumstatEntry[] = [];
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === '') {
      i += 1;
      continue;
    }
    const firstTab = token.indexOf('\t');
    const secondTab = firstTab === -1 ? -1 : token.indexOf('\t', firstTab + 1);
    if (firstTab === -1 || secondTab === -1) {
      i += 1;
      continue;
    }

    const addStr = token.slice(0, firstTab);
    const delStr = token.slice(firstTab + 1, secondTab);
    const pathPart = token.slice(secondTab + 1);
    const additions = parseStatCount(addStr);
    const deletions = parseStatCount(delStr);
    const binary = addStr === '-' && delStr === '-';

    if (pathPart === '') {
      // -z 模式下重命名/复制格式为：`<add>\t<del>\t\0<old>\0<new>\0`
      const oldPath = tokens[i + 1] ?? '';
      const newPath = tokens[i + 2] ?? '';
      entries.push({
        path: newPath,
        oldPath,
        additions,
        deletions,
        binary,
      });
      i += 3;
    } else {
      entries.push({
        path: pathPart,
        additions,
        deletions,
        binary,
      });
      i += 1;
    }
  }
  return entries;
}

/**
 * 解析标准行格式 `git diff --numstat` 输出（兼容 LF/CRLF、含空格、C-quoted 中文路径、二进制 `-`）。
 */
export function parseNumstatLines(output: string): ParsedNumstatEntry[] {
  if (!output) return [];
  const lines = output.split(/\r?\n/);
  const entries: ParsedNumstatEntry[] = [];

  for (const line of lines) {
    if (!line) continue;
    const firstTab = line.indexOf('\t');
    const secondTab = firstTab === -1 ? -1 : line.indexOf('\t', firstTab + 1);
    if (firstTab === -1 || secondTab === -1) continue;

    const addStr = line.slice(0, firstTab);
    const delStr = line.slice(firstTab + 1, secondTab);
    const rawPath = line.slice(secondTab + 1);
    const additions = parseStatCount(addStr);
    const deletions = parseStatCount(delStr);
    const binary = addStr === '-' && delStr === '-';

    const rename = parseNumstatRenamePath(rawPath);
    if (rename) {
      entries.push({
        path: rename.newPath,
        oldPath: rename.oldPath,
        additions,
        deletions,
        binary,
      });
    } else {
      entries.push({
        path: unquoteGitPath(rawPath),
        additions,
        deletions,
        binary,
      });
    }
  }
  return entries;
}

function parseNumstatRenamePath(rawPath: string): { oldPath: string; newPath: string } | null {
  // 先判断是否是整串被一对引号包裹的单一路径（排除重命名 `"a" => "b"` 与 `"{a => b}/c"`）
  const braceMatch = /^(.*)\{([^{}]*) => ([^{}]*)\}(.*)$/.exec(rawPath);
  if (braceMatch) {
    const [, prefix, oldMid, newMid, suffix] = braceMatch;
    const oldJoined = `${prefix}${oldMid}${suffix}`.replace(/\/+/g, '/');
    const newJoined = `${prefix}${newMid}${suffix}`.replace(/\/+/g, '/');
    return {
      oldPath: unquoteGitPath(oldJoined),
      newPath: unquoteGitPath(newJoined),
    };
  }
  let inQuotes = false;
  for (let i = 0; i < rawPath.length; i += 1) {
    const ch = rawPath[i];
    if (ch === '\\' && inQuotes) {
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && rawPath.startsWith(' => ', i)) {
      return {
        oldPath: unquoteGitPath(rawPath.slice(0, i)),
        newPath: unquoteGitPath(rawPath.slice(i + 4)),
      };
    }
  }
  return null;
}

/**
 * 解析 `git diff --name-status -M -z` 输出。
 */
export function parseNameStatusZ(output: string): ParsedNameStatusEntry[] {
  if (!output) return [];
  const tokens = output.split('\0');
  const entries: ParsedNameStatusEntry[] = [];
  let i = 0;

  while (i < tokens.length) {
    const rawStatus = tokens[i];
    if (!rawStatus) {
      i += 1;
      continue;
    }
    const statusChar = rawStatus[0] as DiffFileStatus;
    if (statusChar === 'R' || statusChar === 'C') {
      const oldPath = tokens[i + 1] ?? '';
      const newPath = tokens[i + 2] ?? '';
      entries.push({
        status: statusChar,
        rawStatus,
        path: newPath,
        oldPath,
      });
      i += 3;
    } else {
      const filePath = tokens[i + 1] ?? '';
      entries.push({
        status: statusChar,
        rawStatus,
        path: filePath,
      });
      i += 2;
    }
  }
  return entries;
}

/**
 * 解析 `git status --porcelain=v1 -z` 输出，判断是否包含工作区或暂存区改动。
 */
export function parseStatusPorcelainZ(output: string): { xy: string; path: string; oldPath?: string }[] {
  if (!output) return [];
  const tokens = output.split('\0');
  const entries: { xy: string; path: string; oldPath?: string }[] = [];
  let i = 0;

  while (i < tokens.length) {
    const token = tokens[i];
    if (!token || token.length < 4) {
      i += 1;
      continue;
    }
    const xy = token.slice(0, 2);
    const filePath = token.slice(3);
    if (xy[0] === 'R' || xy[0] === 'C') {
      const oldPath = tokens[i + 1];
      entries.push({ xy, path: filePath, oldPath });
      i += 2;
    } else {
      entries.push({ xy, path: filePath });
      i += 1;
    }
  }
  return entries;
}

/**
 * 解析 `git log -z --format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b` 输出。
 */
export function parseLogZ(output: string): GitLogEntry[] {
  if (!output) return [];
  const records = output.split('\0');
  const entries: GitLogEntry[] = [];

  for (const record of records) {
    if (!record) continue;
    const parts = record.split('\x1f');
    if (parts.length < 7) continue;
    entries.push({
      hash: parts[0],
      shortHash: parts[1],
      authorName: parts[2],
      authorEmail: parts[3],
      authoredAt: parts[4],
      subject: parts[5],
      body: parts.slice(6).join('\x1f').replace(/[\r\n]+$/, ''),
    });
  }
  return entries;
}

export interface ParsedWorktreeEntry {
  path: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  lockedReason?: string;
  prunable: boolean;
  prunableReason?: string;
}

/**
 * 解析 `git worktree list --porcelain -z` 输出。
 * 每条记录字段由 `\0` 分隔，记录间由空串 `\0\0` 分隔。
 */
export function parseWorktreeListPorcelainZ(output: string): ParsedWorktreeEntry[] {
  if (!output) return [];
  const tokens = output.split('\0');
  const entries: ParsedWorktreeEntry[] = [];
  let current: ParsedWorktreeEntry | null = null;

  const flush = () => {
    if (current) {
      entries.push(current);
      current = null;
    }
  };

  for (const token of tokens) {
    if (token === '') {
      flush();
      continue;
    }
    if (token.startsWith('worktree ')) {
      flush();
      current = {
        path: token.slice('worktree '.length),
        head: null,
        branch: null,
        detached: false,
        bare: false,
        locked: false,
        prunable: false,
      };
      continue;
    }
    if (!current) continue;

    if (token.startsWith('HEAD ')) {
      current.head = token.slice('HEAD '.length);
    } else if (token.startsWith('branch ')) {
      current.branch = token.slice('branch '.length);
    } else if (token === 'detached') {
      current.detached = true;
    } else if (token === 'bare') {
      current.bare = true;
    } else if (token === 'locked') {
      current.locked = true;
    } else if (token.startsWith('locked ')) {
      current.locked = true;
      current.lockedReason = token.slice('locked '.length);
    } else if (token === 'prunable') {
      current.prunable = true;
    } else if (token.startsWith('prunable ')) {
      current.prunable = true;
      current.prunableReason = token.slice('prunable '.length);
    }
  }
  flush();
  return entries;
}

/**
 * 解析 `git merge-tree --write-tree --name-only -z` 输出：
 * - 无冲突（exit 0）：`<tree>\0`
 * - 有冲突（exit 1）：`<tree>\0<path1>\0...\0\0<numPaths>\0<p1>...\0<type>\0<msg>\0...`
 */
export function parseMergeTreeZ(output: string, exitCode: number): MergeTreeResult {
  const tokens = output.split('\0');
  const tree = (tokens[0] ?? '').trim();

  if (exitCode === 0) {
    return {
      clean: true,
      tree,
      conflicts: [],
      messages: [],
    };
  }

  const conflicts: string[] = [];
  const seen = new Set<string>();
  let idx = 1;
  while (idx < tokens.length && tokens[idx] !== '') {
    const filePath = tokens[idx];
    if (!seen.has(filePath)) {
      seen.add(filePath);
      conflicts.push(filePath);
    }
    idx += 1;
  }

  // 跳过文件名列表后的空串分隔符
  if (idx < tokens.length && tokens[idx] === '') {
    idx += 1;
  }

  const messages: MergeTreeConflictMessage[] = [];
  while (idx < tokens.length) {
    const countToken = tokens[idx];
    if (!countToken) {
      idx += 1;
      continue;
    }
    const pathCount = Number(countToken);
    if (!Number.isInteger(pathCount) || pathCount < 0) {
      break;
    }
    const msgPaths = tokens.slice(idx + 1, idx + 1 + pathCount);
    const type = tokens[idx + 1 + pathCount] ?? '';
    const message = (tokens[idx + 2 + pathCount] ?? '').replace(/[\r\n]+$/, '');
    messages.push({ paths: msgPaths, type, message });
    idx += 3 + pathCount;
  }

  return {
    clean: false,
    tree,
    conflicts,
    messages,
  };
}
