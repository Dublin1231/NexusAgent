import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { checkStartupGitVersion } from '../app';
import { openDatabase, isDriverAvailable, type SqlDatabase, type SqliteDriverName } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { EventHub, type StreamEvent } from '../events/eventHub';
import { createOutbox } from '../events/outbox';
import { GitError, GitService, createGitService } from '../git';
import {
  recordSandboxSid,
  type AceEntry,
  type AclInspection,
  type Win32AclRunner,
  type Win32RemoveResult,
} from '../process/aclCleanup';
import {
  WorktreeAclCleanupFailedError,
  WorktreeCreationError,
  WorktreePathSecurityError,
  WorktreePrecheckError,
  WorktreeRemovalScheduler,
  WorktreeService,
  WorktreeStateConflictError,
  assertPathInsideRoot,
  buildBaseBranchName,
  buildWorktreePath,
  createWorktreeService,
  resolveDefaultWorktreesRoot,
  resolveUniqueBranchName,
} from '../worktree';
import { loadDefaultResumeChecker } from '../worktree/worktreeService';
import { removeTempDirWithRetry } from './helpers';

async function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-wt-test-'));
  try {
    return await fn(dir);
  } finally {
    await removeTempDirWithRetry(dir, 'worktree.test');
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

function initRepo(dir: string, initialBranch = 'main'): string {
  fs.mkdirSync(dir, { recursive: true });
  rawGit(dir, ['init', '-b', initialBranch]);
  rawGit(dir, ['config', 'user.email', 'wt-tester@nexus.local']);
  rawGit(dir, ['config', 'user.name', 'Nexus WT Tester']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'hello\n', 'utf8');
  rawGit(dir, ['add', '.']);
  rawGit(dir, ['commit', '-m', 'init']);
  return rawGit(dir, ['rev-parse', 'HEAD']).trim();
}

function seedProjectGoalTasks(db: SqlDatabase, projectId: string, repoPath: string, taskIds: string[]): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'Proj', ?, 1, 'main', 'abc', 'main', 'abc', ?, ?)`
  ).run(projectId, repoPath, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, created_at, updated_at)
     VALUES ('g1', ?, 'Goal', 'Do work', 'single', 'claude', 'sonnet', 'single', 'claude', 'idle', 'single', ?, ?)`
  ).run(projectId, now, now);
  taskIds.forEach((taskId, idx) => {
    db.prepare(
      `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
       VALUES (?, 'g1', ?, ?, ?, '进行中', ?, ?, ?)`
    ).run(taskId, projectId, `${idx + 1}.`, `Task ${taskId}`, `nexus/${taskId}`, now, now);
  });
}

function openTestRig(dbPath: string, driver: SqliteDriverName, rootDir: string, extra?: Parameters<typeof createWorktreeService>[0] extends infer O ? Omit<O, 'db' | 'rootDir'> : never) {
  const db = openDatabase(dbPath, driver);
  runMigrations(db);
  const hub = new EventHub(db);
  const outbox = createOutbox(db, hub);
  const events: StreamEvent[] = [];
  hub.subscribe((e) => events.push(e));
  const service = createWorktreeService({ db, rootDir, ...extra });
  return { db, hub, outbox, events, service, close: () => db.close() };
}

const drivers: SqliteDriverName[] = (['better-sqlite3', 'node:sqlite'] as SqliteDriverName[]).filter(
  isDriverAvailable
);

