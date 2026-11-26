import { spawn } from 'node:child_process';
import fs from 'node:fs';
import {
  GitError,
  GitIndexLockError,
  GitNotRepoError,
  GitTimeoutError,
  GitValidationError,
  GitVersionError,
  isIndexLockStderr,
  isNotRepoStderr,
} from './errors';

/** 最低要求 Git 2.38（merge-tree --write-tree 与 worktree 相关能力需要），与 scripts/doctor.ts 一致 */
export const MIN_GIT_VERSION: readonly [number, number] = [2, 38];

export const DEFAULT_GIT_TIMEOUT_MS = 30_000;

export interface GitRunnerOptions {
  /** 可执行文件路径，默认 'git'（测试可注入假可执行文件或 spawnImpl 验证版本检测等） */
  gitExecutable?: string;
  /** 默认命令超时（毫秒），默认 30000 */
  defaultTimeoutMs?: number;
  /** 可选 spawn 实现注入（仅测试 mock 用，默认 node:child_process.spawn） */
  spawnImpl?: typeof spawn;
}

export interface RunGitOptions extends GitRunnerOptions {
  cwd?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  /** 允许被视为非错误的退出码，默认 [0] */
  allowedExitCodes?: number[];
  /** 是否在全局参数中附加 -c core.quotepath=false（默认 true，保留中文等非 ASCII 路径） */
  disableQuotePath?: boolean;
  /** 最大捕获 stdout 字节数（超出后保留前 N 字节并截断标记） */
  maxStdoutBytes?: number;
}

export interface RunGitResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  args: string[];
}

export interface GitVersionInfo {
  raw: string;
  parsed: [number, number, number];
  formatted: string;
}

/**
 * 解析 `git --version` 输出中的语义化三段版本号，与 scripts/doctor.ts 保持一致。
 */
export function parseGitVersion(text: string): [number, number, number] | null {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

/**
 * 判断版本号是否达到最低主次版本要求，与 scripts/doctor.ts 保持一致。
 */
export function isGitVersionAtLeast(
  v: readonly [number, number, number],
  min: readonly [number, number] = MIN_GIT_VERSION
): boolean {
  return v[0] > min[0] || (v[0] === min[0] && v[1] >= min[1]);
}

const CONTROL_OR_SPACE_RE = /[\x00-\x1f\x7f\s]/;
const FORBIDDEN_REF_CHARS_RE = /[\\?*[:@{]/;

/**
 * 校验 Git 分支/ref 名称：禁止以 `-` 开头（防选项注入）、禁止空白/控制字符/区间符号等。
 */
export function validateRef(ref: string, fieldName = 'ref'): string {
  return validateRevisionInternal(ref, fieldName, false);
}

/**
 * 校验 Git revision（允许 `HEAD~1` / `HEAD^` 等相对修订，同样禁止 `-` 开头与危险字符）。
 */
export function validateRevision(revision: string, fieldName = 'revision'): string {
  return validateRevisionInternal(revision, fieldName, true);
}

function validateRevisionInternal(value: string, fieldName: string, allowRelativeOps: boolean): string {
  if (typeof value !== 'string') {
    throw new GitValidationError(`${fieldName} 必须是字符串`);
  }
  if (!value || value.length > 256) {
    throw new GitValidationError(`${fieldName} 不能为空且长度不能超过 256`);
  }
  if (value.startsWith('-')) {
    throw new GitValidationError(`${fieldName} 不能以 "-" 开头（禁止选项注入）：${value}`);
  }
  if (CONTROL_OR_SPACE_RE.test(value)) {
    throw new GitValidationError(`${fieldName} 不能包含空白或控制字符`);
  }
  if (value.includes('..') || value.includes('//')) {
    throw new GitValidationError(`${fieldName} 包含非法连续字符（.. 或 //）：${value}`);
  }
  if (value.startsWith('/') || value.endsWith('/') || value.endsWith('.') || value.endsWith('.lock')) {
    throw new GitValidationError(`${fieldName} 格式不合法：${value}`);
  }
  if (FORBIDDEN_REF_CHARS_RE.test(value)) {
    throw new GitValidationError(`${fieldName} 包含非法字符：${value}`);
  }
  if (!allowRelativeOps && (value.includes('~') || value.includes('^'))) {
    throw new GitValidationError(`${fieldName} 不能包含 ~ 或 ^：${value}`);
  }
  if (allowRelativeOps && (value.startsWith('~') || value.startsWith('^'))) {
    throw new GitValidationError(`${fieldName} 不能以 ~ 或 ^ 开头：${value}`);
  }
  return value;
}

/**
 * 校验路径参数：只作为数据经 `--` 后传递，禁止 NUL 字节与换行。
 */
export function validatePathArg(filePath: string, fieldName = 'path'): string {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new GitValidationError(`${fieldName} 不能为空`);
  }
  if (/[\x00\r\n]/.test(filePath)) {
    throw new GitValidationError(`${fieldName} 不能包含空字节或换行符`);
  }
  return filePath;
}

/**
 * 校验工作目录存在且为目录（避免 spawn 直接抛原始 ENOENT/ENOTDIR）。
 */
export function assertDirectoryExists(cwd: string): string {
  if (typeof cwd !== 'string' || !cwd.trim()) {
    throw new GitValidationError('cwd 不能为空');
  }
  if (cwd.includes('\0')) {
    throw new GitValidationError('cwd 不能包含空字节');
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(cwd);
  } catch (err) {
    throw new GitError(`工作目录不存在或无法访问：${cwd}`, {
      code: 'GIT_NOT_REPO',
      cwd,
      cause: err,
    });
  }
  if (!stat.isDirectory()) {
    throw new GitError(`工作路径不是目录：${cwd}`, {
      code: 'GIT_NOT_REPO',
      cwd,
    });
  }
  return cwd;
}

/**
 * 构建无交互环境变量：禁止终端提示、弹窗凭证与编辑器。
 */
export function buildNonInteractiveGitEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...extra,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    GIT_EDITOR: ':',
    GIT_SEQUENCE_EDITOR: ':',
    GCM_INTERACTIVE: 'never',
    LC_ALL: 'C',
    LANG: 'C',
  };
}

