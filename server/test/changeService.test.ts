import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { openDatabase, isDriverAvailable, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { DomainError } from '../errors';
import { createGitService, type GitService } from '../git';
import { createChangeService, type ChangeService } from '../services/changeService';
import { createChangeRouter } from '../routes/changeRoutes';
import { removeTempDirWithRetry } from './helpers';

const DRIVER = isDriverAvailable('better-sqlite3') ? 'better-sqlite3' : 'node:sqlite';

interface Rig {
  root: string;
  repo: string;
  worktreePath: string;
  worktreeId: string;
  taskId: string;
  base: string;
  db: SqlDatabase;
  git: GitService;
  changes: ChangeService;
}

function rawGit(cwd: string, args: string[]): string {
  return execFileSync('git', ['--no-pager', '-c', 'core.longpaths=true', '-c', 'core.quotepath=false', ...args], {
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

function writeFile(base: string, relPath: string, content: string | Buffer): void {
  const full = path.join(base, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function seedTaskAndWorktree(db: SqlDatabase, repo: string, worktreePath: string, base: string, worktreeId: string): string {
  const now = new Date().toISOString();
  const taskId = 'task-be501';
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES ('proj-be501', 'BE501 Repo', ?, 1, 'main', ?, 'main', ?, ?, ?)`
  ).run(repo, base, base, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, created_at, updated_at)
     VALUES ('goal-be501', 'proj-be501', 'BE501', 'changes', 'single', 'codex', 'gpt', 'single', 'codex', 'idle', 'single', ?, ?)`
  ).run(now, now);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, status, branch, created_at, updated_at)
     VALUES (?, 'goal-be501', 'proj-be501', '501', 'BE-501', '进行中', 'nexus/be501', ?, ?)`
  ).run(taskId, now, now);
  db.prepare(
    `INSERT INTO worktrees (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, head_commit, status, dirty, created_at, updated_at)
     VALUES (?, ?, 'goal-be501', 'proj-be501', ?, 'nexus/be501', 'main', ?, NULL, 'ready', 0, ?, ?)`
  ).run(worktreeId, taskId, worktreePath, base, now, now);
  return taskId;
}

async function createRig(): Promise<Rig> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-change-test-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  rawGit(repo, ['init', '-b', 'main']);
  rawGit(repo, ['config', 'user.email', 'change-tester@nexus.local']);
  rawGit(repo, ['config', 'user.name', 'Nexus Change Tester']);
  rawGit(repo, ['config', 'core.autocrlf', 'false']);

  writeFile(repo, 'README.md', 'base\n');
  writeFile(repo, 'modify.txt', 'base modify\n');
  writeFile(repo, 'delete.txt', 'base delete\n');
  writeFile(repo, 'old-name.txt', 'base rename\n');
  fs.writeFileSync(path.join(repo, 'blob.bin'), Buffer.from([0, 1, 2, 3]));
  rawGit(repo, ['add', '-A']);
  rawGit(repo, ['commit', '-m', 'base']);
  const base = rawGit(repo, ['rev-parse', 'HEAD']).trim();

  const worktreePath = path.join(root, 'worktree');
  rawGit(repo, ['worktree', 'add', '-b', 'nexus/be501', worktreePath, base]);
  rawGit(worktreePath, ['config', 'user.email', 'change-tester@nexus.local']);
  rawGit(worktreePath, ['config', 'user.name', 'Nexus Change Tester']);

  writeFile(worktreePath, 'modify.txt', 'changed modify\n');
  fs.rmSync(path.join(worktreePath, 'delete.txt'));
  writeFile(worktreePath, 'added.txt', 'added\n');
  fs.renameSync(path.join(worktreePath, 'old-name.txt'), path.join(worktreePath, 'renamed.txt'));
  fs.writeFileSync(path.join(worktreePath, 'blob.bin'), Buffer.from([0, 9, 9, 9, 0]));
  writeFile(worktreePath, 'large-lines.txt', Array.from({ length: 6000 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
  writeFile(worktreePath, 'large-bytes.txt', 'x'.repeat(1_100_000) + '\n');
  rawGit(worktreePath, ['add', '-A']);
  rawGit(worktreePath, ['commit', '-m', 'nexus: run test 快照']);

  const db = openDatabase(':memory:', DRIVER);
  runMigrations(db);
  const worktreeId = 'wt-be501';
  const taskId = seedTaskAndWorktree(db, repo, worktreePath, base, worktreeId);
  const git = await createGitService();
  const changes = createChangeService({ db, git });

  return { root, repo, worktreePath, worktreeId, taskId, base, db, git, changes };
}

async function closeRig(rig: Rig): Promise<void> {
  rig.db.close();
  try {
    rawGit(rig.repo, ['worktree', 'remove', '--force', rig.worktreePath]);
  } catch {
    /* 临时目录整体删除即可 */
  }
  await removeTempDirWithRetry(rig.root, 'changeService.test');
}

function parseNumstat(output: string): Map<string, { additions: number | null; deletions: number | null }> {
  const tokens = output.split('\0');
  const result = new Map<string, { additions: number | null; deletions: number | null }>();
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    const [add, del, file] = token.split('\t');
    if (file === '') {
      i += 2;
      const newPath = tokens[i];
      result.set(newPath, {
        additions: add === '-' ? null : Number(add),
        deletions: del === '-' ? null : Number(del),
      });
      continue;
    }
    result.set(file, {
      additions: add === '-' ? null : Number(add),
      deletions: del === '-' ? null : Number(del),
    });
  }
  return result;
}

function parseNameStatus(output: string): Map<string, string> {
  const tokens = output.split('\0');
  const result = new Map<string, string>();
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    if (token.startsWith('R') || token.startsWith('C')) {
      const newPath = tokens[i + 2];
      result.set(newPath, token[0]);
      i += 2;
    } else {
      result.set(tokens[i + 1], token[0]);
    }
  }
  return result;
}

const CHANGE_TYPE: Record<string, string> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'modified',
  U: 'modified',
  X: 'modified',
};

test('变更摘要与 git diff --numstat/--name-status 一致', async () => {
  const rig = await createRig();
  try {
    const expectedNumstat = parseNumstat(rawGit(rig.worktreePath, ['diff', '--numstat', '-M', '-z', rig.base]));
    const expectedStatus = parseNameStatus(rawGit(rig.worktreePath, ['diff', '--name-status', '-M', '-z', rig.base]));
    const dto = await rig.changes.getTaskChanges(rig.taskId);

    assert.equal(dto.baseCommit, rig.base);
    assert.equal(dto.totalFiles, expectedNumstat.size);
    assert.equal(dto.files.length, expectedNumstat.size);

    let expectedAdditions = 0;
    let expectedDeletions = 0;
    for (const [filePath, expected] of expectedNumstat) {
      const actual = dto.files.find((file) => file.path === filePath);
      assert.ok(actual, `缺少文件 ${filePath}`);
      assert.equal(actual.additions, expected.additions, `${filePath} additions`);
      assert.equal(actual.deletions, expected.deletions, `${filePath} deletions`);
      assert.equal(actual.changeType, CHANGE_TYPE[expectedStatus.get(filePath)!], `${filePath} status`);
      if (expected.additions !== null) expectedAdditions += expected.additions;
      if (expected.deletions !== null) expectedDeletions += expected.deletions;
    }
    assert.equal(dto.totalAdditions, expectedAdditions);
    assert.equal(dto.totalDeletions, expectedDeletions);
  } finally {
    await closeRig(rig);
  }
});

test('单文件 diff 与 git diff -- <file> 一致；二进制与大文件按约束折叠', async () => {
  const rig = await createRig();
  try {
    const expected = rawGit(rig.worktreePath, ['diff', '--no-color', '-M', rig.base, '--', 'modify.txt']);
    const actual = await rig.changes.getChangeFile(rig.taskId, 'modify.txt');
    assert.equal(actual.patch, expected);
    assert.equal(actual.truncated, false);
    assert.equal(actual.binary, false);

    const binary = await rig.changes.getChangeFile(rig.taskId, 'blob.bin');
    assert.equal(binary.binary, true);
    assert.equal(binary.patch, '二进制文件已变更');

    const manyLines = await rig.changes.getChangeFile(rig.taskId, 'large-lines.txt');
    assert.equal(manyLines.truncated, true);
    assert.ok(manyLines.patch.split('\n').length <= 5000);

    const manyBytes = await rig.changes.getChangeFile(rig.taskId, 'large-bytes.txt');
    assert.equal(manyBytes.truncated, true);
    assert.ok(Buffer.byteLength(manyBytes.patch, 'utf8') <= 1024 * 1024);
  } finally {
    await closeRig(rig);
  }
});

test('读接口在 index.lock 存在时独立报错，移除后恢复', async () => {
  const rig = await createRig();
  try {
    const lockPath = path.resolve(rig.worktreePath, rawGit(rig.worktreePath, ['rev-parse', '--git-path', 'index.lock']).trim());
    fs.writeFileSync(lockPath, '');
    const expectIndexLock = (err: unknown) =>
      err instanceof DomainError &&
      err.code === ApiStatusCode.CONFLICT &&
      err.message.includes('index.lock') &&
      (err.extra as { reason?: string } | undefined)?.reason === 'index-lock';

    await assert.rejects(() => rig.changes.getTaskChanges(rig.taskId), expectIndexLock);
    await assert.rejects(() => rig.changes.getChangeFile(rig.taskId, 'modify.txt'), expectIndexLock);

    fs.rmSync(lockPath, { force: true });
    const list = await rig.changes.getTaskChanges(rig.taskId);
    assert.ok(list.totalFiles > 0);
    const file = await rig.changes.getChangeFile(rig.taskId, 'modify.txt');
    assert.equal(file.path, 'modify.txt');
  } finally {
    await closeRig(rig);
  }
});

test('撤销：worktree/活跃 run 占用时拒绝；index.lock 独立报错；指定文件与全部回滚', async () => {
  const rig = await createRig();
  try {
    rig.db.prepare("UPDATE worktrees SET status = 'in_use' WHERE id = ?").run(rig.worktreeId);
    await assert.rejects(
      () => rig.changes.revertChange(rig.taskId, { filePath: 'modify.txt' }),
      (err: unknown) =>
        err instanceof DomainError &&
        err.code === ApiStatusCode.CONFLICT &&
        (err.extra as { reason?: string } | undefined)?.reason === 'worktree-not-exclusive'
    );
    rig.db.prepare("UPDATE worktrees SET status = 'ready' WHERE id = ?").run(rig.worktreeId);

    const now = new Date().toISOString();
    rig.db.prepare(
      `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, worktree_id, queued_at, created_at, updated_at)
       VALUES ('run-active', ?, 'goal-be501', 'fake', '运行中', ?, ?, ?, ?, ?)`
    ).run(rig.taskId, rig.base, rig.worktreeId, now, now, now);
    await assert.rejects(
      () => rig.changes.revertChange(rig.taskId, { filePath: 'modify.txt' }),
      (err: unknown) =>
        err instanceof DomainError &&
        (err.extra as { reason?: string; runs?: unknown[] } | undefined)?.reason === 'worktree-not-exclusive' &&
        ((err.extra as { runs?: unknown[] }).runs?.length ?? 0) === 1
    );
    rig.db
      .prepare("UPDATE runs SET status = '已完成', outcome = 'succeeded', ended_at = ?, updated_at = ? WHERE id = 'run-active'")
      .run(now, now);

    const lockPath = path.resolve(rig.worktreePath, rawGit(rig.worktreePath, ['rev-parse', '--git-path', 'index.lock']).trim());
    fs.writeFileSync(lockPath, '');
    const headBeforeLock = rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim();
    await assert.rejects(
      () => rig.changes.revertChange(rig.taskId, { filePath: 'modify.txt' }),
      (err: unknown) =>
        err instanceof DomainError &&
        err.message.includes('index.lock') &&
        (err.extra as { reason?: string } | undefined)?.reason === 'index-lock'
    );
    assert.equal(rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim(), headBeforeLock);
    fs.rmSync(lockPath, { force: true });

    writeFile(rig.worktreePath, 'README.md', 'staged unrelated\n');
    rawGit(rig.worktreePath, ['add', '--', 'README.md']);
    const one = await rig.changes.revertChange(rig.taskId, { filePath: 'modify.txt' });
    assert.equal(one.committed, true);
    assert.equal(fs.readFileSync(path.join(rig.worktreePath, 'modify.txt'), 'utf8'), 'base modify\n');
    const stagedAfterOne = rawGit(rig.worktreePath, ['diff', '--cached', '--name-only'])
      .trim()
      .split('\n')
      .filter(Boolean);
    assert.deepEqual(stagedAfterOne, ['README.md']);
    const rowAfterOne = rig.db
      .prepare('SELECT head_commit, dirty FROM worktrees WHERE id = ?')
      .get<{ head_commit: string; dirty: number }>(rig.worktreeId)!;
    assert.equal(rowAfterOne.head_commit, rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim());
    assert.equal(Number(rowAfterOne.dirty), 1);
    const afterOne = await rig.changes.getTaskChanges(rig.taskId);
    assert.equal(afterOne.files.some((file) => file.path === 'modify.txt'), false);
    assert.ok(afterOne.files.length > 0);
    rawGit(rig.worktreePath, ['reset', '--hard', 'HEAD']);

    const all = await rig.changes.revertChange(rig.taskId, { all: true });
    assert.ok(all.reverted.length > 0);
    const afterAll = await rig.changes.getTaskChanges(rig.taskId);
    assert.equal(afterAll.totalFiles, 0);
    assert.equal(rawGit(rig.worktreePath, ['status', '--porcelain']).trim(), '');
    const rowAfterAll = rig.db
      .prepare('SELECT head_commit, dirty FROM worktrees WHERE id = ?')
      .get<{ head_commit: string; dirty: number }>(rig.worktreeId)!;
    assert.equal(rowAfterAll.head_commit, rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim());
    assert.equal(Number(rowAfterAll.dirty), 0);
    assert.equal(fs.readFileSync(path.join(rig.worktreePath, 'delete.txt'), 'utf8'), 'base delete\n');
    assert.equal(fs.existsSync(path.join(rig.worktreePath, 'added.txt')), false);
    assert.equal(fs.existsSync(path.join(rig.worktreePath, 'old-name.txt')), true);
    assert.equal(fs.existsSync(path.join(rig.worktreePath, 'renamed.txt')), false);
    assert.deepEqual(fs.readFileSync(path.join(rig.worktreePath, 'blob.bin')), Buffer.from([0, 1, 2, 3]));

    rig.db.prepare("UPDATE worktrees SET head_commit = 'deadbeef', dirty = 1 WHERE id = ?").run(rig.worktreeId);
    const none = await rig.changes.revertChange(rig.taskId, { all: true });
    assert.equal(none.committed, false);
    assert.equal(none.reverted.length, 0);
    const rowAfterNone = rig.db
      .prepare('SELECT head_commit, dirty FROM worktrees WHERE id = ?')
      .get<{ head_commit: string; dirty: number }>(rig.worktreeId)!;
    assert.equal(rowAfterNone.head_commit, rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim());
    assert.equal(Number(rowAfterNone.dirty), 0);

    writeFile(rig.worktreePath, 'modify.txt', 'uncommitted only\n');
    const uncommitted = await rig.changes.revertChange(rig.taskId, { filePath: 'modify.txt' });
    assert.equal(uncommitted.committed, false);
    assert.equal(uncommitted.commit, null);
    const rowAfterUncommitted = rig.db
      .prepare('SELECT head_commit, dirty FROM worktrees WHERE id = ?')
      .get<{ head_commit: string; dirty: number }>(rig.worktreeId)!;
    assert.equal(rowAfterUncommitted.head_commit, rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim());
    assert.equal(Number(rowAfterUncommitted.dirty), 0);
  } finally {
    await closeRig(rig);
  }
});

test('changeRoutes：三个路由挂载、查询/体校验失败返回 40002', async () => {
  const rig = await createRig();
  const app = express();
  app.use(express.json());
  app.use(createChangeRouter({ changes: rig.changes }));
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const api = async (pathname: string, init?: RequestInit & { json?: unknown }) => {
    const headers: Record<string, string> = { ...((init?.headers as Record<string, string>) || {}) };
    let requestBody = init?.body;
    if (init?.json !== undefined) {
      headers['content-type'] = 'application/json';
      requestBody = JSON.stringify(init.json);
    }
    const res = await fetch(baseUrl + pathname, { ...init, headers, body: requestBody });
    return { status: res.status, body: await res.json() };
  };

  try {
    const list = await api(`/api/v1/tasks/${rig.taskId}/changes`);
    assert.equal(list.status, 200);
    assert.ok(list.body.data.totalFiles > 0);

    const missingPath = await api(`/api/v1/tasks/${rig.taskId}/changes/file`);
    assert.equal(missingPath.status, 422);
    assert.equal(missingPath.body.code, ApiStatusCode.VALIDATION_FAILED);

    const file = await api(`/api/v1/tasks/${rig.taskId}/changes/file?path=modify.txt`);
    assert.equal(file.status, 200);
    assert.equal(file.body.data.path, 'modify.txt');

    const neither = await api(`/api/v1/tasks/${rig.taskId}/changes/revert`, { method: 'POST', json: {} });
    assert.equal(neither.status, 422);
    assert.equal(neither.body.code, ApiStatusCode.VALIDATION_FAILED);

    const both = await api(`/api/v1/tasks/${rig.taskId}/changes/revert`, {
      method: 'POST',
      json: { filePath: 'modify.txt', all: true },
    });
    assert.equal(both.status, 422);
    assert.equal(both.body.code, ApiStatusCode.VALIDATION_FAILED);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeRig(rig);
  }
});
