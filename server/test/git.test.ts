import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import {
  GitError,
  GitIndexLockError,
  GitNotRepoError,
  GitService,
  GitTimeoutError,
  GitValidationError,
  GitVersionError,
  assertGitVersion,
  createGitService,
  isGitVersionAtLeast,
  parseGitVersion,
  parseNumstatLines,
  runGit,
} from '../git';

const RETRYABLE_RM_CODES = new Set(['EPERM', 'EBUSY', 'ENOTEMPTY']);
const RM_MAX_RETRIES = 20;
const RM_RETRY_DELAY_MS = 100;

async function removeTempDirWithRetry(dir: string): Promise<void> {
  let retries = 0;
  while (true) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code ?? 'UNKNOWN';
      if (!RETRYABLE_RM_CODES.has(code)) {
        throw err;
      }
      if (retries >= RM_MAX_RETRIES) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(
          `清理临时目录失败（dir=${dir}, code=${code}, retries=${retries}）：${message}`,
          { cause: err }
        );
      }
      retries += 1;
      console.warn(`[git.test] 清理临时目录遇 ${code}，第 ${retries}/${RM_MAX_RETRIES} 次重试：${dir}`);
      await new Promise((resolve) => setTimeout(resolve, RM_RETRY_DELAY_MS));
    }
  }
}

async function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-git-test-'));
  try {
    return await fn(dir);
  } finally {
    await removeTempDirWithRetry(dir);
  }
}

function rawGit(cwd: string, args: string[]): string {
  return execFileSync('git', ['--no-pager', '-c', 'core.longpaths=true', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      LC_ALL: 'C',
    },
  });
}

function initRepo(dir: string, initialBranch = 'main'): void {
  rawGit(dir, ['init', '-b', initialBranch]);
  rawGit(dir, ['config', 'user.email', 'tester@nexus.local']);
  rawGit(dir, ['config', 'user.name', 'Nexus Tester']);
}

