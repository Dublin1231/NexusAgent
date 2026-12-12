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
import { FakeAgentAdapter } from '../agents/fakeAgentAdapter';
import {
  AgentAdapterError,
  type AgentAdapter,
  type AgentCapabilities,
  type AgentDetectResult,
  type AgentSession,
  type CapabilityVerificationEntry,
} from '../agents/types';
import { createAdapterRegistry } from '../agents/registry';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { DomainError, HTTP_STATUS_BY_CODE } from '../errors';
import { EventHub } from '../events/eventHub';
import { createOutbox } from '../events/outbox';
import { createGitService } from '../git';
import { createDispatcher } from '../orchestrator/dispatcher';
import { createMergeRouter } from '../routes/mergeRoutes';
import { LOCAL_USER } from '../services/actor';
import { createBudgetService } from '../services/budgetService';
import { createDomainService, type DomainService } from '../services/domainService';
import { createEvidenceService } from '../services/evidenceService';
import {
  createMergeService,
  type MergeExecutionResult,
  type MergeService,
} from '../services/mergeService';
import { createRunService } from '../services/runService';
import { createSettingsService } from '../services/settingsService';
import { SlotService } from '../services/slotService';
import type { WorktreeDto } from '../worktree';
import { makeTempDir, removeTempDirWithRetry } from './helpers';

const ACTOR = { type: 'SYSTEM' as const, id: 'ra4c-test', name: 'RA-4c lifecycle test' };
const ALL_CAPABILITIES: AgentCapabilities = {
  headless: true,
  customGateway: true,
  structuredEvents: true,
  approvalControl: true,
  loginDetection: true,
  worktreeCompatible: true,
  processTreeKill: true,
  steer: true,
  usage: true,
  resume: true,
};

class ThrowingAdapter implements AgentAdapter {
  readonly id = 'fake' as const;
  readonly displayName = 'Throwing Fake';
  readonly capabilities = ALL_CAPABILITIES;

  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const status = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.capabilities) as Array<keyof AgentCapabilities>) {
      status[key] = { status: 'verified', evidence: 'RA-4C_TEST' };
    }
    return status;
  }

  async detect(): Promise<AgentDetectResult> {
    return { installed: false, loginState: 'unknown' };
  }

  async createSession(): Promise<AgentSession> {
    throw new AgentAdapterError('AGENT_NOT_INSTALLED', 'fake adapter 未安装');
  }
}

interface SeedOptions {
  projectDir: string;
  isGit?: boolean;
  status?: string;
  version?: number;
  startedAt?: string | null;
}

interface SeededTask {
  projectId: string;
  goalId: string;
  taskId: string;
}

let seq = 0;

function seedTask(db: SqlDatabase, options: SeedOptions): SeededTask {
  seq += 1;
  const projectId = `p-ra4c-${seq}`;
  const goalId = `g-ra4c-${seq}`;
  const taskId = `t-ra4c-${seq}`;
  const now = '2026-12-12T00:00:00.000Z';
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'RA-4c Project', ?, ?, 'main', 'abc1234', 'main', 'abc1234', ?, ?)`
  ).run(projectId, options.projectDir, options.isGit ? 1 : 0, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id,
       thread_status, goal_kind, created_at, updated_at)
     VALUES (?, ?, 'RA-4c Goal', 'Do work', 'single', 'fake', 'fake-model', 'single', 'fake', 'idle', 'single', ?, ?)`
  ).run(goalId, projectId, now, now);
  db.prepare(
    `INSERT INTO tasks
       (id, goal_id, project_id, number, title, description, status, owner_id, owner_name, started_at, version, branch, created_at, updated_at)
     VALUES (?, ?, ?, '1.', 'RA-4c Task', 'desc', ?, 'fake', 'fake', ?, ?, 'nexus/ra4c', ?, ?)`
  ).run(
    taskId,
    goalId,
    projectId,
    options.status ?? '待开始',
    options.startedAt ?? null,
    options.version ?? 1,
    now,
    now
  );
  return { projectId, goalId, taskId };
}

function createRunRig(adapter: AgentAdapter, resumeCwd?: string) {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const budget = createBudgetService(db, createSettingsService(db));
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => 2);
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    adapterFactory: () => adapter,
    worktrees: null,
    queueTimeoutMs: 0,
    assertRunResumeAllowed: resumeCwd
      ? () => ({
          allowed: true,
          cwd: resumeCwd,
          adapterId: adapter.id,
          resumeReady: true,
          willExecuteCommand: false,
        })
      : undefined,
  });
  return {
    db,
    runs,
    close: async () => {
      await runs.drain();
      db.close();
    },
  };
}

