import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { startTestServer, openStream, makeTempDir, removeTempDirWithRetry, type TestServer } from './helpers';
import { sha256Hex } from '../services/evidenceService';
import { localDateOf } from '../services/budgetService';
import type { FakeScript } from '../agents/fakeAgentAdapter';

const REAL = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };
const REAL_FAKE = { ...REAL, NEXUS_ADAPTER: 'fake' };
const SHA = 'a1b2c3d';

function initGitRepo(dir: string): void {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'M3 API Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'm3@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
}

async function withServer(env: Record<string, string>, fn: (srv: TestServer, projectId: string) => Promise<void>, extra = {}) {
  const dir = makeTempDir('nexus-proj-');
  if (env.NEXUS_DATA_MODE === 'real') initGitRepo(dir);
  const srv = await startTestServer(env, extra);
  try {
    let projectId = 'proj-cs';
    if (env.NEXUS_DATA_MODE === 'real') {
      projectId = (await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } })).body.data.id;
    }
    await fn(srv, projectId);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(dir, 'm3Api.test');
  }
}

async function newTask(srv: TestServer, title = '跑一次假运行') {
  const project = srv.db!
    .prepare('SELECT id FROM projects WHERE archived_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .get<{ id: string }>();
  assert.ok(project, `创建任务前必须有项目：${title}`);
  const created = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: {
      projectId: project.id,
      prompt: '只读任务文档',
      divisionMode: 'single',
      providerId: 'codex',
      model: 'gpt-5.3-codex',
    },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  return { id: created.body.data.goal.goalTaskIds[0] };
}

function runCommit(srv: TestServer): string {
  if (srv.config.dataMode !== 'real') return SHA;
  const project = srv.db!
    .prepare('SELECT directory_path FROM projects WHERE archived_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .get<{ directory_path: string }>();
  assert.ok(project);
  return execFileSync('git', ['-C', project.directory_path, 'rev-parse', '--short=7', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
}

async function runToEnd(srv: TestServer, taskId: string, priority?: number) {
  const r = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId, commit: runCommit(srv), priority } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await srv.runs.waitFor(r.body.data.id);
  return (await srv.api(`/api/v1/runs/${r.body.data.id}`)).body.data;
}

async function waitUntil(pred: () => boolean, timeoutMs = 3000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('等待条件超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// ---------------------------------------------------------------- runs + FakeAgentAdapter
test('runs：real 模式默认禁用适配器，派发前置校验返回 42210', async () => {
  await withServer(REAL, async (srv) => {
    const t = await newTask(srv);
    const r = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId: t.id, commit: runCommit(srv) } });
    assert.equal(r.status, 422);
    assert.equal(r.body.code, 42210);
    assert.equal(r.body.data.reasons[0].reason, 'agent_unavailable');
  });
});

test('runs：Fake 适配器完整跑通，产物与存证绑定任务、运行、提交；事件落库且序号唯一', async () => {
  await withServer(REAL_FAKE, async (srv) => {
    const t = await newTask(srv);
    const commit = runCommit(srv);
    const run = await runToEnd(srv, t.id);
    assert.equal(run.status, '已完成');
    assert.equal(run.outcome, 'succeeded');
    assert.equal(run.exitCode, 0);
    assert.equal(run.totalTokens, null, '未采集的 token 为 null');
    assert.equal(run.model, null);
    assert.deepEqual(run.events.map((e: any) => e.sequence), [1, 2, 3, 4, 5, 6]);
    assert.equal(run.artifacts.length, 1);
    assert.equal(run.artifacts[0].commit, commit);

    const evs = (await srv.api(`/api/v1/evidence?runId=${run.id}`)).body.data.items;
    assert.equal(evs.length, 1);
    assert.equal(evs[0].taskId, t.id);
    assert.equal(evs[0].runId, run.id);
    assert.equal(evs[0].commit, commit);
    assert.equal(evs[0].hash, sha256Hex(evs[0].previewContent));
    assert.equal(evs[0].status, '存证中');
  });
});

const scripts: Record<string, { script: FakeScript; expect: { outcome: string; diag?: string } }> = {
  乱序: {
    script: () => [
      { sequence: 1, type: 'turn.status', payload: { status: 'started' } },
      { sequence: 3, type: 'item.completed', payload: {} },
      { sequence: 2, type: 'item.completed', payload: {} },
      { sequence: 4, type: 'turn.status', payload: { status: 'completed', exitCode: 0 } },
    ],
    expect: { outcome: 'failed', diag: 'event.rejected' },
  },
  重复结束: {
    script: () => [
      { sequence: 1, type: 'turn.status', payload: { status: 'completed', exitCode: 0 } },
      { sequence: 2, type: 'turn.status', payload: { status: 'completed', exitCode: 0 } },
    ],
    expect: { outcome: 'succeeded', diag: 'event.rejected' },
  },
  未知事件: {
    script: () => [
      { sequence: 1, type: 'turn.status', payload: { status: 'started' } },
      { sequence: 2, type: 'vendor.custom', payload: { apiKey: 'sk-should-not-be-stored-xxxx' } },
      { sequence: 3, type: 'turn.status', payload: { status: 'completed', exitCode: 0 } },
    ],
    expect: { outcome: 'succeeded', diag: 'event.unknown' },
  },
  退出码非0: {
    script: () => [
      { sequence: 1, type: 'turn.status', payload: { status: 'started' } },
      { sequence: 2, type: 'turn.status', payload: { status: 'completed', exitCode: 1 } },
    ],
    expect: { outcome: 'failed' },
  },
  缺少结束事件: {
    script: () => [{ sequence: 1, type: 'turn.status', payload: { status: 'started' } }],
    expect: { outcome: 'failed' },
  },
};

for (const [name, { script, expect }] of Object.entries(scripts)) {
  test(`runs：事件校验不能被适配器绕过（${name}）`, async () => {
    await withServer(REAL_FAKE, async (srv) => {
      const run = await runToEnd(srv, (await newTask(srv)).id);
      assert.equal(run.outcome, expect.outcome, JSON.stringify(run));
      if (expect.diag) assert.ok(run.diagnostics.some((d: any) => d.kind === expect.diag), JSON.stringify(run.diagnostics));
      assert.ok(!JSON.stringify(run).includes('sk-should-not-be-stored'), '诊断与事件里不得出现密钥');
    }, { fakeAdapter: { script } });
  });
}

test('runs：并发上限 2 时第 3 个排队；排队中可终止，已结束再终止返回 40003', async () => {
  await withServer(REAL_FAKE, async (srv) => {
    srv.db!.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('worktreeMaxParallel', '2', 'x')").run();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const t = await newTask(srv, `并发任务 ${i}`);
      ids.push((await srv.api('/api/v1/runs', { method: 'POST', json: { taskId: t.id, commit: runCommit(srv) } })).body.data.id);
    }
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(srv.slots.activeCount, 2);
    assert.deepEqual(srv.slots.queuedIds, [ids[2]]);
    const term = await srv.api(`/api/v1/runs/${ids[2]}/terminate`, { method: 'POST', json: {} });
    assert.equal(term.status, 200);
    await srv.runs.drain();
    const third = (await srv.api(`/api/v1/runs/${ids[2]}`)).body.data;
    assert.equal(third.outcome, 'cancelled');
    assert.equal(third.events.length, 0, '被取消的排队运行不应启动适配器');
    const again = await srv.api(`/api/v1/runs/${ids[0]}/terminate`, { method: 'POST', json: {} });
    assert.equal(again.body.code, 40003);
  }, { fakeAdapter: { stepDelayMs: 15 } });
});

test('runs：未设置并发时默认上限为 4，第 5 个排队', async () => {
  await withServer(REAL_FAKE, async (srv) => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const t = await newTask(srv, `默认并发任务 ${i}`);
      ids.push((await srv.api('/api/v1/runs', { method: 'POST', json: { taskId: t.id, commit: runCommit(srv) } })).body.data.id);
    }
    await waitUntil(() => srv.slots.activeCount === 4 && srv.slots.queuedIds.length === 1);
    assert.equal(srv.slots.activeCount, 4);
    assert.deepEqual(srv.slots.queuedIds, [ids[4]]);
    await srv.runs.drain();
    for (const id of ids) {
      assert.equal((await srv.api(`/api/v1/runs/${id}`)).body.data.status, '已完成');
    }
  }, { fakeAdapter: { stepDelayMs: 40 } });
});