function writeRepoFile(dir: string, relPath: string, content: string | Buffer): void {
  const full = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function createFakeSpawn(opts: {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  delayMs?: number;
  hang?: boolean;
  onCall?: (cmd: string, args: string[], spawnOpts: Record<string, unknown>) => void;
}) {
  return (cmd: string, args: string[], spawnOpts: Record<string, unknown>) => {
    opts.onCall?.(cmd, args, spawnOpts);
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let closed = false;
    const emitter = new EventEmitter();
    const finish = (code: number | null, signal: NodeJS.Signals | null = null) => {
      if (closed) return;
      closed = true;
      stdout.end();
      stderr.end();
      emitter.emit('close', code, signal);
    };
    const proc = Object.assign(emitter, {
      stdout,
      stderr,
      kill: (sig?: NodeJS.Signals | number) => {
        finish(null, typeof sig === 'string' ? sig : 'SIGTERM');
        return true;
      },
    });

    if (!opts.hang) {
      setTimeout(() => {
        if (opts.stdout) stdout.write(opts.stdout);
        if (opts.stderr) stderr.write(opts.stderr);
        finish(opts.exitCode ?? 0);
      }, opts.delayMs ?? 5);
    }
    return proc as unknown as ChildProcess;
  };
}

// ---------------------------------------------------------------- 版本检测 & spawn 封装

test('版本检测：与 scripts/doctor.ts 判定一致，低于 2.38 或缺失时抛 GitVersionError', async () => {
  assert.deepEqual(parseGitVersion('git version 2.53.0.windows.2'), [2, 53, 0]);
  assert.deepEqual(parseGitVersion('git version 2.38.0'), [2, 38, 0]);
  assert.deepEqual(parseGitVersion('git version 2.37'), [2, 37, 0]);
  assert.equal(parseGitVersion('unknown'), null);

  assert.equal(isGitVersionAtLeast([2, 38, 0]), true);
  assert.equal(isGitVersionAtLeast([2, 53, 0]), true);
  assert.equal(isGitVersionAtLeast([3, 0, 0]), true);
  assert.equal(isGitVersionAtLeast([2, 37, 9]), false);

  // 正例：本机 Git 启动校验通过
  const info = await assertGitVersion();
  assert.equal(isGitVersionAtLeast(info.parsed), true);
  const service = await createGitService();
  assert.ok(service instanceof GitService);

  // 反例 1：低于 2.38（2.37.3）抛出明确 GitVersionError
  await assert.rejects(
    createGitService({
      spawnImpl: createFakeSpawn({ stdout: 'git version 2.37.3\n' }) as never,
    }),
    (err: unknown) =>
      err instanceof GitVersionError &&
      err.code === 'GIT_VERSION_UNSUPPORTED' &&
      err.message.includes('2.38')
  );

  // 反例 2：Git 不存在时抛出 GitVersionError
  await withTempDir(async (dir) => {
    await assert.rejects(
      assertGitVersion({ gitExecutable: path.join(dir, 'nonexistent-git-bin') }),
      (err: unknown) => err instanceof GitVersionError && err.code === 'GIT_NOT_INSTALLED'
    );
  });
});

test('spawn 封装：固定注入 longpaths/无交互参数、shell:false、windowsHide:true、收集 stderr 与超时', async () => {
  let capturedCmd = '';
  let capturedArgs: string[] = [];
  let capturedOpts: Record<string, unknown> = {};

  const okRes = await runGit(['status'], {
    spawnImpl: createFakeSpawn({
      stdout: 'clean\n',
      onCall: (cmd, args, opts) => {
        capturedCmd = cmd;
        capturedArgs = args;
        capturedOpts = opts;
      },
    }) as never,
  });

  assert.equal(okRes.stdout, 'clean\n');
  assert.equal(capturedCmd, 'git');
  assert.ok(capturedArgs.includes('-c') && capturedArgs.includes('core.longpaths=true'));
  assert.ok(capturedArgs.includes('--no-pager'));
  assert.equal(capturedOpts.shell, false);
  assert.equal(capturedOpts.windowsHide, true);
  const env = capturedOpts.env as Record<string, string>;
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(env.GIT_ASKPASS, '');
  assert.equal(env.GIT_EDITOR, ':');
  assert.equal(env.LC_ALL, 'C');

  // 反例 1：非 0 退出将 stderr 收集进 GitError
  await assert.rejects(
    runGit(['status'], {
      spawnImpl: createFakeSpawn({ exitCode: 128, stderr: 'fatal: broken ref\n' }) as never,
    }),
    (err: unknown) =>
      err instanceof GitError &&
      err.exitCode === 128 &&
      err.stderr.includes('fatal: broken ref')
  );

  // 反例 2：index.lock 识别为 GitIndexLockError
  await assert.rejects(
    runGit(['commit'], {
      spawnImpl: createFakeSpawn({
        exitCode: 128,
        stderr: "fatal: Unable to create 'repo/.git/index.lock': File exists.\n",
      }) as never,
    }),
    (err: unknown) => err instanceof GitIndexLockError && err.code === 'GIT_INDEX_LOCK'
  );

  // 反例 3：超时抛出 GitTimeoutError
  await assert.rejects(
    runGit(['fetch'], {
      timeoutMs: 30,
      spawnImpl: createFakeSpawn({ hang: true }) as never,
    }),
    (err: unknown) => err instanceof GitTimeoutError && err.timeoutMs === 30
  );
});

// ---------------------------------------------------------------- isRepo / branch / head / dirty

test('isRepo / branch / head / dirty：正例与反例全覆盖', async () => {
  const git = await createGitService();

  // 非 Git 目录反例
  await withTempDir(async (nonRepo) => {
    assert.equal(await git.isRepo(nonRepo), false);
    assert.equal(await git.isRepo(path.join(nonRepo, 'not-exists')), false);
    await assert.rejects(git.branch(nonRepo), GitNotRepoError);
    await assert.rejects(git.head(nonRepo), GitNotRepoError);
    await assert.rejects(git.dirty(nonRepo), GitNotRepoError);
  });

  // 临时 Git 仓库正例与边界
  await withTempDir(async (repo) => {
    initRepo(repo, 'main');
    assert.equal(await git.isRepo(repo), true);
    assert.equal(await git.branch(repo), 'main');
    assert.equal(await git.head(repo), null, '空仓库尚未提交时 head 返回 null');
    assert.equal(await git.dirty(repo), false);

    // 首次提交
    writeRepoFile(repo, 'README.md', 'hello\n');
    rawGit(repo, ['add', 'README.md']);
    rawGit(repo, ['commit', '-m', 'init']);

    const expectedHead = rawGit(repo, ['rev-parse', 'HEAD']).trim();
    assert.equal(await git.head(repo), expectedHead);
    assert.equal(await git.dirty(repo), false);

    // 未跟踪中文含空格文件 -> dirty 为 true
    writeRepoFile(repo, '中文 目录/草稿 文件.txt', 'draft\r\n');
    assert.equal(await git.dirty(repo), true);

    // detached HEAD -> branch 返回 null
    rawGit(repo, ['checkout', '--detach', expectedHead]);
    assert.equal(await git.branch(repo), null);
  });
});

// ---------------------------------------------------------------- resolveBaseRef

test('resolveBaseRef：按 origin/HEAD → origin/main → origin/master → main → master 探测并支持显式指定', async () => {
  const git = await createGitService();

  await withTempDir(async (root) => {
    const bareRemote = path.join(root, 'remote.git');
    const workRepo = path.join(root, 'work');
    const localOnly = path.join(root, 'local-only');
    const customOnly = path.join(root, 'custom-only');
    fs.mkdirSync(bareRemote);
    fs.mkdirSync(workRepo);
    fs.mkdirSync(localOnly);
    fs.mkdirSync(customOnly);

    // 1. 本地只有 master 分支时命中 refs/heads/master
    initRepo(localOnly, 'master');
    writeRepoFile(localOnly, 'a.txt', '1\n');
    rawGit(localOnly, ['add', '.']);
    rawGit(localOnly, ['commit', '-m', 'master init']);
    const masterResolved = await git.resolveBaseRef(localOnly);
    assert.equal(masterResolved.ref, 'refs/heads/master');
    assert.equal(masterResolved.shortName, 'master');

    // 2. 带 origin remote 时优先 origin/HEAD / origin/main，支持 preferred 显式指定
    rawGit(bareRemote, ['init', '--bare', '-b', 'main']);
    initRepo(workRepo, 'main');
    writeRepoFile(workRepo, 'a.txt', '1\n');
    rawGit(workRepo, ['add', '.']);
    rawGit(workRepo, ['commit', '-m', 'base']);
    rawGit(workRepo, ['checkout', '-b', 'release/v1']);
    writeRepoFile(workRepo, 'b.txt', '2\n');
    rawGit(workRepo, ['add', '.']);
    rawGit(workRepo, ['commit', '-m', 'release']);
    rawGit(workRepo, ['remote', 'add', 'origin', bareRemote]);
    rawGit(workRepo, ['push', '-u', 'origin', 'main']);
    rawGit(workRepo, ['remote', 'set-head', 'origin', 'main']);

    const autoOrigin = await git.resolveBaseRef(workRepo);
    assert.equal(autoOrigin.ref, 'refs/remotes/origin/main');
    assert.equal(autoOrigin.shortName, 'origin/main');

    const explicit = await git.resolveBaseRef(workRepo, 'release/v1');
    assert.equal(explicit.ref, 'refs/heads/release/v1');
    assert.equal(explicit.commit, rawGit(workRepo, ['rev-parse', 'release/v1']).trim());

    // 3. 反例：选项注入被拒绝、不存在的 preferred 报错、无标准基线分支报错
    await assert.rejects(git.resolveBaseRef(workRepo, '--exec=calc'), GitValidationError);
    await assert.rejects(git.resolveBaseRef(workRepo, '-main'), GitValidationError);
    await assert.rejects(
      git.resolveBaseRef(workRepo, 'nonexistent-branch'),
      (err: unknown) => err instanceof GitError && err.code === 'GIT_REF_NOT_FOUND'
    );

    initRepo(customOnly, 'trunk');
    writeRepoFile(customOnly, 'x.txt', 'x\n');
    rawGit(customOnly, ['add', '.']);
    rawGit(customOnly, ['commit', '-m', 'trunk']);
    await assert.rejects(
      git.resolveBaseRef(customOnly),
      (err: unknown) => err instanceof GitError && err.code === 'GIT_REF_NOT_FOUND'
    );
  });
});

// ---------------------------------------------------------------- diffSummary（逐行比对 git diff --numstat）

test('diffSummary：含空格、中文、CRLF、重命名与二进制文件，并与直接执行 git diff --numstat 逐行一致', async () => {
  const git = await createGitService();

  // 先直接验证 parseNumstatLines 对 CRLF 行尾与 C-quoted 中文路径的解析
  const syntheticNumstat = [
    '3\t1\t"dir with space/\\344\\270\\255\\346\\226\\207.txt"',
    '-\t-\tassets/binary file.bin',
    '2\t0\told name.txt => new name.txt',
  ].join('\r\n');
  assert.deepEqual(parseNumstatLines(syntheticNumstat), [
    { path: 'dir with space/中文.txt', additions: 3, deletions: 1, binary: false },
    { path: 'assets/binary file.bin', additions: null, deletions: null, binary: true },
    { path: 'new name.txt', oldPath: 'old name.txt', additions: 2, deletions: 0, binary: false },
  ]);

  await withTempDir(async (repo) => {
    initRepo(repo, 'main');
    writeRepoFile(repo, 'normal.txt', 'line1\nline2\n');
    writeRepoFile(repo, 'dir with space/中文 文件.txt', '第一行\r\n第二行\r\n');
    writeRepoFile(repo, 'rename source.txt', 'alpha\nbeta\ngamma\ndelta\n');
    writeRepoFile(repo, 'to-delete.txt', 'bye\n');
    rawGit(repo, ['add', '.']);
    rawGit(repo, ['commit', '-m', 'base commit']);
    const baseSha = rawGit(repo, ['rev-parse', 'HEAD']).trim();

    // 在分支上做各类变更：修改 CRLF 中文含空格文件、重命名、删除、新增二进制文件
    writeRepoFile(repo, 'normal.txt', 'line1\nline2-edited\nline3\n');
    writeRepoFile(repo, 'dir with space/中文 文件.txt', '第一行\r\n第二行修改\r\n新增第三行\r\n');
    fs.renameSync(path.join(repo, 'rename source.txt'), path.join(repo, 'dir with space/重命名 目标.txt'));
    writeRepoFile(repo, 'dir with space/重命名 目标.txt', 'alpha\nbeta\ngamma\ndelta\nepsilon\n');
    fs.rmSync(path.join(repo, 'to-delete.txt'));
    writeRepoFile(repo, 'assets/二进制 文件.bin', Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x00, 0x89, 0x50]));
    rawGit(repo, ['add', '-A']);
    rawGit(repo, ['commit', '-m', 'feature changes']);
    const headSha = rawGit(repo, ['rev-parse', 'HEAD']).trim();

    const summary = await git.diffSummary(repo, { base: baseSha, head: headSha });
    const directRawNumstat = rawGit(repo, ['diff', '--numstat', '-M', baseSha, headSha, '--']);
    const directParsed = parseNumstatLines(directRawNumstat);

    assert.equal(summary.files.length, directParsed.length);
    for (let i = 0; i < directParsed.length; i += 1) {
      assert.equal(summary.files[i].path, directParsed[i].path);
      assert.equal(summary.files[i].oldPath, directParsed[i].oldPath);
      assert.equal(summary.files[i].additions, directParsed[i].additions);
      assert.equal(summary.files[i].deletions, directParsed[i].deletions);
      assert.equal(summary.files[i].binary, directParsed[i].binary);
    }

    const chineseFile = summary.files.find((f) => f.path === 'dir with space/中文 文件.txt');
    assert.ok(chineseFile);
    assert.equal(chineseFile.status, 'M');
    assert.equal(chineseFile.binary, false);

    const binFile = summary.files.find((f) => f.path === 'assets/二进制 文件.bin');
    assert.ok(binFile);
    assert.equal(binFile.status, 'A');
    assert.equal(binFile.binary, true);
    assert.equal(binFile.additions, null);
    assert.equal(binFile.deletions, null);

    const renamedFile = summary.files.find((f) => f.path === 'dir with space/重命名 目标.txt');
    assert.ok(renamedFile);
    assert.equal(renamedFile.status, 'R');
    assert.equal(renamedFile.oldPath, 'rename source.txt');

    // 反例：选项注入、缺少 base、不存在的 ref、非仓库
    await assert.rejects(git.diffSummary(repo, { base: '--output=/tmp/pwn' }), GitValidationError);
    await assert.rejects(git.diffSummary(repo, { base: baseSha, head: '-n' }), GitValidationError);
    await assert.rejects(git.diffSummary(repo, { head: headSha }), GitValidationError);
    await assert.rejects(git.diffSummary(repo, { base: 'nonexistent-ref' }), GitError);
  });

  await withTempDir(async (nonRepo) => {
    await assert.rejects(git.diffSummary(nonRepo), GitNotRepoError);
  });
});

