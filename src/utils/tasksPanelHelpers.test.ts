import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH,
  resolveRightPanelLayout,
} from './sidebarHelpers';
import {
  TasksPanelState,
  closeTasksPanelTab,
  deriveTaskCommits,
  deriveTaskDeliverables,
  deriveTaskLogs,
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
