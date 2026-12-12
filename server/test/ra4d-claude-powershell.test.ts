import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AdapterFactory } from '../agents/adapterFactory';
import {
  buildClaudeToolTitle,
  extractPermissionTarget,
  mapClaudeToolKind,
} from '../agents/claude/claudeProtocolTypes';
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentDetectResult,
  AgentEvent,
  AgentSession,
  AgentStartOptions,
  CapabilityVerificationEntry,
  PermissionDecision,
  PermissionRequest,
  SessionHooks,
} from '../agents/types';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { EventHub } from '../events/eventHub';
import { createOutbox } from '../events/outbox';
import { evaluatePolicy, type PolicyContext } from '../orchestrator/policyEngine';
import { createBudgetService } from '../services/budgetService';
import { createDomainService } from '../services/domainService';
import { createEvidenceService } from '../services/evidenceService';
import { createRunService, type RunService } from '../services/runService';
import { createSettingsService } from '../services/settingsService';
import { SlotService } from '../services/slotService';
import { makeTempDir, removeTempDirWithRetry } from './helpers';

const ACTOR = { type: 'SYSTEM' as const, id: 'ra4d-test', name: 'ra4d-test' };
const USER = { type: 'USER' as const, id: 'ra4d-approver', name: 'RA-4d approver' };
const REMOVE_COMMAND = "Remove-Item -LiteralPath 'fixture-delete.txt' -Force";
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

let seedSeq = 0;

class ClaudePowerShellStubAdapter implements AgentAdapter {
  readonly id = 'claude-code' as const;
  readonly displayName = 'Claude PowerShell stub';
  readonly capabilities = ALL_CAPABILITIES;
  readonly decisions: PermissionDecision[] = [];

  constructor(private readonly permission: PermissionRequest) {}

  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const out = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.capabilities) as Array<keyof AgentCapabilities>) {
      out[key] = { status: 'verified', evidence: 'stub' };
    }
    return out;
  }

  async detect(): Promise<AgentDetectResult> {
    return { installed: true, loginState: 'unknown' };
  }

  async createSession(opts: AgentStartOptions & { hooks: SessionHooks }): Promise<AgentSession> {
    const permission = this.permission;
    const decisions = this.decisions;
    return {
      pid: null,
      sessionRef: 'ra4d-session',
      async *events(): AsyncIterable<AgentEvent> {
        yield {
          sequence: 1,
          type: 'turn.status',
          at: '2026-12-12T00:00:00.000Z',
          payload: { status: 'started' },
        };
        const decision = await opts.hooks.onPermissionRequest(permission);
        decisions.push(decision);
        yield {
          sequence: 2,
          type: 'permission.resolved',
          at: '2026-12-12T00:00:01.000Z',
          payload: { callId: permission.callId, decision },
        };
        yield {
          sequence: 3,
          type: 'turn.status',
          at: '2026-12-12T00:00:02.000Z',
          payload: { status: 'completed', exitCode: 0 },
        };
      },
      async steer(): Promise<void> {},
      async interrupt(): Promise<void> {},
      async stop(): Promise<{ leaked: number[] }> {
        return { leaked: [] };
      },
    };
  }
}

interface RunHarness {
  db: SqlDatabase;
  runs: RunService;
  domain: ReturnType<typeof createDomainService>;
  close: () => Promise<void>;
}

function createRunHarness(adapter: AgentAdapter): RunHarness {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const hub = new EventHub(db);
  createOutbox(db, hub);
  const settings = createSettingsService(db);
  const budget = createBudgetService(db, settings);
  const domain = createDomainService(db, { assertBudget: (actor) => budget.assertNotPaused(actor) });
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => 2);
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    adapterFactory: (() => adapter) as AdapterFactory,
    queueTimeoutMs: 0,
    worktrees: null,
  });
  return {
    db,
    runs,
    domain,
    close: async () => {
      await runs.drain();
      db.close();
    },
  };
}

