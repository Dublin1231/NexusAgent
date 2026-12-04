import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentDetectResult,
  AgentEvent,
  AgentSession,
  CapabilityVerificationEntry,
  StopReason,
} from '../agents/types';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { EventHub } from '../events/eventHub';
import { createOutbox } from '../events/outbox';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { createBudgetService, localDateOf } from '../services/budgetService';
import { createEvidenceService } from '../services/evidenceService';
import { createRunService } from '../services/runService';
import { createSettingsService } from '../services/settingsService';
import { SlotService } from '../services/slotService';
import { createUsageService } from '../services/usageService';

const ACTOR = { type: 'SYSTEM' as const, id: 'budget-gate-test', name: 'budgetGate.test' };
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

function countBudgetEvents(db: SqlDatabase): number {
  return Number(
    db
      .prepare("SELECT COUNT(*) AS c FROM sse_log WHERE event_type = 'budget.updated'")
      .get<{ c: number }>()?.c ?? 0
  );
}

let usageSeq = 0;
function insertUsage(db: SqlDatabase, costRmb: number, localDate: string): void {
  usageSeq += 1;
  db.prepare(
    `INSERT INTO usage_records (id, local_date, cost_rmb, source, price_known, recorded_at)
     VALUES (?, ?, ?, 'agent_event', 1, ?)`
  ).run(`u-bg-${usageSeq}`, localDate, costRmb, `${localDate}T00:00:00.000Z`);
}

function createBudgetRig(opts: { now: () => Date; budget: number }) {
  const db = openDatabase(':memory:');
  runMigrations(db);
  createOutbox(db, new EventHub(db));
  const settings = createSettingsService(db);
  settings.set('dailyBudgetRmb', opts.budget);
  const budget = createBudgetService(db, settings, { now: opts.now, timeZone: 'Asia/Taipei' });
  return { db, budget };
}

test('BudgetGate：80% 当天只推一次，跨天重新允许', () => {
  let current = new Date('2026-12-01T10:00:00+08:00');
  const rig = createBudgetRig({ now: () => current, budget: 10 });
  try {
    const day1 = localDateOf(current, 'Asia/Taipei');
    insertUsage(rig.db, 8, day1);
    assert.equal(rig.budget.checkAfterUsage().level, 'warning');
    assert.equal(countBudgetEvents(rig.db), 1);

    insertUsage(rig.db, 0.5, day1);
    rig.budget.checkAfterUsage();
    assert.equal(countBudgetEvents(rig.db), 1, '同一天重复入账不应重复提醒');

    current = new Date('2026-12-02T09:00:00+08:00');
    const day2 = localDateOf(current, 'Asia/Taipei');
    insertUsage(rig.db, 8, day2);
    assert.equal(rig.budget.checkAfterUsage().level, 'warning');
    assert.equal(countBudgetEvents(rig.db), 2, '跨天后应重新提醒一次');
  } finally {
    rig.db.close();
  }
});

test('BudgetGate：达到 100% 推送一次 paused，重复入账不重复推送', () => {
  const current = new Date('2026-12-01T10:00:00+08:00');
  const rig = createBudgetRig({ now: () => current, budget: 10 });
  try {
    const day = localDateOf(current, 'Asia/Taipei');
    insertUsage(rig.db, 10, day);
    assert.equal(rig.budget.checkAfterUsage().level, 'paused');
    assert.equal(countBudgetEvents(rig.db), 1);
    insertUsage(rig.db, 1, day);
    assert.equal(rig.budget.checkAfterUsage().level, 'paused');
    assert.equal(countBudgetEvents(rig.db), 1);
  } finally {
    rig.db.close();
  }
});

class UsageOnlySession implements AgentSession {
  readonly pid = null;
  readonly sessionRef = null;
  readonly stopReasons: StopReason[] = [];
  constructor(private readonly emitted: AgentEvent[]) {}

  async *events(): AsyncIterable<AgentEvent> {
    for (const ev of this.emitted) yield ev;
  }

  async steer(): Promise<void> {}

  async interrupt(): Promise<void> {}

  async stop(reason: StopReason): Promise<{ leaked: number[] }> {
    this.stopReasons.push(reason);
    return { leaked: [] };
  }
}

class SingleSessionAdapter implements AgentAdapter {
  readonly id = 'codex-cli' as const;
  readonly displayName = 'Budget Gate Stub';
  readonly capabilities = ALL_CAPABILITIES;

