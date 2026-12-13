import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { FakeScript } from '../agents/fakeAgentAdapter';
import { localDateOf } from '../services/budgetService';
import {
  TEST_TOKEN,
  makeTempDir,
  openStream,
  removeTempDirWithRetry,
  startTestServer,
  type TestServer,
} from './helpers';

const REAL_FAKE = {
  NEXUS_DATA_MODE: 'real',
  NEXUS_FS_MODE: 'real',
  NEXUS_ADAPTER: 'fake',
} as const;

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CHILD_READY_PREFIX = 'RC1F_READY=';
const CHILD_START_TIMEOUT_MS = 30_000;

interface ApiResult {
  status: number;
  body: any;
}

interface ChildServer {
  child: ChildProcess;
  baseUrl: string;
  scriptDir: string;
}

async function api(
  baseUrl: string,
  pathname: string,
  init: RequestInit & { json?: unknown } = {}
): Promise<ApiResult> {
  const headers: Record<string, string> = {
    'x-nexus-local-token': TEST_TOKEN,
    ...((init.headers as Record<string, string> | undefined) ?? {}),
  };
  let body = init.body;
  if (init.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(init.json);
  }
  const res = await fetch(baseUrl + pathname, { ...init, headers, body });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // 非 JSON 响应原样返回
  }
  return { status: res.status, body: parsed };
}

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RC-1F Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'rc1f@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

async function openProject(baseUrl: string, dir: string): Promise<{ id: string; commit: string }> {
  const opened = await api(baseUrl, '/api/v1/projects/open', { method: 'POST', json: { path: dir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return { id: opened.body.data.id, commit: opened.body.data.commit || '0000000' };
}

async function createGoalTask(
  baseUrl: string,
  projectId: string,
  prompt: string
): Promise<{ goalId: string; taskId: string }> {
  const created = await api(baseUrl, '/api/v1/goals', {
    method: 'POST',
    json: {
      projectId,
      prompt,
      divisionMode: 'single',
      providerId: 'fake',
      model: 'fake-model-v1',
    },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const goalId = created.body.data.goal.id as string;
  const taskId = created.body.data.goal.goalTaskIds[0] as string;
  assert.ok(taskId);
  const task = await api(baseUrl, `/api/v1/tasks/${taskId}`);
  assert.equal(task.status, 200, JSON.stringify(task.body));
  assert.equal(task.body.data.status, '待开始');
  return { goalId, taskId };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCondition(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(20);
  }
  throw new Error(`等待超时：${label}`);
}

async function waitForRunStatus(
  baseUrl: string,
  runId: string,
  status: string,
  timeoutMs = 10_000
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: ApiResult | null = null;
  while (Date.now() < deadline) {
    last = await api(baseUrl, `/api/v1/runs/${runId}`);
    if (last.status === 200 && last.body.data?.status === status) return last.body.data;
    await sleep(25);
  }
  throw new Error(`运行 ${runId} 未在 ${timeoutMs}ms 内进入「${status}」，最后响应：${JSON.stringify(last?.body)}`);
}

async function waitForRunFinished(srv: TestServer, runId: string, timeoutMs = 10_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      srv.runs.waitFor(runId),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`运行 ${runId} 未在 ${timeoutMs}ms 内结束`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function startChildServer(dataDir: string): Promise<ChildServer> {
  const scriptDir = makeTempDir('rc1f-child-script-');
  const scriptPath = path.join(scriptDir, 'server-child.mjs');
  const helpersUrl = pathToFileURL(path.join(REPO_ROOT, 'server/test/helpers.ts')).href;
  fs.writeFileSync(
    scriptPath,
    `import { startTestServer } from ${JSON.stringify(helpersUrl)};

const dataDir = process.env.RC1F_DATA_DIR;
if (!dataDir) {
  console.error('RC1F_DATA_DIR 未设置');
  process.exit(2);
}

try {
  const srv = await startTestServer(
    {
      NEXUS_DATA_MODE: 'real',
      NEXUS_FS_MODE: 'real',
      NEXUS_ADAPTER: 'fake',
      NEXUS_DATA_DIR: dataDir,
    },
    { fakeAdapter: { script: 'force-kill' } }
  );
  console.log('RC1F_READY=' + srv.baseUrl);
} catch (err) {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
}
`,
    'utf8'
  );

  const child = spawn(process.execPath, ['--import', 'tsx', scriptPath], {
    cwd: REPO_ROOT,
    env: { ...process.env, RC1F_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';

  try {
    const baseUrl = await new Promise<string>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        finish(new Error(`子服务未在 ${CHILD_START_TIMEOUT_MS}ms 内就绪。stdout=${stdout} stderr=${stderr}`));
      }, CHILD_START_TIMEOUT_MS);
      const finish = (err: Error | null, value?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve(value!);
      };
      child.once('error', (err) => finish(err));
      child.once('exit', (code, signal) => {
        finish(new Error(`子服务提前退出（code=${code}, signal=${signal}）。stdout=${stdout} stderr=${stderr}`));
      });
      child.stdout!.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        const index = stdout.indexOf(CHILD_READY_PREFIX);
        if (index >= 0) {
          const end = stdout.indexOf('\n', index);
          if (end > index) {
            finish(null, stdout.slice(index + CHILD_READY_PREFIX.length, end).trim());
          }
        }
      });
      child.stderr!.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
    });
    return { child, baseUrl, scriptDir };
  } catch (err) {
    child.kill('SIGKILL');
    await sleep(2000);
    await removeTempDirWithRetry(scriptDir, 'rc1f child script');
    throw err;
  }
}

async function killChild(child: ChildProcess, timeoutMs = 5000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`子进程未在 ${timeoutMs}ms 内退出`)), timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGKILL');
  });
}

