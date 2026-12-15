import test from 'node:test';
import assert from 'node:assert/strict';
import { createRunsStore, type RunsStoreDeps, type RunsStoreOptions } from './runsStore';
import type { RunListItemDto, RunListQuery } from '../services/api/runsApi';
import { INITIAL_RUNS } from '../data/initialData';

const RUNNING = '\u8fd0\u884c\u4e2d';
const WAITING = '\u7b49\u5f85\u4e2d';

function runItem(id: string, overrides: Partial<RunListItemDto> = {}): RunListItemDto {
  return {
    id,
    taskId: `task-${id}`,
    goalId: null,
    adapterId: 'codex-cli',
    status: WAITING,
    outcome: null,
    failureReason: null,
    commit: 'abcdef0',
    priority: 0,
    exitCode: null,
    model: 'gpt-5',
    totalTokens: 1500,
    durationMs: 2500,
    cwd: 'C:\\work',
    willExecuteCommand: true,
    queuedAt: '2026-12-10T01:00:00.000Z',
    startedAt: null,
    endedAt: null,
    version: 1,
    queuePosition: null,
    branch: 'feat/run',
    taskTitle: `task ${id}`,
    executorName: 'Codex',
    inputTokens: 1000,
    outputTokens: 500,
    costRmb: 0.12,
    usageSource: 'gateway',
    ...overrides,
  };
}

type RealRunsApi = NonNullable<RunsStoreOptions['api']>;

function makeApi(calls: string[], overrides: Partial<RealRunsApi> = {}): RealRunsApi {
  return {
    listRuns: async (query: RunListQuery = {}) => {
      calls.push(`list:${query.page ?? 1}:${query.pageSize ?? 30}:${query.order}:${query.sort}`);
      return {
        items: [runItem('run-1', { status: RUNNING })],
        total: 1,
        page: 1,
        pageSize: 30,
        hasMore: false,
      };
    },
    getRun: async () => runItem('run-1', { status: RUNNING }),
    getRunSteps: async () => ({
      items: [
        {
          seq: 1,
          kind: 'command',
          title: 'step',
          status: 'completed',
          detail: {},
          itemId: null,
          sourceSequence: 1,
          command: 'npm test',
          startedAt: '2026-12-10T01:00:00.000Z',
          endedAt: '2026-12-10T01:00:01.000Z',
          durationMs: 1000,
        },
      ],
      total: 1,
      nextAfterSeq: 1,
      hasMore: false,
    }),
    getRunLogs: async () => [],
    getRunEvent: async (runId, sequence) => ({
      runId,
      sequence,
      type: 'item.completed',
      payload: {},
      receivedAt: 'now',
    }),
    terminateRun: async (runId) => {
      calls.push(`terminate:${runId}`);
      return runItem(runId, { status: RUNNING });
    },
    steerRun: async (runId) => {
      calls.push(`steer:${runId}`);
      return { runId, delivery: 'steer' };
    },
    cancelQueuedRun: async (runId) => {
      calls.push(`cancel:${runId}`);
      return {};
    },
    promoteQueuedRun: async (runId) => {
      calls.push(`promote:${runId}`);
      return {};
    },
    getRunCapabilities: async (adapterId) => ({
      adapterId,
      capabilityStatus: { steer: { status: 'verified' } },
    }),
    saveEvidence: async (runId, input) => {
      calls.push(`save-evidence:${runId}:${input.name}`);
      return {
        id: 'ev-1',
        name: input.name,
        type: input.type,
        status: 'saved',
        sha256: 'a'.repeat(64),
      };
    },
    ...overrides,
  };
}

function makeDeps() {
  const evidenceFiles: string[] = [];
  let refreshCount = 0;
  const deps: RunsStoreDeps = {
    isBudgetPaused: () => false,
    addToast: () => {},
    addEvidenceFile: (name) => {
      evidenceFiles.push(name);
      return 'evidence-local';
    },
    refreshEvidenceList: async () => {
      refreshCount += 1;
    },
    closeCreateWorkflowModal: () => {},
  };
  return {
    deps,
    evidenceFiles,
    refreshCount: () => refreshCount,
  };
}

async function waitFor(pred: () => boolean, timeoutMs = 2000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('demo default keeps INITIAL_RUNS and local evidence path', async () => {
  const calls: string[] = [];
  const { deps, evidenceFiles, refreshCount } = makeDeps();
  const store = createRunsStore(() => deps, {
    isRealMode: false,
    api: makeApi(calls),
  });

  assert.equal(store.getState().runs.length, INITIAL_RUNS.length);
  assert.equal(store.getState().activeRunId, INITIAL_RUNS[0].id);
  assert.equal(store.getState().runsLoaded, true);

  await store.getState().loadRuns();
  assert.deepEqual(calls, []);

  const run = store.getState().runs[0];
  const step = run.steps[0];
  await store.getState().saveRunStepAsEvidence(run.id, step.id);
  assert.equal(evidenceFiles.length, 1);
  assert.equal(refreshCount(), 0);
  assert.deepEqual(calls, []);
});

test('real mode keeps the same API requests', async () => {
  const calls: string[] = [];
  const { deps, evidenceFiles, refreshCount } = makeDeps();
  const store = createRunsStore(() => deps, {
    isRealMode: true,
    api: makeApi(calls),
  });

  assert.equal(store.getState().runs.length, 0);
  await store.getState().loadRuns();
  assert.deepEqual(calls, ['list:1:30:desc:queuedAt']);

  await store.getState().cancelQueuedRun('run-1');
  await store.getState().promoteQueuedRun('run-1');
  assert.ok(calls.includes('cancel:run-1'));
  assert.ok(calls.includes('promote:run-1'));

  await store.getState().loadRunSteps('run-1');
  await store.getState().saveRunStepAsEvidence('run-1', 'step-1');
  assert.equal(evidenceFiles.length, 0);
  assert.equal(refreshCount(), 1);
  assert.ok(calls.some((call) => call.startsWith('save-evidence:run-1:')));
});

test('demo with runs apiBacked override reads and writes through the API', async () => {
  const calls: string[] = [];
  const { deps, evidenceFiles, refreshCount } = makeDeps();
  const store = createRunsStore(() => deps, {
    isRealMode: false,
    apiBacked: true,
    api: makeApi(calls),
  });

  assert.equal(store.getState().runs.length, 0);
  assert.equal(store.getState().runsLoaded, false);

  await store.getState().loadRuns();
  assert.deepEqual(calls, ['list:1:30:desc:queuedAt']);
  assert.deepEqual(store.getState().runs.map((item) => item.id), ['run-1']);

  await store.getState().cancelQueuedRun('run-1');
  store.getState().terminateRun('run-1');
  await waitFor(() => calls.includes('terminate:run-1'));
  await store.getState().loadRunSteps('run-1');
  await store.getState().saveRunStepAsEvidence('run-1', 'step-1');

  assert.ok(calls.includes('cancel:run-1'));
  assert.ok(calls.includes('terminate:run-1'));
  assert.ok(calls.some((call) => call.startsWith('save-evidence:run-1:')));
  assert.equal(evidenceFiles.length, 0);
  assert.equal(refreshCount(), 1);
});
