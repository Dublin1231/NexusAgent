import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { AdapterFactory } from '../agents/adapterFactory';
import { FakeAgentAdapter } from '../agents/fakeAgentAdapter';
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentDetectResult,
  AgentEvent,
  AgentSession,
  AgentStartOptions,
  CapabilityVerificationEntry,
  SessionHooks,
  StopReason,
} from '../agents/types';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { EventHub } from '../events/eventHub';
import { createOutbox } from '../events/outbox';
import { parseNameStatusZ, parseNumstatZ } from '../git';
import { RunTimeoutTracker, type RunTimeoutOptions } from '../process/timeouts';
import { createChangeRouter } from '../routes/changeRoutes';
import { createBudgetService } from '../services/budgetService';
import { createChangeService, type ChangeService } from '../services/changeService';
import { createEvidenceService } from '../services/evidenceService';
import { createRunService } from '../services/runService';
import { createSettingsService } from '../services/settingsService';
import { SlotService } from '../services/slotService';
import type { EnsureWorktreeResult, WorktreeDto } from '../worktree';
import { makeTempDir, removeTempDirWithRetry } from './helpers';

const ACTOR = { type: 'SYSTEM' as const, id: 'be501b-test', name: 'BE-501b test' };
const PROJECT_ID = 'proj-be501b';
const GOAL_ID = 'goal-be501b';
const TASK_ID = 'task-be501b';
const WORKTREE_ID = 'wt-be501b';

interface RigOptions {
  onEnsure?: (worktreePath: string) => void;
  adapterFactory?: AdapterFactory;
  timeoutTrackerFactory?: (options: RunTimeoutOptions) => RunTimeoutTracker;
  changes?: ChangeService;
}