test('runs：排队超时读取 settingsService，未设置时不超时', async () => {
  await withServer(REAL_FAKE, async (srv) => {
    srv.db!.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('worktreeMaxParallel', '1', 'x')").run();
    srv.db!.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('runQueueTimeoutMs', '30', 'x')").run();
    const firstTask = await newTask(srv, '占住唯一槽位');
    const first = (await srv.api('/api/v1/runs', { method: 'POST', json: { taskId: firstTask.id, commit: runCommit(srv) } })).body.data;
    await waitUntil(() => srv.slots.activeCount === 1);
    const secondTask = await newTask(srv, '排队后超时');
    const second = (await srv.api('/api/v1/runs', { method: 'POST', json: { taskId: secondTask.id, commit: runCommit(srv) } })).body.data;
    await srv.runs.waitFor(second.id);
    const timedOut = (await srv.api(`/api/v1/runs/${second.id}`)).body.data;
    assert.equal(timedOut.status, '已终止');
    assert.equal(timedOut.outcome, 'timeout');
    assert.match(timedOut.failureReason, /排队超时/);
    await srv.runs.waitFor(first.id);
    assert.equal((await srv.api(`/api/v1/runs/${first.id}`)).body.data.status, '已完成');
  }, { fakeAdapter: { stepDelayMs: 80 } });
});

