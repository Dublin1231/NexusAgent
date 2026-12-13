import test from 'node:test';
import assert from 'node:assert/strict';
import { createRunsStore, type RunsStoreDeps, type RunsStoreOptions } from './runsStore';
import { runsApi, type RunListItemDto } from '../services/api/runsApi';
import { INITIAL_RUNS } from '../data/initialData';

function runItem(id: string, overrides: Partial<RunListItemDto> = {}): RunListItemDto {
  return {
    id,
    taskId: `task-${id}`,
    goalId: null,
    adapterId: 'codex-cli',
    status: '等待中',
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
    queuePosition: 2,
    branch: 'feat/run',
    taskTitle: `任务 ${id}`,
    executorName: 'Codex',
    inputTokens: 1000,
    outputTokens: 500,
    costRmb: 0.12,
    usageSource: 'gateway',
    ...overrides,
  };
}

function makeDeps() {
  const toasts: Array<{ title: string; desc?: string; type?: string }> = [];
  const deps: RunsStoreDeps = {
    isBudgetPaused: () => false,
    addToast: (title, desc, type) => toasts.push({ title, desc, type }),
    addEvidenceFile: () => 'evidence-1',
    closeCreateWorkflowModal: () => {},
  };
  return { deps, toasts };
}

type RealRunsApi = NonNullable<RunsStoreOptions['api']>;

function makeRealApi(overrides: Partial<RealRunsApi> = {}): RealRunsApi {
  return {
    listRuns: async () => ({
      items: [runItem('run-1', { status: '运行中', queuePosition: null })],
      total: 1,
      page: 1,
      pageSize: 30,
      hasMore: false,
    }),
    getRun: async () => ({ ...runItem('run-1'), status: '运行中', queuePosition: null }),
    getRunSteps: async () => ({ items: [], total: 0, nextAfterSeq: 0, hasMore: false }),
    getRunLogs: async () => [],
    getRunEvent: async (runId, sequence) => ({
      runId,
      sequence,
      type: 'item.completed',
      payload: {},
      receivedAt: 'now',
    }),
    terminateRun: async () => runItem('run-1'),
    steerRun: async (runId) => ({ runId, delivery: 'steer' }),
    cancelQueuedRun: async () => ({}),
    promoteQueuedRun: async () => ({}),
    getRunCapabilities: async (adapterId) => ({
      adapterId,
      capabilityStatus: { steer: { status: 'verified' } },
    }),
    saveEvidence: async () => {
      throw new Error('运行不存在');
    },
    ...overrides,
  };
}

