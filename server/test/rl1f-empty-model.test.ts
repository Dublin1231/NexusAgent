import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { CodexCliAdapter } from '../agents/codex/codexAdapter';
import { AgentAdapterError, type SessionHooks } from '../agents/types';
import { makeTempDir, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const REAL_FAKE = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' } as const;
const CHAT_CAPABILITIES = {
  processTreeKill: true,
  worktreeCompatible: true,
  approvalControl: true,
  resume: true,
};

function initGitRepo(dir: string): void {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RL-1f Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'rl1f@example.invalid'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# RL-1f fixture\n', 'utf8');
  execFileSync('git', ['-C', dir, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--quiet', '-m', 'init'], { stdio: 'ignore' });
}

async function openProject(srv: TestServer, dir: string): Promise<string> {
  const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return opened.body.data.id as string;
}

function goalBody(projectId: string, prompt: string, extra: Record<string, unknown> = {}) {
  return { projectId, prompt, divisionMode: 'single', providerId: 'fake', autoDispatch: false, ...extra };
}

function storedModel(srv: TestServer, goalId: string): string {
  return srv.db!.prepare('SELECT model FROM goals WHERE id = ?').get<{ model: string }>(goalId)!.model;
}

test('RL-1f POST /goals：空串 / 缺省 / 空白 model 均落库为空串，超长仍 40002，幂等重放一致', async () => {
  const repo = makeTempDir('rl1f-goals-');
  const srv = await startTestServer(REAL_FAKE);
  try {
    initGitRepo(repo);
    const projectId = await openProject(srv, repo);

    for (const [label, extra] of [
      ['空串', { model: '' }],
      ['缺省', {}],
      ['空白', { model: '   ' }],
    ] as const) {
      const res = await srv.api('/api/v1/goals', {
        method: 'POST',
        json: goalBody(projectId, `RL-1f ${label} model`),
      });
      assert.equal(res.status, 200, `${label}: ${JSON.stringify(res.body)}`);
      assert.equal(storedModel(srv, res.body.data.goal.id), '', `${label} 应落库为空串`);
    }

    const tooLong = await srv.api('/api/v1/goals', {
      method: 'POST',
      json: goalBody(projectId, 'RL-1f 超长 model', { model: 'x'.repeat(121) }),
    });
    assert.equal(tooLong.status, 422, JSON.stringify(tooLong.body));
    assert.equal(tooLong.body.code, ApiStatusCode.VALIDATION_FAILED);

    const body = goalBody(projectId, 'RL-1f 幂等空 model', { model: '' });
    const first = await srv.api('/api/v1/goals', {
      method: 'POST',
      json: body,
      headers: { 'idempotency-key': 'rl1f-empty-model-idem' },
    });
    const second = await srv.api('/api/v1/goals', {
      method: 'POST',
      json: body,
      headers: { 'idempotency-key': 'rl1f-empty-model-idem' },
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.data.goal.id, first.body.data.goal.id);
    assert.match(String(second.body.message), /replayed/);

    const executor = await srv.api('/api/v1/executors', {
      method: 'POST',
      json: { name: 'RL-1f 空模型执行者', providerId: 'fake', model: '', permission: '只读' },
    });
    assert.equal(executor.status, 422, JSON.stringify(executor.body));
    assert.equal(executor.body.code, ApiStatusCode.VALIDATION_FAILED);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rl1f-goals');
  }
});

test('RL-1f 真实初始状态：空 model 建目标 → 派发 → run 完成，且不写入默认模型', async () => {
  const repo = makeTempDir('rl1f-dispatch-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: { stepDelayMs: 0, capabilities: CHAT_CAPABILITIES } as any,
  });
  try {
    initGitRepo(repo);
    const projectId = await openProject(srv, repo);
    const created = await srv.api('/api/v1/goals', {
      method: 'POST',
      json: goalBody(projectId, 'RL-1f 空 model 派发', { model: '' }),
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const goalId = created.body.data.goal.id as string;
    assert.equal(storedModel(srv, goalId), '');

    const dispatched = await srv.api(`/api/v1/goals/${goalId}/dispatch`, { method: 'POST', json: {} });
    assert.equal(dispatched.status, 200, JSON.stringify(dispatched.body));
    const runId = dispatched.body.data.runId as string;
    assert.ok(runId);
    await srv.runs.waitFor(runId);
    const run = srv.db!.prepare('SELECT status, outcome, model FROM runs WHERE id = ?').get<any>(runId);
    assert.equal(run.outcome, 'succeeded');
    assert.equal(run.model, null, '空 model 不得被静默替换为默认模型');
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rl1f-dispatch');
  }
});

test('RL-1f chat 首 turn：空 model 正常建立会话并完成 run', async () => {
  const repo = makeTempDir('rl1f-chat-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: { script: 'chat-stream', stepDelayMs: 0, capabilities: CHAT_CAPABILITIES } as any,
  });
  try {
    initGitRepo(repo);
    const projectId = await openProject(srv, repo);
    const created = await srv.api('/api/v1/goals', {
      method: 'POST',
      json: goalBody(projectId, 'RL-1f 空 model chat', { model: '' }),
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const goalId = created.body.data.goal.id as string;

    const sent = await srv.api(`/api/v1/conversations/${goalId}/messages`, {
      method: 'POST',
      json: { content: '第一句话' },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    await srv.runs.waitFor(sent.body.data.runId);
    assert.equal(
      srv.db!.prepare('SELECT status FROM chat_sessions WHERE goal_id = ?').get<any>(goalId).status,
      'idle'
    );
    assert.ok(
      Number(
        srv.db!.prepare('SELECT COUNT(*) AS n FROM goal_messages WHERE goal_id = ? AND sender_type = ?')
          .get<{ n: number }>(goalId, 'agent')?.n ?? 0
      ) > 0
    );
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repo, 'rl1f-chat');
  }
});

const noopHooks: SessionHooks = {
  onPermissionRequest: async () => ({ behavior: 'deny', message: 'unexpected permission request' }),
};

function makeTestEnv(root: string): NodeJS.ProcessEnv {
  const localAppData = path.join(root, 'LocalAppData');
  const tempDir = path.join(localAppData, 'Temp');
  const userProfile = path.join(root, 'Users', 'alice');
  fs.mkdirSync(tempDir, { recursive: true });
  fs.mkdirSync(userProfile, { recursive: true });
  return {
    LOCALAPPDATA: localAppData,
    TEMP: tempDir,
    TMP: tempDir,
    USERPROFILE: userProfile,
    SystemRoot: 'C:\\Windows',
  };
}

function allVerifiedCapabilities() {
  return {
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
  };
}

function createFakeProcess() {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const sentMessages: Array<Record<string, unknown>> = [];
  let closed = false;

  const child = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    pid: 93101,
    get exitCode() {
      return closed ? 0 : null;
    },
    signalCode: null as NodeJS.Signals | null,
    killed: false,
    kill: () => {
      ctrl.close();
      return true;
    },
  });

  const ctrl = {
    child: child as unknown as ChildProcess,
    sentMessages,
    emit(obj: Record<string, unknown>) {
      if (!stdout.destroyed) stdout.write(`${JSON.stringify(obj)}\n`);
    },
    close() {
      if (closed) return;
      closed = true;
      stdin.destroy();
      stdout.end();
      stderr.end();
      emitter.emit('close', 0, null);
    },
  };

  const sandbox = {
    type: 'workspaceWrite',
    writableRoots: [],
    networkAccess: false,
    excludeTmpdirEnvVar: true,
    excludeSlashTmp: false,
  };

  let buf = '';
  stdin.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line) as Record<string, unknown>;
      sentMessages.push(msg);
      if (msg.method === 'initialize' && msg.id !== undefined) {
        ctrl.emit({ id: msg.id, result: { userAgent: 'codex-fixture/0.172.0', platformOs: 'windows' } });
      } else if (msg.method === 'thread/start' && msg.id !== undefined) {
        ctrl.emit({
          id: msg.id,
          result: { thread: { id: 'thread-new' }, model: 'cli-default-model', sandbox, cwd: 'H:\\wt' },
        });
      } else if (msg.method === 'turn/start' && msg.id !== undefined) {
        ctrl.emit({ id: msg.id, result: { turn: { id: 'turn-1', status: 'inProgress' } } });
      }
    }
  });

  return ctrl;
}

function spawnFn(ctrl: ReturnType<typeof createFakeProcess>, state: { spawned: number }) {
  return (command: string, args: readonly string[]) => {
    void command;
    state.spawned += 1;
    const jobInfoIdx = args.indexOf('--job-info-file');
    if (jobInfoIdx >= 0 && args[jobInfoIdx + 1]) {
      const jobInfoFile = args[jobInfoIdx + 1];
      fs.mkdirSync(path.dirname(jobInfoFile), { recursive: true });
      fs.writeFileSync(
        jobInfoFile,
        JSON.stringify({
          rootPid: 93102,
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
    return ctrl.child;
  };
}

async function withCodexFixture(
  label: string,
  authMode: 'cli' | 'gateway',
  model: string,
  run: (adapter: CodexCliAdapter, ctrl: ReturnType<typeof createFakeProcess>, state: { spawned: number }, root: string) => Promise<void>
): Promise<void> {
  const parent =
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'NexusAgent', 'unit-test-workspaces')
      : path.join(os.homedir(), '.nexus-codex-unit-workspaces');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, `rl1f-${label}-`));
  const ctrl = createFakeProcess();
  const state = { spawned: 0 };
  try {
    const baseEnv = makeTestEnv(root);
    const workdir = path.join(root, 'wt');
    fs.mkdirSync(workdir, { recursive: true });
    const guard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(guard, 'MZ');
    const adapter = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      authMode,
      defaultModel: authMode === 'gateway' ? 'adapter-default-model' : undefined,
      procguardPath: guard,
      runtimeDir: path.join(root, 'jobs'),
      rawCapabilities: allVerifiedCapabilities(),
      skipModelCheck: true,
      detectFn: async () => ({ installed: true, loginState: 'detected', detail: null }) as any,
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: spawnFn(ctrl, state) as unknown as typeof import('node:child_process').spawn,
      terminateProcessFn: () => ctrl.close(),
      isPidAliveFn: () => false,
    });
    await run(adapter, ctrl, state, root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function codexTask(model: string) {
  return {
    task: {
      taskId: `t-rl1f-${model || 'empty'}`,
      goalId: 'g-rl1f',
      prompt: 'rl1f prompt',
      workdir: '',
      model,
      permission: '只读' as const,
    },
  };
}

function findFiles(root: string, name: string): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) found.push(...findFiles(full, name));
    else if (entry.name === name) found.push(full);
  }
  return found;
}