// ---------------------------------------------------------------- evidence
test('evidence：登记时服务端计算 SHA-256，客户端伪造 hash 返回 40002；重复登记返回已存在记录', async () => {
  await withServer(REAL_FAKE, async (srv) => {
    const t = await newTask(srv);
    const run = await runToEnd(srv, t.id);
    const body = { taskId: t.id, runId: run.id, name: 'report.md', type: '运行报告', content: '# 报告\napi_key=REAL_KEY_PLACEHOLDER\n' };
    const forged = await srv.api('/api/v1/evidence', { method: 'POST', json: { ...body, hash: 'f'.repeat(64) } });
    assert.equal(forged.body.code, 40002);
    const c = await srv.api('/api/v1/evidence', { method: 'POST', json: body });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.ok(!c.body.data.previewContent.includes('REAL_KEY_PLACEHOLDER'), '正文落库前脱敏');
    assert.equal(c.body.data.hash, sha256Hex(c.body.data.previewContent));
    const again = await srv.api('/api/v1/evidence', { method: 'POST', json: body });
    assert.equal(again.body.message, 'OK (replayed)');
    assert.equal(again.body.data.id, c.body.data.id);
    const noRun = await srv.api('/api/v1/evidence', { method: 'POST', json: { ...body, runId: undefined } });
    assert.equal(noRun.body.code, 40002, '存证必须绑定运行');
    const wrongTask = await srv.api('/api/v1/evidence', { method: 'POST', json: { ...body, taskId: (await newTask(srv, '别的任务')).id } });
    assert.equal(wrongTask.body.code, 40002);
  });
});