interface Rig {
  root: string;
  repo: string;
  worktreePath: string;
  base: string;
  db: SqlDatabase;
  runs: ReturnType<typeof createRunService>;
  changes: ChangeService;
  close: () => Promise<void>;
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

function applyWorktreeChanges(worktreePath: string): void {
  writeFile(worktreePath, 'modify.txt', 'changed modify\n');
  fs.rmSync(path.join(worktreePath, 'delete.txt'));
  writeFile(worktreePath, 'added.txt', 'added\n');
  fs.renameSync(path.join(worktreePath, 'old-name.txt'), path.join(worktreePath, 'renamed.txt'));
  fs.writeFileSync(path.join(worktreePath, 'blob.bin'), Buffer.from([0, 9, 9, 9, 0]));
}

function seedGoalTaskAndWorktree(db: SqlDatabase, repo: string, worktreePath: string, base: string): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'BE501b Repo', ?, 1, 'main', ?, 'main', ?, ?, ?)`
  ).run(PROJECT_ID, repo, base, base, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, created_at, updated_at)
     VALUES (?, ?, 'BE501b', 'snapshot', 'single', 'fake', 'gpt', 'single', 'fake', 'idle', 'single', ?, ?)`
  ).run(GOAL_ID, PROJECT_ID, now, now);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, branch, created_at, updated_at)
     VALUES (?, ?, ?, '501b', 'BE-501b', 'snapshot', '进行中', 'nexus/be501b', ?, ?)`
  ).run(TASK_ID, GOAL_ID, PROJECT_ID, now, now);
  db.prepare(
    `INSERT INTO worktrees (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, head_commit, status, dirty, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'nexus/be501b', 'main', ?, ?, 'ready', 0, ?, ?)`
  ).run(WORKTREE_ID, TASK_ID, GOAL_ID, PROJECT_ID, worktreePath, base, base, now, now);
}

async function createRig(options: RigOptions = {}): Promise<Rig> {
  const root = makeTempDir('nexus-be501b-');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  rawGit(repo, ['init', '-b', 'main']);
  rawGit(repo, ['config', 'user.email', 'be501b@nexus.local']);
  rawGit(repo, ['config', 'user.name', 'BE501B Tester']);
  rawGit(repo, ['config', 'core.autocrlf', 'false']);
  writeFile(repo, 'README.md', 'base readme\n');
  writeFile(repo, 'modify.txt', 'base modify\n');
  writeFile(repo, 'delete.txt', 'base delete\n');
  writeFile(repo, 'old-name.txt', 'base rename\n');
  fs.writeFileSync(path.join(repo, 'blob.bin'), Buffer.from([0, 1, 2, 3]));
  rawGit(repo, ['add', '-A']);
  rawGit(repo, ['commit', '-m', 'base']);
  const base = rawGit(repo, ['rev-parse', 'HEAD']).trim();

  const worktreePath = path.join(root, 'worktree');
  rawGit(repo, ['worktree', 'add', '-b', 'nexus/be501b', worktreePath, base]);
  rawGit(worktreePath, ['config', 'user.email', 'be501b@nexus.local']);
  rawGit(worktreePath, ['config', 'user.name', 'BE501B Tester']);
  rawGit(worktreePath, ['config', 'core.autocrlf', 'false']);

  const db = openDatabase(':memory:');
  runMigrations(db);
  seedGoalTaskAndWorktree(db, repo, worktreePath, base);
  const hub = new EventHub(db);
  createOutbox(db, hub);
  const settings = createSettingsService(db);
  const budget = createBudgetService(db, settings);
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => 2);
  const now = new Date().toISOString();
  const worktree: WorktreeDto = {
    id: WORKTREE_ID,
    taskId: TASK_ID,
    goalId: GOAL_ID,
    projectId: PROJECT_ID,
    path: worktreePath,
    branch: 'nexus/be501b',
    baseRef: 'main',
    baseCommit: base,
    headCommit: base,
    status: 'ready',
    dirty: false,
    removalAttempts: 0,
    lastError: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  const worktrees = {
    async ensureForTask(): Promise<EnsureWorktreeResult> {
      options.onEnsure?.(worktreePath);
      return { worktree, reused: false };
    },
  };
  const changes = options.changes ?? createChangeService({ db });
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    adapterFactory: options.adapterFactory ?? (() => new FakeAgentAdapter()),
    worktrees,
    changes: options.changes,
    queueTimeoutMs: 0,
    timeoutTrackerFactory: options.timeoutTrackerFactory,
  });

  return {
    root,
    repo,
    worktreePath,
    base,
    db,
    runs,
    changes,
    async close() {
      await runs.drain();
      db.close();
      try {
        rawGit(repo, ['worktree', 'remove', '--force', worktreePath]);
      } catch {
        /* 临时目录整体删除即可 */
      }
      await removeTempDirWithRetry(root, 'be501b-snapshot.test');
    },
  };
}

const CHANGE_TYPE: Record<string, string> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  C: 'added',
  T: 'modified',
  U: 'modified',
  X: 'modified',
};

function expectedChanges(worktreePath: string, base: string) {
  const numstat = parseNumstatZ(rawGit(worktreePath, ['diff', '--numstat', '-M', '-z', base]));
  const statusEntries = parseNameStatusZ(
    rawGit(worktreePath, ['diff', '--name-status', '-M', '-z', base])
  );
  const statusByKey = new Map<string, string>();
  for (const entry of statusEntries) {
    const key = entry.oldPath === undefined ? entry.path : `${entry.oldPath}\0${entry.path}`;
    statusByKey.set(key, entry.status);
  }
  const files = numstat.map((entry) => {
    const key = entry.oldPath === undefined ? entry.path : `${entry.oldPath}\0${entry.path}`;
    const status = statusByKey.get(key) ?? (entry.oldPath === undefined ? 'M' : 'R');
    return {
      path: entry.path,
      oldPath: entry.oldPath,
      changeType: entry.binary ? 'binary' : CHANGE_TYPE[status],
      additions: entry.binary || entry.additions === null ? 0 : entry.additions,
      deletions: entry.binary || entry.deletions === null ? 0 : entry.deletions,
    };
  });
  return {
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
    totalAdditions: files.reduce((sum, file) => sum + file.additions, 0),
    totalDeletions: files.reduce((sum, file) => sum + file.deletions, 0),
  };
}

function changeRows(db: SqlDatabase) {
  return db
    .prepare(
      `SELECT file_path AS path, old_path AS oldPath, change_type AS changeType,
              additions, deletions, base_commit AS baseCommit, head_commit AS headCommit,
              run_id AS runId, task_id AS taskId, goal_id AS goalId, status
       FROM changes WHERE task_id = ? AND status = 'pending' ORDER BY file_path`
    )
    .all<Record<string, any>>(TASK_ID);
}

function changeUpdatedPayloads(db: SqlDatabase): Array<Record<string, any>> {
  return db
    .prepare(
      "SELECT payload_json FROM task_state_events WHERE aggregate_id = ? AND event_type = 'change.updated' ORDER BY id"
    )
    .all<{ payload_json: string }>(TASK_ID)
    .map((row) => JSON.parse(row.payload_json));
}

function snapshotEventCount(db: SqlDatabase): number {
  return changeUpdatedPayloads(db).length;
}

function assertNoSnapshot(db: SqlDatabase): void {
  assert.equal(changeRows(db).length, 0);
  assert.equal(snapshotEventCount(db), 0);
}

function assertWorktreePreserved(rig: Rig): void {
  assert.equal(rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim(), rig.base);
  assert.equal(fs.readFileSync(path.join(rig.worktreePath, 'modify.txt'), 'utf8'), 'changed modify\n');
  assert.equal(fs.existsSync(path.join(rig.worktreePath, 'added.txt')), true);
}

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`等待超时：${label}`);
}

class ControlledSession implements AgentSession {
  readonly pid = null;
  readonly sessionRef = 'be501b-controlled';
  private resolveGate!: () => void;
  private readonly gate = new Promise<void>((resolve) => {
    this.resolveGate = resolve;
  });
  private stopped = false;

  release(): void {
    this.resolveGate();
  }

  async *events(): AsyncIterable<AgentEvent> {
    yield {
      sequence: 1,
      type: 'turn.status',
      at: '2026-12-10T00:00:00.000Z',
      payload: { status: 'started' },
    };
    await this.gate;
    if (this.stopped) return;
    yield {
      sequence: 2,
      type: 'turn.status',
      at: '2026-12-10T00:00:01.000Z',
      payload: { status: 'completed', exitCode: 0 },
    };
  }

  async steer(): Promise<void> {}

  async interrupt(): Promise<void> {}

  async stop(_reason: StopReason): Promise<{ leaked: number[] }> {
    this.stopped = true;
    this.resolveGate();
    return { leaked: [] };
  }
}

const TEST_CAPABILITIES: AgentCapabilities = {
  headless: true,
  customGateway: true,
  structuredEvents: true,
  approvalControl: true,
  loginDetection: false,
  worktreeCompatible: true,
  processTreeKill: false,
  steer: false,
  usage: false,
  resume: false,
};

class TestAdapter implements AgentAdapter {
  readonly id = 'fake' as const;
  readonly displayName = 'BE-501b controlled adapter';
  readonly capabilities = TEST_CAPABILITIES;

  constructor(private readonly session: AgentSession) {}

  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const out = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.capabilities) as Array<keyof AgentCapabilities>) {
      out[key] = { status: 'verified', evidence: 'BE501B_TEST' };
    }
    return out;
  }

  async detect(): Promise<AgentDetectResult> {
    return { installed: true, loginState: 'unknown' };
  }

  async createSession(_opts: AgentStartOptions & { hooks: SessionHooks }): Promise<AgentSession> {
    return this.session;
  }
}

function immediateTimeoutTracker(options: RunTimeoutOptions): RunTimeoutTracker {
  setTimeout(() => options.onTimeout(options.runId, 'timeout'), 0);
  return {
    onOutput() {},
    turnStarted() {},
    turnEnded() {},
    pause() {},
    resume() {},
    dispose() {},
  } as unknown as RunTimeoutTracker;
}

test('成功运行生成与 git diff --numstat/--name-status 一致的 changes', async () => {
  const rig = await createRig({ onEnsure: applyWorktreeChanges });
  try {
    const now = new Date().toISOString();
    rig.db
      .prepare(
        `INSERT INTO changes
          (id, task_id, goal_id, run_id, base_commit, head_commit, file_path, old_path,
           change_type, additions, deletions, status, created_at)
         VALUES ('old-pending', ?, ?, NULL, ?, ?, 'old.txt', NULL, 'modified', 0, 0, 'pending', ?)`
      )
      .run(TASK_ID, GOAL_ID, rig.base, rig.base, now);

    const run = rig.runs.start({ taskId: TASK_ID, commit: 'will-be-replaced' }, ACTOR);
    await rig.runs.waitFor(run.id);

    const stored = rig.runs.get(run.id);
    assert.equal(stored.outcome, 'succeeded');
    const expected = expectedChanges(rig.worktreePath, rig.base);
    const rows = changeRows(rig.db);
    assert.equal(rows.length, expected.files.length);
    assert.equal(rows.some((row) => row.path === 'old.txt'), false);

    for (const file of expected.files) {
      const row = rows.find((candidate) => candidate.path === file.path);
      assert.ok(row, `缺少 changes 行：${file.path}`);
      assert.equal(row.oldPath ?? undefined, file.oldPath);
      assert.equal(row.changeType, file.changeType);
      assert.equal(Number(row.additions), file.additions);
      assert.equal(Number(row.deletions), file.deletions);
      assert.equal(row.baseCommit, rig.base);
      assert.equal(row.runId, run.id);
      assert.equal(row.taskId, TASK_ID);
      assert.equal(row.goalId, GOAL_ID);
      assert.equal(row.status, 'pending');
    }

    const head = rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim();
    assert.equal(head, rows[0]?.headCommit);
    assert.equal(
      rig.db.prepare('SELECT head_commit FROM worktrees WHERE id = ?').get<{ head_commit: string }>(WORKTREE_ID)
        ?.head_commit,
      head
    );

    const payloads = changeUpdatedPayloads(rig.db);
    assert.equal(payloads.length, 1);
    assert.deepEqual(payloads[0].summary, {
      totalFiles: expected.files.length,
      totalAdditions: expected.totalAdditions,
      totalDeletions: expected.totalDeletions,
    });
    const sseRows = rig.db
      .prepare("SELECT COUNT(*) AS n FROM sse_log WHERE event_type = 'change.updated'")
      .get<{ n: number }>();
    assert.equal(Number(sseRows?.n), 1);

    const dto = await createChangeService({ db: rig.db }).getTaskChanges(TASK_ID);
    assert.equal(dto.totalFiles, expected.files.length);
    assert.equal(dto.totalAdditions, expected.totalAdditions);
    assert.equal(dto.totalDeletions, expected.totalDeletions);
  } finally {
    await rig.close();
  }
});

test('预暂存文件不纳入快照，快照前后 git diff --cached 完全不变', async () => {
  const rig = await createRig({ onEnsure: applyWorktreeChanges });
  try {
    writeFile(rig.worktreePath, 'README.md', 'staged readme\n');
    rawGit(rig.worktreePath, ['add', 'README.md']);
    const beforePatch = rawGit(rig.worktreePath, ['diff', '--cached', '--no-color']);
    const beforePaths = rawGit(rig.worktreePath, ['diff', '--cached', '--name-only', '-z']);

    const run = rig.runs.start({ taskId: TASK_ID, commit: 'will-be-replaced' }, ACTOR);
    await rig.runs.waitFor(run.id);
    assert.equal(rig.runs.get(run.id).outcome, 'succeeded');

    const afterPatch = rawGit(rig.worktreePath, ['diff', '--cached', '--no-color']);
    const afterPaths = rawGit(rig.worktreePath, ['diff', '--cached', '--name-only', '-z']);
    assert.equal(afterPatch, beforePatch);
    assert.equal(afterPaths, beforePaths);

    const rows = changeRows(rig.db);
    assert.equal(rows.some((row) => row.path === 'README.md'), false);
    assert.equal(snapshotEventCount(rig.db), 1);
  } finally {
    await rig.close();
  }
});

test('已有历史提交后无新改动的成功运行仍写完整 base 摘要', async () => {
  const rig = await createRig();
  try {
    applyWorktreeChanges(rig.worktreePath);
    const firstRun = rig.runs.start({ taskId: TASK_ID, commit: 'will-be-replaced' }, ACTOR);
    await rig.runs.waitFor(firstRun.id);
    assert.equal(rig.runs.get(firstRun.id).outcome, 'succeeded');
    const firstHead = rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim();

    const secondRun = rig.runs.start({ taskId: TASK_ID, commit: 'will-be-replaced' }, ACTOR);
    await rig.runs.waitFor(secondRun.id);
    assert.equal(rig.runs.get(secondRun.id).outcome, 'succeeded');
    assert.equal(rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim(), firstHead);

    const expected = expectedChanges(rig.worktreePath, rig.base);
    const rows = changeRows(rig.db);
    assert.equal(rows.length, expected.files.length);
    for (const file of expected.files) {
      const row = rows.find((candidate) => candidate.path === file.path);
      assert.ok(row, `缺少 changes 行：${file.path}`);
      assert.equal(row.changeType, file.changeType);
      assert.equal(Number(row.additions), file.additions);
      assert.equal(Number(row.deletions), file.deletions);
      assert.equal(row.runId, secondRun.id);
      assert.equal(row.headCommit, firstHead);
    }

    const payloads = changeUpdatedPayloads(rig.db).filter((payload) => payload.runId === secondRun.id);
    assert.equal(payloads.length, 1);
    assert.deepEqual(payloads[0].summary, {
      totalFiles: expected.files.length,
      totalAdditions: expected.totalAdditions,
      totalDeletions: expected.totalDeletions,
    });

    const dto = await createChangeService({ db: rig.db }).getTaskChanges(TASK_ID);
    assert.equal(dto.totalFiles, expected.files.length);
    assert.equal(dto.totalAdditions, expected.totalAdditions);
    assert.equal(dto.totalDeletions, expected.totalDeletions);
  } finally {
    await rig.close();
  }
});

test('历史提交 diff 中的预暂存文件在快照后仍保持原暂存 patch', async () => {
  const rig = await createRig();
  try {
    writeFile(rig.worktreePath, 'README.md', 'historical readme\n');
    writeFile(rig.worktreePath, 'modify.txt', 'first modify\n');
    const firstRun = rig.runs.start({ taskId: TASK_ID, commit: 'will-be-replaced' }, ACTOR);
    await rig.runs.waitFor(firstRun.id);
    assert.equal(rig.runs.get(firstRun.id).outcome, 'succeeded');
    const firstHead = rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim();

    writeFile(rig.worktreePath, 'README.md', 'staged readme\n');
    rawGit(rig.worktreePath, ['add', 'README.md']);
    const beforePatch = rawGit(rig.worktreePath, ['diff', '--cached', '--no-color']);
    const beforePaths = rawGit(rig.worktreePath, ['diff', '--cached', '--name-only', '-z']);
    writeFile(rig.worktreePath, 'second.txt', 'second\n');

    const secondRun = rig.runs.start({ taskId: TASK_ID, commit: 'will-be-replaced' }, ACTOR);
    await rig.runs.waitFor(secondRun.id);
    assert.equal(rig.runs.get(secondRun.id).outcome, 'succeeded');
    const secondHead = rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim();
    assert.notEqual(secondHead, firstHead);

    const afterPatch = rawGit(rig.worktreePath, ['diff', '--cached', '--no-color']);
    const afterPaths = rawGit(rig.worktreePath, ['diff', '--cached', '--name-only', '-z']);
    assert.equal(afterPatch, beforePatch);
    assert.equal(afterPaths, beforePaths);

    const committedPaths = rawGit(rig.worktreePath, ['show', '--format=', '--name-only', secondHead])
      .split(/\r?\n/)
      .filter(Boolean);
    assert.equal(committedPaths.includes('README.md'), false);
    assert.equal(committedPaths.includes('second.txt'), true);

    const payloads = changeUpdatedPayloads(rig.db).filter((payload) => payload.runId === secondRun.id);
    assert.equal(payloads.length, 1);
  } finally {
    await rig.close();
  }
});

test('index.lock 导致快照失败时只写 run_diagnostics，运行终态保持成功', async () => {
  const rig = await createRig({ onEnsure: applyWorktreeChanges });
  const lockPath = path.resolve(
    rig.worktreePath,
    rawGit(rig.worktreePath, ['rev-parse', '--git-path', 'index.lock']).trim()
  );
  try {
    fs.writeFileSync(lockPath, '');
    const run = rig.runs.start({ taskId: TASK_ID, commit: 'will-be-replaced' }, ACTOR);
    await rig.runs.waitFor(run.id);

    const stored = rig.runs.get(run.id);
    assert.equal(stored.outcome, 'succeeded');
    const diagnostics = rig.db
      .prepare("SELECT detail_json FROM run_diagnostics WHERE run_id = ? AND kind = 'change.snapshot_failed' ORDER BY id")
      .all<{ detail_json: string }>(run.id)
      .map((row) => JSON.parse(row.detail_json));
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].reason, 'index-lock');
    assert.equal(changeRows(rig.db).length, 0);
    assert.equal(snapshotEventCount(rig.db), 0);
  } finally {
    fs.rmSync(lockPath, { force: true });
    await rig.close();
  }
});

test('无变化成功运行不创建提交，但仍发一次 change.updated', async () => {
  const rig = await createRig();
  try {
    const now = new Date().toISOString();
    rig.db
      .prepare(
        `INSERT INTO changes
          (id, task_id, goal_id, run_id, base_commit, head_commit, file_path, old_path,
           change_type, additions, deletions, status, created_at)
         VALUES ('old-pending', ?, ?, NULL, ?, ?, 'old.txt', NULL, 'modified', 0, 0, 'pending', ?)`
      )
      .run(TASK_ID, GOAL_ID, rig.base, rig.base, now);
    const beforeHead = rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim();
    const run = rig.runs.start({ taskId: TASK_ID, commit: 'will-be-replaced' }, ACTOR);
    await rig.runs.waitFor(run.id);

    assert.equal(rig.runs.get(run.id).outcome, 'succeeded');
    assert.equal(rawGit(rig.worktreePath, ['rev-parse', 'HEAD']).trim(), beforeHead);
    assert.equal(changeRows(rig.db).length, 0);
    const payloads = changeUpdatedPayloads(rig.db);
    assert.equal(payloads.length, 1);
    assert.deepEqual(payloads[0].summary, {
      totalFiles: 0,
      totalAdditions: 0,
      totalDeletions: 0,
    });
  } finally {
    await rig.close();
  }
});

test('failed / timeout / cancelled 终态不自动快照', async () => {
  const failedRig = await createRig({
    adapterFactory: () => new FakeAgentAdapter({ script: 'nonzero-exit' }),
    onEnsure: applyWorktreeChanges,
  });
  try {
    const run = failedRig.runs.start({ taskId: TASK_ID, commit: 'will-be-replaced' }, ACTOR);
    await failedRig.runs.waitFor(run.id);
    assert.equal(failedRig.runs.get(run.id).outcome, 'failed');
    assertNoSnapshot(failedRig.db);
    assertWorktreePreserved(failedRig);
  } finally {
    await failedRig.close();
  }

  const timeoutSession = new ControlledSession();
  const timeoutRig = await createRig({
    adapterFactory: () => new TestAdapter(timeoutSession),
    timeoutTrackerFactory: immediateTimeoutTracker,
    onEnsure: applyWorktreeChanges,
  });
  try {
    const run = timeoutRig.runs.start({ taskId: TASK_ID, commit: 'will-be-replaced' }, ACTOR);
    await timeoutRig.runs.waitFor(run.id);
    assert.equal(timeoutRig.runs.get(run.id).outcome, 'timeout');
    assertNoSnapshot(timeoutRig.db);
    assertWorktreePreserved(timeoutRig);
  } finally {
    await timeoutRig.close();
  }

  const cancelledSession = new ControlledSession();
  const cancelledRig = await createRig({
    adapterFactory: () => new TestAdapter(cancelledSession),
    onEnsure: applyWorktreeChanges,
  });
  try {
    const run = cancelledRig.runs.start({ taskId: TASK_ID, commit: 'will-be-replaced' }, ACTOR);
    await waitUntil(
      () => cancelledRig.runs.get(run.id).status === '运行中',
      '取消用例进入运行中'
    );
    cancelledRig.runs.terminate(run.id, ACTOR);
    cancelledSession.release();
    await cancelledRig.runs.waitFor(run.id);
    assert.equal(cancelledRig.runs.get(run.id).outcome, 'cancelled');
    assertNoSnapshot(cancelledRig.db);
    assertWorktreePreserved(cancelledRig);
  } finally {
    await cancelledRig.close();
  }
});

test('changeRoutes 支持 { db } 构造并直接挂载', async () => {
  const rig = await createRig({ onEnsure: applyWorktreeChanges });
  applyWorktreeChanges(rig.worktreePath);
  const app = express();
  app.use(express.json());
  app.use(createChangeRouter({ db: rig.db }));
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${TASK_ID}/changes`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.data.totalFiles > 0);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rig.close();
  }
});