async function waitFor(pred: () => boolean, timeoutMs = 2000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('等待条件超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('real 模式：分页列表、步骤游标、事件、日志与能力门禁数据', async () => {
  const { deps, toasts } = makeDeps();
  let listPage = 0;
  let stepPage = 0;
  const calls: string[] = [];
  const store = createRunsStore(
    () => deps,
    {
      isRealMode: true,
      api: {
        listRuns: async (query) => {
          listPage += 1;
          calls.push(`list:${query?.page ?? 1}:${query?.pageSize ?? 30}`);
          return listPage === 1
            ? { items: [runItem('run-1'), runItem('run-2')], total: 3, page: 1, pageSize: 30, hasMore: true }
            : { items: [runItem('run-3')], total: 3, page: 2, pageSize: 30, hasMore: false };
        },
        getRun: async (runId) => ({
          ...runItem(runId),
          status: '运行中',
          queuePosition: null,
          cwd: 'C:\\work',
        }),
        getRunSteps: async (runId, query) => {
          stepPage += 1;
          calls.push(`steps:${runId}:${query?.afterSeq ?? 0}:${query?.q ?? ''}`);
          return stepPage === 1
            ? {
                items: [
                  {
                    seq: 1,
                    kind: 'command',
                    title: '执行测试',
                    status: 'completed',
                    detail: { command: 'npm test' },
                    itemId: 'item-1',
                    sourceSequence: 9,
                    command: 'npm test',
                    startedAt: '2026-12-10T01:00:00.000Z',
                    endedAt: '2026-12-10T01:00:02.000Z',
                    durationMs: 2000,
                  },
                ],
                total: 2,
                nextAfterSeq: 1,
                hasMore: true,
              }
            : {
                items: [
                  {
                    seq: 2,
                    kind: 'tool',
                    title: '读取文件',
                    status: 'completed',
                    detail: { description: '读取 AGENTS.md' },
                    itemId: 'item-2',
                    sourceSequence: 10,
                    command: null,
                    startedAt: '2026-12-10T01:00:03.000Z',
                    endedAt: '2026-12-10T01:00:03.500Z',
                    durationMs: 500,
                  },
                ],
                total: 2,
                nextAfterSeq: 2,
                hasMore: false,
              };
        },
        getRunLogs: async (_runId, afterSeq) => [
          {
            seq: (afterSeq ?? 0) + 1,
            stream: 'stdout',
            chunk: 'line',
            byteLength: 4,
            itemId: null,
            firstEventAt: '2026-12-10T01:00:00.000Z',
            flushedAt: '2026-12-10T01:00:01.000Z',
          },
        ],
        getRunEvent: async (runId, sequence) => ({
          runId,
          sequence,
          type: 'item.completed',
          payload: { item: { command: 'npm test' } },
          receivedAt: '2026-12-10T01:00:02.000Z',
        }),
        terminateRun: async () => runItem('run-1'),
        cancelQueuedRun: async () => ({}),
        promoteQueuedRun: async () => ({}),
        getRunCapabilities: async (adapterId) => ({
          adapterId,
          capabilityStatus: { steer: { status: 'verified', note: 'ok' } },
        }),
        saveEvidence: async (_runId, input) => ({
          id: 'ev-1',
          name: input.name,
          type: input.type,
          status: '待归档',
          sha256: 'a'.repeat(64),
        }),
      },
    }
  );

  assert.equal(store.getState().runs.length, 0);
  await store.getState().loadRuns();
  assert.deepEqual(store.getState().runs.map((run) => run.id), ['run-1', 'run-2']);
  assert.equal(store.getState().runsTotal, 3);
  assert.equal(store.getState().activeRunId, 'run-1');

  await store.getState().loadRuns({ append: true });
  assert.equal(store.getState().runs.length, 3);
  assert.equal(store.getState().runsHasMore, false);

  await store.getState().loadRunSteps('run-1', { q: 'npm' });
  let run = store.getState().runs.find((item) => item.id === 'run-1')!;
  assert.equal(run.steps.length, 1);
  assert.equal(run.stepsHasMore, true);
  assert.equal(run.stepsQuery, 'npm');

  await store.getState().loadRunSteps('run-1', { append: true });
  run = store.getState().runs.find((item) => item.id === 'run-1')!;
  assert.equal(run.steps.length, 2);
  assert.equal(run.stepsHasMore, false);
  assert.equal(run.toolCallCount, 1);
  assert.ok(calls.includes('steps:run-1:1:npm'));

  await store.getState().loadRunEvent('run-1', 'step-1');
  run = store.getState().runs.find((item) => item.id === 'run-1')!;
  assert.equal(run.steps[0].rawEvent?.sequence, 9);

  await store.getState().loadRunLogs('run-1');
  await store.getState().loadRunLogs('run-1', { append: true });
  run = store.getState().runs.find((item) => item.id === 'run-1')!;
  assert.equal(run.logs.length, 2);
  assert.equal(run.logsNextAfterSeq, 2);

  await store.getState().loadRunCapabilities('run-1');
  run = store.getState().runs.find((item) => item.id === 'run-1')!;
  assert.equal(run.steerCapability.status, 'verified');

  await store.getState().cancelQueuedRun('run-1');
  await store.getState().promoteQueuedRun('run-1');
  assert.ok(toasts.some((toast) => toast.title === '已取消排队'));
  assert.ok(toasts.some((toast) => toast.title === '已提到队首'));

});