test('evidence：核验需二次确认与说明，记录 verifiedBy/verifiedAt/note；已核验为终态；篡改后拒绝核验', async () => {
  await withServer(REAL_FAKE, async (srv) => {
    const run = await runToEnd(srv, (await newTask(srv)).id);
    const ev = (await srv.api(`/api/v1/evidence?runId=${run.id}`)).body.data.items[0];
    const url = `/api/v1/evidence/${ev.id}/verify`;
    assert.equal((await srv.api(url, { method: 'PATCH', json: { status: '已核验', note: '一致', expectedVersion: 1 } })).body.code, 40002, '缺 confirm');
    assert.equal((await srv.api(url, { method: 'PATCH', json: { status: '已核验', confirm: true, expectedVersion: 1 } })).body.code, 40002, '缺 note');
    const ok = await srv.api(url, { method: 'PATCH', json: { status: '已核验', note: 'SHA-256 一致', confirm: true, expectedVersion: 1 } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.status, '已核验');
    assert.equal(ok.body.data.verifiedBy, 'local-user');
    assert.ok(ok.body.data.verifiedAt);
    assert.equal(ok.body.data.verificationNote, 'SHA-256 一致');
    assert.equal(ok.body.data.integrityChecked, true);
    const detail = (await srv.api(`/api/v1/evidence/${ev.id}`)).body.data;
    assert.equal(detail.verifications.length, 1);
    const again = await srv.api(url, { method: 'PATCH', json: { status: '驳回', note: 'x', confirm: true, expectedVersion: 2 } });
    assert.equal(again.body.code, 40003);
    assert.throws(() => srv.db!.prepare("UPDATE evidence SET content = 'tampered' WHERE id = ?").run(ev.id), /不可修改/);
    assert.throws(() => srv.db!.prepare('DELETE FROM evidence WHERE id = ?').run(ev.id), /永久保留/);
  });
});

test('evidence：demo 种子存证没有正文，不能核验为已核验，但可转待归档', async () => {
  await withServer({}, async (srv) => {
    const list = (await srv.api('/api/v1/evidence?status=' + encodeURIComponent('待归档'))).body.data.items;
    assert.ok(list.length >= 1);
    const seed = list[0];
    const r = await srv.api(`/api/v1/evidence/${seed.id}/verify`, { method: 'PATCH', json: { status: '已核验', note: '看过了', confirm: true, expectedVersion: 1 } });
    assert.equal(r.body.code, 40002);
    assert.match(r.body.errors[0].message, /无法核验 SHA-256/);
    const missing = (await srv.api('/api/v1/evidence?status=' + encodeURIComponent('存证缺失'))).body.data.items[0];
    const backfill = await srv.api(`/api/v1/evidence/${missing.id}/verify`, { method: 'PATCH', json: { status: '待归档', note: '补登执行日志', confirm: true, expectedVersion: 1 } });
    assert.equal(backfill.body.data.status, '待归档');
  });
});

test('evidence：补齐 6 条合法转换', async () => {
  await withServer(REAL_FAKE, async (srv) => {
    const t = await newTask(srv, '存证状态机任务');
    const run = await runToEnd(srv, t.id);
    const cases: { from: '存证中' | '待归档' | '驳回'; to: '已核验' | '待归档' | '驳回' }[] = [
      { from: '存证中', to: '待归档' },
      { from: '存证中', to: '驳回' },
      { from: '待归档', to: '已核验' },
      { from: '待归档', to: '驳回' },
      { from: '驳回', to: '已核验' },
      { from: '驳回', to: '待归档' },
    ];

    for (const [index, item] of cases.entries()) {
      const name = `transition-${index}.md`;
      const created = (
        await srv.api('/api/v1/evidence', {
          method: 'POST',
          json: { taskId: t.id, runId: run.id, name, type: '运行报告', content: `# ${name}\n` },
        })
      ).body.data;
      assert.equal(created.status, '存证中');

      let current = created;
      if (item.from !== '存证中') {
        const prepared = await srv.api(`/api/v1/evidence/${created.id}/verify`, {
          method: 'PATCH',
          json: { status: item.from, note: '准备测试起始状态', confirm: true, expectedVersion: current.version },
        });
        assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
        current = prepared.body.data;
      }

      const moved = await srv.api(`/api/v1/evidence/${created.id}/verify`, {
        method: 'PATCH',
        json: { status: item.to, note: '合法转换', confirm: true, expectedVersion: current.version },
      });
      assert.equal(moved.status, 200, `${item.from} → ${item.to}: ${JSON.stringify(moved.body)}`);
      assert.equal(moved.body.data.status, item.to);
    }
  });
});

// ---------------------------------------------------------------- executors / providers
test('executors：创建、PATCH 带版本、同内容幂等；未验证的来源返回 42201', async () => {
  await withServer(REAL, async (srv) => {
    const c = await srv.api('/api/v1/executors', { method: 'POST', json: { name: 'Codex · 测试', providerId: 'codex', model: 'o3-mini', roleTag: '回归', permission: '只读' } });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    const id = c.body.data.id;
    const same = await srv.api(`/api/v1/executors/${id}`, { method: 'PATCH', json: { model: 'o3-mini', expectedVersion: 99 } });
    assert.equal(same.body.data.version, 1, '同内容 PATCH 幂等，不比对版本');
    const up = await srv.api(`/api/v1/executors/${id}`, { method: 'PATCH', json: { permission: '可写', expectedVersion: 1 } });
    assert.equal(up.body.data.version, 2);
    const stale = await srv.api(`/api/v1/executors/${id}`, { method: 'PATCH', json: { permission: '需审批', expectedVersion: 1 } });
    assert.equal(stale.body.code, 40900);
    const bad = await srv.api('/api/v1/executors', { method: 'POST', json: { name: 'Kiro', providerId: 'kiro', model: 'x', permission: '只读' } });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.code, 42201);
    const list = await srv.api('/api/v1/executors');
    assert.equal(list.body.data.total, 1);
  });
});

