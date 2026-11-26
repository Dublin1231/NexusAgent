export type GitErrorCode =
  | 'GIT_ERROR'
  | 'GIT_VERSION_UNSUPPORTED'
  | 'GIT_NOT_INSTALLED'
  | 'GIT_TIMEOUT'
  | 'GIT_VALIDATION_ERROR'
  | 'GIT_NOT_REPO'
  | 'GIT_INDEX_LOCK'
  | 'GIT_REF_NOT_FOUND';

export interface GitErrorDetails {
  code?: GitErrorCode;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  stderr?: string;
  stdout?: string;
  args?: string[];
  cwd?: string;
  cause?: unknown;
}

/**
 * Git 操作受控错误对象：统一收集 exitCode、stderr、stdout、命令参数与工作目录。
 */
export class GitError extends Error {
  readonly code: GitErrorCode;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;
  readonly stdout: string;
  readonly args: string[];
  readonly cwd?: string;

  constructor(message: string, details: GitErrorDetails = {}) {
    super(message, details.cause !== undefined ? { cause: details.cause } : undefined);
    this.name = 'GitError';
    this.code = details.code ?? 'GIT_ERROR';
    this.exitCode = details.exitCode ?? null;
    this.signal = details.signal ?? null;
    this.stderr = details.stderr ?? '';
    this.stdout = details.stdout ?? '';
    this.args = details.args ?? [];
    this.cwd = details.cwd;
  }
}

export class GitVersionError extends GitError {
  readonly detectedVersion: string | null;

  constructor(message: string, detectedVersion: string | null, details: GitErrorDetails = {}) {
    super(message, {
      ...details,
      code: details.code ?? (detectedVersion === null ? 'GIT_NOT_INSTALLED' : 'GIT_VERSION_UNSUPPORTED'),
    });
    this.name = 'GitVersionError';
    this.detectedVersion = detectedVersion;
  }
}

export class GitTimeoutError extends GitError {
  readonly timeoutMs: number;

  constructor(message: string, timeoutMs: number, details: GitErrorDetails = {}) {
    super(message, { ...details, code: 'GIT_TIMEOUT' });
    this.name = 'GitTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export class GitValidationError extends GitError {
  constructor(message: string, details: GitErrorDetails = {}) {
    super(message, { ...details, code: 'GIT_VALIDATION_ERROR' });
    this.name = 'GitValidationError';
  }
}

export class GitNotRepoError extends GitError {
  constructor(cwd: string, details: GitErrorDetails = {}) {
    super(`目标路径不是有效的 Git 仓库：${cwd}`, { ...details, code: 'GIT_NOT_REPO', cwd });
    this.name = 'GitNotRepoError';
  }
}

export class GitIndexLockError extends GitError {
  constructor(message: string, details: GitErrorDetails = {}) {
    super(message, { ...details, code: 'GIT_INDEX_LOCK' });
    this.name = 'GitIndexLockError';
  }
}

export function isIndexLockStderr(stderr: string): boolean {
  return /index\.lock/i.test(stderr) && /file exists|unable to create|lock/i.test(stderr);
}

export function isNotRepoStderr(stderr: string): boolean {
  return /not a git repository/i.test(stderr);
}