// ---------------------------------------------------------------- W1: 路径生成与根目录约束（§6.1 第 1 行）
test('W1 路径生成与根目录约束（非 ASCII 项目名、超长截断、.. 穿越、符号链接逃逸）', async () => {
  await withTempDir((tmp) => {
    const rootDir = path.join(tmp, 'worktrees-root');
    fs.mkdirSync(rootDir, { recursive: true });

    const defaultWinRoot = resolveDefaultWorktreesRoot(
      { LOCALAPPDATA: 'C:\\Users\\Demo\\AppData\\Local' },
      'win32',
      'C:\\Users\\Demo'
    );
    assert.equal(defaultWinRoot, path.win32.join('C:\\Users\\Demo\\AppData\\Local', 'NexusAgent', 'worktrees'));

    // 非 ASCII 与超长项目名应生成短而合法的路径且落在 rootDir 内
    const wtPath1 = buildWorktreePath({
      rootDir,
      projectId: 'proj-chinese-0001-very-long-id',
      projectSlug: '枢连智元超长中文项目名称测试',
      taskId: 'task-1234567890-abcdef',
      taskShort: '任务一_超长标题_中文_1234567890',
    });
    assert.ok(wtPath1.startsWith(path.resolve(rootDir) + path.sep));
    const rel = path.relative(rootDir, wtPath1);
    assert.ok(rel.length <= 60, `路径过长：${rel}`);
    assert.equal(rel.split(path.sep).length, 2);

    // 两个不同的纯非 ASCII 项目名不冲突
    const wtPath2 = buildWorktreePath({
      rootDir,
      projectId: 'proj-b',
      projectSlug: '另一个中文项目',
      taskId: 't1',
      taskShort: 't1',
    });
    assert.notEqual(wtPath1, wtPath2);

    // 禁止 .. 穿越与越界路径
    assert.throws(
      () => assertPathInsideRoot(path.join(rootDir, '..', 'escape'), rootDir),
      (err: unknown) => err instanceof WorktreePathSecurityError
    );
    assert.throws(
      () => assertPathInsideRoot(tmp, rootDir),
      (err: unknown) => err instanceof WorktreePathSecurityError
    );
    assert.throws(
      () => assertPathInsideRoot(rootDir, rootDir),
      (err: unknown) => err instanceof WorktreePathSecurityError
    );

    // 符号链接 / Junction 逃逸拦截（即使子目录尚未创建）
    const outsideDir = path.join(tmp, 'outside-target');
    fs.mkdirSync(outsideDir, { recursive: true });
    const symlinkInside = path.join(rootDir, 'linked-out');
    fs.symlinkSync(outsideDir, symlinkInside, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(
      () => assertPathInsideRoot(path.join(symlinkInside, 'child-task'), rootDir),
      (err: unknown) => err instanceof WorktreePathSecurityError
    );
  });
});

// ---------------------------------------------------------------- W2: 分支命名规则与重名追加 -2（§6.1 第 2 行）
test('W2 分支命名规则（仅字母数字 -_、<=32 字符）与重名追加 -2/-3', async () => {
  const b1 = buildBaseBranchName('task/01*中文', 'feat: super long branch name for testing!');
  assert.match(b1, /^nexus\/[A-Za-z0-9_-]+$/);
  assert.ok(b1.length <= 32, `分支超长：${b1} (${b1.length})`);

  const existing = new Set<string>([b1]);
  const b2 = await resolveUniqueBranchName('task/01*中文', 'feat: super long branch name for testing!', (c) =>
    existing.has(c)
  );
  assert.ok(b2.endsWith('-2'));
  assert.ok(b2.length <= 32, `追加 -2 后超长：${b2} (${b2.length})`);

  existing.add(b2);
  const b3 = await resolveUniqueBranchName('task/01*中文', 'feat: super long branch name for testing!', (c) =>
    existing.has(c)
  );
  assert.ok(b3.endsWith('-3'));
  assert.ok(b3.length <= 32);
});

// ---------------------------------------------------------------- W3: 基线解析五级回退与同名 tag 不混淆（§6.1 第 3 行）
test('W3 基线解析（显式 > 项目设置 > 自动五级回退）及同名 tag 隔离', async () => {
  await withTempDir(async (tmp) => {
    const remoteBare = path.join(tmp, 'remote.git');
    const repo = path.join(tmp, 'repo');
    const rootDir = path.join(tmp, 'wts');
    rawGit(tmp, ['init', '--bare', remoteBare]);
    initRepo(repo, 'master');
    const masterCommit = rawGit(repo, ['rev-parse', 'HEAD']).trim();
    rawGit(repo, ['remote', 'add', 'origin', remoteBare]);
    rawGit(repo, ['push', '-u', 'origin', 'master']);

    // 造一个与分支同名的 tag，确保 resolveBase 写完整 refs/... 且不混淆
    fs.writeFileSync(path.join(repo, 'v.txt'), 'tag commit\n');
    rawGit(repo, ['add', '.']);
    rawGit(repo, ['commit', '-m', 'second']);
    rawGit(repo, ['tag', 'master', masterCommit]);
    const headCommit = rawGit(repo, ['rev-parse', 'HEAD']).trim();

    const rig = openTestRig(':memory:', drivers[0], rootDir);
    try {
      // 显式指定优先于项目设置
      const explicit = await rig.service.resolveBase(repo, {
        preferredBaseRef: 'refs/heads/master',
        projectBaseRef: 'refs/remotes/origin/master',
      });
      assert.equal(explicit.ref, 'refs/heads/master');
      assert.equal(explicit.commit, headCommit);

      // 项目设置优先于自动探测
      const proj = await rig.service.resolveBase(repo, {
        projectBaseRef: 'refs/remotes/origin/master',
      });
      assert.equal(proj.ref, 'refs/remotes/origin/master');
      assert.equal(proj.commit, masterCommit);

      // 自动探测（origin/master）
      const auto = await rig.service.resolveBase(repo);
      assert.equal(auto.ref, 'refs/remotes/origin/master');
      assert.equal(auto.commit, masterCommit);
    } finally {
      rig.close();
    }
  });
});

// ---------------------------------------------------------------- W4–W10 双驱动覆测试
for (const driver of drivers) {
  test(`[${driver}] W4 创建成功：creating → ready、worktree_state_events 经 outbox 发布`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const rootDir = path.join(tmp, 'wts');
      const baseSha = initRepo(repo, 'main');
      const rig = openTestRig(path.join(tmp, 'db.sqlite'), driver, rootDir);
      try {
        seedProjectGoalTasks(rig.db, 'p1', repo, ['t1']);
        const res = await rig.service.ensureForTask({
          projectId: 'p1',
          projectSlug: 'nexus',
          repoPath: repo,
          taskId: 't1',
          taskShort: 't1',
          branchSlug: 'outbox-test',
          goalId: 'g1',
        });

        assert.equal(res.reused, false);
        assert.equal(res.worktree.status, 'ready');
        assert.equal(res.worktree.baseCommit, baseSha);
        assert.equal(res.worktree.headCommit, baseSha);
        assert.equal(res.worktree.baseRef, 'refs/heads/main');
        assert.ok(fs.existsSync(res.worktree.path));
        assert.ok(res.worktree.path.startsWith(path.resolve(rootDir) + path.sep));

        const stateEvents = rig.db
          .prepare('SELECT sequence, event_type FROM worktree_state_events WHERE aggregate_id = ? ORDER BY sequence')
          .all<{ sequence: number; event_type: string }>(res.worktree.id);
        assert.deepEqual(
          stateEvents.map((e) => e.event_type),
          ['worktree.creating', 'worktree.ready']
        );

        const sseRows = rig.db
          .prepare("SELECT aggregate_type, event_type, published FROM sse_log WHERE aggregate_id = ? ORDER BY id")
          .all<{ aggregate_type: string; event_type: string; published: number }>(res.worktree.id);
        assert.deepEqual(
          sseRows.map((r) => ({ type: r.aggregate_type, ev: r.event_type, pub: Number(r.published) })),
          [
            { type: 'worktree', ev: 'worktree.creating', pub: 1 },
            { type: 'worktree', ev: 'worktree.ready', pub: 1 },
          ]
        );
        assert.deepEqual(
          rig.events.filter((e) => e.aggregateType === 'worktree').map((e) => e.eventType),
          ['worktree.creating', 'worktree.ready']
        );
      } finally {
        rig.close();
      }
    });
  });

  test(`[${driver}] W5 创建失败：置 failed、清理半成品目录、绝不退回主检出`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const rootDir = path.join(tmp, 'wts');
      initRepo(repo, 'main');
      const mainBranchBefore = rawGit(repo, ['branch', '--show-current']).trim();
      const mainHeadBefore = rawGit(repo, ['rev-parse', 'HEAD']).trim();

      const realGit = await createGitService();
      const failingGit = Object.create(realGit) as GitService;
      failingGit.worktreeAdd = async (_cwd, opts) => {
        // 模拟创建半成品后失败
        fs.mkdirSync(opts.path, { recursive: true });
        fs.writeFileSync(path.join(opts.path, 'partial.tmp'), 'broken');
        throw new GitError('模拟 git worktree add 失败');
      };

      const rig = openTestRig(path.join(tmp, 'db.sqlite'), driver, rootDir, { git: failingGit });
      try {
        seedProjectGoalTasks(rig.db, 'p1', repo, ['t1']);
        await assert.rejects(
          rig.service.ensureForTask({
            projectId: 'p1',
            projectSlug: 'nexus',
            repoPath: repo,
            taskId: 't1',
            taskShort: 't1',
            goalId: 'g1',
          }),
          (err: unknown) => {
            assert.ok(err instanceof WorktreeCreationError);
            assert.equal(err.extra?.fallbackToMainAllowed, false);
            return true;
          }
        );

        const wt = rig.service.getByTaskId('t1')!;
        assert.equal(wt.status, 'failed');
        assert.equal(fs.existsSync(wt.path), false, '半成品目录必须被清理');
        assert.notEqual(path.resolve(wt.path), path.resolve(repo));
        assert.equal(rawGit(repo, ['branch', '--show-current']).trim(), mainBranchBefore);
        assert.equal(rawGit(repo, ['rev-parse', 'HEAD']).trim(), mainHeadBefore);
      } finally {
        rig.close();
      }
    });
  });

  test(`[${driver}] W6 复用与 UNIQUE(task_id) 重建：ready 复用、目录丢失不静默新建、removed/failed 更新原行`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const rootDir = path.join(tmp, 'wts');
      initRepo(repo, 'main');
      const rig = openTestRig(path.join(tmp, 'db.sqlite'), driver, rootDir);
      try {
        seedProjectGoalTasks(rig.db, 'p1', repo, ['t1']);
        const first = await rig.service.ensureForTask({
          projectId: 'p1',
          projectSlug: 'nexus',
          repoPath: repo,
          taskId: 't1',
          taskShort: 't1',
          goalId: 'g1',
        });
        const second = await rig.service.ensureForTask({
          projectId: 'p1',
          projectSlug: 'nexus',
          repoPath: repo,
          taskId: 't1',
          taskShort: 't1',
          goalId: 'g1',
        });
        assert.equal(second.reused, true);
        assert.equal(second.worktree.id, first.worktree.id);
        assert.equal(second.worktree.path, first.worktree.path);
        assert.equal(second.worktree.branch, first.worktree.branch);

        // 删除后重建：必须复用原 worktrees 行（task_id UNIQUE），不能再插新行
        await rig.service.remove({ taskId: 't1', repoPath: repo });
        assert.equal(rig.service.getByTaskId('t1')?.status, 'removed');

        const rebuilt = await rig.service.ensureForTask({
          projectId: 'p1',
          projectSlug: 'nexus',
          repoPath: repo,
          taskId: 't1',
          taskShort: 't1',
          goalId: 'g1',
        });
        assert.equal(rebuilt.reused, false);
        assert.equal(rebuilt.worktree.id, first.worktree.id);
        assert.equal(rebuilt.worktree.status, 'ready');
        assert.notEqual(rebuilt.worktree.branch, first.worktree.branch, '原分支保留，新重建分配 -2 分支');
        assert.equal(rig.db.prepare('SELECT COUNT(*) AS n FROM worktrees WHERE task_id = ?').get<any>('t1')!.n, 1);

        // 目录意外丢失时不静默新建，而是置 orphaned 并报错
        await removeTempDirWithRetry(rebuilt.worktree.path);
        await assert.rejects(
          rig.service.ensureForTask({
            projectId: 'p1',
            projectSlug: 'nexus',
            repoPath: repo,
            taskId: 't1',
            taskShort: 't1',
            goalId: 'g1',
          }),
          (err: unknown) => err instanceof WorktreeStateConflictError
        );
        assert.equal(rig.service.getByTaskId('t1')?.status, 'orphaned');
      } finally {
        rig.close();
      }
    });
  });

  test(`[${driver}] W7 删除预检：脏工作区 40920(dirty)、未合并提交 40920(unmerged_commits)、显式放弃可删`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const rootDir = path.join(tmp, 'wts');
      initRepo(repo, 'main');
      const rig = openTestRig(path.join(tmp, 'db.sqlite'), driver, rootDir);
      try {
        seedProjectGoalTasks(rig.db, 'p1', repo, ['t1']);
        const { worktree } = await rig.service.ensureForTask({
          projectId: 'p1',
          projectSlug: 'nexus',
          repoPath: repo,
          taskId: 't1',
          taskShort: 't1',
          goalId: 'g1',
        });

        // 未提交改动 → 40920 reason=dirty
        fs.writeFileSync(path.join(worktree.path, 'dirty.txt'), 'uncommitted\n');
        await assert.rejects(
          rig.service.remove({ id: worktree.id, repoPath: repo }),
          (err: unknown) => err instanceof WorktreePrecheckError && err.code === 40920 && err.reason === 'dirty'
        );

        // 提交后变为未合并提交 → 40920 reason=unmerged_commits
        rawGit(worktree.path, ['add', '.']);
        rawGit(worktree.path, ['commit', '-m', 'work on branch']);
        await assert.rejects(
          rig.service.remove({ id: worktree.id, repoPath: repo }),
          (err: unknown) =>
            err instanceof WorktreePrecheckError && err.code === 40920 && err.reason === 'unmerged_commits'
        );

        // 显式放弃未合并提交 → 成功删除并保留分支
        const outcome = await rig.service.remove({
          id: worktree.id,
          repoPath: repo,
          discardUnmerged: true,
        });
        assert.equal(outcome.branchPreserved, true);
        assert.equal(fs.existsSync(worktree.path), false);
        const branchList = rawGit(repo, ['branch', '--list', worktree.branch]).trim();
        assert.ok(branchList.includes(worktree.branch), '删除后分支必须保留');
      } finally {
        rig.close();
      }
    });
  });

  test(`[${driver}] W8 删除失败重试：立即返回 removing → 后台调度器退避重试 → 原生删除 + prune，分支仍保留`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const rootDir = path.join(tmp, 'wts');
      initRepo(repo, 'main');

      const realGit = await createGitService();
      let removeCalls = 0;
      const lockedGit = Object.create(realGit) as GitService;
      lockedGit.worktreeRemove = async () => {
        removeCalls += 1;
        throw new GitError('EPERM: resource busy or locked');
      };

      let currentMs = Date.parse('2026-11-27T12:00:00.000Z');
      const sleepCalls: number[] = [];
      const rig = openTestRig(path.join(tmp, 'db.sqlite'), driver, rootDir, {
        git: lockedGit,
        retryDelaysMs: [5, 10, 15, 15, 15],
        now: () => new Date(currentMs),
      });
      const scheduler = new WorktreeRemovalScheduler({
        service: rig.service,
        retryDelaysMs: [5, 10, 15, 15, 15],
        now: () => new Date(currentMs),
        sleepFn: async (ms) => {
          sleepCalls.push(ms);
          currentMs += ms;
        },
      });
      try {
        seedProjectGoalTasks(rig.db, 'p1', repo, ['t1']);
        const { worktree } = await rig.service.ensureForTask({
          projectId: 'p1',
          projectSlug: 'nexus',
          repoPath: repo,
          taskId: 't1',
          taskShort: 't1',
          goalId: 'g1',
        });

        const outcome = await rig.service.remove({ id: worktree.id, repoPath: repo });
        assert.equal(outcome.status, 'removing');
        assert.equal(outcome.attempts, 1);
        assert.equal(outcome.nextRetryAt, new Date(currentMs + 5).toISOString());
        assert.equal(removeCalls, 1, '首次 remove 失败后立即返回 removing，不在调用内 sleep 重试');
        assert.deepEqual(sleepCalls, []);
        assert.equal(rig.service.getById(worktree.id)?.status, 'removing');

        scheduler.start();
        const deadline = Date.now() + 5_000;
        while (rig.service.getById(worktree.id)?.status !== 'removed' && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 10));
        }
        await scheduler.stop();

        assert.equal(removeCalls, 6, '初次失败 + 最多 5 次退避重试');
        assert.deepEqual(sleepCalls, [5, 10, 15, 15, 15]);
        assert.equal(fs.existsSync(worktree.path), false);
        assert.equal(rig.service.getById(worktree.id)?.status, 'removed');

        const listAfter = await realGit.worktreeList(repo);
        assert.equal(listAfter.some((w) => path.resolve(w.path) === path.resolve(worktree.path)), false);
        assert.equal(await realGit.branchExists(repo, worktree.branch), true);
      } finally {
        await scheduler.stop();
        rig.close();
      }
    });
  });

  test(`[${driver}] W9 崩溃恢复：removing 交调度器继续删 / creating 目录在与不在 / 库外孤儿 worktree`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const rootDir = path.join(tmp, 'wts');
      const baseSha = initRepo(repo, 'main');
      const rig = openTestRig(path.join(tmp, 'db.sqlite'), driver, rootDir);
      try {
        seedProjectGoalTasks(rig.db, 'p1', repo, ['t_rem', 't_cre_ok', 't_cre_miss']);
        const git = await createGitService();

        // 1) removing 残留
        const wtRem = await rig.service.ensureForTask({
          projectId: 'p1',
          projectSlug: 'nexus',
          repoPath: repo,
          taskId: 't_rem',
          taskShort: 'rem',
        });
        rig.db.prepare("UPDATE worktrees SET status = 'removing' WHERE id = ?").run(wtRem.worktree.id);

        // 2) creating 且目录已在 git 注册并存在 → 补登记为 ready
        const wtCreOkPath = buildWorktreePath({
          rootDir,
          projectId: 'p1',
          projectSlug: 'nexus',
          taskId: 't_cre_ok',
          taskShort: 'creok',
        });
        await git.worktreeAdd(repo, { path: wtCreOkPath, branch: 'nexus/creok', baseCommit: baseSha });
        const now = new Date().toISOString();
        rig.db
          .prepare(
            `INSERT INTO worktrees (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, status, created_at, updated_at)
             VALUES ('wt_cre_ok', 't_cre_ok', 'g1', 'p1', ?, 'nexus/creok', 'refs/heads/main', ?, 'creating', ?, ?)`
          )
          .run(wtCreOkPath, baseSha, now, now);

        // 3) creating 且目录缺失（有半成品目录残片但未注册）→ 置 failed
        const wtCreMissPath = buildWorktreePath({
          rootDir,
          projectId: 'p1',
          projectSlug: 'nexus',
          taskId: 't_cre_miss',
          taskShort: 'cremiss',
        });
        fs.mkdirSync(wtCreMissPath, { recursive: true });
        fs.writeFileSync(path.join(wtCreMissPath, 'half.tmp'), 'x');
        rig.db
          .prepare(
            `INSERT INTO worktrees (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, status, created_at, updated_at)
             VALUES ('wt_cre_miss', 't_cre_miss', 'g1', 'p1', ?, 'nexus/cremiss', 'refs/heads/main', ?, 'creating', ?, ?)`
          )
          .run(wtCreMissPath, baseSha, now, now);

        // 4) 库外孤儿 worktree（磁盘和 git 存在，但 worktrees 表无记录）
        const orphanPath = path.join(rootDir, 'orphan-on-disk');
        await git.worktreeAdd(repo, { path: orphanPath, branch: 'nexus/orphan-ext', baseCommit: baseSha });

        const report = await rig.service.recover();
        assert.deepEqual(report.removedFromRemoving, []);
        assert.deepEqual(report.pendingRemoving, [wtRem.worktree.id]);
        assert.equal(rig.service.getById(wtRem.worktree.id)?.status, 'removing');

        const scheduler = new WorktreeRemovalScheduler({ service: rig.service });
        await scheduler.runDue();
        assert.equal(rig.service.getById(wtRem.worktree.id)?.status, 'removed');

        assert.deepEqual(report.recoveredReadyFromCreating, ['wt_cre_ok']);
        assert.equal(rig.service.getById('wt_cre_ok')?.status, 'ready');

        assert.deepEqual(report.markedFailedFromCreating, ['wt_cre_miss']);
        assert.equal(rig.service.getById('wt_cre_miss')?.status, 'failed');
        assert.equal(fs.existsSync(wtCreMissPath), false);

        assert.equal(report.orphanedDiskWorktrees.length, 1);
        assert.equal(path.resolve(report.orphanedDiskWorktrees[0].path), path.resolve(orphanPath));
        assert.equal(rig.db.prepare("SELECT COUNT(*) AS n FROM worktrees WHERE status = 'orphaned'").get<any>()!.n, 0);

        await git.worktreeRemove(repo, orphanPath);
      } finally {
        rig.close();
      }
    });
  });

  test(`[${driver}] W10 自动清理：只认 merges.finished_at(succeeded)、缺合并记录跳过、S-13 可续接跳过`, async () => {
    await withTempDir(async (tmp) => {
      const repo = path.join(tmp, 'repo');
      const rootDir = path.join(tmp, 'wts');
      const baseSha = initRepo(repo, 'main');
      const fixedNow = new Date('2026-11-27T12:00:00.000Z');
      const rig = openTestRig(path.join(tmp, 'db.sqlite'), driver, rootDir, {
        now: () => fixedNow,
        supportsResume: (adapterId) => adapterId === 'claude-code',
      });
      try {
        seedProjectGoalTasks(rig.db, 'p1', repo, ['t_old', 't_nomerge', 't_s13']);
        const oldWt = (
          await rig.service.ensureForTask({ projectId: 'p1', projectSlug: 'nexus', repoPath: repo, taskId: 't_old', taskShort: 'old' })
        ).worktree;
        const noMergeWt = (
          await rig.service.ensureForTask({
            projectId: 'p1',
            projectSlug: 'nexus',
            repoPath: repo,
            taskId: 't_nomerge',
            taskShort: 'nomerge',
          })
        ).worktree;
        const s13Wt = (
          await rig.service.ensureForTask({ projectId: 'p1', projectSlug: 'nexus', repoPath: repo, taskId: 't_s13', taskShort: 's13' })
        ).worktree;

        const tenDaysAgo = '2026-11-17T12:00:00.000Z';
        // 故意把三行的 worktrees.updated_at 都设成 10 天前，验证绝不拿 updated_at 兜底
        rig.db.prepare("UPDATE worktrees SET status = 'merged', updated_at = ?").run(tenDaysAgo);

        // t_old 有成功的 merges 记录（10 天前）
        rig.db
          .prepare(
            `INSERT INTO merges (id, task_id, target_branch, strategy, status, merge_commit, created_at, finished_at)
             VALUES ('m1', 't_old', 'main', 'merge', 'succeeded', ?, ?, ?)`
          )
          .run(baseSha, tenDaysAgo, tenDaysAgo);

        // t_nomerge 只有 failed 记录，没有 succeeded 记录
        rig.db
          .prepare(
            `INSERT INTO merges (id, task_id, target_branch, strategy, status, created_at, finished_at)
             VALUES ('m2', 't_nomerge', 'main', 'merge', 'failed', ?, ?)`
          )
          .run(tenDaysAgo, tenDaysAgo);

        // t_s13 有成功的 merges 记录，但绑定了一条 S-13 可续接中断运行（011 迁移后收紧为 outcome='interrupted'）
        rig.db
          .prepare(
            `INSERT INTO merges (id, task_id, target_branch, strategy, status, merge_commit, created_at, finished_at)
             VALUES ('m3', 't_s13', 'main', 'merge', 'succeeded', ?, ?, ?)`
          )
          .run(baseSha, tenDaysAgo, tenDaysAgo);
        rig.db
          .prepare(
            `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, outcome, commit_ref, session_ref, worktree_id, queued_at, created_at, updated_at)
             VALUES ('r_s13', 't_s13', 'g1', 'claude-code', '已终止', 'interrupted', ?, 'sess-xyz', ?, ?, ?, ?)`
          )
          .run(baseSha, s13Wt.id, tenDaysAgo, tenDaysAgo, tenDaysAgo);

        const cleanItems = await rig.service.autoCleanMerged({ retentionDays: 7 });
        const byTask = new Map(cleanItems.map((i) => [i.taskId, i]));

        assert.equal(byTask.get('t_old')?.action, 'removed');
        assert.equal(fs.existsSync(oldWt.path), false);
        assert.equal(rig.service.getById(oldWt.id)?.status, 'removed');

        assert.equal(byTask.get('t_nomerge')?.action, 'skipped');
        assert.match(byTask.get('t_nomerge')!.reason, /缺少合并记录/);
        assert.equal(fs.existsSync(noMergeWt.path), true);

        assert.equal(byTask.get('t_s13')?.action, 'skipped');
        assert.match(byTask.get('t_s13')!.reason, /S-13/);
        assert.equal(fs.existsSync(s13Wt.path), true);
      } finally {
        rig.close();
      }
    });
  });
}