test('幂等：evidence / executors 同键不同请求体返回 40901', async () => {
  await withServer(REAL_FAKE, async (srv) => {
    const t = await newTask(srv, '幂等存证任务');
    const run = await runToEnd(srv, t.id);
    const evidenceHeaders = { 'idempotency-key': 'idem-evidence-0001' };
    const evidenceBody = { taskId: t.id, runId: run.id, name: 'idem-a.txt', type: '运行报告', content: 'a' };
    const ev1 = await srv.api('/api/v1/evidence', { method: 'POST', headers: evidenceHeaders, json: evidenceBody });
    assert.equal(ev1.status, 200, JSON.stringify(ev1.body));
    const ev2 = await srv.api('/api/v1/evidence', {
      method: 'POST',
      headers: evidenceHeaders,
      json: { ...evidenceBody, name: 'idem-b.txt' },
    });
    assert.equal(ev2.status, 409);
    assert.equal(ev2.body.code, 40901);

    const executorHeaders = { 'idempotency-key': 'idem-executor-0001' };
    const executorBody = { name: '幂等执行者 A', providerId: 'codex', model: 'o3-mini', roleTag: '测试', permission: '只读' };
    const ex1 = await srv.api('/api/v1/executors', { method: 'POST', headers: executorHeaders, json: executorBody });
    assert.equal(ex1.status, 200, JSON.stringify(ex1.body));
    const ex2 = await srv.api('/api/v1/executors', {
      method: 'POST',
      headers: executorHeaders,
      json: { ...executorBody, name: '幂等执行者 B' },
    });
    assert.equal(ex2.status, 409);
    assert.equal(ex2.body.code, 40901);
  });
});

