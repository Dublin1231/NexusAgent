import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { FakeScript } from '../agents/fakeAgentAdapter';
import { CodexCliAdapter } from '../agents/codex/codexAdapter';
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentEvent,
  AgentSession,
  AgentStartOptions,
  CapabilityVerificationEntry,
  SessionHooks,
  StopReason,
} from '../agents/types';
import { createAdapterRegistry } from '../agents/registry';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { DomainError } from '../errors';
import { createDispatcher } from '../orchestrator/dispatcher';
import { createBudgetService, localDateOf } from '../services/budgetService';
import { createChatService } from '../services/chatService';
import { createDomainService } from '../services/domainService';
import { createEvidenceService } from '../services/evidenceService';
import { createRunService } from '../services/runService';
import { createSettingsService } from '../services/settingsService';
import { SlotService } from '../services/slotService';
import { makeTempDir, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const REAL_FAKE = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' } as const;
const ACTOR = { type: 'USER' as const, id: 'rj1a-test', name: 'RJ-1A Test' };
const CHAT_FAKE_CAPABILITIES = {
  processTreeKill: true,
  worktreeCompatible: true,
  approvalControl: true,
};

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RJ-1A Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'rj1a@example.invalid'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# RJ-1A fixture\n', 'utf8');
  execFileSync('git', ['-C', dir, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

async function openProject(srv: TestServer, dir: string): Promise<{ id: string; commit: string }> {
  const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return { id: opened.body.data.id as string, commit: (opened.body.data.commit as string) || '0000000' };
}

async function createGoal(
  srv: TestServer,
  projectId: string,
  prompt: string,
  divisionMode: 'single' | 'auto' | 'collab' = 'single',
  providerId = 'fake',
  model = 'fake-model-v1'
): Promise<{ goalId: string; taskIds: string[] }> {
  const created = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: { projectId, prompt, divisionMode, providerId, model },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  return {
    goalId: created.body.data.goal.id as string,
    taskIds: (created.body.data.goal.goalTaskIds ?? []) as string[],
  };
}

function rowCounts(srv: TestServer, goalId: string) {
  const db = srv.db!;
  const count = (sql: string, ...params: unknown[]) =>
    Number(db.prepare(sql).get<{ n: number }>(...params)?.n ?? 0);
  return {
    messages: count('SELECT COUNT(*) AS n FROM goal_messages WHERE goal_id = ?', goalId),
    tasks: count('SELECT COUNT(*) AS n FROM tasks WHERE goal_id = ?', goalId),
    runs: count(
      `SELECT COUNT(*) AS n FROM runs r
        LEFT JOIN tasks t ON t.id = r.task_id
        WHERE COALESCE(r.goal_id, t.goal_id) = ?`,
      goalId
    ),
    sessions: count('SELECT COUNT(*) AS n FROM chat_sessions WHERE goal_id = ?', goalId),
  };
}

function goalMessages(srv: TestServer, goalId: string) {
  return srv.db!
    .prepare('SELECT seq, sender_type, message_json, kind FROM goal_messages WHERE goal_id = ? ORDER BY seq')
    .all<{ seq: number; sender_type: string; message_json: string; kind: string }>(goalId)
    .map((row) => ({ ...row, message: JSON.parse(row.message_json) as Record<string, any> }));
}

function makeChatScript(captured: { prompt?: string; workdir?: string }): FakeScript {
  return (task) => {
    captured.prompt = task.prompt;
    captured.workdir = task.workdir;
    fs.writeFileSync(path.join(task.workdir, 'rj1a-chat-change.txt'), 'chat change\n', 'utf8');
    return [
      { sequence: 1, type: 'turn.status', payload: { status: 'started' } },
      {
        sequence: 2,
        type: 'item.text.delta',
        payload: { itemId: 'reason-1', channel: 'reasoning_summary', text: '内部思考不应进入消息' },
      },
      {
        sequence: 3,
        type: 'item.text.delta',
        payload: { itemId: 'msg-1', channel: 'assistant', text: '中间文本' },
      },
      {
        sequence: 4,
        type: 'item.completed',
        payload: {
          itemId: 'msg-1',
          kind: 'message',
          title: 'assistant',
          summary: '最终回答',
          status: 'completed',
          detail: { rawType: 'agentMessage' },
        },
      },
      { sequence: 5, type: 'turn.status', payload: { status: 'completed', exitCode: 0 } },
    ];
  };
}

function makeCodexTestRoot(): string {
  const parent =
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'NexusAgent', 'unit-test-workspaces')
      : path.join(os.homedir(), '.nexus-codex-unit-workspaces');
  fs.mkdirSync(parent, { recursive: true });
  return fs.mkdtempSync(path.join(parent, 'rj1a-codex-cli-'));
}

test('RJ-1a 首 turn：原样 prompt、worktree、chat_sessions、终态回写、无自动 requestMerge', async () => {
  const repo = makeTempDir('rj1a-chat-');
  const captured: { prompt?: string; workdir?: string } = {};
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: { script: makeChatScript(captured), stepDelayMs: 0, capabilities: CHAT_FAKE_CAPABILITIES },
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId, taskIds } = await createGoal(srv, project.id, '准备单角色对话目标');
    assert.equal(taskIds.length, 1);
    const taskId = taskIds[0];
    assert.equal(
      srv.db!.prepare('SELECT status FROM tasks WHERE id = ?').get<{ status: string }>(taskId)?.status,
      '待开始'
    );
    assert.equal(rowCounts(srv, goalId).sessions, 0);

    const rawContent = '  第一句话：检查仓库 README\n并原样发出  ';
    const sent = await srv.api(`/api/v1/conversations/${goalId}/messages`, {
      method: 'POST',
      json: { content: rawContent },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.data.delivery, 'chat_run');
    assert.equal(sent.body.data.taskId, taskId);
    const runId = sent.body.data.runId as string;
    assert.ok(runId);

    await srv.runs.waitFor(runId);
    assert.equal(captured.prompt, rawContent, '首个 turn 的 prompt 必须与用户消息逐字节一致');
    assert.ok(captured.workdir, '适配器应收到 worktree 路径');

    const runRow = srv.db!
      .prepare('SELECT status, outcome, worktree_id, session_ref FROM runs WHERE id = ?')
      .get<{ status: string; outcome: string; worktree_id: string | null; session_ref: string | null }>(runId)!;
    assert.equal(runRow.status, '已完成');
    assert.equal(runRow.outcome, 'succeeded');
    assert.ok(runRow.worktree_id, '运行必须绑定 worktree');
    assert.ok(runRow.session_ref);
    const worktree = srv.db!
      .prepare('SELECT task_id, path, status FROM worktrees WHERE id = ?')
      .get<{ task_id: string; path: string; status: string }>(runRow.worktree_id!)!;
    assert.equal(worktree.task_id, taskId);
    assert.equal(worktree.path, captured.workdir);
    assert.equal(worktree.status, 'ready');
    assert.equal(fs.existsSync(worktree.path), true);

    const taskRow = srv.db!
      .prepare('SELECT status FROM tasks WHERE id = ?')
      .get<{ status: string }>(taskId)!;
    assert.equal(taskRow.status, '进行中');
    const taskEvents = srv.db!
      .prepare('SELECT event_type, payload_json FROM task_state_events WHERE aggregate_id = ? ORDER BY sequence')
      .all<{ event_type: string; payload_json: string }>(taskId)
      .map((e) => ({ type: e.event_type, payload: JSON.parse(e.payload_json) as Record<string, unknown> }));
    assert.ok(
      taskEvents.some((e) => e.payload.from === '待开始' && e.payload.to === '进行中'),
      '任务应从待开始推进到进行中'
    );
    const runEvents = srv.db!
      .prepare('SELECT event_type FROM run_state_events WHERE aggregate_id = ? ORDER BY sequence')
      .all<{ event_type: string }>(runId)
      .map((e) => e.event_type);
    assert.ok(runEvents.includes('run.started'));
    assert.ok(runEvents.includes('run.succeeded'));

    const session = srv.db!
      .prepare(
        'SELECT goal_id, task_id, adapter_id, agent_id, session_ref, latest_run_id, status FROM chat_sessions WHERE goal_id = ?'
      )
      .get<{
        goal_id: string;
        task_id: string;
        adapter_id: string;
        agent_id: string;
        session_ref: string | null;
        latest_run_id: string;
        status: string;
      }>(goalId)!;
    assert.equal(session.task_id, taskId);
    assert.equal(session.adapter_id, 'fake');
    assert.equal(session.agent_id, 'fake');
    assert.equal(session.latest_run_id, runId);
    assert.equal(session.session_ref, runRow.session_ref);
    assert.equal(session.status, 'idle');

    const messages = goalMessages(srv, goalId);
    const userMessages = messages.filter((m) => m.sender_type === 'user');
    assert.equal(userMessages.length, 2);
    assert.equal(userMessages[1].message.content, rawContent, '落库用户消息也应原样保留');
    const agentMessages = messages.filter((m) => m.sender_type === 'agent');
    assert.equal(agentMessages.length, 1);
    assert.equal(agentMessages[0].message.content, '最终回答');
    assert.equal(agentMessages[0].message.agentId, 'fake');
    assert.equal(agentMessages[0].message.agentName, 'fake');
    assert.ok(!agentMessages[0].message.content.includes('内部思考'));
    assert.ok(!agentMessages[0].message.content.includes('中间文本'));

    assert.equal(
      Number(
        srv.db!
          .prepare("SELECT COUNT(*) AS n FROM approvals WHERE action_kind = 'merge'")
          .get<{ n: number }>()!.n
      ),
      0,
      'chat run 不得自动生成合并审批单'
    );
    assert.equal(
      Number(srv.db!.prepare('SELECT COUNT(*) AS n FROM merges').get<{ n: number }>()!.n),
      0
    );
    assert.equal(
      Number(
        srv.db!.prepare('SELECT COUNT(*) AS n FROM changes WHERE task_id = ?').get<{ n: number }>(taskId)!.n
      ),
      1,
      'chat run 仍应生成变更快照供后续合并确认'
    );
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rj1a-chat-first-turn');
  }
});

test('RJ-1a 失败矩阵：预算/能力门禁/非 Git/worktree 失败均不落消息、任务、运行或会话', async () => {
  const gitRepo = makeTempDir('rj1a-fail-git-');
  const plainDir = makeTempDir('rj1a-fail-plain-');
  const srvBudget = await startTestServer(REAL_FAKE, {
    fakeAdapter: { stepDelayMs: 0, capabilities: CHAT_FAKE_CAPABILITIES },
  });
  const srvGate = await startTestServer(REAL_FAKE, { fakeAdapter: { stepDelayMs: 0 } });
  const srvGit = await startTestServer(REAL_FAKE, {
    fakeAdapter: { stepDelayMs: 0, capabilities: CHAT_FAKE_CAPABILITIES },
  });
  const srvPlain = await startTestServer(REAL_FAKE, {
    fakeAdapter: { stepDelayMs: 0, capabilities: CHAT_FAKE_CAPABILITIES },
  });
  const srvWorktree = await startTestServer(REAL_FAKE, {
    fakeAdapter: { stepDelayMs: 0, capabilities: CHAT_FAKE_CAPABILITIES },
  });
  try {
    initGitRepo(gitRepo);

    // 1) 预算 100% → 40904
    const projectBudget = await openProject(srvBudget, gitRepo);
    const goalBudget = await createGoal(srvBudget, projectBudget.id, '预算失败验证');
    const beforeBudget = rowCounts(srvBudget, goalBudget.goalId);
    srvBudget.db!
      .prepare(
        "INSERT INTO usage_records (id, cost_rmb, source, local_date, recorded_at) VALUES ('u-rj1a', 10, 'gateway', ?, 'x')"
      )
      .run(localDateOf(new Date()));
    assert.equal(
      (await srvBudget.api('/api/v1/budget', { method: 'PUT', json: { dailyBudgetRmb: 10 } })).status,
      200
    );
    const paused = await srvBudget.api(`/api/v1/conversations/${goalBudget.goalId}/messages`, {
      method: 'POST',
      json: { content: '预算已满不应发送' },
    });
    assert.equal(paused.status, 409, JSON.stringify(paused.body));
    assert.equal(paused.body.code, ApiStatusCode.BUDGET_PAUSED);
    assert.deepEqual(rowCounts(srvBudget, goalBudget.goalId), beforeBudget);

    // 2) 能力门禁 42230（fake 默认 capabilities + 命令线索）
    const projectGate = await openProject(srvGate, gitRepo);
    const goalGate = await createGoal(srvGate, projectGate.id, '只读分析文档');
    const beforeGate = rowCounts(srvGate, goalGate.goalId);
    const gate = await srvGate.api(`/api/v1/conversations/${goalGate.goalId}/messages`, {
      method: 'POST',
      json: { content: '请修复测试并运行 npm test' },
    });
    assert.equal(gate.status, 422, JSON.stringify(gate.body));
    assert.equal(gate.body.code, ApiStatusCode.CAPABILITY_GATE_FAILED);
    assert.deepEqual(rowCounts(srvGate, goalGate.goalId), beforeGate);

    // 3) 非 Git 项目 → 42210 not_git
    const projectPlain = await openProject(srvPlain, plainDir);
    const goalPlain = await createGoal(srvPlain, projectPlain.id, '非 Git 项目对话');
    const beforePlain = rowCounts(srvPlain, goalPlain.goalId);
    const plainRes = await srvPlain.api(`/api/v1/conversations/${goalPlain.goalId}/messages`, {
      method: 'POST',
      json: { content: '只读分析文档' },
    });
    assert.equal(plainRes.status, 422, JSON.stringify(plainRes.body));
    assert.equal(plainRes.body.code, ApiStatusCode.DISPATCH_PRECHECK_FAILED);
    assert.equal(plainRes.body.data.reasons[0].reason, 'not_git');
    assert.deepEqual(rowCounts(srvPlain, goalPlain.goalId), beforePlain);

    // 4) worktree 准备失败 → 42210 worktree_unavailable
    const projectWorktree = await openProject(srvWorktree, gitRepo);
    const goalWorktree = await createGoal(srvWorktree, projectWorktree.id, 'worktree 失败验证');
    const beforeWorktree = rowCounts(srvWorktree, goalWorktree.goalId);
    const originalEnsure = srvWorktree.worktrees.ensureForTask;
    srvWorktree.worktrees.ensureForTask = async () => {
      throw new Error('boom worktree');
    };
    try {
      const wtRes = await srvWorktree.api(`/api/v1/conversations/${goalWorktree.goalId}/messages`, {
        method: 'POST',
        json: { content: '只读分析文档' },
      });
      assert.equal(wtRes.status, 422, JSON.stringify(wtRes.body));
      assert.equal(wtRes.body.code, ApiStatusCode.DISPATCH_PRECHECK_FAILED);
      assert.equal(wtRes.body.data.reasons[0].reason, 'worktree_unavailable');
      assert.deepEqual(rowCounts(srvWorktree, goalWorktree.goalId), beforeWorktree);
    } finally {
      srvWorktree.worktrees.ensureForTask = originalEnsure;
    }

    // 5) 未登录 42210（服务层 rig：真实 dispatcher 预检，detect 返回未登录）
    const rig = createNotLoggedInRig();
    try {
      const before = rowCountsFromDb(rig.db, rig.goalId);
      await assert.rejects(
        () => rig.chatService.sendFirstTurn(rig.goalId, '只读分析文档', ACTOR),
        (err: unknown) => {
          assert.ok(err instanceof DomainError);
          assert.equal(err.code, ApiStatusCode.DISPATCH_PRECHECK_FAILED);
          const reasons = (err.extra as { data?: { reasons?: Array<{ reason: string }> } } | undefined)?.data
            ?.reasons;
          assert.ok(reasons?.some((r) => r.reason === 'not_logged_in'));
          return true;
        }
      );
      assert.deepEqual(rowCountsFromDb(rig.db, rig.goalId), before);
    } finally {
      await rig.close();
    }
  } finally {
    await srvBudget.close();
    await srvGate.close();
    await srvGit.close();
    await srvPlain.close();
    await srvWorktree.close();
    await removeTempDirWithRetry(gitRepo, 'rj1a-failure-git');
    await removeTempDirWithRetry(plainDir, 'rj1a-failure-plain');
  }
});

function rowCountsFromDb(db: SqlDatabase, goalId: string) {
  const count = (sql: string, ...params: unknown[]) =>
    Number(db.prepare(sql).get<{ n: number }>(...params)?.n ?? 0);
  return {
    messages: count('SELECT COUNT(*) AS n FROM goal_messages WHERE goal_id = ?', goalId),
    tasks: count('SELECT COUNT(*) AS n FROM tasks WHERE goal_id = ?', goalId),
    runs: count(
      `SELECT COUNT(*) AS n FROM runs r
        LEFT JOIN tasks t ON t.id = r.task_id
        WHERE COALESCE(r.goal_id, t.goal_id) = ?`,
      goalId
    ),
    sessions: count('SELECT COUNT(*) AS n FROM chat_sessions WHERE goal_id = ?', goalId),
  };
}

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

class MinimalSession implements AgentSession {
  readonly pid = null;
  readonly sessionRef = null;
  async *events(): AsyncIterable<AgentEvent> {
    yield {
      sequence: 1,
      type: 'turn.status',
      at: new Date().toISOString(),
      payload: { status: 'completed', exitCode: 0 },
    };
  }
  async steer(): Promise<void> {}
  async interrupt(): Promise<void> {}
  async stop(_reason: StopReason, _graceMs: number): Promise<{ leaked: number[] }> {
    return { leaked: [] };
  }
}

class MinimalAdapter implements AgentAdapter {
  readonly displayName = 'RJ-1A minimal codex';
  readonly capabilities = ALL_CAPABILITIES;
  constructor(readonly id: AgentAdapter['id']) {}
  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const out = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.capabilities) as Array<keyof AgentCapabilities>) {
      out[key] = { status: 'verified', evidence: 'RJ1A_TEST' };
    }
    return out;
  }
  async detect() {
    return { installed: true, loginState: 'detected' as const };
  }
  async createSession(_opts: AgentStartOptions & { hooks: SessionHooks }): Promise<AgentSession> {
    return new MinimalSession();
  }
}