test('RL-1f 真实 CodexAdapter：cli + 空 model 启动，thread/start 不带 model，config.toml 无 model', async () => {
  await withCodexFixture('cli-empty', 'cli', '', async (adapter, ctrl, state, root) => {
    const workdir = path.join(root, 'wt');
    const task = codexTask('');
    task.task.workdir = workdir;
    const session = await adapter.createSession({ ...task, env: {}, hooks: noopHooks });
    assert.ok(session);
    const threadStart = ctrl.sentMessages.find((msg) => msg.method === 'thread/start')!;
    assert.ok(threadStart, '必须走 thread/start');
    assert.equal('model' in (threadStart.params as Record<string, unknown>), false, '不得携带 model');
    const configs = findFiles(root, 'config.toml');
    assert.ok(configs.length > 0, 'cli 模式应写入 config.toml');
    for (const configPath of configs) {
      assert.equal(/^\s*model\s*=/m.test(fs.readFileSync(configPath, 'utf8')), false);
    }
    assert.equal(state.spawned, 1);
  });
});

test('RL-1f 真实 CodexAdapter：cli + 非空 model 启动，thread/start 携带 model', async () => {
  await withCodexFixture('cli-model', 'cli', 'cli-explicit-model', async (adapter, ctrl, state, root) => {
    const task = codexTask('cli-explicit-model');
    task.task.workdir = path.join(root, 'wt');
    await adapter.createSession({ ...task, env: {}, hooks: noopHooks });
    const threadStart = ctrl.sentMessages.find((msg) => msg.method === 'thread/start')!;
    assert.equal((threadStart.params as Record<string, unknown>).model, 'cli-explicit-model');
    assert.equal(state.spawned, 1);
  });
});