test('model-providers：API Key 只存后端，任何响应、日志、SSE、幂等记录、数据库明文里都不出现', async () => {
  const KEY = 'sk-test-PLACEHOLDER-9x2f';
  const dataDir = makeTempDir('nexus-key-');
  const logs: string[] = [];
  const originalConsole = { log: console.log, warn: console.warn, error: console.error };
  const capture = (...args: unknown[]) => {
    logs.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
  };
  console.log = capture as typeof console.log;
  console.warn = capture as typeof console.warn;
  console.error = capture as typeof console.error;
  try {
    await withServer({ ...REAL, NEXUS_DATA_DIR: dataDir }, async (srv) => {
      const stream = await openStream(srv.baseUrl, '/api/v1/stream');
      try {
        await stream.waitFor((e) => e.some((x) => x.event === 'ready'));
        const body = { name: 'Kimi', protocol: 'openai', baseUrl: 'https://api.example.invalid/v1', apiKey: KEY, models: ['kimi-k2', 'kimi-k2'] };
        const c = await srv.api('/api/v1/model-providers', { method: 'POST', headers: { 'idempotency-key': 'vendor-0001' }, json: body });
        assert.equal(c.status, 200, JSON.stringify(c.body));
        assert.equal(c.body.data.hasKey, true);
        assert.equal(c.body.data.apiKeyLast4, '9x2f');
        assert.deepEqual(c.body.data.models, ['kimi-k2']);
        const replay = await srv.api('/api/v1/model-providers', { method: 'POST', headers: { 'idempotency-key': 'vendor-0001' }, json: body });
        assert.equal(replay.body.data.id, c.body.data.id);

        const noKey = await srv.api('/api/v1/model-providers', { method: 'POST', json: { ...body, apiKey: undefined } });
        assert.equal(noKey.body.code, 40002);
        const badUrl = await srv.api('/api/v1/model-providers', { method: 'POST', json: { ...body, baseUrl: 'ftp://x' } });
        assert.equal(badUrl.body.code, 40002);
        await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '触发 SSE 事件' } });
        await stream.waitFor((e) => e.some((x) => x.event === 'task.created'));

        const texts = [
          JSON.stringify(c.body),
          JSON.stringify(replay.body),
          JSON.stringify(noKey.body),
          JSON.stringify(badUrl.body),
          JSON.stringify((await srv.api('/api/v1/model-providers')).body),
          JSON.stringify((await srv.api('/api/v1/bootstrap')).body),
          JSON.stringify(stream.events),
        ];
        for (const t of texts) assert.ok(!t.includes(KEY), '响应或 SSE 中出现了明文 Key');
        assert.ok(!logs.join('\n').includes(KEY), '日志中出现了明文 Key');
        const dump = JSON.stringify(srv.db!.prepare('SELECT * FROM idempotency_keys').all()) + JSON.stringify(srv.db!.prepare('SELECT * FROM provider_secrets').all());
        assert.ok(!dump.includes(KEY), '数据库里出现了明文 Key');
        const raw = fs.readFileSync(path.join(dataDir, 'nexus.db')).toString('latin1');
        assert.ok(!raw.includes(KEY), '数据库文件里出现了明文 Key');

        const del = await srv.api(`/api/v1/model-providers/${c.body.data.id}`, { method: 'DELETE' });
        assert.deepEqual(del.body.data, { id: c.body.data.id, deleted: true });
        assert.equal(srv.db!.prepare('SELECT COUNT(*) AS n FROM provider_secrets').get<any>()!.n, 0, '删除厂商时销毁密钥');
        assert.equal((await srv.api('/api/v1/model-providers/vendor-nope', { method: 'DELETE' })).body.code, 40400);
      } finally {
        await stream.close();
      }
    });
  } finally {
    console.log = originalConsole.log;
    console.warn = originalConsole.warn;
    console.error = originalConsole.error;
  }
});