/**
 * 底层 Git spawn 封装：
 * - 固定 `shell: false`、`windowsHide: true`
 * - 固定注入 `--no-pager` 与 `-c core.longpaths=true`
 * - 禁用交互提示与编辑器
 * - 支持可配置超时与 stderr 收集
 */
export function runGit(args: string[], options: RunGitOptions = {}): Promise<RunGitResult> {
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.includes('\0')) {
      return Promise.reject(new GitValidationError('Git 参数必须为不含空字节的字符串'));
    }
  }

  const executable = options.gitExecutable ?? 'git';
  const timeoutMs = options.timeoutMs ?? options.defaultTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(new GitValidationError(`无效的超时时间：${timeoutMs}`));
  }

  const allowedExitCodes = new Set(options.allowedExitCodes ?? [0]);
  const disableQuotePath = options.disableQuotePath ?? true;

  const fullArgs = [
    '--no-pager',
    '-c',
    'core.longpaths=true',
    ...(disableQuotePath ? ['-c', 'core.quotepath=false'] : []),
    ...args,
  ];

  const spawnFn = options.spawnImpl ?? spawn;

  return new Promise((resolve, reject) => {
    const child = spawnFn(executable, fullArgs, {
      cwd: options.cwd,
      env: buildNonInteractiveGitEnv(options.env),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let truncated = false;
    let settled = false;
    let timedOut = false;
    let killEscalationTimer: NodeJS.Timeout | undefined;

    const cleanupTimers = () => {
      clearTimeout(timeoutTimer);
      if (killEscalationTimer) clearTimeout(killEscalationTimer);
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        /* 进程可能已退出 */
      }
      killEscalationTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }, 500);
      killEscalationTimer.unref?.();
    }, timeoutMs);
    timeoutTimer.unref?.();

    child.stdout.on('data', (chunk: Buffer) => {
      if (options.maxStdoutBytes !== undefined) {
        const remaining = options.maxStdoutBytes - stdoutBytes;
        if (remaining <= 0) {
          truncated = true;
          return;
        }
        if (chunk.length > remaining) {
          stdoutChunks.push(chunk.subarray(0, remaining));
          stdoutBytes += remaining;
          truncated = true;
          return;
        }
      }
      stdoutChunks.push(chunk);
      stdoutBytes += chunk.length;
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const errno = (err as NodeJS.ErrnoException).code;
      const code = errno === 'ENOENT' && !options.cwd ? 'GIT_NOT_INSTALLED' : 'GIT_ERROR';
      reject(
        new GitError(`执行 git 失败：${err.message}`, {
          code,
          stderr,
          stdout,
          args: fullArgs,
          cwd: options.cwd,
          cause: err,
        })
      );
    });

    child.once('close', (exitCode, signal) => {
      if (settled) return;
      settled = true;
      cleanupTimers();

      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');

      if (timedOut) {
        reject(
          new GitTimeoutError(`Git 命令执行超时（>${timeoutMs}ms）：git ${args[0] ?? ''}`, timeoutMs, {
            exitCode,
            signal,
            stderr,
            stdout,
            args: fullArgs,
            cwd: options.cwd,
          })
        );
        return;
      }

      if (exitCode !== null && allowedExitCodes.has(exitCode)) {
        resolve({ exitCode, stdout, stderr, truncated, args: fullArgs });
        return;
      }

      const trimmedErr = stderr.trim();
      if (isIndexLockStderr(trimmedErr)) {
        reject(
          new GitIndexLockError(`Git 索引锁被占用（index.lock）：${trimmedErr || 'File exists'}`, {
            exitCode,
            signal,
            stderr,
            stdout,
            args: fullArgs,
            cwd: options.cwd,
          })
        );
        return;
      }

      if (options.cwd && isNotRepoStderr(trimmedErr)) {
        reject(
          new GitNotRepoError(options.cwd, {
            exitCode,
            signal,
            stderr,
            stdout,
            args: fullArgs,
            cwd: options.cwd,
          })
        );
        return;
      }

      reject(
        new GitError(
          `Git 命令退出异常（exit=${exitCode ?? 'null'}${signal ? `, signal=${signal}` : ''}）：${trimmedErr || args.join(' ')}`,
          {
            code: 'GIT_ERROR',
            exitCode,
            signal,
            stderr,
            stdout,
            args: fullArgs,
            cwd: options.cwd,
          }
        )
      );
    });
  });
}

