import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH,
  resolveRightPanelLayout,
} from './sidebarHelpers';
import {
  TasksPanelState,
  buildTaskDependencyLayers,
  buildTaskProgress,
  closeTasksPanelTab,
  deriveTaskCommits,
  deriveTaskDeliverables,
  deriveTaskLogs,
  formatElapsedMs,
  formatTaskCommitsBoundary,
  formatTaskProgress,
  getTaskStateAction,
  openTasksPanelTab,
  searchTasksItems,
} from './tasksPanelHelpers';
import { INITIAL_EVIDENCE_FILES, INITIAL_RUNS, INITIAL_TASKS } from '../data/initialData';

test('resolveRightPanelLayout keeps Tasks/Evidence pages side-by-side at >=760px with 480px min main width', () => {
  // 1280px viewport (workspace 1216, left 248): 968 >= 480 + 420 => split with full 420px panel & left open
  assert.deepEqual(
    resolveRightPanelLayout({
      containerWidth: 1216,
      viewportWidth: 1280,
      preferredPanelWidth: 420,
      leftListWidth: 248,
      minMainWidth: RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH,
    }),
    { panelWidth: 420, collapseLeftList: false, drawer: false, maxSplitWidth: 488 }
  );

  // 1152px viewport (workspace 1088, left 248): avail 840 -> shrink panel to 360, keep left open & split
  assert.deepEqual(
    resolveRightPanelLayout({
      containerWidth: 1088,
      viewportWidth: 1152,
      preferredPanelWidth: 420,
      leftListWidth: 248,
      minMainWidth: RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH,
    }),
    { panelWidth: 360, collapseLeftList: false, drawer: false, maxSplitWidth: 360 }
  );

  // 1024px viewport (workspace 960, left 248): avail 712 < 800 -> auto-collapse left, keep split with 420px panel
  assert.deepEqual(
    resolveRightPanelLayout({
      containerWidth: 960,
      viewportWidth: 1024,
      preferredPanelWidth: 420,
      leftListWidth: 248,
      minMainWidth: RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH,
    }),
    { panelWidth: 420, collapseLeftList: true, drawer: false, maxSplitWidth: 480 }
  );

  // 700px viewport (<760): enters drawer mode
  const narrow = resolveRightPanelLayout({
    containerWidth: 636,
    viewportWidth: 700,
    preferredPanelWidth: 420,
    leftListWidth: 248,
    minMainWidth: RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH,
  });
  assert.equal(narrow.drawer, true);
});

test('openTasksPanelTab deduplicates task tabs and singleton views while supporting replaceTabId', () => {
  let state: TasksPanelState = { tabs: [], activeTabId: null };
  state = openTasksPanelTab(state, {
    id: 'task:task-1',
    kind: 'task',
    title: '1. 产品需求分析',
    taskId: 'task-1',
  });
  assert.equal(state.tabs.length, 1);
  assert.equal(state.activeTabId, 'task:task-1');

  // Re-opening same taskId activates without creating duplicate
  state = openTasksPanelTab(state, {
    id: 'task:task-1',
    kind: 'task',
    title: '1. 产品需求分析',
    taskId: 'task-1',
  });
  assert.equal(state.tabs.length, 1);

  // Opening a newtab then replacing it with blocked singleton
  state = openTasksPanelTab(state, { id: 'newtab-1', kind: 'newtab', title: '新标签页' });
  assert.equal(state.tabs.length, 2);
  state = openTasksPanelTab(
    state,
    { id: 'filter_blocked', kind: 'filter_blocked', title: '已阻塞' },
    { replaceTabId: 'newtab-1' }
  );
  assert.equal(state.tabs.length, 2);
  assert.equal(state.activeTabId, 'filter_blocked');

  // Closing active tab falls back to adjacent tab
  state = closeTasksPanelTab(state, 'filter_blocked');
  assert.equal(state.tabs.length, 1);
  assert.equal(state.activeTabId, 'task:task-1');
});

test('deriveTaskDeliverables / deriveTaskCommits / deriveTaskLogs return real task-derived data without hardcoded literals', () => {
  const task3a = INITIAL_TASKS.find((t) => t.id === 'task-3a')!;
  assert.ok(task3a);

  const deliverables = deriveTaskDeliverables(task3a, INITIAL_EVIDENCE_FILES);
  assert.ok(deliverables.length >= 1);
  assert.equal(
    deliverables.some((d) => d.name === 'src/components/MessageList.tsx'),
    false
  );

  const commits = deriveTaskCommits(task3a, INITIAL_EVIDENCE_FILES);
  assert.ok(commits.length >= 1);
  assert.equal(commits[0].hash, task3a.latestCommitHash);
  assert.equal(commits.some((c) => c.hash === '91b4c2d' || c.hash === '72f8a10'), false);

  const logs = deriveTaskLogs(task3a, INITIAL_RUNS, INITIAL_EVIDENCE_FILES);
  assert.ok(logs.length >= 1);

  const found = searchTasksItems(INITIAL_TASKS, 'work/fe-chat');
  assert.equal(found.length, 1);
  assert.equal(found[0].id, 'task-3a');
});