// ---------------------------------------------------------------- budget
test('budget：未设置不拦截；80% 预警不拦截；100% 拦截创建目标/任务/运行，只能改预算解除', async () => {
  await withServer(REAL_FAKE, async (srv, projectId) => {
    const today = localDateOf(new Date());
    const addUsage = (rmb: number) =>
      srv.db!.prepare("INSERT INTO usage_records (id, cost_rmb, source, local_date, recorded_at) VALUES (?, ?, 'gateway', ?, 'x')").run(`u-${Math.random()}`, rmb, today);

    addUsage(50);
    assert.equal((await srv.api('/api/v1/budget')).body.data.level, 'unset');
    assert.equal((await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '未设置预算时可以创建' } })).status, 200);

    const set = await srv.api('/api/v1/budget', { method: 'PUT', json: { dailyBudgetRmb: 60 } });
    assert.equal(set.body.data.level, 'warning');
    const t = await newTask(srv, '预警时仍可创建');
    assert.ok(t.id);

    addUsage(10);
    assert.equal((await srv.api('/api/v1/budget')).body.data.level, 'paused');
    const blocked = [
      await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '被拦截的任务' } }),
      await srv.api('/api/v1/goals', { method: 'POST', json: { projectId, prompt: '被拦截的目标', divisionMode: 'single', providerId: 'codex', model: 'm' } }),
      await srv.api('/api/v1/runs', { method: 'POST', json: { taskId: t.id, commit: runCommit(srv) } }),
    ];
    for (const b of blocked) {
      assert.equal(b.status, 409);
      assert.equal(b.body.code, 40904);
    }
    // 审批、核验不在拦截点内
    assert.equal((await srv.api('/api/v1/approvals', { method: 'POST', json: { title: '审批不受预算影响', type: '敏感发布', actionSummary: 'x', commitHash: SHA } })).status, 200);

    assert.equal((await srv.api('/api/v1/budget', { method: 'PUT', json: { dailyBudgetRmb: 0 } })).body.code, 40002);
    assert.equal((await srv.api('/api/v1/budget', { method: 'PUT', json: { dailyBudgetRmb: 200 } })).body.data.level, 'ok');
    assert.equal((await srv.api('/api/v1/tasks', { method: 'POST', json: { title: '调高预算后恢复' } })).status, 200);
  });
});

// ---------------------------------------------------------------- 关键流程（含存证核验）
for (const mode of ['demo', 'real'] as const) {
  test(`[${mode}] 关键流程：建目标 → 拆分确认 → 派发任务（Fake 运行）→ 审批 → 存证核验`, async () => {
    await withServer(mode === 'real' ? REAL_FAKE : {}, async (srv, projectId) => {
      const { goal, splitSuggestion } = (await srv.api('/api/v1/goals', {
        method: 'POST',
        json: { projectId, prompt: '整理 SSE 流式协议文档并补齐断网重连说明文档', divisionMode: 'auto', providerId: 'codex', model: 'gpt-5.3-codex' },
      })).body.data;
      const accepted = await srv.api(`/api/v1/goals/${goal.id}/split`, {
        method: 'POST',
        json: { decision: 'accept', suggestionId: splitSuggestion.id },
      });
      assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
      assert.equal(accepted.body.data.createdTaskIds.length, 3);
      const task = await srv.api('/api/v1/tasks', {
        method: 'POST',
        json: { title: '只读交付文档', goalId: goal.id },
      });
      assert.equal(task.status, 200, JSON.stringify(task.body));
      const taskId = task.body.data.id;
      const run = await runToEnd(srv, taskId);
      assert.equal(run.outcome, 'succeeded');
      assert.equal(run.goalId, goal.id);
      const a = (await srv.api('/api/v1/approvals', { method: 'POST', json: { title: '合并审批', type: '敏感发布', actionSummary: '合并', commitHash: SHA, taskId } })).body.data;
      assert.equal((await srv.api(`/api/v1/approvals/${a.id}/decision`, { method: 'POST', json: { decision: '已批准', expectedVersion: 1, commitHash: SHA } })).body.data.status, '已批准');
      const ev = (await srv.api(`/api/v1/evidence?taskId=${taskId}`)).body.data.items[0];
      assert.equal(ev.goalId, goal.id);
      const v = await srv.api(`/api/v1/evidence/${ev.id}/verify`, { method: 'PATCH', json: { status: '已核验', note: '哈希一致', confirm: true, expectedVersion: 1 } });
      assert.equal(v.body.data.status, '已核验');
      assert.equal(v.body.data.verifiedBy, 'local-user');
    });
  });
}
