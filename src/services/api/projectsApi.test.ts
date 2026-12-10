import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectItem } from '../../types/platform';
import { projectsApi } from './projectsApi';

const project: ProjectItem = {
  id: 'proj/demo',
  name: 'demo',
  status: '正常运行',
  branch: 'main',
  commit: 'abc123',
  candidateBranch: 'main',
  candidateCommit: 'abc123',
  updatedAt: '2026-12-10T10:00:00.000Z',
  directory: 'H:/demo',
  directory_path: 'H:/demo',
  isGit: true,
  lastOpenedAt: '2026-12-10T10:00:00.000Z',
  dirty: false,
};

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ code: 0, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

test('projectsApi：列表、打开、刷新、归档使用项目接口', async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string; body?: string }[] = [];
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (url.endsWith('/archive')) return jsonResponse({ id: project.id, archivedAt: '2026-12-10T11:00:00.000Z' });
    if (url.endsWith('/refresh')) return jsonResponse({ ...project, dirty: true });
    if (url.endsWith('/open')) {
      return jsonResponse({
        ...project,
        path: project.directory,
        directory_path: project.directory,
        project,
        isDemoData: false,
      });
    }
    return jsonResponse([project]);
  }) as typeof fetch;

  try {
    assert.deepEqual(await projectsApi.listProjects(), [project]);

    const opened = await projectsApi.openProject(project.directory);
    assert.equal(opened.project.id, project.id);

    const refreshed = await projectsApi.refreshProject(project.id);
    assert.equal(refreshed.dirty, true);

    const archived = await projectsApi.archiveProject(project.id);
    assert.equal(archived.id, project.id);

    assert.deepEqual(calls, [
      { url: '/api/v1/projects', method: 'GET', body: undefined },
      {
        url: '/api/v1/projects/open',
        method: 'POST',
        body: JSON.stringify({ path: project.directory }),
      },
      {
        url: '/api/v1/projects/proj%2Fdemo/refresh',
        method: 'POST',
        body: undefined,
      },
      {
        url: '/api/v1/projects/proj%2Fdemo/archive',
        method: 'POST',
        body: undefined,
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