function createDispatcherRig(adapter: AgentAdapter) {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const hub = new EventHub(db);
  createOutbox(db, hub);
  const budget = createBudgetService(db, createSettingsService(db));
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => 2);
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    adapterFactory: () => adapter,
    worktrees: null,
    queueTimeoutMs: 0,
  });
  const registry = createAdapterRegistry();
  if (!registry.has(adapter.id)) registry.registerAdapter(adapter);
  const dispatcher = createDispatcher({
    db,
    runs,
    slots,
    budget,
    registry,
    adapterFactory: () => adapter,
    hub,
    env: {},
  });
  return {
    db,
    runs,
    dispatcher,
    close: async () => {
      await runs.drain();
      dispatcher.dispose();
      db.close();
    },
  };
}

function taskRow(db: SqlDatabase, taskId: string) {
  return db
    .prepare('SELECT status, started_at, version FROM tasks WHERE id = ?')
    .get<{ status: string; started_at: string | null; version: number }>(taskId)!;
}

function taskEvents(db: SqlDatabase, taskId: string) {
  return db
    .prepare(
      `SELECT event_type, actor_type, actor_id, payload_json
       FROM task_state_events
       WHERE aggregate_id = ?
       ORDER BY sequence`
    )
    .all<{ event_type: string; actor_type: string; actor_id: string | null; payload_json: string }>(taskId);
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
  }).trim();
}

