import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { startTestServer, makeTempDir, removeTempDirWithRetry, TEST_TOKEN } from './helpers';
import { INITIAL_PROJECTS } from '../../src/data/initialData';

test('demo 模式：bootstrap 返回种子数据，fs/projects 行为与迁移前一致', async () => {
  const srv = await startTestServer();
  try {
    const health = await srv.api('/api/health');
    assert.equal(health.body.ok, true);
    assert.equal(health.body.mode, 'demo');
    assert.equal(health.body.dataMode, 'demo');
    assert.ok(['better-sqlite3', 'node:sqlite'].includes(health.body.sqliteDriver));

    const boot = await srv.api('/api/v1/bootstrap');
    assert.equal(boot.body.code, 0);
    assert.equal(boot.body.data.projects.length, INITIAL_PROJECTS.length);

    const list = await srv.api('/api/v1/fs/list?path=' + encodeURIComponent('/Users/alex/Projects'));
    assert.equal(list.status, 200);
    assert.equal(list.body.data.isDemoData, true);

    const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: '/workspace' } });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.equal(opened.body.data.isDemoData, true);

    const bad = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: 'relative/dir' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 40002);

    // 旧的 demo 接口仍然挂载（steer 只回显）
    const steer = await srv.api('/api/v1/runs/run-1/steer', { method: 'POST', json: {} });
    assert.equal(steer.status, 422);
  } finally {
    await srv.close();
  }
});

test('demo 模式：/api/v1 与 /api/gemini 缺 token 返回 401，跨源返回 403', async () => {
  const srv = await startTestServer();
  try {
    const noToken = await fetch(srv.baseUrl + '/api/v1/fs/list?path=/workspace');
    assert.equal(noToken.status, 401);
    for (const p of ['/api/v1/bootstrap', '/api/v1/goals']) {
      assert.equal((await fetch(srv.baseUrl + p)).status, 401, p);
    }
    const gemini = await fetch(srv.baseUrl + '/api/gemini/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'hi' }),
    });
    assert.equal(gemini.status, 401);
    const cross = await fetch(srv.baseUrl + '/api/v1/fs/list?path=/workspace', {
      headers: { 'x-nexus-local-token': TEST_TOKEN, origin: 'http://evil.example' },
    });
    assert.equal(cross.status, 403);
  } finally {
    await srv.close();
  }
});

test('real 模式：不夹带演示数据，打开真实目录后落库并可重启读取', async () => {
  const projectDir = makeTempDir('nexus-proj-');
  const env = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };
  const srv = await startTestServer(env);
  try {
    const boot = await srv.api('/api/v1/bootstrap');
    assert.equal(boot.body.code, 0);
    assert.equal(boot.body.data.dataMode, 'real');
    for (const key of ['projects', 'conversations', 'tasks', 'evidenceFiles', 'runs', 'approvals', 'agents']) {
      assert.deepEqual(boot.body.data[key], [], `${key} 应为空`);
    }
    const seedIds = new Set(INITIAL_PROJECTS.map((p) => p.id));

    const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: projectDir } });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.equal(opened.body.data.isDemoData, false);
    assert.equal(opened.body.data.isGit, false);
    const id = opened.body.data.id;

    const again = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: projectDir } });
    assert.equal(again.body.data.id, id, '同一目录重复打开返回同一项目');

    const list = await srv.api('/api/v1/projects');
    assert.equal(list.body.data.length, 1);
    assert.ok(!seedIds.has(list.body.data[0].id));

    const events = srv.db!
      .prepare('SELECT sequence, event_type, actor_type FROM project_state_events WHERE aggregate_id = ?')
      .all(id);
    assert.deepEqual(
      events.map((row) => ({ ...row })),
      [{ sequence: 1, event_type: 'project.opened', actor_type: 'USER' }]
    );

    const missing = await srv.api('/api/v1/projects/open', {
      method: 'POST',
      json: { path: path.join(projectDir, 'does-not-exist') },
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 40400);
  } finally {
    await srv.close();
  }
  await removeTempDirWithRetry(projectDir, 'projectsApi.test');
});

test('real 模式：/api/v1 全部接口都要求 token，未实现接口返回 404 包络', async () => {
  const srv = await startTestServer({ NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' });
  try {
    for (const p of ['/api/v1/bootstrap', '/api/v1/projects', '/api/v1/contracts']) {
      const r = await fetch(srv.baseUrl + p);
      assert.equal(r.status, 401, p);
    }
    const legacy = await srv.api('/api/v1/runs/run-1/steer', { method: 'POST', json: { instruction: 'x' } });
    assert.equal(legacy.status, 404);
    assert.equal(legacy.body.code, 40400);
    const badJson = await srv.api('/api/v1/projects/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.code, 40001);
  } finally {
    await srv.close();
  }
});