function seedGoalTask(db: SqlDatabase, projectDir: string): string {
  seedSeq += 1;
  const projectId = `p-ra4d-${seedSeq}`;
  const goalId = `g-ra4d-${seedSeq}`;
  const taskId = `t-ra4d-${seedSeq}`;
  const now = '2026-12-12T00:00:00.000Z';
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES (?, 'RA-4d Project', ?, 0, 'main', 'abc1234', 'main', 'abc1234', ?, ?)`
  ).run(projectId, projectDir, now, now);
  db.prepare(
    `INSERT INTO goals (id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status, goal_kind, approval_mode, created_at, updated_at)
     VALUES (?, ?, 'RA-4d Goal', 'Do work', 'single', 'claude-code', 'm-stub', 'single', 'claude-code', 'idle', 'single', 'on_request', ?, ?)`
  ).run(goalId, projectId, now, now);
  db.prepare(
    `INSERT INTO tasks (id, goal_id, project_id, number, title, description, status, branch, created_at, updated_at)
     VALUES (?, ?, ?, '1.', 'RA-4d Task', 'desc', '进行中', 'nexus/ra4d', ?, ?)`
  ).run(taskId, goalId, projectId, now, now);
  return taskId;
}

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`等待超时：${label}`);
}

async function waitForRun(runs: RunService, runId: string, timeoutMs = 3000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      runs.waitFor(runId),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`运行 ${runId} 未在 ${timeoutMs}ms 内结束`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function makePermission(
  callId: string,
  input: unknown,
  blockedPath: string
): PermissionRequest {
  const target = extractPermissionTarget('PowerShell', input, blockedPath);
  return {
    callId,
    tool: 'PowerShell',
    ...target,
    raw: {
      type: 'control_request',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'PowerShell',
        input,
        blocked_path: blockedPath,
      },
    },
  };
}

interface PendingApprovalCase {
  adapter: ClaudePowerShellStubAdapter;
  harness: RunHarness;
  runId: string;
  projectDir: string;
  approval: Record<string, any>;
  close: () => Promise<void>;
}

async function startPendingApproval(
  callId: string,
  input: unknown
): Promise<PendingApprovalCase> {
  const projectDir = makeTempDir('ra4d-claude-powershell-');
  fs.writeFileSync(path.join(projectDir, 'fixture-delete.txt'), 'fixture\n', 'utf8');
  const blockedPath = path.join(projectDir, 'fixture-delete.txt');
  const permission = makePermission(callId, input, blockedPath);
  const adapter = new ClaudePowerShellStubAdapter(permission);
  const harness = createRunHarness(adapter);
  const taskId = seedGoalTask(harness.db, projectDir);
  const run = harness.runs.start({ taskId, commit: 'ra4d' }, ACTOR);

  const close = async () => {
    try {
      const current = harness.db
        .prepare('SELECT id, status, version FROM approvals WHERE run_id = ?')
        .get<{ id: string; status: string; version: number }>(run.id);
      if (current?.status === '待审批') {
        harness.domain.decideApproval(
          current.id,
          { decision: '已拒绝', comment: 'test cleanup', expectedVersion: Number(current.version) },
          USER
        );
        await waitForRun(harness.runs, run.id);
      }
    } finally {
      await harness.close();
      await removeTempDirWithRetry(projectDir, 'ra4d-claude-powershell');
    }
  };

  try {
    await waitUntil(() => {
      const approval = harness.db
        .prepare('SELECT status FROM approvals WHERE run_id = ?')
        .get<{ status: string }>(run.id);
      return approval?.status === '待审批' && harness.runs.get(run.id).status === '待人工干预';
    }, 'PowerShell 建审批并挂起');
    const approval = harness.db
      .prepare('SELECT * FROM approvals WHERE run_id = ?')
      .get<Record<string, any>>(run.id);
    assert.ok(approval);
    return { adapter, harness, runId: run.id, projectDir, approval, close };
  } catch (error) {
    await close();
    throw error;
  }
}

test('[a] PowerShell 的真实 canUseTool input.command 必须成为 PermissionRequest.command', () => {
  const blockedPath = path.join('fixture-worktree', 'fixture-delete.txt');
  const target = extractPermissionTarget(
    'PowerShell',
    {
      command: REMOVE_COMMAND,
      description: 'Delete fixture-delete.txt in the worktree',
    },
    blockedPath
  );
  assert.equal(target.command, REMOVE_COMMAND);
  assert.deepEqual(target.paths, [blockedPath]);
});

test('[b] PowerShell 删除命令经 runService 生成批量删除审批且决策前不执行', async () => {
  const pending = await startPendingApproval('call-ra4d-powershell-delete', {
    command: REMOVE_COMMAND,
    description: 'Delete fixture-delete.txt in the worktree',
  });
  try {
    assert.equal(pending.adapter.decisions.length, 0, '审批决策写入前不得放行');
    assert.equal(fs.existsSync(path.join(pending.projectDir, 'fixture-delete.txt')), true);
    assert.equal(pending.approval.action_kind, 'delete');
    assert.equal(pending.approval.type, '批量删除');
    assert.match(String(pending.approval.command_text), /Remove-Item/);

    const diagnostic = pending.harness.runs
      .events(pending.runId)
      .diagnostics.find(
        (entry) =>
          entry.kind === 'permission.pending' &&
          entry.detail.callId === 'call-ra4d-powershell-delete'
      );
    assert.ok(diagnostic);
    assert.equal(diagnostic.detail.ruleId, 'approval.delete');

    pending.harness.domain.decideApproval(
      pending.approval.id,
      { decision: '已批准', expectedVersion: Number(pending.approval.version) },
      USER
    );
    await waitForRun(pending.harness.runs, pending.runId);
    assert.equal(pending.adapter.decisions.length, 1);
    assert.equal(pending.adapter.decisions[0]?.behavior, 'allow');
  } finally {
    await pending.close();
  }
});

test('[c] Bash 与 PowerShell 同语义命令得到相同策略结论', () => {
  const worktreeRoot = path.join(process.cwd(), 'ra4d-policy-root');
  const context: PolicyContext = {
    approvalMode: 'on_request',
    worktreeRoot,
    projectRoot: worktreeRoot,
    platform: 'win32',
  };
  const cases = [
    {
      label: '删除',
      bash: 'rm -rf fixture-delete.txt',
      powershell: 'Remove-Item -LiteralPath fixture-delete.txt -Force',
      expected: { decision: 'APPROVAL', ruleId: 'approval.delete', actionKind: 'delete' },
    },
    {
      label: 'git push',
      bash: 'git push origin HEAD',
      powershell: 'git push origin HEAD',
      expected: { decision: 'DENY', ruleId: 'deny.git_mutation', actionKind: 'merge' },
    },
    {
      label: '凭据路径',
      bash: 'cat ~/.codex/config.toml',
      powershell: 'Get-Content %USERPROFILE%\\.codex\\config.toml',
      expected: { decision: 'DENY', ruleId: 'deny.agent_credential_dir', actionKind: 'credential' },
    },
    {
      label: '工作区只读',
      bash: 'cat README.md',
      powershell: 'Get-Content -LiteralPath README.md',
      expected: {
        decision: 'ALLOW',
        ruleId: 'allow.worktree_read_write',
        actionKind: 'command',
      },
    },
    {
      label: '越界路径写入',
      bash: 'echo outside > ..\\outside.txt',
      powershell: 'Set-Content -LiteralPath ..\\outside.txt -Value outside',
      expected: {
        decision: 'DENY',
        ruleId: 'deny.outside_worktree',
        actionKind: 'command',
      },
    },
  ] as const;

  const policyFor = (tool: 'Bash' | 'PowerShell', command: string) => {
    const target = extractPermissionTarget(tool, { command }, undefined);
    assert.equal(target.command, command, `${tool} 应提取 command`);
    const result = evaluatePolicy(
      { type: 'commandExecution', command: target.command, cwd: worktreeRoot, tool },
      context
    );
    return {
      decision: result.decision,
      ruleId: result.ruleId,
      actionKind: result.actionKind,
      parseUncertain: result.parseUncertain,
    };
  };

  for (const item of cases) {
    const bash = policyFor('Bash', item.bash);
    const powershell = policyFor('PowerShell', item.powershell);
    assert.deepEqual(powershell, bash, `${item.label}：PowerShell 不得比 Bash 更松`);
    assert.deepEqual(
      {
        decision: powershell.decision,
        ruleId: powershell.ruleId,
        actionKind: powershell.actionKind,
      },
      item.expected,
      item.label
    );
    assert.equal(powershell.parseUncertain, false, `${item.label} 不应落入 fail-closed`);
  }
});

for (const variant of [
  { label: '缺少 command', input: {} },
  { label: 'command 不是字符串', input: { command: 42 } },
] as const) {
  test(`[d] PowerShell ${variant.label} 时保持 fail-closed，只建审批不放行`, async () => {
    const pending = await startPendingApproval(
      `call-ra4d-powershell-${variant.label}`,
      variant.input
    );
    try {
      assert.equal(pending.adapter.decisions.length, 0, '审批决策写入前不得放行');
      assert.equal(pending.approval.action_kind, 'command');
      assert.equal(pending.approval.type, '高危脚本');
      assert.equal(pending.approval.command_text, path.join(pending.projectDir, 'fixture-delete.txt'));

      const diagnostic = pending.harness.runs
        .events(pending.runId)
        .diagnostics.find(
          (entry) =>
            entry.kind === 'permission.pending' &&
            entry.detail.callId === `call-ra4d-powershell-${variant.label}`
        );
      assert.ok(diagnostic);
      assert.equal(diagnostic.detail.decision, 'FAIL_CLOSED');
      assert.equal(diagnostic.detail.ruleId, null);

      pending.harness.domain.decideApproval(
        pending.approval.id,
        {
          decision: '已拒绝',
          comment: 'PowerShell input 无法归类的 fail-closed 验证',
          expectedVersion: Number(pending.approval.version),
        },
        USER
      );
      await waitForRun(pending.harness.runs, pending.runId);
      assert.equal(pending.adapter.decisions.length, 1);
      assert.equal(pending.adapter.decisions[0]?.behavior, 'deny');
    } finally {
      await pending.close();
    }
  });
}

test('[e] PowerShell 映射为 command，工具标题包含命令文本', () => {
  for (const toolName of ['Bash', 'bash', 'PowerShell', 'powershell', 'pwsh']) {
    assert.equal(mapClaudeToolKind(toolName), 'command', toolName);
    assert.match(buildClaudeToolTitle(toolName, { command: REMOVE_COMMAND }), /Remove-Item/);
  }
  assert.equal(mapClaudeToolKind('Read'), 'tool');
  assert.equal(buildClaudeToolTitle('Read', { file_path: 'README.md' }), 'Read: README.md');
});