// ---------------------------------------------------------------- diffFile

test('diffFile：单文件 diff、以 - 开头文件名安全传递、二进制与大文件截断', async () => {
  const git = await createGitService();

  await withTempDir(async (repo) => {
    initRepo(repo, 'main');
    writeRepoFile(repo, '中文 报告.txt', 'row1\r\nrow2\r\n');
    writeRepoFile(repo, '-dash-file.txt', 'before\n');
    writeRepoFile(repo, 'large.txt', 'init\n');
    rawGit(repo, ['add', '.']);
    rawGit(repo, ['commit', '-m', 'init']);

    writeRepoFile(repo, '中文 报告.txt', 'row1\r\nrow2-changed\r\n');
    writeRepoFile(repo, '-dash-file.txt', 'after\n');
    writeRepoFile(repo, 'img.bin', Buffer.from([0x00, 0x01, 0x02, 0x00]));
    writeRepoFile(repo, 'large.txt', Array.from({ length: 120 }, (_, i) => `line-${i}`).join('\n') + '\n');
    rawGit(repo, ['add', '.']);

    const zhDiff = await git.diffFile(repo, { path: '中文 报告.txt', staged: true });
    assert.equal(zhDiff.binary, false);
    assert.equal(zhDiff.truncated, false);
    assert.equal(zhDiff.additions, 1);
    assert.equal(zhDiff.deletions, 1);
    assert.match(zhDiff.patch, /\+row2-changed/);

    // 路径以 `-` 开头仍经 `--` 安全当作数据传递
    const dashDiff = await git.diffFile(repo, { path: '-dash-file.txt', staged: true });
    assert.equal(dashDiff.additions, 1);
    assert.equal(dashDiff.deletions, 1);
    assert.match(dashDiff.patch, /\+after/);

    // 二进制文件标识
    const binDiff = await git.diffFile(repo, { path: 'img.bin', staged: true });
    assert.equal(binDiff.binary, true);
    assert.equal(binDiff.additions, null);
    assert.equal(binDiff.deletions, null);

    // 超过行数/字节上限触发 truncated: true
    const truncatedByLines = await git.diffFile(repo, { path: 'large.txt', staged: true, maxLines: 10 });
    assert.equal(truncatedByLines.truncated, true);
    assert.equal(truncatedByLines.patch.split('\n').length, 10);

    const truncatedByBytes = await git.diffFile(repo, { path: 'large.txt', staged: true, maxBytes: 80 });
    assert.equal(truncatedByBytes.truncated, true);
    assert.ok(Buffer.byteLength(truncatedByBytes.patch, 'utf8') <= 80);

    // 反例：空路径、NUL 字节、选项注入 ref、非仓库
    await assert.rejects(git.diffFile(repo, { path: '' }), GitValidationError);
    await assert.rejects(git.diffFile(repo, { path: 'a\0b' }), GitValidationError);
    await assert.rejects(git.diffFile(repo, { path: 'large.txt', base: '-evil' }), GitValidationError);
  });

  await withTempDir(async (nonRepo) => {
    await assert.rejects(git.diffFile(nonRepo, { path: 'a.txt' }), GitNotRepoError);
  });
});