// ---------------------------------------------------------------- W11: ACL 衔接（§6.1 / BE-310b）
test('W11 ACL 衔接：回收前后调用 cleanupWorktreeAcl；清理失败保留备份且如实上报', async () => {
  await withTempDir(async (tmp) => {
    const repo = path.join(tmp, 'repo');
    const rootDir = path.join(tmp, 'wts');
    const dataDir = path.join(tmp, 'data');
    initRepo(repo, 'main');

    const capSid = 'S-1-5-21-3111111111-3222222222-3333333333-1009';
    const userSid = 'S-1-5-21-3111111111-3222222222-3333333333-1001';
    const baseSddl = `O:${userSid}G:${userSid}D:AI(A;OICI;FA;;;SY)(A;OICI;FA;;;${userSid})`;
    const poisonedSddl = `${baseSddl}(A;OICI;0x1301bf;;;${capSid})`;

    const makeInspection = (p: string, hasSid: boolean): AclInspection => {
      const aces: AceEntry[] = [
        { index: 0, aceType: 0, aceFlags: 3, isInherited: false, accessMask: 0x1f01ff, sid: 'S-1-5-18', lsaStatus: 'mapped' },
        { index: 1, aceType: 0, aceFlags: 3, isInherited: false, accessMask: 0x1f01ff, sid: userSid, lsaStatus: 'mapped' },
      ];
      if (hasSid) {
        aces.push({ index: 2, aceType: 0, aceFlags: 3, isInherited: false, accessMask: 0x1301bf, sid: capSid, lsaStatus: 'none_mapped' });
      }
      return {
        path: p,
        sddl: hasSid ? poisonedSddl : baseSddl,
        controlFlags: 0,
        isProtected: false,
        ownerSid: userSid,
        groupSid: userSid,
        currentUserSid: userSid,
        aces,
      };
    };

    const calls: string[] = [];
    const removedSet = new Set<string>();
    const runner: Win32AclRunner = {
      inspect(targetPath) {
        calls.push(`inspect:${targetPath}`);
        return makeInspection(targetPath, !removedSet.has(targetPath.toLowerCase()));
      },
      removeSids(targetPath, targetSids, dryRun): Win32RemoveResult {
        calls.push(`remove:${targetPath}:${targetSids.join(',')}`);
        if (!dryRun) removedSet.add(targetPath.toLowerCase());
        return {
          path: targetPath,
          dryRun,
          sddlBefore: poisonedSddl,
          sddlAfter: baseSddl,
          removedCount: 1,
          removedAces: [makeInspection(targetPath, true).aces[2]],
          skippedMappedSids: [],
          after: makeInspection(targetPath, false),
        };
      },
    };

    const rig = openTestRig(path.join(tmp, 'db.sqlite'), drivers[0], rootDir);
    try {
      seedProjectGoalTasks(rig.db, 'p1', repo, ['t_ok', 't_fail']);
      const okWt = (
        await rig.service.ensureForTask({ projectId: 'p1', projectSlug: 'nexus', repoPath: repo, taskId: 't_ok', taskShort: 'aclok' })
      ).worktree;
      recordSandboxSid({
        dataDir,
        targetPath: okWt.path,
        scope: 'worktree',
        sids: [capSid],
        baselineSids: [userSid],
      });

      const outcome = await rig.service.remove({
        id: okWt.id,
        repoPath: repo,
        acl: { dataDir, targetSids: [capSid], baselineSids: [userSid], runner },
      });
      assert.equal(outcome.acl.skippedNonWindows, false);
      assert.ok(outcome.acl.before.some((r) => r.status === 'cleaned'));
      assert.ok(calls.some((c) => c.startsWith('remove:')));

      // ACL 清理失败：保留备份、记录 last_error、如实报错且不删除 worktree
      const failWt = (
        await rig.service.ensureForTask({ projectId: 'p1', projectSlug: 'nexus', repoPath: repo, taskId: 't_fail', taskShort: 'aclfail' })
      ).worktree;
      const failingRunner: Win32AclRunner = {
        inspect(targetPath) {
          return makeInspection(targetPath, true);
        },
        removeSids() {
          throw new Error('模拟 Win32 SetNamedSecurityInfoW 失败');
        },
      };
      await assert.rejects(
        rig.service.remove({
          id: failWt.id,
          repoPath: repo,
          acl: { dataDir, targetSids: [capSid], baselineSids: [userSid], runner: failingRunner },
        }),
        (err: unknown) => err instanceof WorktreeAclCleanupFailedError && err.stage === 'before'
      );
      const backupsDir = path.join(dataDir, 'acl-backups');
      assert.ok(fs.existsSync(backupsDir) && fs.readdirSync(backupsDir).some((f) => f.endsWith('.json')), '失败时必须保留 SDDL 备份');
      assert.equal(fs.existsSync(failWt.path), true, '回收前 ACL 失败不应删除 worktree');
      assert.match(rig.service.getById(failWt.id)?.lastError ?? '', /ACL 清理失败/);
    } finally {
      rig.close();
    }
  });
});

