import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RunsPanelState,
  closeRunsPanelTab,
  computeVirtualStepWindow,
  filterRunsByKind,
  formatRunLogLines,
  getQueueLabel,
  getUsageSourceLabel,
  openRunsPanelTab,
  searchRunsItems,
  toRunStepViewModel,
  toRunViewModel,
} from './runsPanelHelpers';
import { INITIAL_RUNS } from '../data/initialData';

test('openRunsPanelTab deduplicates run tabs and singleton filter tabs while supporting replaceTabId', () => {
  let state: RunsPanelState = { tabs: [], activeTabId: null };
  state = openRunsPanelTab(state, {
    id: 'run:run-1',
    kind: 'run',
    title: '前端流式组件单测与渲染验证',
    runId: 'run-1',
  });
  assert.equal(state.tabs.length, 1);
  assert.equal(state.activeTabId, 'run:run-1');

  // Re-opening same runId switches/merges without creating duplicate
  state = openRunsPanelTab(state, {
    id: 'run:run-1',
    kind: 'run',
    title: '前端流式组件单测与渲染验证',
    runId: 'run-1',
    initialSegment: 'resources',
  });
  assert.equal(state.tabs.length, 1);
  assert.equal(state.tabs[0].initialSegment, 'resources');

  // Opening a second run creates a second tab
  state = openRunsPanelTab(state, {
    id: 'run:run-2',
    kind: 'run',
    title: '后端 SSE 流式服务沙箱联调',
    runId: 'run-2',
  });
  assert.equal(state.tabs.length, 2);
  assert.equal(state.activeTabId, 'run:run-2');

  // Opening newtab and replacing in-place with filter_running
  state = openRunsPanelTab(state, { id: 'runs-newtab-1', kind: 'newtab', title: '新标签页' });
  assert.equal(state.tabs.length, 3);
  state = openRunsPanelTab(
    state,
    { id: 'filter_running', kind: 'filter_running', title: '运行中' },
    { replaceTabId: 'runs-newtab-1' }
  );
  assert.equal(state.tabs.length, 3);
  assert.equal(state.activeTabId, 'filter_running');

  // Closing active tab activates adjacent tab
  state = closeRunsPanelTab(state, 'filter_running');
  assert.equal(state.tabs.length, 2);
  assert.equal(state.activeTabId, 'run:run-2');
});

test('searchRunsItems, filterRunsByKind, and formatRunLogLines derive strictly from run data', () => {
  const running = filterRunsByKind(INITIAL_RUNS, 'filter_running');
  assert.ok(running.every((r) => r.status === '运行中'));

  const actionNeeded = filterRunsByKind(INITIAL_RUNS, 'filter_action_needed');
  assert.ok(actionNeeded.every((r) => r.status === '待人工干预'));

  const history = filterRunsByKind(INITIAL_RUNS, 'filter_history');
  assert.equal(history.length, INITIAL_RUNS.length);

  // Search by step command
  const firstRunWithCmd = INITIAL_RUNS.find((r) => r.steps.some((s) => Boolean(s.command)))!;
  const cmdWord = firstRunWithCmd.steps.find((s) => Boolean(s.command))!.command!.split(' ')[0];
  const matched = searchRunsItems(INITIAL_RUNS, cmdWord);
  assert.ok(matched.some((r) => r.id === firstRunWithCmd.id));

  // Formatted logs come from actual run steps rather than hardcoded pod strings
  const logText = formatRunLogLines(firstRunWithCmd);
  assert.equal(logText.includes('worker-pod-391'), false);
  assert.ok(logText.includes(firstRunWithCmd.steps[0].title));
});

test('toRunViewModel / toRunStepViewModel：真实 DTO 映射不伪造未采集字段', () => {
  const run = toRunViewModel({
    id: 'run-real',
    taskId: 'task-1',
    goalId: null,
    adapterId: 'codex-cli',
    status: '等待中',
    outcome: null,
    failureReason: null,
    commit: 'abcdef0',
    priority: 0,
    exitCode: null,
    model: null,
    totalTokens: 1200,
    durationMs: null,
    cwd: null,
    willExecuteCommand: true,
    queuedAt: '2026-12-10T01:00:00.000Z',
    startedAt: null,
    endedAt: null,
    version: 1,
    queuePosition: 2,
    branch: null,
    taskTitle: '接通运行页',
    executorName: null,
    inputTokens: null,
    outputTokens: null,
    costRmb: null,
    usageSource: null,
  });
  assert.equal(run.agentName, 'codex-cli');
  assert.equal(run.workdir, '—');
  assert.equal(run.branch, '—');
  assert.equal(run.cost, '—');
  assert.equal(run.usageSource, null);
  assert.equal(run.tokens, '1.2K');
  assert.equal(getQueueLabel(run), '排队中 · 第 2 位');

  const step = toRunStepViewModel({
    seq: 9,
    kind: 'command',
    title: '运行测试',
    status: 'completed',
    detail: { command: 'npm test', summary: '12/12 通过' },
    itemId: 'item-1',
    sourceSequence: 17,
    command: 'npm test',
    startedAt: '2026-12-10T01:00:00.000Z',
    endedAt: '2026-12-10T01:00:02.000Z',
    durationMs: 2000,
  });
  assert.equal(step.id, 'step-9');
  assert.equal(step.seq, 9);
  assert.equal(step.sourceSequence, 17);
  assert.equal(step.duration, '2s');
  assert.equal(step.outputSummary, '12/12 通过');
});

test('computeVirtualStepWindow 只渲染视口与 overscan 覆盖的行', () => {
  const window = computeVirtualStepWindow({
    scrollTop: 250,
    viewportHeight: 200,
    rowHeights: [100, 100, 100, 100, 100, 100],
    overscan: 1,
  });
  assert.equal(window.start, 1);
  assert.equal(window.end, 6);
  assert.equal(window.offsetTop, 100);
  assert.equal(window.totalHeight, 600);
  assert.equal(getUsageSourceLabel('gateway'), '网关回执');
  assert.equal(getUsageSourceLabel(null), '未采集');
});