test('RL-1f 真实 CodexAdapter：gateway + 空 model fail-closed，不回退 defaultModel，不启动子进程', async () => {
  await withCodexFixture('gateway-empty', 'gateway', '', async (adapter, ctrl, state, root) => {
    const task = codexTask('');
    task.task.workdir = path.join(root, 'wt');
    await assert.rejects(
      () => adapter.createSession({ ...task, env: {}, hooks: noopHooks }),
      (err: unknown) =>
        err instanceof AgentAdapterError &&
        err.code === 'AGENT_START_FAILED' &&
        /必须指定 task\.model 或 adapter defaultModel/.test(err.message)
    );
    assert.equal(state.spawned, 0, '不得启动子进程');
    assert.equal(ctrl.sentMessages.length, 0, '不得进入协议初始化');
  });
});

test('RL-1f 真实 CodexAdapter：gateway + 非空 model 启动，thread/start 携带 model', async () => {
  await withCodexFixture('gateway-model', 'gateway', 'gw-model', async (adapter, ctrl, state, root) => {
    const task = codexTask('gw-model');
    task.task.workdir = path.join(root, 'wt');
    await adapter.createSession({ ...task, env: {}, hooks: noopHooks });
    const threadStart = ctrl.sentMessages.find((msg) => msg.method === 'thread/start')!;
    assert.equal((threadStart.params as Record<string, unknown>).model, 'gw-model');
    assert.equal(state.spawned, 1);
  });
});