/**
 * 检测并校验本机 Git 版本是否 >= 2.38（与 scripts/doctor.ts 判定逻辑一致）。
 */
export async function assertGitVersion(options: GitRunnerOptions & { timeoutMs?: number } = {}): Promise<GitVersionInfo> {
  let result: RunGitResult;
  try {
    result = await runGit(['--version'], {
      gitExecutable: options.gitExecutable,
      defaultTimeoutMs: options.defaultTimeoutMs,
      spawnImpl: options.spawnImpl,
      timeoutMs: options.timeoutMs ?? 10_000,
    });
  } catch (err) {
    if (err instanceof GitVersionError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new GitVersionError(
      `未检测到可用的 Git（要求 Git >= ${MIN_GIT_VERSION.join('.')}）：${message}`,
      null,
      {
        code: 'GIT_NOT_INSTALLED',
        stderr: err instanceof GitError ? err.stderr : '',
        cause: err,
      }
    );
  }

  const raw = `${result.stdout}${result.stderr}`.trim();
  const parsed = parseGitVersion(raw);
  if (!parsed) {
    throw new GitVersionError(
      `无法解析 Git 版本输出：${raw || '(empty)'}，要求 Git >= ${MIN_GIT_VERSION.join('.')}`,
      raw || null,
      { code: 'GIT_VERSION_UNSUPPORTED', stderr: result.stderr, stdout: result.stdout }
    );
  }

  if (!isGitVersionAtLeast(parsed, MIN_GIT_VERSION)) {
    throw new GitVersionError(
      `Git 版本过低：当前为 ${raw}，要求 Git >= ${MIN_GIT_VERSION.join('.')}（worktree 与 merge-tree --write-tree 需要），请升级 Git`,
      raw,
      { code: 'GIT_VERSION_UNSUPPORTED', stderr: result.stderr, stdout: result.stdout }
    );
  }

  return {
    raw,
    parsed,
    formatted: parsed.join('.'),
  };
}