test('QA-503 重启恢复：运行中应用关闭后同一数据目录重启标为已终止·应用关闭时中断', async () => {
  const dataDir = makeTempDir('rc1f-restart-data-');
  const repoDir = makeTempDir('rc1f-restart-repo-');
  let childServer: ChildServer | null = null;
  let recovered: TestServer | null = null;
  try {
    initGitRepo(repoDir);
    childServer = await startChildServer(dataDir);
    const project = await openProject(childServer.baseUrl, repoDir);
    const { goalId } = await createGoalTask(childServer.baseUrl, project.id, '重启恢复演练文档');

    const dispatched = await api(childServer.baseUrl, `/api/v1/goals/${goalId}/dispatch`, {
      method: 'POST',
      json: {},
    });
    assert.equal(dispatched.status, 200, JSON.stringify(dispatched.body));
    const runId = dispatched.body.data.runId as string;
    assert.ok(runId);
    const running = await waitForRunStatus(childServer.baseUrl, runId, '运行中');
    assert.equal(running.status, '运行中');

    await killChild(childServer.child);

    recovered = await startTestServer({ ...REAL_FAKE, NEXUS_DATA_DIR: dataDir });
    const row = recovered.db!
      .prepare('SELECT status, outcome, failure_reason, ended_at FROM runs WHERE id = ?')
      .get<{ status: string; outcome: string; failure_reason: string | null; ended_at: string | null }>(runId);
    assert.ok(row, `重启后找不到运行 ${runId}`);
    assert.equal(row.status, '已终止');
    assert.equal(row.outcome, 'interrupted');
    assert.equal(row.failure_reason, '应用关闭时中断');
    assert.ok(row.ended_at);

    const events = recovered.db!
      .prepare('SELECT event_type FROM run_state_events WHERE aggregate_id = ? ORDER BY id')
      .all<{ event_type: string }>(runId)
      .map((event) => event.event_type);
    assert.equal(events.filter((event) => event === 'run.interrupted').length, 1);
    assert.equal(events[events.length - 1], 'run.interrupted');
    assert.deepEqual(
      events.filter((event) => event === 'run.cancelled' || event === 'run.failed' || event === 'run.succeeded'),
      []
    );
    assert.deepEqual(recovered.runs.listActive(), []);
    assert.equal((await api(recovered.baseUrl, `/api/v1/runs/${runId}`)).body.data.status, '已终止');
  } finally {
    if (recovered) await recovered.close();
    if (childServer) {
      if (childServer.child.exitCode === null && childServer.child.signalCode === null) {
        await killChild(childServer.child);
      }
      await removeTempDirWithRetry(childServer.scriptDir, 'rc1f child script');
    }
    await removeTempDirWithRetry(repoDir, 'rc1f restart repo');
    await removeTempDirWithRetry(dataDir, 'rc1f restart data');
  }
});