test('getTaskStateAction：只暴露取消、重试、确认验收三种用户动作', () => {
  assert.deepEqual(getTaskStateAction({ status: '待开始' }), {
    action: 'cancel',
    label: '取消任务',
  });
  assert.deepEqual(getTaskStateAction({ status: '进行中' }), {
    action: 'cancel',
    label: '取消任务',
  });
  assert.deepEqual(getTaskStateAction({ status: '已阻塞' }), {
    action: 'retry',
    label: '重试',
  });
  assert.deepEqual(getTaskStateAction({ status: '待审批' }), {
    action: 'accept',
    label: '确认验收',
  });
  assert.equal(getTaskStateAction({ status: '已完成' })?.action, 'retry');
});

test('进度与提交边界文案：已完成步数、真实用时和未收敛原因', () => {
  assert.equal(formatElapsedMs(null), '未接入');
  assert.equal(formatElapsedMs(65_000), '1 分 5 秒');
  assert.equal(
    formatTaskProgress({ stepsDone: 3, elapsedMs: 65_000 }),
    '已完成 3 步 · 用时 1 分 5 秒'
  );
  assert.equal(formatTaskProgress(null), '进度未接入');
  assert.equal(
    formatTaskCommitsBoundary({
      historyBounded: false,
      boundaryReason: 'base_commit_missing',
    }),
    '提交历史未收敛：缺少起始提交（base_commit_missing）'
  );
  assert.equal(
    formatTaskCommitsBoundary({ historyBounded: true }),
    null
  );
});

test('buildTaskProgress：只统计已完成步骤，运行时长缺失时如实未接入', () => {
  assert.deepEqual(
    buildTaskProgress(
      [
        { id: 'run-a', durationMs: 60_000 },
        { id: 'run-b', durationMs: 5_000 },
      ],
      {
        'run-a': [
          { status: 'completed' },
          { status: 'failed' },
          { status: 'running' },
        ],
        'run-b': [{ status: 'completed' }],
      }
    ),
    { stepsDone: 2, elapsedMs: 65_000 }
  );
  assert.equal(buildTaskProgress([], {}), null);
  assert.deepEqual(
    buildTaskProgress(
      [
        { id: 'run-a', durationMs: 60_000 },
        { id: 'run-live', durationMs: null },
      ],
      { 'run-a': [{ status: 'completed' }], 'run-live': [] }
    ),
    { stepsDone: 1, elapsedMs: null }
  );
});

test('buildTaskDependencyLayers：按 dependencies 分层，识别并行组和环', () => {
  const base = INITIAL_TASKS[0];
  const taskA = { ...base, id: 'task-a', dependencies: [] };
  const taskB = { ...base, id: 'task-b', dependencies: ['task-a'] };
  const taskC = {
    ...base,
    id: 'task-c',
    dependencies: ['task-a'],
    parallelGroup: 'step-2',
  };
  const layered = buildTaskDependencyLayers([taskA, taskB, taskC]);
  assert.deepEqual(
    layered.layers.map((layer) => layer.map((task) => task.id)),
    [['task-a'], ['task-b', 'task-c']]
  );
  assert.deepEqual(layered.cycleTaskIds, []);

  const cyclicA = { ...taskA, id: 'task-cycle-a', dependencies: ['task-cycle-b'] };
  const cyclicB = { ...taskB, id: 'task-cycle-b', dependencies: ['task-cycle-a'] };
  const cyclic = buildTaskDependencyLayers([cyclicA, cyclicB]);
  assert.deepEqual(
    cyclic.cycleTaskIds.sort(),
    ['task-cycle-a', 'task-cycle-b']
  );
});

test('deriveTaskLogs：同名标题不再回退关联到不同 taskId 或 branch 的运行', () => {
  const task = {
    ...INITIAL_TASKS[0],
    id: 'task-title-only',
    title: '同名任务',
    branch: 'branch-only',
    notes: '',
    nextStep: '',
  };
  const unrelatedRun = {
    ...INITIAL_RUNS[0],
    title: '同名任务',
    taskId: 'task-other',
    branch: 'branch-other',
    steps: [
      {
        ...INITIAL_RUNS[0].steps[0],
        id: 'step-unrelated',
        title: '不该被关联的步骤',
      },
    ],
  };

  assert.deepEqual(deriveTaskLogs(task, [unrelatedRun], []), []);
});