test('real 模式：steer 调用真实接口，成功后刷新运行详情与步骤', async () => {
  const { deps, toasts } = makeDeps();
  const calls: string[] = [];
  let listCalls = 0;
  const store = createRunsStore(() => deps, {
    isRealMode: true,
    api: makeRealApi({
      listRuns: async () => {
        listCalls += 1;
        return {
          items: [runItem('run-1', { status: '运行中', queuePosition: null })],
          total: 1,
          page: 1,
          pageSize: 30,
          hasMore: false,
        };
      },
      steerRun: async (runId, instruction) => {
        calls.push(`steer:${runId}:${instruction}`);
        return { runId, delivery: 'steer' };
      },
      getRunSteps: async () => {
        calls.push('getRunSteps');
        return {
          items: [
            {
              seq: 1,
              kind: 'message',
              title: '动态指令注入',
              status: 'completed',
              detail: {},
              itemId: null,
              sourceSequence: 1,
              command: null,
              startedAt: '2026-12-10T01:00:00.000Z',
              endedAt: '2026-12-10T01:00:01.000Z',
              durationMs: 1000,
            },
          ],
          total: 1,
          nextAfterSeq: 1,
          hasMore: false,
        };
      },
    }),
  });
  await store.getState().loadRuns();
  await store.getState().loadRunCapabilities('run-1');
  const listCallsBefore = listCalls;
  store.getState().sendRunInstruction('run-1', '  只跑单测  ');
  await waitFor(() => calls.includes('getRunSteps'));
  assert.deepEqual(calls.slice(0, 1), ['steer:run-1:只跑单测']);
  assert.ok(listCalls > listCallsBefore, '成功后刷新运行详情');
  assert.equal(store.getState().runs[0].steps.length, 1);
  assert.ok(toasts.some((toast) => toast.title === '指令已下发至沙箱'));
});

test('real 模式：steer 失败透传服务端错误原文并提示 danger', async () => {
  const { deps, toasts } = makeDeps();
  let listCalls = 0;
  const store = createRunsStore(() => deps, {
    isRealMode: true,
    api: makeRealApi({
      listRuns: async () => {
        listCalls += 1;
        return {
          items: [runItem('run-1', { status: '运行中', queuePosition: null })],
          total: 1,
          page: 1,
          pageSize: 30,
          hasMore: false,
        };
      },
      steerRun: async () => {
        throw { status: 409, code: 40003, message: '运行状态不允许从「已完成」变为「追加指令」' };
      },
    }),
  });
  await store.getState().loadRuns();
  await store.getState().loadRunCapabilities('run-1');
  const listCallsBefore = listCalls;
  store.getState().sendRunInstruction('run-1', '继续');
  await waitFor(() => toasts.some((toast) => toast.title === '下发干预指令失败'));
  const failure = toasts.find((toast) => toast.title === '下发干预指令失败');
  assert.equal(failure?.desc, '运行状态不允许从「已完成」变为「追加指令」');
  assert.equal(failure?.type, 'danger');
  assert.equal(listCalls, listCallsBefore, '失败后不刷新运行详情');
});