// ---------------------------------------------------------------- W11b: Windows 本机真实测试目录 ACE 集成（§6.1 / BE-310b）
test('W11b ACL 衔接（Windows 本机真实 ACE）：回收时清理无映射能力 SID 并保留 SDDL 备份', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir(async (tmp) => {
    const repo = path.join(tmp, 'repo');
    const rootDir = path.join(tmp, 'wts');
    const dataDir = path.join(tmp, 'data');
    initRepo(repo, 'main');

    const rig = openTestRig(path.join(tmp, 'db.sqlite'), drivers[0], rootDir);
    try {
      seedProjectGoalTasks(rig.db, 'p1', repo, ['t_real_acl']);
      const wt = (
        await rig.service.ensureForTask({
          projectId: 'p1',
          projectSlug: 'nexus',
          repoPath: repo,
          taskId: 't_real_acl',
          taskShort: 'realacl',
        })
      ).worktree;

      const syntheticSid = 'S-1-5-21-3111111111-3222222222-3333333333-887766';
      const ps = `
$ErrorActionPreference = 'Stop'
$sid = New-Object System.Security.Principal.SecurityIdentifier($env:NEXUS_TEST_SID)
$item = Get-Item -LiteralPath $env:NEXUS_TEST_DIR
$acl = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access)
$acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule(
  $sid,
  [System.Security.AccessControl.FileSystemRights]::Modify,
  ([System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit),
  [System.Security.AccessControl.PropagationFlags]::None,
  [System.Security.AccessControl.AccessControlType]::Allow
)))
$item.SetAccessControl($acl)
`;
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], {
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, NEXUS_TEST_DIR: wt.path, NEXUS_TEST_SID: syntheticSid },
      });

      const outcome = await rig.service.remove({
        id: wt.id,
        repoPath: repo,
        acl: { dataDir, targetSids: [syntheticSid] },
      });
      assert.equal(outcome.acl.skippedNonWindows, false);
      const beforeWt = outcome.acl.before.find((r) => path.resolve(r.targetPath) === path.resolve(wt.path));
      assert.equal(beforeWt?.status, 'cleaned');
      assert.equal(beforeWt?.verified, true);
      assert.ok(beforeWt?.removedSids.includes(syntheticSid));
      assert.ok(beforeWt?.backupFile && fs.existsSync(beforeWt.backupFile));
      assert.equal(fs.existsSync(wt.path), false);
    } finally {
      rig.close();
    }
  });
});

