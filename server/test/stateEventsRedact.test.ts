import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'child_process';
import { openDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { appendStateEvent, redactPayload, redactText } from '../events/stateEvents';
import { redact as loggingRedact, redactText as loggingRedactText } from '../logging';
import { sha256Hex } from '../services/evidenceService';
import { makeTempDir, removeTempDirWithRetry, startTestServer } from './helpers';

test('BE-308b redactText：复用 logging 规则，覆盖短 sk- key、前缀保留与普通文本不误伤', () => {
  const input = [
    'short=sk-xxx',
    'medium=sk-12345',
    'ant=sk-ant-api03-secret999',
    'auth=Bearer my.jwt.token',
    'url=https://example.com/v1?key=qSecret1&token=qTok2&page=1',
    'safe=task-123 skeleton totalTokens=1200 apiKeyLast4=9x2f',
  ].join(' | ');

  const out = redactText(input);
  assert.equal(out, loggingRedactText(input));
  assert.ok(!out.includes('sk-xxx'), out);
  assert.ok(!out.includes('sk-12345'), out);
  assert.ok(!out.includes('secret999'), out);
  assert.ok(!out.includes('my.jwt.token'), out);
  assert.ok(!out.includes('qSecret1'), out);
  assert.ok(!out.includes('qTok2'), out);

  assert.ok(out.includes('short=sk-****'), out);
  assert.ok(out.includes('medium=sk-****'), out);
  assert.ok(out.includes('ant=sk-ant-****'), out);
  assert.ok(out.includes('Bearer ****'), out);
  assert.ok(out.includes('key=****'), out);
  assert.ok(out.includes('token=****'), out);
  assert.ok(out.includes('task-123'), out);
  assert.ok(out.includes('skeleton'), out);
  assert.ok(out.includes('totalTokens=1200'), out);
  assert.ok(out.includes('apiKeyLast4=9x2f'), out);
  assert.equal(redactText(out), out, 'redactText 应保持幂等');
});

test('BE-308b redactPayload：覆盖短 key、嵌套对象数组、非敏感字段内联密钥与计数豁免，且不修改入参', () => {
  const input = {
    shortKey: 'sk-xxx',
    apiKey: 'sk-ant-abc123',
    apiKeyLast4: 'c123',
    totalTokens: 2048,
    usage: { input_tokens: 1000, tokenCount: 2048 },
    nested: {
      detail: '使用 sk-xxx 与 Bearer tok-999 调用失败',
      items: ['sk-item1', { secret: 'sec-val', ok: 'task-123' }, ['sk-deep2', { token: 't2' }]],
    },
  };

  const out = redactPayload(input);
  assert.deepEqual(out, loggingRedact(input));
  assert.deepEqual(out, {
    shortKey: 'sk-****',
    apiKey: 'sk-ant-****',
    apiKeyLast4: 'c123',
    totalTokens: 2048,
    usage: { input_tokens: 1000, tokenCount: 2048 },
    nested: {
      detail: '使用 sk-**** 与 Bearer **** 调用失败',
      items: ['sk-****', { secret: '****', ok: 'task-123' }, ['sk-****', { token: '****' }]],
    },
  });

  // 入参未被原地修改
  assert.equal(input.shortKey, 'sk-xxx');
  assert.equal(input.apiKey, 'sk-ant-abc123');
  assert.equal(input.nested.detail, '使用 sk-xxx 与 Bearer tok-999 调用失败');
});

test('BE-308b redactPayload：Error（message/stack/cause/自定义字段）与循环引用不溢出且正确脱敏', () => {
  const rootCause = new Error('cause leaked Bearer cause-tok-888');
  const err = new Error('failed with sk-xxx and sk-proj-987654') as Error & {
    cause?: unknown;
    apiKey?: string;
    code?: string;
  };
  err.cause = rootCause;
  err.apiKey = 'sk-ant-err-456';
  err.code = 'E_UPSTREAM';

  const cyclic: Record<string, unknown> = {
    note: 'see sk-xxx',
    err,
    arr: [] as unknown[],
  };
  cyclic.self = cyclic;
  (cyclic.arr as unknown[]).push(cyclic, 'sk-arr-1');

  const shared = { password: 'pw-shared' };
  cyclic.ref1 = shared;
  cyclic.ref2 = shared;

  const out = redactPayload(cyclic) as Record<string, unknown>;
  assert.equal(out.note, 'see sk-****');
  assert.equal(out.self, '[Circular]');
  assert.deepEqual(out.arr, ['[Circular]', 'sk-****']);
  assert.deepEqual(out.ref1, { password: '****' });
  assert.deepEqual(out.ref2, { password: '****' });

  const outErr = out.err as Record<string, unknown>;
  assert.equal(outErr.name, 'Error');
  assert.equal(outErr.message, 'failed with sk-**** and sk-proj-****');
  assert.equal(outErr.apiKey, 'sk-ant-****');
  assert.equal(outErr.code, 'E_UPSTREAM');
  assert.equal(typeof outErr.stack, 'string');
  assert.ok(!String(outErr.stack).includes('sk-xxx'));
  assert.ok(!String(outErr.stack).includes('sk-proj-987654'));

  const outCause = outErr.cause as Record<string, unknown>;
  assert.equal(outCause.name, 'Error');
  assert.equal(outCause.message, 'cause leaked Bearer ****');
  assert.ok(!String(outCause.stack ?? '').includes('cause-tok-888'));
});

test('BE-308b appendStateEvent：含短 key / Error / 循环引用 payload 可正常序列化落库且脱敏', async () => {
  const dir = makeTempDir('nexus-state-redact-');
  const db = openDatabase(path.join(dir, 'test.db'));
  try {
    runMigrations(db);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch, candidate_commit, created_at, updated_at)
       VALUES ('proj-redact-1', 'proj', '/repo', 1, 'main', 'abc123', 'main', 'abc123', ?, ?)`
    ).run(now, now);

    const err = new Error('boom sk-xxx');
    const payload: Record<string, unknown> = {
      err,
      token: 'secret-tok',
      totalTokens: 321,
      nested: [{ detail: 'use sk-abc123' }],
    };
    payload.self = payload;

    const seq = appendStateEvent(db, 'project_state_events', {
      aggregateId: 'proj-redact-1',
      eventType: 'project.updated',
      actorType: 'SYSTEM',
      actorId: 'system',
      payload,
    });
    assert.equal(seq, 1);

    const row = db
      .prepare('SELECT payload_json FROM project_state_events WHERE aggregate_id = ? AND sequence = ?')
      .get<{ payload_json: string }>('proj-redact-1', 1);
    assert.ok(row);
    assert.ok(!row.payload_json.includes('sk-xxx'));
    assert.ok(!row.payload_json.includes('sk-abc123'));
    assert.ok(!row.payload_json.includes('secret-tok'));

    const parsed = JSON.parse(row.payload_json) as Record<string, unknown>;
    assert.equal(parsed.token, '****');
    assert.equal(parsed.totalTokens, 321);
    assert.equal(parsed.self, '[Circular]');
    assert.deepEqual(parsed.nested, [{ detail: 'use sk-****' }]);
    assert.equal((parsed.err as Record<string, unknown>).message, 'boom sk-****');
  } finally {
    db.close();
    await removeTempDirWithRetry(dir, 'stateEventsRedact.test');
  }
});

test('BE-308b 存证哈希：含短 key 存证按脱敏后内容计算 SHA-256，可重新核验与幂等重放', async () => {
  const dir = makeTempDir('nexus-ev-redact-');
  const srv = await startTestServer({ NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real', NEXUS_ADAPTER: 'fake' });
  try {
    execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
    execFileSync('git', ['-C', dir, 'config', 'user.name', 'State Events Test'], { stdio: 'ignore' });
    execFileSync('git', ['-C', dir, 'config', 'user.email', 'state@example.invalid'], { stdio: 'ignore' });
    execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
    const project = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
    assert.equal(project.status, 200, JSON.stringify(project.body));
    const goal = await srv.api('/api/v1/goals', {
      method: 'POST',
      json: {
        projectId: project.body.data.id,
        prompt: '只读存证脱敏核验文档',
        divisionMode: 'single',
        providerId: 'codex',
        model: 'gpt-5.3-codex',
      },
    });
    assert.equal(goal.status, 200, JSON.stringify(goal.body));
    const task = { id: goal.body.data.goal.goalTaskIds[0] };
    const commit = execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
    const runRes = await srv.api('/api/v1/runs', { method: 'POST', json: { taskId: task.id, commit } });
    assert.equal(runRes.status, 200);
    await srv.runs.waitFor(runRes.body.data.id);

    const rawContent = '日志片段：key=sk-xxx token=tok123\nAuthorization: Bearer jwt-secret';
    const expectedRedacted = redactText(rawContent);
    assert.ok(!expectedRedacted.includes('sk-xxx'));
    assert.ok(expectedRedacted.includes('sk-****'));

    const created = await srv.api('/api/v1/evidence', {
      method: 'POST',
      json: {
        taskId: task.id,
        runId: runRes.body.data.id,
        name: 'short-key-evidence.txt',
        type: '运行报告',
        content: rawContent,
      },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.data.previewContent, expectedRedacted);
    assert.equal(created.body.data.hash, sha256Hex(expectedRedacted));

    // 传入脱敏后内容对应的 clientHash 也可通过校验并幂等重放
    const replayed = await srv.api('/api/v1/evidence', {
      method: 'POST',
      json: {
        taskId: task.id,
        runId: runRes.body.data.id,
        name: 'short-key-evidence.txt',
        type: '运行报告',
        content: rawContent,
        clientHash: sha256Hex(expectedRedacted),
      },
    });
    assert.equal(replayed.status, 200);
    assert.equal(replayed.body.message, 'OK (replayed)');
    assert.equal(replayed.body.data.id, created.body.data.id);

    // 核验阶段基于落库脱敏正文重新计算 SHA-256 应一致通过
    const verified = await srv.api(`/api/v1/evidence/${created.body.data.id}/verify`, {
      method: 'PATCH',
      json: { status: '已核验', note: '脱敏后哈希核验一致', confirm: true, expectedVersion: 1 },
    });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.equal(verified.body.data.status, '已核验');
    assert.equal(verified.body.data.integrityChecked, true);
  } finally {
    await srv.close();
    await removeTempDirWithRetry(dir, 'stateEventsRedact.ev');
  }
});
