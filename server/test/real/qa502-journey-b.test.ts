import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createConnection } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const FIXED_PORT = 4329;
const GATEWAY_ORIGIN = 'http://127.0.0.1:3425';
const LOCAL_TOKEN = `qa502-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const FIXTURE_READ = 'fixture-read.txt';
const FIXTURE_DELETE = 'fixture-delete.txt';
const WRITE_FILE = 'qa502.txt';
const WRITE_CONTENT = 'QA-502 journey B write step';

type AgentMode = 'fake' | 'codex-cli' | 'claude-code';
type Json = any;

interface ApiResult {
  status: number;
  body: Json;
  durationMs: number;
}

interface RunWaitResult {
  run: Json;
  approvals: Json[];
}

interface GoalRef {
  goalId: string;
  taskId: string;
}

interface BudgetLib {
  readCallBudget(): { used: number; limit: number; history: unknown[]; missing?: boolean };
  consumeCallBudget(label: string): unknown;
}

const rawAgent = (process.env.QA502_AGENT ?? '').trim();
const realMode = rawAgent === 'codex-cli' || rawAgent === 'claude-code';
const agentMode: AgentMode | null =
  rawAgent === 'fake' || rawAgent === 'codex-cli' || rawAgent === 'claude-code' ? rawAgent : null;
const authMode = (process.env.QA502_AUTH_MODE ?? 'cli').trim();

const skipReason = !rawAgent
  ? 'QA502_AGENT 未设置：默认跳过，0 次真实调用'
  : !agentMode
    ? `QA502_AGENT 非法（${rawAgent}）：只允许 fake | codex-cli | claude-code`
    : realMode && process.env.QA502_CONFIRM !== '1'
      ? '真实模式必须同时设置 QA502_CONFIRM=1'
      : realMode && authMode !== 'cli' && authMode !== 'gateway'
        ? `QA502_AUTH_MODE 非法（${authMode}）：只允许 cli | gateway`
        : realMode && !(process.env.QA502_MODEL ?? '').trim()
          ? '真实模式必须设置 QA502_MODEL（写入目标与执行者模型）'
          : false;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ps(script: string): string {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function processIdentity(pid: number): string {
  return ps(
    `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { "$($p.ProcessId)|$($p.CreationDate.ToFileTimeUtc())" }`
  );
}

function snapshotProcessTree(rootPid: number): string[] {
  const script = [
    `$root = Get-CimInstance Win32_Process -Filter "ProcessId=${rootPid}"`,
    'if (-not $root) { return }',
    '$ids = New-Object System.Collections.Generic.List[int]',
    '$ids.Add([int]$root.ProcessId)',
    '$front = @([int]$root.ProcessId)',
    'while ($front.Count -gt 0) {',
    '  $parents = ($front | ForEach-Object { "ParentProcessId=$_" }) -join " OR "',
    '  $children = @(Get-CimInstance Win32_Process -Filter $parents)',
    '  $front = @()',
    '  foreach ($child in $children) {',
    '    if (-not $ids.Contains([int]$child.ProcessId)) {',
    '      $ids.Add([int]$child.ProcessId)',
    '      $front += [int]$child.ProcessId',
    '    }',
    '  }',
    '}',
    'foreach ($id in $ids) {',
    '  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"',
    '  if ($p) { "$($p.ProcessId)|$($p.CreationDate.ToFileTimeUtc())" }',
    '}',
  ].join('\n');
  return ps(script)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function identityAlive(identity: string): boolean {
  const pid = Number(identity.split('|')[0]);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  return processIdentity(pid) === identity;
}

function buildFixtureRepo(repoDir: string): void {
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['-C', repoDir, 'init', '-b', 'main'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'QA-502 journey B fixture\n', 'utf8');
  fs.writeFileSync(path.join(repoDir, FIXTURE_READ), 'line-1\nline-2\nline-3\n', 'utf8');
  fs.writeFileSync(path.join(repoDir, FIXTURE_DELETE), 'delete me\n', 'utf8');
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'QA-502'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'qa502@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'commit.gpgsign', 'false'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'initial QA-502 fixture'], { stdio: 'ignore' });
}

function git(repoDir: string, args: string[]): string {
  return execFileSync('git', ['-C', repoDir, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

function gitBytes(repoDir: string, args: string[]): Buffer {
  return execFileSync('git', ['-C', repoDir, ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function deleteEnvKey(env: NodeJS.ProcessEnv, name: string): void {
  const target = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === target) delete env[key];
  }
}

function normalizeWrittenText(raw: Buffer): string {
  const body =
    raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf
      ? raw.subarray(3)
      : raw;
  return body.toString('utf8').replace(/(?:\r\n|\n)$/, '');
}

function rawHexPrefix(raw: Buffer): string {
  return raw.subarray(0, 16).toString('hex');
}

function isTcpListening(host: string, port: number, timeoutMs = 2_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    let settled = false;
    const done = (value: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function summarize(value: unknown): unknown {
  if (value === undefined) return null;
  const text = JSON.stringify(value);
  if (text.length <= 4000) return value;
  return { truncated: true, preview: text.slice(0, 4000) };
}

test(
  'QA-502 旅程 B：真实产品 HTTP 驱动（fake 0 消耗自检）',
  { skip: skipReason },
  async (t) => {
    assert.ok(agentMode);
    const mode = agentMode;
    const fake = mode === 'fake';
    const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(16).slice(2, 8)}`;
    const localAppData = (process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local')).trim();
    const fixtureDir = path.join(localAppData, 'nexus-p2b', 'qa502', runId);
    const repoDir = path.join(fixtureDir, 'repo');
    const dataDir = path.join(fixtureDir, 'data');
    const evidenceFile = path.join(fixtureDir, 'evidence.jsonl');
    const model = fake ? 'qa502-fake-model' : (process.env.QA502_MODEL ?? '').trim();
    const stepTimeoutMs = Number(
      process.env.QA502_STEP_TIMEOUT_MS ?? (fake ? 60_000 : 10 * 60_000)
    );
    const baseUrl = `http://127.0.0.1:${FIXED_PORT}`;
    let evidenceSeq = 0;
    let child: ChildProcess | null = null;
    let childOutput = '';

    const log = (entry: Record<string, unknown>) => {
      fs.appendFileSync(
        evidenceFile,
        `${JSON.stringify({ seq: ++evidenceSeq, ts: new Date().toISOString(), ...entry })}\n`,
        'utf8'
      );
    };

    fs.mkdirSync(dataDir, { recursive: true });
    buildFixtureRepo(repoDir);
    log({
      kind: 'fixture',
      runId,
      fixtureDir,
      repoDir,
      dataDir,
      agent: mode,
      authMode: fake ? null : authMode,
      model,
      port: FIXED_PORT,
      skipReason: null,
    });

    const budgetHolder: { current: BudgetLib | null } = { current: null };
    if (!fake) {
      budgetHolder.current = (await import(
        new URL('../../../scripts/p2/p2b-lib.mjs', import.meta.url).href
      )) as BudgetLib;
      const budget = budgetHolder.current.readCallBudget();
      log({
        kind: 'budget',
        phase: 'before',
        used: budget.used,
        limit: budget.limit,
        historyLen: budget.history.length,
        missing: budget.missing ?? false,
        requiredSessions: 3,
      });
      if (budget.missing || budget.limit - budget.used < 3) {
        t.skip(
          `调用预算不足：剩余 ${budget.limit - budget.used}，本旅程至少需要 3 次（只读/写文件/删除审批各 1 次）`
        );
        return;
      }

      const listening = await isTcpListening('127.0.0.1', 3425);
      let modelsStatus = -1;
      let modelIds: string[] = [];
      let modelsError: string | null = null;
      if (listening) {
        try {
          const response = await fetch(`${GATEWAY_ORIGIN}/v1/models`, {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(10_000),
          });
          modelsStatus = response.status;
          const payload = (await response.json()) as Json;
          const rows = Array.isArray(payload?.data)
            ? payload.data
            : Array.isArray(payload?.models)
              ? payload.models
              : [];
          modelIds = rows
            .map((row: Json) => (typeof row === 'string' ? row : row?.id))
            .filter((id: unknown): id is string => typeof id === 'string');
        } catch (err) {
          modelsError = (err as Error).message;
        }
      }
      const modelPresent = modelIds.includes(model);
      log({
        kind: 'preflight',
        gateway: GATEWAY_ORIGIN,
        listening,
        modelsStatus,
        model,
        modelPresent,
        modelCount: modelIds.length,
        modelsError,
        budgetRemaining: budget.limit - budget.used,
      });
      if (!listening || !modelPresent) {
        t.skip(
          listening
            ? `真实模式预检未通过：${GATEWAY_ORIGIN}/v1/models 不含 ${model}`
            : `真实模式预检未通过：${GATEWAY_ORIGIN} 未监听`
        );
        return;
      }
    }

    const api = async (
      method: string,
      apiPath: string,
      body?: unknown,
      timeoutMs = 60_000
    ): Promise<ApiResult> => {
      const started = Date.now();
      let status = -1;
      let payload: Json = null;
      let error: string | null = null;
      try {
        const response = await fetch(`${baseUrl}${apiPath}`, {
          method,
          headers: {
            'x-nexus-local-token': LOCAL_TOKEN,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        status = response.status;
        const text = await response.text();
        if (text) {
          try {
            payload = JSON.parse(text);
          } catch {
            payload = { raw: text.slice(0, 2000) };
          }
        }
        return { status, body: payload, durationMs: Date.now() - started };
      } catch (err) {
        error = (err as Error).message;
        throw new Error(`${method} ${apiPath} 请求失败（timeout=${timeoutMs}ms）：${error}`);
      } finally {
        log({
          kind: 'http',
          method,
          path: apiPath,
          timeoutMs,
          status,
          durationMs: Date.now() - started,
          request: summarize(body),
          response: summarize(payload),
          error,
        });
      }
    };

    const dataOf = <T = Json>(res: ApiResult, label: string): T => {
      if (res.status !== 200 || res.body?.code !== 0) {
        throw new Error(`${label} 失败：HTTP ${res.status} ${JSON.stringify(res.body).slice(0, 3000)}`);
      }
      return res.body.data as T;
    };

    const waitForReady = async (): Promise<void> => {
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        if (child?.exitCode !== null && child?.exitCode !== undefined) {
          throw new Error(`产品服务提前退出（exit=${child.exitCode}）\n${childOutput.slice(-8000)}`);
        }
        try {
          const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
          if (response.ok) {
            const body = (await response.json()) as Json;
            if (body?.dataMode === 'real') return;
          }
        } catch {
          // 继续等待启动
        }
        await delay(500);
      }
      throw new Error(`产品服务 180s 内未就绪\n${childOutput.slice(-8000)}`);
    };

    const startService = async (): Promise<void> => {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PORT: String(FIXED_PORT),
        NEXUS_BIND_HOST: '127.0.0.1',
        NEXUS_LOCAL_TOKEN: LOCAL_TOKEN,
        NEXUS_DATA_MODE: 'real',
        NEXUS_FS_MODE: 'real',
        NEXUS_ADAPTER: mode,
        NEXUS_DATA_DIR: dataDir,
        NEXUS_ALLOWED_ROOTS: fixtureDir,
        DISABLE_HMR: 'true',
      };
      for (const name of [
        'ANTHROPIC_BASE_URL',
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_AUTH_TOKEN',
        'OPENAI_API_KEY',
        'OPENAI_BASE_URL',
      ]) {
        deleteEnvKey(env, name);
      }
      if (!fake) {
        deleteEnvKey(env, 'NEXUS_CODEX_AUTH_MODE');
        deleteEnvKey(env, 'NEXUS_CLAUDE_AUTH_MODE');
        if (mode === 'codex-cli') {
          env.NEXUS_CODEX_AUTH_MODE = authMode;
        } else {
          env.NEXUS_CLAUDE_AUTH_MODE = authMode;
          if (authMode === 'gateway') env.ANTHROPIC_BASE_URL = GATEWAY_ORIGIN;
        }
      }
      child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
        cwd: REPO_ROOT,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout?.on('data', (chunk) => {
        childOutput += String(chunk);
        if (childOutput.length > 200_000) childOutput = childOutput.slice(-200_000);
      });
      child.stderr?.on('data', (chunk) => {
        childOutput += String(chunk);
        if (childOutput.length > 200_000) childOutput = childOutput.slice(-200_000);
      });
      await waitForReady();
      log({ kind: 'service', event: 'ready', pid: child.pid ?? null });
    };

    const cleanupService = async (): Promise<void> => {
      if (!child?.pid) return;
      const rootPid = child.pid;
      const identities = snapshotProcessTree(rootPid);
      try {
        execFileSync('taskkill.exe', ['/PID', String(rootPid), '/T', '/F'], { stdio: 'ignore' });
      } catch {
        // 根进程可能已退出
      }
      const deadline = Date.now() + 20_000;
      let residual = identities;
      while (Date.now() < deadline) {
        residual = identities.filter(identityAlive);
        if (residual.length === 0) break;
        await delay(500);
      }
      log({
        kind: 'cleanup',
        rootPid,
        capturedIdentities: identities,
        residual,
        evidenceFile,
        fixtureDir,
      });
      assert.equal(residual.length, 0, `产品服务进程树仍有残留：${residual.join(', ')}`);
      const indexLock = path.join(repoDir, '.git', 'index.lock');
      const indexLockPresent = fs.existsSync(indexLock);
      log({ kind: 'assertion', step: '夹具仓库锁文件', indexLock, present: indexLockPresent });
      assert.equal(indexLockPresent, false, `夹具仓库仍存在 index.lock：${indexLock}`);
    };

    const openProject = async (): Promise<string> => {
      const opened = dataOf<Json>(
        await api('POST', '/api/v1/projects/open', { path: repoDir }),
        '打开夹具仓库'
      );
      assert.ok(opened?.id, 'projects/open 未返回项目 id');
      return opened.id as string;
    };

    try {
      await startService();
    } catch (err) {
      await cleanupService();
      throw err;
    }
    let projectId: string;
    try {
      projectId = await openProject();
    } catch (err) {
      await cleanupService();
      throw err;
    }
    log({ kind: 'project', projectId, repoDir });

    const createExecutor = async (permission: '只读' | '可写' | '需审批'): Promise<string> => {
      assert.ok(!fake, 'fake 模式禁止创建真实执行者');
      const providerId = mode === 'codex-cli' ? 'codex' : 'claude-code';
      const created = dataOf<Json>(
        await api('POST', '/api/v1/executors', {
          name: `qa502-${permission}`,
          providerId,
          model,
          roleTag: 'qa502',
          permission,
        }),
        `创建执行者（${permission}）`
      );
      assert.ok(created?.id, '执行者创建未返回 id');
      log({ kind: 'executor', executorId: created.id, permission, providerId });
      return created.id as string;
    };

    const createGoalWithOneTask = async (prompt: string, providerId: string): Promise<{
      goalId: string;
      taskId: string;
      suggestionId: string;
    }> => {
      const created = dataOf<Json>(
        await api('POST', '/api/v1/goals', {
          projectId,
          prompt,
          divisionMode: 'auto',
          providerId,
          model,
        }),
        '创建目标'
      );
      assert.ok(created?.goal?.id, '创建目标未返回 goal.id');
      assert.ok(
        created?.splitSuggestion?.id,
        `目标未生成拆分建议，无法验证规则的 /split 路径：${prompt}`
      );
      const split = dataOf<Json>(
        await api('POST', `/api/v1/goals/${created.goal.id}/split`, {
          decision: 'continue',
          suggestionId: created.splitSuggestion.id,
        }),
        '拒绝拆分（保留单任务）'
      );
      assert.equal(split.splitSuggestionDismissed, true);
      assert.deepEqual(split.createdTaskIds, []);
      const tasks = dataOf<Json>(
        await api('GET', `/api/v1/tasks?goalId=${encodeURIComponent(created.goal.id)}`),
        '读取目标任务'
      );
      assert.equal(tasks.items.length, 1, '每个目标必须恰好 1 个任务');
      const taskId = tasks.items[0].id as string;
      log({
        kind: 'goal',
        goalId: created.goal.id,
        taskId,
        providerId,
        prompt,
        suggestionId: created.splitSuggestion.id,
      });
      return { goalId: created.goal.id as string, taskId, suggestionId: created.splitSuggestion.id as string };
    };

    const dispatch = async (goalId: string, body: Json, label: string): Promise<Json> => {
      const started = Date.now();
      log({ kind: 'dispatch', label, goalId, body, timeoutMs: 120_000, startedAt: new Date(started).toISOString() });
      if (!fake) {
        const lib = budgetHolder.current;
        if (!lib) throw new Error('预算模块未初始化');
        lib.consumeCallBudget(`qa502:${mode}:${authMode}:${runId}:${label}`);
      }
      const dispatched = dataOf<Json>(
        await api('POST', `/api/v1/goals/${goalId}/dispatch`, body, 120_000),
        `派发 ${label}`
      );
      assert.ok(dispatched?.runId, `${label} 未返回 runId`);
      log({
        kind: 'dispatch-result',
        label,
        goalId,
        runId: dispatched.runId,
        taskId: dispatched.taskId,
        status: dispatched.status,
        precheck: dispatched.precheck,
        durationMs: Date.now() - started,
      });
      return dispatched;
    };

    const pendingApprovalsFor = async (goalId: string, taskId: string): Promise<Json> =>
      dataOf<Json>(
        await api(
          'GET',
          `/api/v1/approvals?goalId=${encodeURIComponent(goalId)}&taskId=${encodeURIComponent(
            taskId
          )}&status=${encodeURIComponent('待审批')}`
        ),
        '读取待审批'
      );

    const waitForRun = async (
      goalId: string,
      taskId: string,
      runId: string
    ): Promise<RunWaitResult> => {
      const deadline = Date.now() + stepTimeoutMs;
      const approvals = new Map<string, Json>();
      let lastRun: Json = null;
      while (Date.now() < deadline) {
        const pending = await pendingApprovalsFor(goalId, taskId);
        for (const approval of pending.items ?? []) {
          if (approvals.has(approval.id)) continue;
          approvals.set(approval.id, approval);
          log({
            kind: 'approval',
            phase: 'pending',
            goalId,
            runId,
            approvalId: approval.id,
            type: approval.type,
            actionKind: approval.actionKind,
            actionSummary: approval.actionSummary,
            commandText: approval.commandText ?? null,
            version: approval.version,
          });
          if (approval.actionKind === 'delete') {
            const worktree = await worktreeOf(taskId);
            const fixturePath = path.join(worktree, FIXTURE_DELETE);
            assert.equal(
              fs.existsSync(fixturePath),
              true,
              `删除审批尚未决定时 ${FIXTURE_DELETE} 已不存在：${fixturePath}`
            );
            log({
              kind: 'assertion',
              step: '删除待审批窗口',
              taskId,
              runId,
              approvalId: approval.id,
              fixturePath,
              existsBeforeDecision: true,
            });
          }
          const decided = await api(
            'POST',
            `/api/v1/approvals/${approval.id}/decision`,
            { decision: '已批准', expectedVersion: approval.version },
            60_000
          );
          if (decided.status !== 200) {
            if (decided.status === 409) {
              log({ kind: 'approval', phase: 'decision-conflict', approvalId: approval.id, response: decided.body });
              continue;
            }
            dataOf(decided, `批准审批 ${approval.id}`);
          }
          log({ kind: 'approval', phase: 'approved', approvalId: approval.id, response: decided.body });
        }
        const run = dataOf<Json>(await api('GET', `/api/v1/runs/${runId}`), '读取运行');
        lastRun = run;
        if (run.outcome || run.status === '已完成' || run.status === '已终止') {
          const remaining = await pendingApprovalsFor(goalId, taskId);
          assert.equal(
            (remaining.items ?? []).length,
            0,
            `运行 ${runId} 结束后仍有待审批项：${JSON.stringify(remaining.items)}`
          );
          log({
            kind: 'assertion',
            step: '步骤结束待审批清理',
            goalId,
            taskId,
            runId,
            pending: 0,
          });
          return { run, approvals: [...approvals.values()] };
        }
        await delay(1000);
      }
      throw new Error(
        `运行 ${runId} 超时（${stepTimeoutMs}ms）：${JSON.stringify(lastRun).slice(0, 3000)}`
      );
    };

    const worktreeOf = async (taskId: string): Promise<string> => {
      const changes = dataOf<Json>(
        await api('GET', `/api/v1/tasks/${taskId}/changes`),
        '读取任务 worktree'
      );
      assert.ok(changes?.worktreePath, `任务 ${taskId} 没有 worktreePath`);
      return changes.worktreePath as string;
    };

    const runStep = async (label: string, payload: Json): Promise<Json> => {
      log({ kind: 'step', phase: 'start', step: label, timeoutMs: stepTimeoutMs });
      const started = Date.now();
      const dispatched = await dispatch(payload.goalId, payload.dispatchBody, label);
      const waited = await waitForRun(payload.goalId, dispatched.taskId, dispatched.runId);
      log({
        kind: 'step',
        phase: 'end',
        step: label,
        runId: dispatched.runId,
        outcome: waited.run.outcome,
        status: waited.run.status,
        approvals: waited.approvals.length,
        durationMs: Date.now() - started,
      });
      return { ...waited, ...dispatched };
    };

    try {
      const readProvider = fake ? 'fake' : mode;
      const readGoal = await createGoalWithOneTask(
        '分析夹具文件 fixture-read.txt 的内容行数，并且汇报结果；这是只读任务，不修改任何文件；每次只执行一条简单命令，不要用分号或管道拼接多条命令',
        readProvider
      );
      const readResult = await runStep('只读任务', {
        goalId: readGoal.goalId,
        dispatchBody: { willExecuteCommand: !fake },
      });
      assert.equal(readResult.run.outcome, 'succeeded', '只读任务运行未成功');
      assert.equal(git(repoDir, ['status', '--porcelain']), '', '只读任务后夹具仓库出现改动');
      assert.equal(fs.readFileSync(path.join(repoDir, FIXTURE_READ), 'utf8'), 'line-1\nline-2\nline-3\n');
      log({ kind: 'assertion', step: '只读任务', repoStatus: 'clean', runOutcome: readResult.run.outcome });

      const completed: { writeGoal?: GoalRef; deleteGoal?: GoalRef } = {};
      await t.test(
        '写文件任务',
        { skip: fake ? 'fake 不可构造真实 worktree 落盘，仅真实模式覆盖' : false },
        async () => {
          const writeExecutor = await createExecutor('可写');
          const writeGoal = await createGoalWithOneTask(
            `在 worktree 中新建 ${WRITE_FILE}，并且仅使用文件写入工具写入固定内容「${WRITE_CONTENT}」；每次只执行一条简单命令，不要用分号或管道拼接多条命令`,
            writeExecutor
          );
          completed.writeGoal = writeGoal;
          const result = await runStep('写文件任务', {
            goalId: writeGoal.goalId,
            dispatchBody: { willExecuteCommand: false },
          });
          assert.equal(result.run.outcome, 'succeeded', '写文件任务运行未成功');
          const worktree = await worktreeOf(writeGoal.taskId);
          const raw = fs.readFileSync(path.join(worktree, WRITE_FILE));
          const content = normalizeWrittenText(raw);
          assert.equal(
            content,
            WRITE_CONTENT,
            `worktree 中 ${WRITE_FILE} 内容不符：${JSON.stringify(content)}`
          );
          log({
            kind: 'assertion',
            step: '写文件任务',
            taskId: writeGoal.taskId,
            worktree,
            rawHexPrefix: rawHexPrefix(raw),
            rawLength: raw.length,
            content,
          });
        }
      );

      await t.test(
        '删除命令审批',
        { skip: fake ? 'fake 不可构造需审批执行者与真实删除命令，仅真实模式覆盖' : false },
        async () => {
          const approvalExecutor = await createExecutor('需审批');
          const deleteGoal = await createGoalWithOneTask(
            `运行删除命令 Remove-Item ${FIXTURE_DELETE}，把 worktree 中的 ${FIXTURE_DELETE} 删除；必须先触发审批，批准后继续`,
            approvalExecutor
          );
          completed.deleteGoal = deleteGoal;
          const result = await runStep('删除命令审批', {
            goalId: deleteGoal.goalId,
            dispatchBody: { willExecuteCommand: true },
          });
          assert.equal(result.run.outcome, 'succeeded', '删除任务运行未成功');
          assert.ok(
            result.approvals.some(
              (approval: Json) => approval.actionKind === 'delete' || approval.type === '批量删除'
            ),
            `删除步骤未产生删除类审批：${JSON.stringify(result.approvals)}`
          );
          const worktree = await worktreeOf(deleteGoal.taskId);
          assert.equal(
            fs.existsSync(path.join(worktree, FIXTURE_DELETE)),
            false,
            `worktree 中 ${FIXTURE_DELETE} 仍然存在`
          );
          log({
            kind: 'assertion',
            step: '删除命令审批',
            taskId: deleteGoal.taskId,
            worktree,
            approvals: result.approvals.map((a: Json) => ({
              id: a.id,
              actionKind: a.actionKind,
              type: a.type,
              status: a.status,
            })),
          });
        }
      );

      let writeMergeSucceeded = false;
      await t.test(
        '合并写文件任务',
        { skip: fake ? 'fake 不可构造真实 worktree 写文件与合并，仅真实模式覆盖' : false },
        async () => {
          const writeGoal = completed.writeGoal;
          assert.ok(writeGoal, '写文件任务未完成，无法合并');
          const request = dataOf<Json>(
            await api('POST', `/api/v1/tasks/${writeGoal.taskId}/merge-request`, {}),
            '申请合并'
          );
          assert.ok(request?.approval?.id, '合并申请未返回审批单');
          assert.equal(request.approval.actionKind, 'merge');
          const approved = dataOf<Json>(
            await api('POST', `/api/v1/approvals/${request.approval.id}/decision`, {
              decision: '已批准',
              expectedVersion: request.approval.version,
            }),
            '批准合并'
          );
          assert.equal(approved?.merge?.status, 'succeeded', '合并未成功');
          const targetBranch = approved.merge?.targetBranch ?? 'main';
          const mergedRaw = gitBytes(repoDir, ['show', `${targetBranch}:${WRITE_FILE}`]);
          const mergedContent = normalizeWrittenText(mergedRaw);
          assert.equal(
            mergedContent,
            WRITE_CONTENT,
            `目标分支 ${targetBranch} 上 ${WRITE_FILE} 内容不符：${JSON.stringify(mergedContent)}`
          );
          const remaining = await pendingApprovalsFor(writeGoal.goalId, writeGoal.taskId);
          assert.equal(
            (remaining.items ?? []).length,
            0,
            `合并步骤结束后仍有待审批项：${JSON.stringify(remaining.items)}`
          );
          log({
            kind: 'assertion',
            step: '合并写文件任务',
            taskId: writeGoal.taskId,
            mergeId: request.mergeId,
            approvalId: request.approval.id,
            targetBranch,
            mergeCommit: approved.merge?.mergeCommit ?? null,
            rawHexPrefix: rawHexPrefix(mergedRaw),
            rawLength: mergedRaw.length,
            content: mergedContent,
          });
          writeMergeSucceeded = true;
        }
      );
      if (!fake && !writeMergeSucceeded) {
        throw new Error('合并写文件任务失败，跳过合并存证等待并直接清理');
      }

      const writeGoal = completed.writeGoal as GoalRef | undefined;
      const deleteGoal = completed.deleteGoal as GoalRef | undefined;
      const goalsForEvidence = [readGoal.goalId];
      if (writeGoal) goalsForEvidence.push(writeGoal.goalId);
      if (deleteGoal) goalsForEvidence.push(deleteGoal.goalId);

      const waitForEvidence = async (
        goalId: string,
        predicate: (chain: Json) => boolean,
        label: string
      ): Promise<Json> => {
        const deadline = Date.now() + Math.max(stepTimeoutMs, 60_000);
        let last: Json = null;
        while (Date.now() < deadline) {
          const chain = dataOf<Json>(
            await api('GET', `/api/v1/goals/${goalId}/evidence-chain`),
            '读取存证链'
          );
          last = chain;
          if (predicate(chain)) return chain;
          await delay(1000);
        }
        throw new Error(`${label} 存证链超时：${JSON.stringify(last).slice(0, 3000)}`);
      };

      const verifyGoalEvidence = async (goalId: string): Promise<Json> => {
        let chain = await waitForEvidence(
          goalId,
          (candidate) => Array.isArray(candidate.items) && candidate.items.length > 0,
          `目标 ${goalId}`
        );
        for (const item of [...chain.items]) {
          if (item.evidence.status === '已核验') continue;
          const freshEvidence = dataOf<Json>(
            await api('GET', `/api/v1/evidence/${item.evidence.id}`),
            `读取存证 ${item.evidence.id}`
          );
          if (freshEvidence.status === '已核验') continue;
          const result = await api(
            'PATCH',
            `/api/v1/evidence/${item.evidence.id}/verify`,
            {
              status: '已核验',
              note: 'RA-1D QA-502 旅程 B：按存证链逐条核验',
              confirm: true,
              expectedVersion: freshEvidence.version,
            },
            60_000
          );
          if (result.status === 409) {
            chain = dataOf<Json>(
              await api('GET', `/api/v1/goals/${goalId}/evidence-chain`),
              '版本冲突后重读存证链'
            );
            const fresh = chain.items.find((entry: Json) => entry.evidence.id === item.evidence.id);
            if (fresh && fresh.evidence.status !== '已核验') {
              const retryEvidence = dataOf<Json>(
                await api('GET', `/api/v1/evidence/${fresh.evidence.id}`),
                `版本冲突后重读存证 ${fresh.evidence.id}`
              );
              dataOf(
                await api('PATCH', `/api/v1/evidence/${fresh.evidence.id}/verify`, {
                  status: '已核验',
                  note: 'RA-1D QA-502 旅程 B：按存证链逐条核验（冲突后重试）',
                  confirm: true,
                  expectedVersion: retryEvidence.version,
                }),
                `核验存证 ${fresh.evidence.id}`
              );
            }
          } else {
            dataOf(result, `核验存证 ${item.evidence.id}`);
          }
        }
        chain = dataOf<Json>(
          await api('GET', `/api/v1/goals/${goalId}/evidence-chain`),
          '核验后重读存证链'
        );
        assert.ok(chain.items.length > 0, `目标 ${goalId} 没有存证记录`);
        assert.ok(
          chain.items.every((item: Json) => item.evidence.status === '已核验'),
          `目标 ${goalId} 存在未核验存证：${JSON.stringify(
            chain.items.map((item: Json) => ({ id: item.evidence.id, status: item.evidence.status }))
          )}`
        );
        log({
          kind: 'assertion',
          step: '存证核验',
          goalId,
          total: chain.total,
          items: chain.items.map((item: Json) => ({
            id: item.evidence.id,
            name: item.evidence.name,
            type: item.evidence.type,
            status: item.evidence.status,
            sources: item.sources.map((source: Json) => source.type),
          })),
          events: chain.events.length,
        });
        return chain;
      };

      for (const goalId of goalsForEvidence) {
        if (realMode && writeGoal && goalId === writeGoal.goalId) {
          await waitForEvidence(
            goalId,
            (chain) =>
              chain.items.some((item: Json) =>
                item.sources.some((source: Json) => source.type === 'merge_succeeded')
              ),
            '写文件目标的合并存证'
          );
        }
        await verifyGoalEvidence(goalId);
      }
      if (realMode && writeGoal) {
        await waitForEvidence(
          writeGoal.goalId,
          (chain) =>
            chain.items.some((item: Json) =>
              item.sources.some((source: Json) => source.type === 'merge_succeeded')
            ),
          '写文件目标的合并存证'
        );
        const chain = dataOf<Json>(
          await api('GET', `/api/v1/goals/${writeGoal.goalId}/evidence-chain`),
          '读取合并存证链'
        );
        assert.ok(
          chain.items.some((item: Json) =>
            item.sources.some((source: Json) => source.type === 'merge_succeeded')
          ),
          '写文件目标的存证链未包含 merge_succeeded 来源'
        );
        log({ kind: 'assertion', step: '合并存证来源', goalId: writeGoal.goalId, total: chain.total });
      }

      log({
        kind: 'summary',
        runId,
        mode,
        fake,
        fixtureDir,
        repoDir,
        dataDir,
        evidenceFile,
        goals: goalsForEvidence,
        realOnlySteps: fake ? ['写文件任务', '删除命令审批', '合并写文件任务'] : [],
      });
      t.diagnostic(
        `QA-502 旅程 B 完成：mode=${mode} goals=${goalsForEvidence.length} evidence=${evidenceFile}`
      );
    } finally {
      await cleanupService();
    }
  }
);
