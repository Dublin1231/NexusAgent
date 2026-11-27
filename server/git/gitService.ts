import { GitError, GitNotRepoError, GitValidationError } from './errors';
import {
  parseLogZ,
  parseMergeTreeZ,
  parseNameStatusZ,
  parseNumstatZ,
  parseStatusPorcelainZ,
  parseWorktreeListPorcelainZ,
  type DiffFileStatus,
  type GitLogEntry,
  type MergeTreeResult,
  type ParsedWorktreeEntry,
} from './parsers';
import {
  assertDirectoryExists,
  assertGitVersion,
  runGit,
  validatePathArg,
  validateRef,
  validateRevision,
  type GitRunnerOptions,
  type GitVersionInfo,
} from './runner';

export interface GitServiceOptions extends GitRunnerOptions {
  /** 是否在显式调用或首次执行时自动校验 Git >= 2.38（默认 true） */
  verifyVersion?: boolean;
}

export interface ResolvedBaseRef {
  /** 完整 ref 名称，如 refs/heads/main 或 refs/remotes/origin/main */
  ref: string;
  /** 简短展示名称，如 main 或 origin/main */
  shortName: string;
  /** 对应提交 SHA */
  commit: string;
}

export interface DiffSummaryOptions {
  base?: string;
  head?: string;
  staged?: boolean;
  paths?: string[];
  timeoutMs?: number;
}

export interface DiffSummaryFile {
  path: string;
  oldPath?: string;
  status: DiffFileStatus;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}

export interface DiffSummaryResult {
  files: DiffSummaryFile[];
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
}

export interface DiffFileOptions {
  path: string;
  base?: string;
  head?: string;
  staged?: boolean;
  maxBytes?: number;
  maxLines?: number;
  timeoutMs?: number;
}

export interface DiffFileResult {
  path: string;
  patch: string;
  binary: boolean;
  truncated: boolean;
  additions: number | null;
  deletions: number | null;
}

export interface LogOptions {
  ref?: string;
  base?: string;
  limit?: number;
  path?: string;
  timeoutMs?: number;
}

export interface MergeTreeOptions {
  branch1: string;
  branch2: string;
  mergeBase?: string;
  allowUnrelatedHistories?: boolean;
  timeoutMs?: number;
}

export interface WorktreeAddOptions {
  path: string;
  branch: string;
  baseCommit: string;
  timeoutMs?: number;
}

export interface WorktreeRemoveOptions {
  force?: boolean;
  timeoutMs?: number;
}

export interface UnmergedCommitsResult {
  hasUnmerged: boolean;
  aheadCount: number;
}

const DEFAULT_DIFF_FILE_MAX_BYTES = 1024 * 1024;
const DEFAULT_DIFF_FILE_MAX_LINES = 5000;

const AUTO_BASE_CANDIDATES = [
  { full: 'refs/remotes/origin/HEAD', short: 'origin/HEAD', symbolic: true },
  { full: 'refs/remotes/origin/main', short: 'origin/main', symbolic: false },
  { full: 'refs/remotes/origin/master', short: 'origin/master', symbolic: false },
  { full: 'refs/heads/main', short: 'main', symbolic: false },
  { full: 'refs/heads/master', short: 'master', symbolic: false },
] as const;

export class GitService {
  private readonly runnerOpts: GitRunnerOptions;
  private readonly verifyVersion: boolean;
  private versionCheckPromise: Promise<GitVersionInfo> | null = null;

  constructor(options: GitServiceOptions = {}) {
    this.runnerOpts = {
      gitExecutable: options.gitExecutable,
      defaultTimeoutMs: options.defaultTimeoutMs,
      spawnImpl: options.spawnImpl,
    };
    this.verifyVersion = options.verifyVersion ?? true;
  }

  /**
   * 校验本机 Git >= 2.38；同一实例仅检测一次并缓存结果（失败时允许下次重试）。
   */
  async assertVersion(): Promise<GitVersionInfo> {
    if (!this.versionCheckPromise) {
      this.versionCheckPromise = assertGitVersion(this.runnerOpts).catch((err) => {
        this.versionCheckPromise = null;
        throw err;
      });
    }
    return this.versionCheckPromise;
  }