test('real 模式：同一 run 的 steer 请求在返回前不重复提交', async () => {
  const { deps, toasts } = makeDeps();
  let count = 0;
  let release!: (value: { runId: string; delivery: 'steer' }) => void;
  const pending = new Promise<{ runId: string; delivery: 'steer' }>((resolve) => {
    release = resolve;
  });
  const store = createRunsStore(() => deps, {
    isRealMode: true,
    api: makeRealApi({
      steerRun: async () => {
        count += 1;
        return pending;
      },
    }),
  });
  await store.getState().loadRuns();
  await store.getState().loadRunCapabilities('run-1');
  store.getState().sendRunInstruction('run-1', '第一条');
  store.getState().sendRunInstruction('run-1', '第二条');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(count, 1, '在途请求期间不得重复提交');
  release({ runId: 'run-1', delivery: 'steer' });
  await waitFor(() => toasts.some((toast) => toast.title === '指令已下发至沙箱'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  store.getState().sendRunInstruction('run-1', '第三条');
  await waitFor(() => count === 2);
});

test('demo 模式：steer 只在本地追加步骤，不调用接口', () => {
  const { deps } = makeDeps();
  const calls: string[] = [];
  const store = createRunsStore(() => deps, {
    isRealMode: false,
    api: makeRealApi({
      steerRun: async (runId) => {
        calls.push(`steer:${runId}`);
        return { runId, delivery: 'steer' };
      },
    }),
  });
  const before = store.getState().runs[0].steps.length;
  store.getState().sendRunInstruction(INITIAL_RUNS[0].id, '继续执行');
  assert.deepEqual(calls, []);
  assert.equal(store.getState().runs[0].steps.length, before + 1);
});

test('real 模式：步骤存证失败保留服务端错误并提示 danger', async () => {
  const { deps, toasts } = makeDeps();
  const store = createRunsStore(
    () => deps,
    {
      isRealMode: true,
      api: {
        listRuns: async () => ({
          items: [runItem('run-1')],
          total: 1,
          page: 1,
          pageSize: 30,
          hasMore: false,
        }),
        getRun: async () => runItem('run-1'),
        getRunSteps: async () => ({
          items: [
            {
              seq: 1,
              kind: 'command',
              title: '执行测试',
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
        terminateRun: async () => runItem('run-1'),
        cancelQueuedRun: async () => ({}),
        promoteQueuedRun: async () => ({}),
        getRunCapabilities: async (adapterId) => ({ adapterId }),
        saveEvidence: async () => {
          throw new Error('运行不存在');
        },
      },
    }
  );
  await store.getState().loadRuns();
  await store.getState().loadRunSteps('run-1');
  await store.getState().saveRunStepAsEvidence('run-1', 'step-1');
  assert.ok(
    toasts.some(
      (toast) =>
        toast.title === '步骤存证保存失败' &&
        toast.desc === '运行不存在' &&
        toast.type === 'danger'
    )
  );
});

test('real 模式：连续搜索时只应用最后一次步骤游标请求', async () => {
  const { deps } = makeDeps();
  const pending = new Map<
    string,
    (value: Awaited<ReturnType<typeof runsApi.getRunSteps>>) => void
  >();
  const store = createRunsStore(
    () => deps,
    {
      isRealMode: true,
      api: {
        listRuns: async () => ({
          items: [runItem('run-1', { status: '运行中', queuePosition: null })],
          total: 1,
          page: 1,
          pageSize: 30,
          hasMore: false,
        }),
        getRun: async () => ({ ...runItem('run-1'), status: '运行中', queuePosition: null }),
        getRunSteps: (_runId, query) =>
          new Promise((resolve) => {
            pending.set(query?.q ?? '', resolve);
          }),
        getRunLogs: async () => [],
        getRunEvent: async (runId, sequence) => ({
          runId,
          sequence,
          type: 'item.completed',
          payload: {},
          receivedAt: 'now',
        }),
        terminateRun: async () => runItem('run-1'),
        cancelQueuedRun: async () => ({}),
        promoteQueuedRun: async () => ({}),
        getRunCapabilities: async (adapterId) => ({ adapterId }),
        saveEvidence: async (runId, input) => ({
          id: 'ev-1',
          name: input.name,
          type: input.type,
          status: '待归档',
          sha256: 'a'.repeat(64),
        }),
      },
    }
  );
  await store.getState().loadRuns();
  const first = store.getState().loadRunSteps('run-1', { q: 'first' });
  const second = store.getState().loadRunSteps('run-1', { q: 'second' });
  pending.get('second')!({
    items: [
      {
        seq: 2,
        kind: 'message',
        title: 'second',
        status: 'completed',
        detail: {},
        itemId: null,
        sourceSequence: 2,
        command: null,
        startedAt: '2026-12-10T01:00:00.000Z',
        endedAt: '2026-12-10T01:00:01.000Z',
        durationMs: 1000,
      },
    ],
    total: 1,
    nextAfterSeq: 2,
    hasMore: false,
  });
  await second;
  pending.get('first')!({
    items: [
      {
        seq: 1,
        kind: 'message',
        title: 'first',
        status: 'completed',
        detail: {},
        itemId: null,
        sourceSequence: 1,
        command: null,
        startedAt: '2026-12-10T01:00:00.000Z',
        endedAt: '2026-12-10T01:00:01.000Z',
        durationMs: 1000,
      },
    ],
    total: 1,
    nextAfterSeq: 1,
    hasMore: false,
  });
  await first;

  const run = store.getState().runs[0];
  assert.equal(run.steps.length, 1);
  assert.equal(run.steps[0].title, 'second');
  assert.equal(run.stepsQuery, 'second');
});

test('demo 模式保留原有初始运行与暂停行为', () => {
  const { deps } = makeDeps();
  const store = createRunsStore(() => deps, { isRealMode: false });
  assert.equal(store.getState().runs.length, INITIAL_RUNS.length);
  assert.equal(store.getState().activeRunId, INITIAL_RUNS[0].id);
  store.getState().togglePauseRun(INITIAL_RUNS[0].id);
  assert.equal(store.getState().runs[0].status, '等待中');
});