test('QA-503 SSE 续传：Last-Event-ID 重连补齐断线期间事件且无缺失无重复', async () => {
  const srv = await startTestServer(REAL_FAKE);
  let stream: Awaited<ReturnType<typeof openStream>> | null = null;
  let replay: Awaited<ReturnType<typeof openStream>> | null = null;
  try {
    const baseline = srv.hub.latestRevision;
    stream = await openStream(srv.baseUrl, '/api/v1/stream');
    await stream.waitFor((events) => events.some((event) => event.event === 'ready'));

    const first = await api(srv.baseUrl, '/api/v1/tasks', { method: 'POST', json: { title: '断线前事件' } });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    await stream.waitFor((events) => events.some((event) => event.event === 'task.created'));

    await stream.close();
    const firstIds = stream.events
      .filter((event) => event.id !== undefined)
      .map((event) => Number(event.id));
    assert.ok(firstIds.length > 0);
    assert.equal(new Set(firstIds).size, firstIds.length);
    const lastSeen = Math.max(...firstIds);

    const second = await api(srv.baseUrl, '/api/v1/tasks', { method: 'POST', json: { title: '断线期间事件 1' } });
    const third = await api(srv.baseUrl, '/api/v1/tasks', { method: 'POST', json: { title: '断线期间事件 2' } });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(third.status, 200, JSON.stringify(third.body));
    await waitForCondition(
      () => srv.hub.latestRevision >= baseline + 3 && srv.hub.memorySize >= 3,
      '三个任务事件写入并发布'
    );

    const expectedTasks = srv.db!
      .prepare("SELECT id FROM sse_log WHERE id > ? AND event_type = 'task.created' ORDER BY id")
      .all<{ id: number }>(lastSeen)
      .map((row) => Number(row.id));
    assert.equal(expectedTasks.length, 2, '断线期间应恰好创建两个任务事件');
    const expectedAfter = srv.db!
      .prepare('SELECT id FROM sse_log WHERE id > ? ORDER BY id')
      .all<{ id: number }>(lastSeen)
      .map((row) => Number(row.id));
    const expectedAll = srv.db!
      .prepare('SELECT id FROM sse_log WHERE id > ? ORDER BY id')
      .all<{ id: number }>(baseline)
      .map((row) => Number(row.id));

    replay = await openStream(srv.baseUrl, '/api/v1/stream', { 'last-event-id': String(lastSeen) });
    await replay.waitFor((events) => {
      const ids = new Set(events.filter((event) => event.id !== undefined).map((event) => Number(event.id)));
      return expectedTasks.every((id) => ids.has(id));
    });
    assert.equal(replay.res.status, 200);
    assert.equal(replay.events.find((event) => event.event === 'ready')!.data.replaySource, 'memory');

    const replayIds = replay.events
      .filter((event) => event.id !== undefined)
      .map((event) => Number(event.id));
    assert.ok(replayIds.length > 0);
    assert.ok(replayIds.every((id) => id > lastSeen));
    assert.equal(new Set(replayIds).size, replayIds.length);
    assert.deepEqual(replayIds, [...replayIds].sort((a, b) => a - b));
    assert.deepEqual(replayIds, expectedAfter);

    const allIds = [...firstIds, ...replayIds].sort((a, b) => a - b);
    assert.equal(new Set(allIds).size, allIds.length);
    assert.deepEqual(allIds, expectedAll);
  } finally {
    if (replay) await replay.close();
    if (stream) await stream.close();
    await srv.close();
  }
});

test('QA-503 SSE：超出重放窗口返回 409 与 40903', async () => {
  const srv = await startTestServer(REAL_FAKE, { stream: { memoryMaxEvents: 2 } });
  try {
    const baseline = srv.hub.latestRevision;
    for (let index = 0; index < 5; index += 1) {
      const created = await api(srv.baseUrl, '/api/v1/tasks', {
        method: 'POST',
        json: { title: `重放窗口事件 ${index}` },
      });
      assert.equal(created.status, 200, JSON.stringify(created.body));
    }
    await waitForCondition(() => srv.hub.memorySize === 2, '内存窗口保留两条事件');
    assert.equal(srv.hub.memorySize, 2);
    const latest = srv.hub.latestRevision;
    assert.equal(latest, baseline + 5);

    srv.db!
      .prepare("UPDATE sse_log SET created_at = '2000-01-01T00:00:00.000Z' WHERE id <= ?")
      .run(baseline + 3);
    assert.equal(srv.hub.pruneDisk(), 3);

    const gap = await api(srv.baseUrl, '/api/v1/stream', {
      headers: { 'last-event-id': String(baseline + 1) },
    });
    assert.equal(gap.status, 409);
    assert.equal(gap.body.code, ApiStatusCode.REVISION_GAP);
    assert.equal(gap.body.latestRevision, latest);
    assert.equal(gap.body.oldestAvailable, baseline + 4);
  } finally {
    await srv.close();
  }
});