  private async ensureReady(): Promise<void> {
    if (this.verifyVersion) {
      await this.assertVersion();
    }
  }

  private async ensureRepo(cwd: string): Promise<string> {
    assertDirectoryExists(cwd);
    const ok = await this.isRepo(cwd);
    if (!ok) {
      throw new GitNotRepoError(cwd);
    }
    return cwd;
  }

  /** 判断目录是否在 Git 工作树内 */
  async isRepo(cwd: string): Promise<boolean> {
    await this.ensureReady();
    if (typeof cwd !== 'string' || !cwd.trim() || cwd.includes('\0')) {
      return false;
    }
    try {
      assertDirectoryExists(cwd);
    } catch {
      return false;
    }
    const res = await runGit(['rev-parse', '--is-inside-work-tree'], {
      ...this.runnerOpts,
      cwd,
      allowedExitCodes: [0, 128],
    });
    return res.exitCode === 0 && res.stdout.trim() === 'true';
  }

  /** 获取当前分支名；处于 detached HEAD 时返回 null */
  async branch(cwd: string): Promise<string | null> {
    await this.ensureReady();
    await this.ensureRepo(cwd);
    const res = await runGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], {
      ...this.runnerOpts,
      cwd,
      allowedExitCodes: [0, 1],
    });
    if (res.exitCode !== 0) {
      return null;
    }
    const name = res.stdout.trim();
    return name || null;
  }

  /** 获取当前 HEAD 提交 SHA；尚无任何提交（unborn HEAD）时返回 null */
  async head(cwd: string): Promise<string | null> {
    await this.ensureReady();
    await this.ensureRepo(cwd);
    const res = await runGit(['rev-parse', '--verify', 'HEAD'], {
      ...this.runnerOpts,
      cwd,
      allowedExitCodes: [0, 128],
    });
    if (res.exitCode === 0) {
      return res.stdout.trim();
    }
    if (/needed a single revision/i.test(res.stderr)) {
      return null;
    }
    throw new GitError(`读取 HEAD 提交失败：${res.stderr.trim()}`, {
      exitCode: res.exitCode,
      stderr: res.stderr,
      stdout: res.stdout,
      args: res.args,
      cwd,
    });
  }

  /** 判断工作区或暂存区是否存在未提交改动（含未跟踪文件） */
  async dirty(cwd: string): Promise<boolean> {
    await this.ensureReady();
    await this.ensureRepo(cwd);
    const res = await runGit(['status', '--porcelain=v1', '-z'], {
      ...this.runnerOpts,
      cwd,
    });
    return parseStatusPorcelainZ(res.stdout).length > 0;
  }

  /**
   * 解析基线分支为完整 ref + commit：
   * 显式指定优先；未指定时按 origin/HEAD → origin/main → origin/master → main → master 顺序探测。
   */
  async resolveBaseRef(cwd: string, preferred?: string): Promise<ResolvedBaseRef> {
    await this.ensureReady();
    await this.ensureRepo(cwd);

    if (preferred !== undefined) {
      const safeRef = validateRef(preferred, 'preferred');
      const commitRes = await runGit(
        ['rev-parse', '--verify', `${safeRef}^{commit}`],
        { ...this.runnerOpts, cwd, allowedExitCodes: [0, 128] }
      );
      if (commitRes.exitCode !== 0) {
        throw new GitError(`无法解析指定的基线引用：${safeRef}`, {
          code: 'GIT_REF_NOT_FOUND',
          exitCode: commitRes.exitCode,
          stderr: commitRes.stderr,
          stdout: commitRes.stdout,
          args: commitRes.args,
          cwd,
        });
      }
      const fullRes = await runGit(
        ['rev-parse', '--verify', '--symbolic-full-name', safeRef],
        { ...this.runnerOpts, cwd, allowedExitCodes: [0, 128] }
      );
      const fullRef = fullRes.exitCode === 0 ? fullRes.stdout.trim() : '';
      const resolvedRef = fullRef || commitRes.stdout.trim();
      return {
        ref: resolvedRef,
        shortName: stripRefPrefix(resolvedRef),
        commit: commitRes.stdout.trim(),
      };
    }

    for (const candidate of AUTO_BASE_CANDIDATES) {
      let targetRef: string = candidate.full;
      if (candidate.symbolic) {
        const sym = await runGit(['symbolic-ref', '--quiet', candidate.full], {
          ...this.runnerOpts,
          cwd,
          allowedExitCodes: [0, 1],
        });
        if (sym.exitCode !== 0 || !sym.stdout.trim()) continue;
        targetRef = sym.stdout.trim();
      }
      const commitRes = await runGit(
        ['rev-parse', '--verify', `${targetRef}^{commit}`],
        { ...this.runnerOpts, cwd, allowedExitCodes: [0, 128] }
      );
      if (commitRes.exitCode === 0) {
        return {
          ref: targetRef,
          shortName: stripRefPrefix(targetRef),
          commit: commitRes.stdout.trim(),
        };
      }
    }

    throw new GitError(
      '无法自动解析基线分支：未找到 origin/HEAD、origin/main、origin/master、main 或 master',
      { code: 'GIT_REF_NOT_FOUND', cwd }
    );
  }

  /**
   * 汇总变更列表（联合 `--numstat -M -z` 与 `--name-status -M -z`）。
   */
  async diffSummary(cwd: string, options: DiffSummaryOptions = {}): Promise<DiffSummaryResult> {
    await this.ensureReady();
    await this.ensureRepo(cwd);

    const revArgs = await this.buildDiffRevArgs(cwd, options);
    const pathArgs = (options.paths ?? []).map((p, idx) => validatePathArg(p, `paths[${idx}]`));
    const tail = ['--', ...pathArgs];

    const [numstatRes, statusRes] = await Promise.all([
      runGit(['diff', '--numstat', '-M', '-z', ...revArgs, ...tail], {
        ...this.runnerOpts,
        cwd,
        timeoutMs: options.timeoutMs,
      }),
      runGit(['diff', '--name-status', '-M', '-z', ...revArgs, ...tail], {
        ...this.runnerOpts,
        cwd,
        timeoutMs: options.timeoutMs,
      }),
    ]);

    const numEntries = parseNumstatZ(numstatRes.stdout);
    const statusEntries = parseNameStatusZ(statusRes.stdout);

    const statusByKey = new Map<string, DiffFileStatus>();
    for (const st of statusEntries) {
      const key = st.oldPath !== undefined ? `${st.oldPath}\0${st.path}` : st.path;
      statusByKey.set(key, st.status);
    }

    let totalAdditions = 0;
    let totalDeletions = 0;
    const files: DiffSummaryFile[] = numEntries.map((entry) => {
      const key = entry.oldPath !== undefined ? `${entry.oldPath}\0${entry.path}` : entry.path;
      const status = statusByKey.get(key) ?? (entry.oldPath !== undefined ? 'R' : 'M');
      if (entry.additions !== null) totalAdditions += entry.additions;
      if (entry.deletions !== null) totalDeletions += entry.deletions;
      return {
        path: entry.path,
        ...(entry.oldPath !== undefined ? { oldPath: entry.oldPath } : {}),
        status,
        additions: entry.additions,
        deletions: entry.deletions,
        binary: entry.binary,
      };
    });

    return {
      files,
      totalFiles: files.length,
      totalAdditions,
      totalDeletions,
    };
  }

  /**
   * 获取单个文件的 unified diff，支持大文件截断（默认 >1MB 或 >5000 行）与二进制标识。
   */
  async diffFile(cwd: string, options: DiffFileOptions): Promise<DiffFileResult> {
    await this.ensureReady();
    await this.ensureRepo(cwd);

    const filePath = validatePathArg(options.path, 'path');
    const maxBytes = options.maxBytes ?? DEFAULT_DIFF_FILE_MAX_BYTES;
    const maxLines = options.maxLines ?? DEFAULT_DIFF_FILE_MAX_LINES;
    if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
      throw new GitValidationError(`maxBytes 必须为正整数：${maxBytes}`);
    }
    if (!Number.isInteger(maxLines) || maxLines <= 0) {
      throw new GitValidationError(`maxLines 必须为正整数：${maxLines}`);
    }

    const revArgs = await this.buildDiffRevArgs(cwd, options);
    const tail = ['--', filePath];

    const [numstatRes, patchRes] = await Promise.all([
      runGit(['diff', '--numstat', '-M', '-z', ...revArgs, ...tail], {
        ...this.runnerOpts,
        cwd,
        timeoutMs: options.timeoutMs,
      }),
      runGit(['diff', '--no-color', '-M', ...revArgs, ...tail], {
        ...this.runnerOpts,
        cwd,
        timeoutMs: options.timeoutMs,
        maxStdoutBytes: maxBytes + 4,
      }),
    ]);

    const numEntries = parseNumstatZ(numstatRes.stdout);
    const matched = numEntries[0];
    const binary = matched ? matched.binary : /Binary files .* differ|GIT binary patch/m.test(patchRes.stdout);
    const additions = matched ? matched.additions : binary ? null : 0;
    const deletions = matched ? matched.deletions : binary ? null : 0;

    let patch = patchRes.stdout;
    let truncated = patchRes.truncated;

    if (Buffer.byteLength(patch, 'utf8') > maxBytes) {
      patch = sliceUtf8ByBytes(patch, maxBytes);
      truncated = true;
    }

    const lines = patch ? patch.split(/\r?\n/) : [];
    if (lines.length > maxLines) {
      patch = lines.slice(0, maxLines).join('\n');
      truncated = true;
    }

    return {
      path: filePath,
      patch,
      binary,
      truncated,
      additions,
      deletions,
    };
  }

  /**
   * 查询提交日志；若未指定 ref 且当前仓库尚无提交则返回空数组。
   */
  async log(cwd: string, options: LogOptions = {}): Promise<GitLogEntry[]> {
    await this.ensureReady();
    await this.ensureRepo(cwd);

    const limit = options.limit ?? 20;
    if (!Number.isInteger(limit) || limit <= 0 || limit > 1000) {
      throw new GitValidationError(`limit 必须为 1..1000 的整数：${limit}`);
    }

    if (options.ref === undefined && options.base === undefined) {
      const headCommit = await this.head(cwd);
      if (!headCommit) {
        return [];
      }
    }

    const ref = options.ref !== undefined ? validateRevision(options.ref, 'ref') : 'HEAD';
    const base = options.base !== undefined ? validateRevision(options.base, 'base') : undefined;
    const filePath = options.path !== undefined ? validatePathArg(options.path, 'path') : undefined;

    const range = base ? `${base}..${ref}` : ref;
    const args = [
      'log',
      '-z',
      '-n',
      String(limit),
      '--format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b',
      range,
      ...(filePath ? ['--', filePath] : ['--']),
    ];

    const res = await runGit(args, {
      ...this.runnerOpts,
      cwd,
      timeoutMs: options.timeoutMs,
      allowedExitCodes: [0, 128],
    });

    if (res.exitCode !== 0) {
      if (options.ref === undefined && options.base === undefined && /does not have any commits yet/i.test(res.stderr)) {
        return [];
      }
      throw new GitError(`读取 git log 失败：${res.stderr.trim()}`, {
        code: /unknown revision|bad revision/i.test(res.stderr) ? 'GIT_REF_NOT_FOUND' : 'GIT_ERROR',
        exitCode: res.exitCode,
        stderr: res.stderr,
        stdout: res.stdout,
        args: res.args,
        cwd,
      });
    }

    return parseLogZ(res.stdout);
  }

  /**
   * 无工作区副作用的合并冲突预检（依赖 Git >= 2.38 `git merge-tree --write-tree`）。
   */
  async mergeTree(cwd: string, options: MergeTreeOptions): Promise<MergeTreeResult> {
    await this.ensureReady();
    await this.ensureRepo(cwd);

    const branch1 = validateRevision(options.branch1, 'branch1');
    const branch2 = validateRevision(options.branch2, 'branch2');
    const mergeBase = options.mergeBase !== undefined ? validateRevision(options.mergeBase, 'mergeBase') : undefined;

    const args = [
      'merge-tree',
      '--write-tree',
      '--name-only',
      '-z',
      ...(options.allowUnrelatedHistories ? ['--allow-unrelated-histories'] : []),
      ...(mergeBase ? [`--merge-base=${mergeBase}`] : []),
      branch1,
      branch2,
    ];

    const res = await runGit(args, {
      ...this.runnerOpts,
      cwd,
      timeoutMs: options.timeoutMs,
      allowedExitCodes: [0, 1],
    });

    const parsed = parseMergeTreeZ(res.stdout, res.exitCode);
    if (res.exitCode !== 0 && !/^[0-9a-f]{40,}$/i.test(parsed.tree)) {
      const trimmedErr = res.stderr.trim();
      throw new GitError(`git merge-tree 执行失败：${trimmedErr || `${branch1} / ${branch2}`}`, {
        code: /not something we can merge/i.test(trimmedErr) ? 'GIT_REF_NOT_FOUND' : 'GIT_ERROR',
        exitCode: res.exitCode,
        stderr: res.stderr,
        stdout: res.stdout,
        args: res.args,
        cwd,
      });
    }

    return parsed;
  }

  /** 创建独立 git worktree 并检出新分支：`git worktree add -b <branch> <path> <baseCommit>` */
  async worktreeAdd(cwd: string, options: WorktreeAddOptions): Promise<void> {
    await this.ensureReady();
    await this.ensureRepo(cwd);

    const branch = validateRef(stripHeadRefPrefix(options.branch), 'branch');
    const baseCommit = validateRevision(options.baseCommit, 'baseCommit');
    const targetPath = validateSafeFsPath(options.path, 'path');

    await runGit(['worktree', 'add', '-b', branch, targetPath, baseCommit], {
      ...this.runnerOpts,
      cwd,
      timeoutMs: options.timeoutMs,
    });
  }

  /** 移除 git worktree：`git worktree remove [--force] <path>` */
  async worktreeRemove(cwd: string, worktreePath: string, options: WorktreeRemoveOptions = {}): Promise<void> {
    await this.ensureReady();
    await this.ensureRepo(cwd);

    const targetPath = validateSafeFsPath(worktreePath, 'worktreePath');
    const args = ['worktree', 'remove', ...(options.force ? ['--force'] : []), targetPath];
    await runGit(args, {
      ...this.runnerOpts,
      cwd,
      timeoutMs: options.timeoutMs,
    });
  }

  /** 枚举仓库已登记的 worktree 列表：`git worktree list --porcelain -z` */
  async worktreeList(cwd: string, options: { timeoutMs?: number } = {}): Promise<ParsedWorktreeEntry[]> {
    await this.ensureReady();
    await this.ensureRepo(cwd);

    const res = await runGit(['worktree', 'list', '--porcelain', '-z'], {
      ...this.runnerOpts,
      cwd,
      timeoutMs: options.timeoutMs,
    });
    return parseWorktreeListPorcelainZ(res.stdout);
  }

  /** 清理已失效的 worktree 管理记录：`git worktree prune` */
  async worktreePrune(cwd: string, options: { timeoutMs?: number } = {}): Promise<void> {
    await this.ensureReady();
    await this.ensureRepo(cwd);

    await runGit(['worktree', 'prune'], {
      ...this.runnerOpts,
      cwd,
      timeoutMs: options.timeoutMs,
    });
  }

  /** 判断本地分支是否存在：`git show-ref --verify --quiet refs/heads/<branch>` */
  async branchExists(cwd: string, branch: string, options: { timeoutMs?: number } = {}): Promise<boolean> {
    await this.ensureReady();
    await this.ensureRepo(cwd);

    const shortBranch = validateRef(stripHeadRefPrefix(branch), 'branch');
    const res = await runGit(['show-ref', '--verify', '--quiet', `refs/heads/${shortBranch}`], {
      ...this.runnerOpts,
      cwd,
      timeoutMs: options.timeoutMs,
      allowedExitCodes: [0, 1],
    });
    return res.exitCode === 0;
  }

  /** 判断 branch 相对 baseRef 是否存在尚未合入的提交 */
  async hasUnmergedCommits(
    cwd: string,
    branch: string,
    baseRef: string,
    options: { timeoutMs?: number } = {}
  ): Promise<UnmergedCommitsResult> {
    await this.ensureReady();
    await this.ensureRepo(cwd);

    const safeBranch = validateRevision(branch, 'branch');
    const safeBase = validateRevision(baseRef, 'baseRef');
    const res = await runGit(['rev-list', '--count', `${safeBase}..${safeBranch}`, '--'], {
      ...this.runnerOpts,
      cwd,
      timeoutMs: options.timeoutMs,
    });
    const count = Number.parseInt(res.stdout.trim(), 10);
    if (!Number.isFinite(count) || count < 0) {
      throw new GitError(`解析 git rev-list 输出失败：${res.stdout}`, {
        stdout: res.stdout,
        stderr: res.stderr,
        args: res.args,
        cwd,
      });
    }
    return { hasUnmerged: count > 0, aheadCount: count };
  }

  private async buildDiffRevArgs(
    cwd: string,
    options: { base?: string; head?: string; staged?: boolean }
  ): Promise<string[]> {
    if (options.head !== undefined && options.base === undefined) {
      throw new GitValidationError('指定 head 时必须同时指定 base');
    }
    if (options.staged && (options.base !== undefined || options.head !== undefined)) {
      throw new GitValidationError('staged 不能与 base/head 同时使用');
    }
    if (options.staged) {
      return ['--cached'];
    }
    if (options.base !== undefined) {
      const base = validateRevision(options.base, 'base');
      if (options.head !== undefined) {
        const head = validateRevision(options.head, 'head');
        return [base, head];
      }
      return [base];
    }

    // 默认与 HEAD 比较；若仓库尚无提交则回退到 --cached
    const headCommit = await this.head(cwd);
    return headCommit ? ['HEAD'] : ['--cached'];
  }
}

