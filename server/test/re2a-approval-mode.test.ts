import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { makeTempDir, removeTempDirWithRetry, startTestServer, type TestServer } from './helpers';

const REAL_FAKE = {
  NEXUS_DATA_MODE: 'real',
  NEXUS_FS_MODE: 'real',
  NEXUS_ADAPTER: 'fake',
} as const;

function initGitRepo(dir: string): string {
  execFileSync('git', ['init', '--quiet', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'RE-2a Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 're2a@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
}

async function openProject(srv: TestServer, dir: string): Promise<{ id: string; commit: string }> {
  const opened = await srv.api('/api/v1/projects/open', { method: 'POST', json: { path: dir } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return { id: opened.body.data.id, commit: opened.body.data.commit || '0000000' };
}

async function createGoal(
  srv: TestServer,
  projectId: string,
  extra: Record<string, unknown> = {}
): Promise<any> {
  const created = await srv.api('/api/v1/goals', {
    method: 'POST',
    json: {
      projectId,
      prompt: 'RE-2a 权限模式链路验证',
      divisionMode: 'single',
      providerId: 'fake',
      model: 'fake-model-v1',
      ...extra,
    },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  return created.body.data.goal;
}

async function waitFor<T>(fn: () => T | undefined, label: string, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = fn();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`等待超时：${label}`);
}

test('RE-2a 权限模式：POST 带 full_access → GET → PATCH on_request → 派发运行快照为 on_request', async () => {
  const repoDir = makeTempDir('re2a-approval-');
  const srv = await startTestServer(REAL_FAKE);
  try {
    initGitRepo(repoDir);
    const project = await openProject(srv, repoDir);

    const created = await createGoal(srv, project.id, { approvalMode: 'full_access' });
    assert.equal(created.approvalMode, 'full_access');
    assert.equal(created.version, 1);

    const fetched = await srv.api(`/api/v1/goals/${created.id}`);
    assert.equal(fetched.status, 200, JSON.stringify(fetched.body));
    assert.equal(fetched.body.data.approvalMode, 'full_access');

    const patched = await srv.api(`/api/v1/goals/${created.id}`, {
      method: 'PATCH',
      json: { approvalMode: 'on_request', expectedVersion: created.version },
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.data.approvalMode, 'on_request');
    assert.equal(patched.body.data.version, 2);
    assert.equal(
      srv.db!.prepare('SELECT approval_mode FROM goals WHERE id = ?').get<{ approval_mode: string }>(created.id)
        ?.approval_mode,
      'on_request'
    );

    const dispatched = await srv.api(`/api/v1/goals/${created.id}/dispatch`, {
      method: 'POST',
      json: { willExecuteCommand: false },
    });
    assert.equal(dispatched.status, 200, JSON.stringify(dispatched.body));
    const runId = dispatched.body.data.runId as string;
    assert.ok(runId);

    const snapshot = await waitFor(
      () => {
        const row = srv.db!
          .prepare('SELECT approval_mode FROM runs WHERE id = ?')
          .get<{ approval_mode: string | null }>(runId);
        return row && row.approval_mode !== null ? row : undefined;
      },
      '运行 approval_mode 快照'
    );
    assert.equal(snapshot.approval_mode, 'on_request');
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repoDir, 're2a-approval-mode.test');
  }
});

test('RE-2a 权限模式：POST 不传 approvalMode 默认 on_request', async () => {
  const repoDir = makeTempDir('re2a-default-');
  const srv = await startTestServer(REAL_FAKE);
  try {
    initGitRepo(repoDir);
    const project = await openProject(srv, repoDir);

    const created = await createGoal(srv, project.id);
    assert.equal(created.approvalMode, 'on_request');

    const fetched = await srv.api(`/api/v1/goals/${created.id}`);
    assert.equal(fetched.body.data.approvalMode, 'on_request');
    assert.equal(
      srv.db!.prepare('SELECT approval_mode FROM goals WHERE id = ?').get<{ approval_mode: string }>(created.id)
        ?.approval_mode,
      'on_request'
    );
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repoDir, 're2a-default.test');
  }
});

test('RE-2a 权限模式：POST / PATCH 非法值返回 40002', async () => {
  const repoDir = makeTempDir('re2a-invalid-');
  const srv = await startTestServer(REAL_FAKE);
  try {
    initGitRepo(repoDir);
    const project = await openProject(srv, repoDir);

    const badCreate = await srv.api('/api/v1/goals', {
      method: 'POST',
      json: {
        projectId: project.id,
        prompt: 'RE-2a 非法权限模式',
        divisionMode: 'single',
        providerId: 'fake',
        model: 'fake-model-v1',
        approvalMode: 'always_allow',
      },
    });
    assert.equal(badCreate.status, 422, JSON.stringify(badCreate.body));
    assert.equal(badCreate.body.code, ApiStatusCode.VALIDATION_FAILED);
    assert.equal(badCreate.body.errors?.[0]?.field, 'approvalMode');

    const goal = await createGoal(srv, project.id);
    const badPatch = await srv.api(`/api/v1/goals/${goal.id}`, {
      method: 'PATCH',
      json: { approvalMode: 'always_allow', expectedVersion: goal.version },
    });
    assert.equal(badPatch.status, 422, JSON.stringify(badPatch.body));
    assert.equal(badPatch.body.code, ApiStatusCode.VALIDATION_FAILED);
    assert.equal(badPatch.body.errors?.[0]?.field, 'approvalMode');
    assert.equal(
      srv.db!.prepare('SELECT approval_mode FROM goals WHERE id = ?').get<{ approval_mode: string }>(goal.id)
        ?.approval_mode,
      'on_request'
    );
  } finally {
    await srv.close();
    await removeTempDirWithRetry(repoDir, 're2a-invalid.test');
  }
});