  constructor(private readonly session: AgentSession) {}

  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const out = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.capabilities) as Array<keyof AgentCapabilities>) {
      out[key] = { status: 'verified', evidence: 'STUB' };
    }
    return out;
  }

  async detect(): Promise<AgentDetectResult> {
    return { installed: true, loginState: 'unknown' };
  }

  async createSession(): Promise<AgentSession> {
    return this.session;
  }
}

let seedSeq = 0;
function seedGoalTask(db: SqlDatabase): { taskId: string } {
  seedSeq += 1;
  const projectId = `p-bg-${seedSeq}`;
  const goalId = `g-bg-${seedSeq}`;
  const taskId = `t-bg-${seedSeq}`;
  const now = '2026-12-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'BG Proj', ?, 0, 'main', 'abc1234', 'main', 'abc1234', ?, ?)`
  ).run(projectId, `H:\\tmp\\bg-${seedSeq}`, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, approval_mode, created_at, updated_at)
     VALUES (?, ?, 'BG Goal', 'Do work', 'single', 'codex-cli', 'stub-model', 'single', 'codex-cli', 'idle', 'single', 'on_request', ?, ?)`
  ).run(goalId, projectId, now, now);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, branch, created_at, updated_at)
     VALUES (?, ?, ?, '1.', 'BG Task', 'desc', '进行中', 'nexus/bg', ?, ?)`
  ).run(taskId, goalId, projectId, now, now);
  return { taskId };
}

function createRunRig(session: AgentSession, budgetRmb: number) {
  const db = openDatabase(':memory:');
  runMigrations(db);
  createOutbox(db, new EventHub(db));
  const settings = createSettingsService(db);
  settings.set('dailyBudgetRmb', budgetRmb);
  const budget = createBudgetService(db, settings);
  const usage = createUsageService(db);
  db.prepare(
    `INSERT INTO pricing (id, vendor_id, model_pattern, input_per_mtok_rmb, cached_input_per_mtok_rmb, output_per_mtok_rmb, source, updated_at)
     VALUES ('price-stub', NULL, 'stub-model', 1000000, NULL, 1000000, 'builtin', '2026-12-01T00:00:00.000Z')`
  ).run();
  const runs = createRunService({
    db,
    slots: new SlotService(() => 2),
    budget,
    evidence: createEvidenceService(db),
    usage,
    adapterFactory: () => new SingleSessionAdapter(session),
    queueTimeoutMs: 0,
    worktrees: null,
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

test('BudgetGate：100% 时运行中的会话被 stop(budget)，run 收尾为 cancelled', async () => {
  const session = new UsageOnlySession([
    { sequence: 1, type: 'turn.status', payload: { status: 'started' }, at: '2026-12-01T00:00:00.000Z' },
    {
      sequence: 2,
      type: 'usage.delta',
      payload: { model: 'stub-model', inputTokens: 5, outputTokens: 0, source: 'agent_event' },
      at: new Date().toISOString(),
    },
  ]);
  const rig = createRunRig(session, 1);
  try {
    const { taskId } = seedGoalTask(rig.db);
    const run = rig.runs.start({ taskId, commit: 'abc1234' }, ACTOR);
    await rig.runs.waitFor(run.id);
    const row = rig.db.prepare('SELECT status, outcome, failure_reason FROM runs WHERE id = ?').get<any>(run.id);
    const diags = rig.db.prepare('SELECT kind, detail_json FROM run_diagnostics WHERE run_id = ? ORDER BY id').all<any>(run.id);
    assert.ok(
      session.stopReasons.includes('budget'),
      `期望 stop('budget')，实际：[${session.stopReasons.join(',')}] run=${JSON.stringify(row)} diags=${JSON.stringify(diags)}`
    );
    assert.equal(row.status, '已终止');
    assert.equal(row.outcome, 'cancelled');
    assert.match(row.failure_reason, /预算/);
    const usageCount = rig.db.prepare('SELECT COUNT(*) AS c FROM usage_records').get<{ c: number }>()!.c;
    assert.ok(usageCount >= 1);
  } finally {
    await rig.close();
  }
});

test('BudgetGate 回归：100% 时新启动仍被 40904 拦截', async () => {
  const session = new UsageOnlySession([]);
  const rig = createRunRig(session, 1);
  try {
    const { taskId } = seedGoalTask(rig.db);
    insertUsage(rig.db, 2, localDateOf(new Date()));
    assert.throws(
      () => rig.runs.start({ taskId, commit: 'abc1234' }, ACTOR),
      (err: unknown) => (err as { code?: number }).code === ApiStatusCode.BUDGET_PAUSED
    );
  } finally {
    await rig.close();
  }
});