test('QA-503 预算：达到每日上限后运行在当前 turn 结束后软停', async () => {
  const repoDir = makeTempDir('rc1f-budget-soft-repo-');
  const srv = await startTestServer(REAL_FAKE, {
    fakeAdapter: { script: 'usage' as unknown as FakeScript, stepDelayMs: 0 },
  });
  try {
    assert.ok(srv.dataDir.startsWith(os.tmpdir()), `测试数据目录必须在临时目录：${srv.dataDir}`);

    initGitRepo(repoDir);
    const project = await openProject(srv.baseUrl, repoDir);
    const price = await srv.api('/api/v1/pricing', {
      method: 'PUT',
      json: { modelPattern: 'fake-model-v1', inputPerMtokRmb: 10, cachedInputPerMtokRmb: 1, outputPerMtokRmb: 20 },
    });
    assert.equal(price.status, 200, JSON.stringify(price.body));
    const budget = await srv.api('/api/v1/budget', { method: 'PUT', json: { dailyBudgetRmb: 0.001 } });
    assert.equal(budget.status, 200, JSON.stringify(budget.body));

    const { goalId } = await createGoalTask(srv.baseUrl, project.id, '预算软停演练文档');
    const dispatched = await srv.api(`/api/v1/goals/${goalId}/dispatch`, { method: 'POST', json: {} });
    assert.equal(dispatched.status, 200, JSON.stringify(dispatched.body));
    const runId = dispatched.body.data.runId as string;
    assert.ok(runId);
    await waitForRunFinished(srv, runId);

    const run = srv.db!
      .prepare('SELECT status, outcome, failure_reason FROM runs WHERE id = ?')
      .get<{ status: string; outcome: string; failure_reason: string | null }>(runId)!;
    assert.equal(run.status, '已终止');
    assert.equal(run.outcome, 'cancelled');
    assert.match(run.failure_reason ?? '', /预算/);
    assert.match(run.failure_reason ?? '', /软停/);

    const terminalEvents = srv.db!
      .prepare(
        "SELECT event_type FROM run_state_events WHERE aggregate_id = ? AND event_type IN ('run.cancelled', 'run.failed', 'run.succeeded') ORDER BY id"
      )
      .all<{ event_type: string }>(runId);
    assert.deepEqual(terminalEvents.map((event) => event.event_type), ['run.cancelled']);

    const softStop = srv.db!
      .prepare("SELECT detail_json FROM run_diagnostics WHERE run_id = ? AND kind = 'budget.soft_stop' ORDER BY id")
      .all<{ detail_json: string }>(runId);
    assert.equal(softStop.length, 1);
    const detail = JSON.parse(softStop[0].detail_json) as { graceMs?: number; level?: string };
    assert.equal(detail.graceMs, 5000);
    assert.equal(detail.level, 'paused');

    const usageCount = srv.db!
      .prepare('SELECT COUNT(*) AS n FROM usage_records WHERE run_id = ?')
      .get<{ n: number }>(runId)!.n;
    assert.ok(usageCount >= 1);
    assert.equal(srv.slots.activeCount, 0);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repoDir, 'rc1f budget soft stop repo');
  }
});

test('QA-503 预算：100% 时新运行被 40904 拦截', async () => {
  const repoDir = makeTempDir('rc1f-budget-block-repo-');
  const srv = await startTestServer(REAL_FAKE);
  try {
    assert.ok(srv.dataDir.startsWith(os.tmpdir()), `测试数据目录必须在临时目录：${srv.dataDir}`);
    const commit = initGitRepo(repoDir);
    const project = await openProject(srv.baseUrl, repoDir);
    const { taskId } = await createGoalTask(srv.baseUrl, project.id, '预算拦截演练文档');

    const today = localDateOf(new Date());
    srv.db!
      .prepare(
        "INSERT INTO usage_records (id, cost_rmb, source, local_date, recorded_at) VALUES ('u-rc1f-budget-paused', 1, 'gateway', ?, 'x')"
      )
      .run(today);
    const budget = await srv.api('/api/v1/budget', { method: 'PUT', json: { dailyBudgetRmb: 1 } });
    assert.equal(budget.status, 200, JSON.stringify(budget.body));

    const blocked = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId, commit } });
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
    assert.equal(blocked.body.code, ApiStatusCode.BUDGET_PAUSED);
    const runCount = srv.db!
      .prepare('SELECT COUNT(*) AS n FROM runs WHERE task_id = ?')
      .get<{ n: number }>(taskId)!.n;
    assert.equal(runCount, 0);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repoDir, 'rc1f budget block repo');
  }
});