function stripRefPrefix(fullRef: string): string {
  if (fullRef.startsWith('refs/heads/')) return fullRef.slice('refs/heads/'.length);
  if (fullRef.startsWith('refs/remotes/')) return fullRef.slice('refs/remotes/'.length);
  if (fullRef.startsWith('refs/tags/')) return fullRef.slice('refs/tags/'.length);
  return fullRef;
}

function stripHeadRefPrefix(branch: string): string {
  return branch.startsWith('refs/heads/') ? branch.slice('refs/heads/'.length) : branch;
}

function validateSafeFsPath(filePath: string, fieldName: string): string {
  const checked = validatePathArg(filePath, fieldName);
  if (checked.startsWith('-')) {
    throw new GitValidationError(`${fieldName} 不能以 "-" 开头（禁止选项注入）：${checked}`);
  }
  return checked;
}

function sliceUtf8ByBytes(input: string, maxBytes: number): string {
  const buf = Buffer.from(input, 'utf8');
  if (buf.length <= maxBytes) return input;
  let end = maxBytes;
  // 避免截断在 UTF-8 多字节字符中间（续字节形式为 10xxxxxx）
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString('utf8');
}

/**
 * 创建并启动校验 GitService（启动时即检测 Git 版本 >= 2.38）。
 */
export async function createGitService(options: GitServiceOptions = {}): Promise<GitService> {
  const service = new GitService(options);
  if (options.verifyVersion ?? true) {
    await service.assertVersion();
  }
  return service;
}
