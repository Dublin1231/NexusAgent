import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REAL_MODE_PREVIEW_BANNER_TEXT,
  WorkflowsPanelState,
  closeWorkflowsPanelTab,
  filterWorkflowsByKind,
  isWorkflowPreviewOnly,
  openWorkflowsPanelTab,
  searchWorkflowsItems,
} from './workflowsPanelHelpers';
import { INITIAL_WORKFLOWS } from '../data/initialData';

test('openWorkflowsPanelTab deduplicates workflow tabs and singleton filters while supporting replaceTabId', () => {
  let state: WorkflowsPanelState = { tabs: [], activeTabId: null };
  const first = INITIAL_WORKFLOWS[0];
  const second = INITIAL_WORKFLOWS[1] || INITIAL_WORKFLOWS[0];

  state = openWorkflowsPanelTab(state, {
    id: `wf:${first.id}`,
    kind: 'workflow',
    title: first.name,
    workflowId: first.id,
  });
  assert.equal(state.tabs.length, 1);
  assert.equal(state.activeTabId, `wf:${first.id}`);

  // Re-opening same workflowId activates without duplicate
  state = openWorkflowsPanelTab(state, {
    id: `wf:${first.id}`,
    kind: 'workflow',
    title: first.name,
    workflowId: first.id,
  });
  assert.equal(state.tabs.length, 1);

  // Opening newtab and replacing in-place with filter_preset
  state = openWorkflowsPanelTab(state, { id: 'wf-newtab-1', kind: 'newtab', title: '新标签页' });
  assert.equal(state.tabs.length, 2);
  state = openWorkflowsPanelTab(
    state,
    { id: 'filter_preset', kind: 'filter_preset', title: '预置流水线' },
    { replaceTabId: 'wf-newtab-1' }
  );
  assert.equal(state.tabs.length, 2);
  assert.equal(state.activeTabId, 'filter_preset');

  if (second.id !== first.id) {
    state = openWorkflowsPanelTab(state, {
      id: `wf:${second.id}`,
      kind: 'workflow',
      title: second.name,
      workflowId: second.id,
    });
    assert.equal(state.tabs.length, 3);
  }

  state = closeWorkflowsPanelTab(state, state.activeTabId!);
  assert.ok(state.activeTabId !== null);
});

test('searchWorkflowsItems and filterWorkflowsByKind match workflows accurately', () => {
  const presets = filterWorkflowsByKind(INITIAL_WORKFLOWS, 'filter_preset');
  assert.ok(presets.length >= 1);
  assert.ok(presets.every((w) => w.isPreset));

  const first = INITIAL_WORKFLOWS[0];
  const foundByName = searchWorkflowsItems(INITIAL_WORKFLOWS, first.name.slice(0, 4));
  assert.ok(foundByName.some((w) => w.id === first.id));

  const firstNodeTitle = first.nodes[0]?.title;
  if (firstNodeTitle) {
    const foundByNode = searchWorkflowsItems(INITIAL_WORKFLOWS, firstNodeTitle.slice(0, 3));
    assert.ok(foundByNode.some((w) => w.id === first.id));
  }
});

test('isWorkflowPreviewOnly：仅 real 模式且非 ?dev=1 时限制运行', () => {
  assert.equal(isWorkflowPreviewOnly(false, false), false);
  assert.equal(isWorkflowPreviewOnly(true, false), true);
  assert.equal(isWorkflowPreviewOnly(true, true), false);
  assert.equal(isWorkflowPreviewOnly(false, true), false);
  assert.equal(REAL_MODE_PREVIEW_BANNER_TEXT, '可浏览模板，暂不可运行');
  assert.doesNotMatch(REAL_MODE_PREVIEW_BANNER_TEXT, /演示|仿真|模拟/);
});