function createNotLoggedInRig() {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const budget = createBudgetService(db, createSettingsService(db));
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => 2);
  const adapter = new MinimalAdapter('codex-cli');
  let chatService: ReturnType<typeof createChatService> | null = null;
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    adapterFactory: () => adapter,
    worktrees: null,
    queueTimeoutMs: 0,
    onRunFinished: (input) => chatService?.onRunFinished(input),
  });
  const registry = createAdapterRegistry();
  registry.registerAdapter(adapter);
  const dispatcher = createDispatcher({
    db,
    runs,
    slots,
    budget,
    registry,
    adapterFactory: () => adapter,
    env: { NEXUS_CODEX_AUTH_MODE: 'cli' },
    detect: async () => ({ installed: true, loginState: 'not_detected' }),
  });
  const domain = createDomainService(db, { assertBudget: (action) => budget.assertNotPaused(action) });
  const service = createChatService({
    db,
    budget,
    domain,
    worktrees: null,
    runs,
    dispatcher,
  });
  chatService = service;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES ('p-rj1a-login', 'RJ1A Login', 'C:/rj1a-login', 1, 'main', 'abc1234', 'main', 'abc1234', ?, ?)`
  ).run(now, now);
  const created = domain.createGoal(
    {
      projectId: 'p-rj1a-login',
      prompt: '只读分析文档',
      divisionMode: 'single',
      providerId: 'codex',
      model: 'gpt-5.3-codex',
      autoDispatch: false,
      approvalMode: 'on_request',
    },
    ACTOR
  );
  return {
    db,
    goalId: created.goal.id,
    chatService,
    close: async () => {
      await runs.drain();
      dispatcher.dispose();
      db.close();
    },
  };
}

interface CodexChatProcess {
  child: ChildProcess;
  sentMessages: Array<Record<string, unknown>>;
}

function createCodexChatProcess(): CodexChatProcess {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const sentMessages: Array<Record<string, unknown>> = [];
  let exitCode: number | null = null;

  const child = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    pid: 94001,
    get exitCode() {
      return exitCode;
    },
    signalCode: null as NodeJS.Signals | null,
    killed: false,
    kill: () => true,
  }) as unknown as ChildProcess;

  const emit = (payload: Record<string, unknown>) => {
    if (!stdout.destroyed) stdout.write(`${JSON.stringify(payload)}\n`);
  };

  const close = () => {
    if (exitCode !== null) return;
    exitCode = 0;
    stdout.end();
    stderr.end();
    emitter.emit('close', 0, null);
  };

  let buffered = '';
  stdin.on('data', (chunk: Buffer) => {
    buffered += chunk.toString('utf8');
    const lines = buffered.split(/\r?\n/);
    buffered = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const message = JSON.parse(line) as Record<string, unknown>;
      sentMessages.push(message);
      if (message.method === 'initialize' && message.id !== undefined) {
        emit({
          id: message.id,
          result: {
            userAgent: 'codex-fixture/0.172.0',
            platformOs: 'windows',
          },
        });
      } else if (message.method === 'thread/start' && message.id !== undefined) {
        emit({
          id: message.id,
          result: {
            thread: { id: 'thread-rj1a-cli' },
            model: 'gpt-5.3-codex',
            modelProvider: 'openai',
            cwd: (message.params as Record<string, unknown> | undefined)?.cwd ?? '',
            sandbox: {
              type: 'workspaceWrite',
              writableRoots: [],
              networkAccess: false,
              excludeTmpdirEnvVar: true,
              excludeSlashTmp: false,
            },
          },
        });
      } else if (message.method === 'turn/start' && message.id !== undefined) {
        emit({
          id: message.id,
          result: {
            turn: {
              id: 'turn-rj1a-cli',
              status: 'inProgress',
            },
          },
        });
        emit({
          method: 'turn/started',
          params: {
            threadId: 'thread-rj1a-cli',
            turn: { id: 'turn-rj1a-cli' },
          },
        });
        emit({
          method: 'item/agentMessage/delta',
          params: {
            threadId: 'thread-rj1a-cli',
            turnId: 'turn-rj1a-cli',
            itemId: 'msg-rj1a-cli',
            delta: 'CLI 最终回答',
          },
        });
        emit({
          method: 'item/completed',
          params: {
            threadId: 'thread-rj1a-cli',
            turnId: 'turn-rj1a-cli',
            item: {
              id: 'msg-rj1a-cli',
              type: 'agentMessage',
              text: 'CLI 最终回答',
            },
          },
        });
        emit({
          method: 'turn/completed',
          params: {
            threadId: 'thread-rj1a-cli',
            turn: { id: 'turn-rj1a-cli', status: 'completed' },
          },
        });
        setTimeout(close, 20);
      } else if (message.method === 'turn/interrupt' && message.id !== undefined) {
        emit({ id: message.id, result: {} });
      }
    }
  });
  stdin.on('end', () => setImmediate(close));

  return { child, sentMessages };
}

function makeCodexCliRig(root: string) {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const budget = createBudgetService(db, createSettingsService(db));
  const evidence = createEvidenceService(db);
  const slots = new SlotService(() => 2);
  const fakeProcess = createCodexChatProcess();
  const baseEnv = {
    LOCALAPPDATA: path.join(root, 'LocalAppData'),
    TEMP: path.join(root, 'Temp'),
    TMP: path.join(root, 'Temp'),
    USERPROFILE: path.join(root, 'Users', 'rj1a'),
    SystemRoot: 'C:\\Windows',
  };
  fs.mkdirSync(baseEnv.LOCALAPPDATA, { recursive: true });
  fs.mkdirSync(baseEnv.TEMP, { recursive: true });
  fs.mkdirSync(baseEnv.USERPROFILE, { recursive: true });
  const procguard = path.join(root, 'nexus-procguard.exe');
  fs.writeFileSync(procguard, 'MZ', 'utf8');
  let gatewayCalls = 0;
  const adapter = new CodexCliAdapter({
    authMode: 'cli',
    baseEnv,
    platform: 'win32',
    procguardPath: procguard,
    runtimeDir: path.join(root, 'jobs'),
    rawCapabilities: {
      'codex-cli': {
        version: 'codex-cli 0.172.0',
        preferredProtocol: 'app-server',
        capabilities: {
          headless: { status: 'verified' },
          structuredEvents: { status: 'verified' },
          approvalControl: { status: 'verified' },
          steer: { status: 'verified' },
          usage: { status: 'verified' },
          processTreeKill: { status: 'verified' },
          loginDetection: { status: 'verified' },
          customGateway: { status: 'verified' },
          resume: { status: 'verified' },
          worktreeCompatible: { status: 'verified' },
          supportsNativeResume: true,
          approvalCallbacksAreLiveOnly: true,
          enforcement: 'client-boundary',
        },
      },
    },
    fetchFn: (async () => {
      gatewayCalls += 1;
      throw new Error('gateway unavailable');
    }) as unknown as typeof fetch,
    detectFn: async () => ({ installed: true, loginState: 'detected' }),
    resolveExecutableFn: () => path.join(root, 'codex.exe'),
    spawnFn: ((_command: string, args: readonly string[]) => {
      const jobInfoIndex = args.indexOf('--job-info-file');
      if (jobInfoIndex >= 0 && args[jobInfoIndex + 1]) {
        const jobInfoFile = args[jobInfoIndex + 1]!;
        fs.mkdirSync(path.dirname(jobInfoFile), { recursive: true });
        fs.writeFileSync(
          jobInfoFile,
          JSON.stringify({
            rootPid: 94002,
            parentPid: process.pid,
            limitFlags: '0x2000',
            limitFlagsInt: 8192,
            hasKillOnJobClose: true,
            hasBreakawayOk: false,
            hasSilentBreakawayOk: false,
            rootInJob: true,
          }),
          'utf8'
        );
      }
      return fakeProcess.child;
    }) as unknown as typeof import('node:child_process').spawn,
  });
  let chatService: ReturnType<typeof createChatService> | null = null;
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    adapterFactory: () => adapter,
    worktrees: null,
    queueTimeoutMs: 0,
    onRunFinished: (input) => chatService?.onRunFinished(input),
  });
  const registry = createAdapterRegistry();
  registry.registerAdapter(adapter);
  const dispatcher = createDispatcher({
    db,
    runs,
    slots,
    budget,
    registry,
    adapterFactory: () => adapter,
    env: { NEXUS_CODEX_AUTH_MODE: 'cli' },
  });
  const domain = createDomainService(db, {
    assertBudget: (action) => budget.assertNotPaused(action),
  });
  const service = createChatService({
    db,
    budget,
    domain,
    worktrees: null,
    runs,
    dispatcher,
  });
  chatService = service;
  const now = new Date().toISOString();
  const projectPath = path.join(root, 'repo');
  fs.mkdirSync(projectPath, { recursive: true });
  db.prepare(
    `INSERT INTO projects
       (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
     VALUES ('p-rj1a-codex-cli', 'RJ1A Codex CLI', ?, 1, 'main', 'abc1234', 'main', 'abc1234', ?, ?)`
  ).run(projectPath, now, now);
  const created = domain.createGoal(
    {
      projectId: 'p-rj1a-codex-cli',
      prompt: '准备真实 Codex CLI 对话',
      divisionMode: 'single',
      providerId: 'codex',
      model: 'gpt-5.3-codex',
      autoDispatch: false,
      approvalMode: 'on_request',
    },
    ACTOR
  );
  return {
    db,
    runs,
    chatService: service,
    goalId: created.goal.id,
    sentMessages: fakeProcess.sentMessages,
    gatewayCalls: () => gatewayCalls,
    close: async () => {
      await runs.drain();
      dispatcher.dispose();
      db.close();
    },
  };
}

test('RJ-1a 真实 CodexCliAdapter：cli 模式且网关不可用时首 turn 原样送达', async () => {
  const root = makeCodexTestRoot();
  const rig = makeCodexCliRig(root);
  try {
    const rawContent = '  请只读检查 README\n并保留所有空白  ';
    const sent = await rig.chatService.sendFirstTurn(rig.goalId, rawContent, ACTOR);
    await rig.runs.waitFor(sent.runId);

    const turnStart = rig.sentMessages.find((message) => message.method === 'turn/start');
    assert.ok(turnStart);
    const params = turnStart.params as { input?: Array<{ type?: string; text?: string }> };
    assert.equal(params.input?.[0]?.type, 'text');
    assert.equal(params.input?.[0]?.text, rawContent);
    assert.equal(rig.gatewayCalls(), 0, 'cli 模式不得调用网关模型校验');

    const run = rig.runs.get(sent.runId);
    assert.equal(run.status, '已完成');
    assert.equal(run.outcome, 'succeeded');
    const session = rig.db
      .prepare(
        'SELECT adapter_id, agent_id, session_ref, status FROM chat_sessions WHERE goal_id = ?'
      )
      .get<{
        adapter_id: string;
        agent_id: string;
        session_ref: string | null;
        status: string;
      }>(rig.goalId)!;
    assert.equal(session.adapter_id, 'codex-cli');
    assert.equal(session.agent_id, 'codex');
    assert.equal(session.session_ref, 'thread-rj1a-cli');
    assert.equal(session.status, 'idle');
    const agentMessage = rig.db
      .prepare(
        `SELECT message_json FROM goal_messages
          WHERE goal_id = ? AND sender_type = 'agent'
          ORDER BY seq DESC LIMIT 1`
      )
      .get<{ message_json: string }>(rig.goalId)!;
    assert.equal(JSON.parse(agentMessage.message_json).content, 'CLI 最终回答');
  } finally {
    await rig.close();
    await removeTempDirWithRetry(root, 'rj1a-codex-cli');
  }
});

test('RJ-1a 起始页拆分与派发回归：不写 chat_sessions，派发仍走原 dispatcher', async () => {
  const repo = makeTempDir('rj1a-regress-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: { stepDelayMs: 0, capabilities: CHAT_FAKE_CAPABILITIES },
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);

    const single = await createGoal(srv, project.id, '只读分析文档', 'single');
    assert.equal(single.taskIds.length, 1);
    assert.equal(rowCounts(srv, single.goalId).sessions, 0);

    const autoSplit = await createGoal(srv, project.id, '重构支付模块并补测试，然后更新文档', 'auto');
    assert.equal(autoSplit.taskIds.length, 1);
    const splitRow = srv.db!
      .prepare('SELECT id, status FROM split_suggestions WHERE goal_id = ?')
      .get<{ id: string; status: string }>(autoSplit.goalId);
    assert.ok(splitRow, 'auto + complex 应生成拆分建议');
    assert.equal(splitRow!.status, 'pending');
    assert.equal(rowCounts(srv, autoSplit.goalId).sessions, 0);
    const splitCard = goalMessages(srv, autoSplit.goalId).find((m) => m.kind === 'split_card');
    assert.ok(splitCard, '起始页拆分卡消息保持不变');

    const accepted = await srv.api(`/api/v1/goals/${autoSplit.goalId}/split`, {
      method: 'POST',
      json: { decision: 'accept', suggestionId: splitRow!.id },
    });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.ok(
      Number(
        srv.db!
          .prepare('SELECT COUNT(*) AS n FROM tasks WHERE goal_id = ?')
          .get<{ n: number }>(autoSplit.goalId)!.n
      ) >= 2,
      '接受拆分后仍创建多个任务'
    );
    assert.equal(rowCounts(srv, autoSplit.goalId).sessions, 0);

    const collab = await createGoal(srv, project.id, '只读分析文档，拆成多个步骤', 'collab');
    assert.ok(collab.taskIds.length >= 2, 'collab 直接生成多任务');
    const goalRow = srv.db!
      .prepare('SELECT mode, goal_kind FROM goals WHERE id = ?')
      .get<{ mode: string; goal_kind: string }>(collab.goalId)!;
    assert.equal(goalRow.mode, 'router');
    assert.equal(goalRow.goal_kind, 'collab');
    assert.equal(rowCounts(srv, collab.goalId).sessions, 0);

    const dispatched = await srv.api(`/api/v1/goals/${single.goalId}/dispatch`, {
      method: 'POST',
      json: {},
    });
    assert.equal(dispatched.status, 200, JSON.stringify(dispatched.body));
    assert.equal(dispatched.body.data.goalId, single.goalId);
    assert.ok(dispatched.body.data.runId, '派发路径仍应创建运行');
    assert.equal(dispatched.body.data.delivery, undefined, '派发响应不得变成 chat_run');
    await srv.runs.waitFor(dispatched.body.data.runId);
    assert.equal(rowCounts(srv, single.goalId).sessions, 0);
    assert.equal(rowCounts(srv, collab.goalId).sessions, 0);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rj1a-regression');
  }
});

test('RJ-1a 第二句话：run 已结束时按 next_turn 落库并追加固定系统消息', async () => {
  const repo = makeTempDir('rj1a-second-');
  const captured: { prompt?: string; workdir?: string } = {};
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: { script: makeChatScript(captured), stepDelayMs: 0, capabilities: CHAT_FAKE_CAPABILITIES },
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId } = await createGoal(srv, project.id, '第二句话验证');
    const first = await srv.api(`/api/v1/conversations/${goalId}/messages`, {
      method: 'POST',
      json: { content: '第一句话' },
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    await srv.runs.waitFor(first.body.data.runId);
    const runsBefore = rowCounts(srv, goalId).runs;
    const messagesBefore = rowCounts(srv, goalId).messages;

    const second = await srv.api(`/api/v1/conversations/${goalId}/messages`, {
      method: 'POST',
      json: { content: '第二句话' },
    });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.data.delivery, 'next_turn');
    assert.equal(second.body.data.runId, null);
    assert.equal(second.body.data.notice, null);
    assert.equal(rowCounts(srv, goalId).runs, runsBefore, '第二句话不得创建新 run');
    assert.equal(rowCounts(srv, goalId).messages, messagesBefore + 2);

    const messages = goalMessages(srv, goalId);
    const secondUser = messages.at(-2)!;
    assert.equal(secondUser.sender_type, 'user');
    assert.equal(secondUser.message.content, '第二句话');
    const notice = messages.at(-1)!;
    assert.equal(notice.sender_type, 'agent');
    assert.equal(notice.message.senderType, 'agent');
    assert.equal(notice.message.agentId, 'system');
    assert.equal(notice.message.agentName, '系统');
    assert.equal(notice.message.content, '多轮对话尚未接入，本条消息已保存，未发送给 Agent。');
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rj1a-second-turn');
  }
});

test('RJ-1a 非 chat run 仍自动 requestMerge，chat run 跳过', async () => {
  const repo = makeTempDir('rj1a-merge-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: {
      script: (task) => {
        fs.writeFileSync(path.join(task.workdir, 'rj1a-merge-change.txt'), 'merge change\n', 'utf8');
        return [
          { sequence: 1, type: 'turn.status', payload: { status: 'started' } },
          { sequence: 2, type: 'turn.status', payload: { status: 'completed', exitCode: 0 } },
        ];
      },
      stepDelayMs: 0,
      capabilities: CHAT_FAKE_CAPABILITIES,
    },
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId, taskIds } = await createGoal(srv, project.id, '只读合并审批验证文档');
    const taskId = taskIds[0];
    const started = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId, commit: project.commit } });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    await srv.runs.waitFor(started.body.data.id);
    assert.equal(srv.runs.get(started.body.data.id).outcome, 'succeeded');
    const approvalCount = Number(
      srv.db!
        .prepare(
          "SELECT COUNT(*) AS n FROM approvals WHERE task_id = ? AND action_kind = 'merge' AND status = '待审批'"
        )
        .get<{ n: number }>(taskId)!.n
    );
    assert.equal(approvalCount, 1, '非 chat run 有真实改动时仍应自动 requestMerge');
    assert.equal(
      srv.db!.prepare('SELECT status FROM tasks WHERE id = ?').get<{ status: string }>(taskId)?.status,
      '待审批'
    );
    assert.equal(rowCounts(srv, goalId).sessions, 0);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rj1a-merge-regression');
  }
});

test('RJ-1a 失败 run：写系统消息带原因码，不写假 agent 消息', async () => {
  const repo = makeTempDir('rj1a-failed-run-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: {
      script: () => [
        { sequence: 1, type: 'turn.status', payload: { status: 'started' } },
        { sequence: 2, type: 'turn.status', payload: { status: 'failed', exitCode: 2, message: 'boom' } },
      ],
      stepDelayMs: 0,
      capabilities: CHAT_FAKE_CAPABILITIES,
    },
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId } = await createGoal(srv, project.id, '失败 run 验证');
    const sent = await srv.api(`/api/v1/conversations/${goalId}/messages`, {
      method: 'POST',
      json: { content: '第一句话' },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    await srv.runs.waitFor(sent.body.data.runId);
    assert.equal(srv.runs.get(sent.body.data.runId).outcome, 'failed');
    const session = srv.db!
      .prepare('SELECT status FROM chat_sessions WHERE goal_id = ?')
      .get<{ status: string }>(goalId)!;
    assert.equal(session.status, 'failed');
    const messages = goalMessages(srv, goalId);
    assert.equal(messages.filter((m) => m.sender_type === 'agent').length, 1);
    const sys = messages.at(-1)!;
    assert.equal(sys.message.agentId, 'system');
    assert.equal(sys.message.agentName, '系统');
    assert.match(sys.message.content, /本次运行未完成（原因码：failed）/);
    assert.equal(
      Number(srv.db!.prepare("SELECT COUNT(*) AS n FROM approvals WHERE action_kind = 'merge'").get<{ n: number }>()!.n),
      0
    );
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rj1a-failed-run');
  }
});

test('RJ-1a 取消 run：写系统消息带原因码', async () => {
  const repo = makeTempDir('rj1a-cancel-run-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: {
      script: () => [
        { sequence: 1, type: 'turn.status', payload: { status: 'started' } },
        { sequence: 2, type: 'turn.status', payload: { status: 'completed', exitCode: 0 } },
      ],
      stepDelayMs: 1000,
      capabilities: CHAT_FAKE_CAPABILITIES,
    },
  });
  try {
    initGitRepo(repo);
    const project = await openProject(srv, repo);
    const { goalId } = await createGoal(srv, project.id, '取消 run 验证');
    const sent = await srv.api(`/api/v1/conversations/${goalId}/messages`, {
      method: 'POST',
      json: { content: '第一句话' },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const runId = sent.body.data.runId as string;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && srv.runs.get(runId).status !== '运行中') {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(srv.runs.get(runId).status, '运行中');
    const terminated = await srv.api(`/api/v1/runs/${runId}/terminate`, { method: 'POST', json: {} });
    assert.equal(terminated.status, 200, JSON.stringify(terminated.body));
    await srv.runs.waitFor(runId);
    assert.equal(srv.runs.get(runId).outcome, 'cancelled');
    const sys = goalMessages(srv, goalId).at(-1)!;
    assert.equal(sys.message.agentId, 'system');
    assert.match(sys.message.content, /本次运行未完成（原因码：cancelled）/);
    assert.equal(
      goalMessages(srv, goalId).filter((m) => m.message.agentId !== 'system' && m.sender_type === 'agent').length,
      0
    );
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rj1a-cancel-run');
  }
});

test('RJ-1a 默认 capabilities + registry：Codex 可写/需审批任务通过能力门禁，不返回 42230', () => {
  const registry = createAdapterRegistry();
  for (const permission of ['可写', '需审批'] as const) {
    const result = registry.checkCapabilityGate({
      adapterId: 'codex-cli',
      permission,
      willExecuteCommand: true,
    });
    assert.equal(result.allowed, true, `${permission} 应通过门禁`);
    assert.equal(result.code, null);
    assert.deepEqual(result.missingCapabilities, []);
  }
  const readonly = registry.checkCapabilityGate({
    adapterId: 'codex-cli',
    permission: '只读',
    willExecuteCommand: true,
  });
  assert.equal(readonly.allowed, true);
  assert.equal(readonly.code, null);
});