// ---------------------------------------------------------------- W12: 启动时 Git 版本检测（§6.2 / app.ts）
test('W12 启动时 Git 版本检测：版本不足时按 §6.2 提示升级', async () => {
  const realOk = await checkStartupGitVersion({ log: () => {}, warn: () => {} });
  assert.equal(realOk.ok, true);
  assert.ok(realOk.version);

  const warnings: string[] = [];
  const fakeOldGit = {
    spawnImpl: (() => {
      const child = new EventEmitter() as any;
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      process.nextTick(() => {
        child.stdout.end('git version 2.30.0.windows.1\n');
        child.stderr.end();
        child.emit('close', 0, null);
      });
      return child;
    }) as any,
  };
  const oldRes = await checkStartupGitVersion({
    ...fakeOldGit,
    log: () => {},
    warn: (m) => warnings.push(m),
  });
  assert.equal(oldRes.ok, false);
  assert.match(oldRes.warning ?? '', /升级|2\.38/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Git 版本未满足最低要求/);
});

// ---------------------------------------------------------------- W13: loadDefaultResumeChecker 收紧判定（BE-311）
test('W13 loadDefaultResumeChecker：仅 supportsNativeResume === true 且 resume=verified 时允许续接', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-resume-check-'));
  try {
    const capFile = path.join(tmpDir, 'capabilities.json');
    fs.writeFileSync(
      capFile,
      JSON.stringify({
        'missing-flag': {
          capabilities: {
            resume: { status: 'verified' },
          },
        },
        'false-flag': {
          capabilities: {
            resume: { status: 'verified' },
            supportsNativeResume: false,
          },
        },
        'string-true-flag': {
          capabilities: {
            resume: { status: 'verified' },
            supportsNativeResume: 'true',
          },
        },
        'true-unverified-resume': {
          capabilities: {
            resume: { status: 'unverified' },
            supportsNativeResume: true,
          },
        },
        'true-verified': {
          capabilities: {
            resume: { status: 'verified' },
            supportsNativeResume: true,
          },
        },
      }),
      'utf8'
    );

    const checker = loadDefaultResumeChecker(capFile);
    assert.equal(checker('missing-flag'), false, '缺失 supportsNativeResume 时不得仅凭 resume.status 放行');
    assert.equal(checker('false-flag'), false, 'supportsNativeResume=false 时不得放行');
    assert.equal(checker('string-true-flag'), false, '非严格布尔 true 时不得放行');
    assert.equal(checker('true-unverified-resume'), false, 'resume 未验证时不得放行');
    assert.equal(checker('true-verified'), true, 'supportsNativeResume===true 且 resume=verified 才放行');
    assert.equal(checker('unknown-adapter'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