// ---------------------------------------------------------------- log

test('log：支持中文多行提交信息、limit 与区间过滤，空仓库返回空数组', async () => {
  const git = await createGitService();

  await withTempDir(async (repo) => {
    initRepo(repo, 'main');
    assert.deepEqual(await git.log(repo), []);

    writeRepoFile(repo, 'a.txt', '1\n');
    rawGit(repo, ['add', '.']);
    rawGit(repo, ['commit', '-m', '初始提交：建立项目', '-m', '第一行说明\n第二行说明']);
    const c1 = rawGit(repo, ['rev-parse', 'HEAD']).trim();

    writeRepoFile(repo, 'b.txt', '2\n');
    rawGit(repo, ['add', '.']);
    rawGit(repo, ['commit', '-m', 'feat: 第二次提交']);

    const entries = await git.log(repo, { limit: 10 });
    assert.equal(entries.length, 2);
    assert.equal(entries[0].subject, 'feat: 第二次提交');
    assert.equal(entries[1].hash, c1);
    assert.equal(entries[1].subject, '初始提交：建立项目');
    assert.equal(entries[1].body, '第一行说明\n第二行说明');

    const limited = await git.log(repo, { limit: 1, base: c1, ref: 'HEAD' });
    assert.equal(limited.length, 1);
    assert.equal(limited[0].subject, 'feat: 第二次提交');

    // 反例：选项注入 ref、非法 limit、不存在 ref
    await assert.rejects(git.log(repo, { ref: '--exec=evil' }), GitValidationError);
    await assert.rejects(git.log(repo, { limit: 0 }), GitValidationError);
    await assert.rejects(git.log(repo, { ref: 'no-such-branch' }), GitError);
  });

  await withTempDir(async (nonRepo) => {
    await assert.rejects(git.log(nonRepo), GitNotRepoError);
  });
});