function writeFile(base: string, relPath: string, content: string): void {
  const full = path.join(base, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function worktreeDto(db: SqlDatabase, taskId: string): WorktreeDto {
  const row = db.prepare('SELECT * FROM worktrees WHERE task_id = ?').get<any>(taskId);
  assert.ok(row);
  return {
    id: row.id,
    taskId: row.task_id,
    goalId: row.goal_id,
    projectId: row.project_id,
    path: row.path,
    branch: row.branch,
    baseRef: row.base_ref,
    baseCommit: row.base_commit,
    headCommit: row.head_commit,
    status: row.status,
    dirty: Number(row.dirty) === 1,
    removalAttempts: Number(row.removal_attempts),
    lastError: row.last_error,
    version: Number(row.version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface MergeRig {
  root: string;
  repo: string;
  worktreePath: string;
  sourceBranch: string;
  sourceHead: string;
  db: SqlDatabase;
  runs: ReturnType<typeof createRunService>;
  domain: DomainService;
  merges: MergeService;
  taskId: string;
}

async function createMergeRig(adapter: AgentAdapter): Promise<MergeRig> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-ra4c-merge-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  rawGit(repo, ['init', '-b', 'main']);
  rawGit(repo, ['config', 'user.email', 'ra4c@nexus.local']);
  rawGit(repo, ['config', 'user.name', 'RA-4c Tester']);
  rawGit(repo, ['config', 'core.autocrlf', 'false']);
  writeFile(repo, 'README.md', 'base\n');
  rawGit(repo, ['add', '-A']);
  rawGit(repo, ['commit', '-m', 'base']);
  const base = rawGit(repo, ['rev-parse', 'HEAD']);

  const sourceBranch = 'nexus/ra4c';
  const worktreePath = path.join(root, 'worktree');
  rawGit(repo, ['worktree', 'add', '-b', sourceBranch, worktreePath, base]);
  rawGit(worktreePath, ['config', 'user.email', 'ra4c@nexus.local']);
  rawGit(worktreePath, ['config', 'user.name', 'RA-4c Tester']);
  writeFile(worktreePath, 'feature.txt', 'feature\n');
  rawGit(worktreePath, ['add', '-A']);
  rawGit(worktreePath, ['commit', '-m', 'feature']);
  const sourceHead = rawGit(worktreePath, ['rev-parse', 'HEAD']);

  const db = openDatabase(':memory:');
  runMigrations(db);
  const seeded = seedTask(db, { projectDir: repo, isGit: true, status: '待开始' });
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO worktrees
       (id, task_id, goal_id, project_id, path, branch, base_ref, base_commit, head_commit, status, dirty, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'refs/heads/main', ?, ?, 'ready', 0, 1, ?, ?)`
  ).run(
    `wt-ra4c-${seeded.taskId}`,
    seeded.taskId,
    seeded.goalId,
    seeded.projectId,
    worktreePath,
    sourceBranch,
    base,
    sourceHead,
    now,
    now
  );
  const worktree = worktreeDto(db, seeded.taskId);
  const budget = createBudgetService(db, createSettingsService(db));
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => 2);
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    adapterFactory: () => adapter,
    worktrees: {
      async ensureForTask() {
        return { worktree, reused: true };
      },
    },
    queueTimeoutMs: 0,
  });
  const git = await createGitService();
  let merges!: MergeService;
  const domain = createDomainService(db, {
    triggerMerge: async (approvalId, actor) => merges.executeApprovedMerge(approvalId, actor),
  });
  merges = createMergeService({
    db,
    git,
    domain,
    worktrees: { getByTaskId: (taskId) => worktreeDto(db, taskId) },
  });
  return {
    root,
    repo,
    worktreePath,
    sourceBranch,
    sourceHead,
    db,
    runs,
    domain,
    merges,
    taskId: seeded.taskId,
  };
}

async function startMergeServer(merges: MergeService): Promise<{
  server: Server;
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const app = express();
  app.use(express.json());
  app.use(createMergeRouter({ merges }));
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (res.headersSent) return;
    const status = err instanceof DomainError ? HTTP_STATUS_BY_CODE[err.code] ?? 500 : 500;
    res.status(status).json({
      code: err instanceof DomainError ? err.code : ApiStatusCode.INTERNAL_ERROR,
      message: err instanceof Error ? err.message : String(err),
      ...(err instanceof DomainError ? err.extra ?? {} : {}),
    });
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const { port } = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function postJson(baseUrl: string, pathname: string, json: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(baseUrl + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(json),
  });
  return { status: response.status, body: await response.json() };
}

async function closeMergeRig(rig: MergeRig): Promise<void> {
  await rig.runs.drain();
  rig.db.close();
  try {
    rawGit(rig.repo, ['worktree', 'remove', '--force', rig.worktreePath]);
  } catch {}
  await removeTempDirWithRetry(rig.root, 'ra4c-task-lifecycle.test');
}

test('[RA-4c][a] dispatcher 正式派发后，待开始任务在同一启动事务内推进为进行中', async () => {
  const adapter = new FakeAgentAdapter({ stepDelayMs: 0 });
  const rig = createDispatcherRig(adapter);
  const projectDir = makeTempDir('nexus-ra4c-a-');
  try {
    const seeded = seedTask(rig.db, { projectDir, isGit: true, status: '待开始' });
    const dispatched = await rig.dispatcher.dispatchGoal(seeded.goalId, ACTOR, { willExecuteCommand: false });
    assert.ok(dispatched.runId);
    await rig.runs.waitFor(dispatched.runId);

    const task = taskRow(rig.db, seeded.taskId);
    assert.equal(task.status, '进行中');
    assert.ok(task.started_at);
    assert.equal(Number(task.version), 2);

    const events = taskEvents(rig.db, seeded.taskId);
    assert.equal(events.length, 1);
    assert.equal(events[0].event_type, 'task.status_changed');
    assert.equal(events[0].actor_type, 'SYSTEM');
    assert.equal(events[0].actor_id, 'run-orchestrator');
    assert.deepEqual(JSON.parse(events[0].payload_json), {
      from: '待开始',
      to: '进行中',
      action: 'run_started',
      runId: dispatched.runId,
    });
  } finally {
    await rig.close();
    await removeTempDirWithRetry(projectDir, 'ra4c-task-lifecycle.test');
  }
});

test('[RA-4c][b] 运行成功后 merge-request 不再 409，并可完成合并', async () => {
  const adapter = new FakeAgentAdapter({ stepDelayMs: 0 });
  const rig = await createMergeRig(adapter);
  const server = await startMergeServer(rig.merges);
  try {
    const run = rig.runs.start({ taskId: rig.taskId, commit: rig.sourceHead }, ACTOR);
    await rig.runs.waitFor(run.id);
    assert.equal(rig.runs.get(run.id).outcome, 'succeeded');
    assert.equal(taskRow(rig.db, rig.taskId).status, '进行中');

    const requested = await postJson(server.baseUrl, `/api/v1/tasks/${rig.taskId}/merge-request`, {});
    assert.equal(requested.status, 200, JSON.stringify(requested.body));
    assert.equal(requested.body.code, 0);
    assert.ok(requested.body.data.approval.id);
    assert.equal(requested.body.data.approval.actionKind, 'merge');

    const decided = await rig.domain.decideApprovalWithSideEffects(
      requested.body.data.approvalId,
      { decision: '已批准', expectedVersion: Number(requested.body.data.approval.version) },
      LOCAL_USER
    );
    assert.equal((decided.merge as MergeExecutionResult).status, 'succeeded');
    assert.equal(taskRow(rig.db, rig.taskId).status, '已完成');
    assert.equal(rawGit(rig.repo, ['show', 'main:feature.txt']), 'feature');
  } finally {
    await server.close();
    await closeMergeRig(rig);
  }
});

test('[RA-4c][c] 任务已进行中时启动运行，不新增任务事件且不改任务 version', async () => {
  const adapter = new FakeAgentAdapter({ stepDelayMs: 0 });
  const rig = createRunRig(adapter);
  const projectDir = makeTempDir('nexus-ra4c-c-');
  try {
    const startedAt = '2026-12-11T00:00:00.000Z';
    const seeded = seedTask(rig.db, {
      projectDir,
      isGit: false,
      status: '进行中',
      version: 7,
      startedAt,
    });
    const run = rig.runs.start({ taskId: seeded.taskId, commit: 'abc1234' }, ACTOR);
    await rig.runs.waitFor(run.id);

    const task = taskRow(rig.db, seeded.taskId);
    assert.equal(task.status, '进行中');
    assert.equal(Number(task.version), 7);
    assert.equal(task.started_at, startedAt);
    assert.equal(taskEvents(rig.db, seeded.taskId).length, 0);
  } finally {
    await rig.close();
    await removeTempDirWithRetry(projectDir, 'ra4c-task-lifecycle.test');
  }
});

test('[RA-4c][d] resume 路径不重复推进任务状态', async () => {
  const adapter = new FakeAgentAdapter({ stepDelayMs: 0 });
  const projectDir = makeTempDir('nexus-ra4c-d-');
  const rig = createRunRig(adapter, projectDir);
  try {
    const startedAt = '2026-12-11T00:00:00.000Z';
    const seeded = seedTask(rig.db, {
      projectDir,
      isGit: false,
      status: '进行中',
      version: 2,
      startedAt,
    });
    rig.db
      .prepare(
        `INSERT INTO task_state_events
           (aggregate_id, sequence, event_type, actor_type, actor_id, payload_json, created_at)
         VALUES (?, 1, 'task.status_changed', 'SYSTEM', 'run-orchestrator', ?, ?)`
      )
      .run(
        seeded.taskId,
        JSON.stringify({ from: '待开始', to: '进行中', action: 'run_started', runId: 'run-before-resume' }),
        startedAt
      );
    const runId = 'run-ra4c-resume';
    rig.db
      .prepare(
        `INSERT INTO runs
           (id, task_id, goal_id, adapter_id, status, outcome, commit_ref, queued_at, started_at, ended_at,
            session_ref, version, created_at, updated_at)
         VALUES (?, ?, ?, 'fake', '已终止', 'interrupted', 'abc1234', ?, ?, ?, 'sess-ra4c', 3, ?, ?)`
      )
      .run(runId, seeded.taskId, seeded.goalId, startedAt, startedAt, startedAt, startedAt, startedAt);

    rig.runs.resume(runId, ACTOR);
    await rig.runs.waitFor(runId);

    const task = taskRow(rig.db, seeded.taskId);
    assert.equal(task.status, '进行中');
    assert.equal(Number(task.version), 2);
    assert.equal(task.started_at, startedAt);
    assert.equal(taskEvents(rig.db, seeded.taskId).length, 1);
  } finally {
    await rig.close();
    await removeTempDirWithRetry(projectDir, 'ra4c-task-lifecycle.test');
  }
});

test('[RA-4c][e] run.started 之前失败时任务保持待开始', async () => {
  const rig = createRunRig(new ThrowingAdapter());
  const projectDir = makeTempDir('nexus-ra4c-e-');
  try {
    const seeded = seedTask(rig.db, { projectDir, isGit: false, status: '待开始', version: 1 });
    const run = rig.runs.start({ taskId: seeded.taskId, commit: 'abc1234' }, ACTOR);
    await rig.runs.waitFor(run.id);

    assert.equal(rig.runs.get(run.id).outcome, 'start_failed');
    const task = taskRow(rig.db, seeded.taskId);
    assert.equal(task.status, '待开始');
    assert.equal(task.started_at, null);
    assert.equal(Number(task.version), 1);
    assert.equal(taskEvents(rig.db, seeded.taskId).length, 0);
  } finally {
    await rig.close();
    await removeTempDirWithRetry(projectDir, 'ra4c-task-lifecycle.test');
  }
});