// ---------------------------------------------------------------- mergeTree

test('mergeTree：覆盖无冲突与有冲突两种情况且不改动工作区', async () => {
  const git = await createGitService();

  await withTempDir(async (repo) => {
    initRepo(repo, 'main');
    writeRepoFile(repo, 'shared.txt', 'base\n');
    writeRepoFile(repo, '中文 空格.txt', 'base-content\n');
    rawGit(repo, ['add', '.']);
    rawGit(repo, ['commit', '-m', 'base']);

    // 分支 clean-feat：只修改 shared.txt，与 main 修改 other.txt 无冲突
    rawGit(repo, ['checkout', '-b', 'clean-feat']);
    writeRepoFile(repo, 'shared.txt', 'clean-feat-edit\n');
    rawGit(repo, ['commit', '-am', 'clean feat']);

    // 分支 conflict-feat：修改 中文 空格.txt，与 main 产生冲突
    rawGit(repo, ['checkout', 'main']);
    rawGit(repo, ['checkout', '-b', 'conflict-feat']);
    writeRepoFile(repo, '中文 空格.txt', 'from-conflict-feat\n');
    rawGit(repo, ['commit', '-am', 'conflict feat']);

    // 回到 main 并修改 other.txt + 中文 空格.txt
    rawGit(repo, ['checkout', 'main']);
    writeRepoFile(repo, 'other.txt', 'main-other\n');
    writeRepoFile(repo, '中文 空格.txt', 'from-main\n');
    rawGit(repo, ['add', '.']);
    rawGit(repo, ['commit', '-m', 'main diverged']);

    // 1. 无冲突正例
    const cleanRes = await git.mergeTree(repo, { branch1: 'main', branch2: 'clean-feat' });
    assert.equal(cleanRes.clean, true);
    assert.match(cleanRes.tree, /^[0-9a-f]{40,}$/);
    assert.deepEqual(cleanRes.conflicts, []);
    assert.equal(await git.dirty(repo), false, 'mergeTree 不应改动工作区');

    // 2. 有冲突正例（含中文与空格路径）
    const conflictRes = await git.mergeTree(repo, { branch1: 'main', branch2: 'conflict-feat' });
    assert.equal(conflictRes.clean, false);
    assert.match(conflictRes.tree, /^[0-9a-f]{40,}$/);
    assert.ok(conflictRes.conflicts.includes('中文 空格.txt'));
    assert.ok(conflictRes.messages.length > 0);
    assert.equal(await git.dirty(repo), false, '冲突预检不应污染工作区');

    // 3. 反例：选项注入、不存在分支、非仓库
    await assert.rejects(
      git.mergeTree(repo, { branch1: '--write-tree', branch2: 'main' }),
      GitValidationError
    );
    await assert.rejects(
      git.mergeTree(repo, { branch1: 'main', branch2: 'missing-branch' }),
      GitError
    );
  });

  await withTempDir(async (nonRepo) => {
    await assert.rejects(
      git.mergeTree(nonRepo, { branch1: 'main', branch2: 'feat' }),
      GitNotRepoError
    );
  });
});

// ---------------------------------------------------------------- worktree 原语与分支/未合并检测（BE-304 新增）

test('worktreeAdd / worktreeList / branchExists / hasUnmergedCommits / worktreeRemove / worktreePrune', async () => {
  const git = await createGitService();
  await withTempDir(async (tmp) => {
    const repo = path.join(tmp, 'repo');
    const wt1 = path.join(tmp, 'wt-1');
    const wt2 = path.join(tmp, 'wt-中文 目录');
    fs.mkdirSync(repo, { recursive: true });
    initRepo(repo, 'main');
    writeRepoFile(repo, 'init.txt', 'base\n');
    rawGit(repo, ['add', '.']);
    rawGit(repo, ['commit', '-m', 'base']);
    const baseSha = (await git.head(repo))!;

    assert.equal(await git.branchExists(repo, 'main'), true);
    assert.equal(await git.branchExists(repo, 'refs/heads/main'), true);
    assert.equal(await git.branchExists(repo, 'nexus/not-exist'), false);

    await git.worktreeAdd(repo, { path: wt1, branch: 'nexus/wt1', baseCommit: baseSha });
    await git.worktreeAdd(repo, { path: wt2, branch: 'nexus/wt2', baseCommit: baseSha });

    assert.equal(await git.branchExists(repo, 'nexus/wt1'), true);
    assert.equal((await git.hasUnmergedCommits(repo, 'nexus/wt1', 'refs/heads/main')).hasUnmerged, false);

    // 在 wt1 提交一次，应检出未合并提交
    writeRepoFile(wt1, 'feat.txt', 'new commit\n');
    rawGit(wt1, ['add', '.']);
    rawGit(wt1, ['commit', '-m', 'ahead']);
    const unmerged = await git.hasUnmergedCommits(repo, 'nexus/wt1', 'refs/heads/main');
    assert.deepEqual(unmerged, { hasUnmerged: true, aheadCount: 1 });

    const list = await git.worktreeList(repo);
    assert.equal(list.length, 3);
    assert.ok(list.some((e) => path.resolve(e.path) === path.resolve(wt2) && e.branch === 'refs/heads/nexus/wt2'));

    // 正常移除 wt1，然后物理删掉 wt2 再 worktreePrune
    await git.worktreeRemove(repo, wt1);
    assert.equal(fs.existsSync(wt1), false);
    await removeTempDirWithRetry(wt2);
    await git.worktreePrune(repo);

    const listAfter = await git.worktreeList(repo);
    assert.equal(listAfter.length, 1);
    assert.equal(path.resolve(listAfter[0].path), path.resolve(repo));

    // 参数注入拦截
    await assert.rejects(
      git.worktreeAdd(repo, { path: '-bad', branch: 'nexus/x', baseCommit: baseSha }),
      GitValidationError
    );
  });
});
