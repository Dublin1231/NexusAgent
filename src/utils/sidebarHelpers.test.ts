import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGoalChanges,
  buildGoalContextData,
  buildGoalSubAgents,
  clampRightPanelWidth,
  closeGoalTab,
  closePanelTab,
  ensureInitialGoalTab,
  filterGoalChanges,
  groupSubAgentsByStatus,
  hasGoalPendingOrBlocker,
  openGoalTab,
  openPanelTab,
  readRightPanelPrefs,
  resolveRightPanelLayout,
  RIGHT_PANEL_CHAT_MIN_MAIN_WIDTH,
  RIGHT_PANEL_DEFAULT_WIDTH,
  RIGHT_PANEL_DRAWER_VIEWPORT_BREAKPOINT,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  RIGHT_PANEL_PREFS_STORAGE_KEY,
  RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH,
  sanitizeDownloadFilename,
  searchNewTabItems,
  sortGoalChanges,
  summarizeGoalChanges,
  writeRightPanelPrefs,
} from './sidebarHelpers';
import {
  INITIAL_APPROVALS,
  INITIAL_CONVERSATIONS,
  INITIAL_EVIDENCE_FILES,
  INITIAL_PROJECTS,
  INITIAL_RUNS,
  INITIAL_TASKS,
  INITIAL_WORKFLOWS,
} from '../data/initialData';
import { createInitialModelProviders, INITIAL_EXECUTORS } from '../data/agentCatalog';
import { Conversation } from '../types/platform';

const INITIAL_MODEL_PROVIDERS = createInitialModelProviders();

test('clampRightPanelWidth clamps widths strictly into 320-720px range', () => {
  assert.equal(clampRightPanelWidth(200), RIGHT_PANEL_MIN_WIDTH);
  assert.equal(clampRightPanelWidth(420), 420);
  assert.equal(clampRightPanelWidth(960), RIGHT_PANEL_MAX_WIDTH);
  assert.equal(clampRightPanelWidth(Number.NaN), RIGHT_PANEL_DEFAULT_WIDTH);
});

test('readRightPanelPrefs & writeRightPanelPrefs persist cleanly and handle storage errors', () => {
  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => {
      backing.set(k, v);
    },
  };

  assert.deepEqual(readRightPanelPrefs(mockStorage), {
    open: false,
    width: RIGHT_PANEL_DEFAULT_WIDTH,
  });

  writeRightPanelPrefs({ open: true, width: 540 }, mockStorage);
  assert.ok(backing.has(RIGHT_PANEL_PREFS_STORAGE_KEY));
  assert.deepEqual(readRightPanelPrefs(mockStorage), { open: true, width: 540 });

  // Out-of-range values stored externally are clamped
  backing.set(RIGHT_PANEL_PREFS_STORAGE_KEY, JSON.stringify({ open: true, width: 1200 }));
  assert.deepEqual(readRightPanelPrefs(mockStorage), {
    open: true,
    width: RIGHT_PANEL_MAX_WIDTH,
  });

  // Throwing storage never throws and falls back to defaults
  const throwingStorage = {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  assert.doesNotThrow(() => writeRightPanelPrefs({ open: true, width: 500 }, throwingStorage));
  assert.deepEqual(readRightPanelPrefs(throwingStorage), {
    open: false,
    width: RIGHT_PANEL_DEFAULT_WIDTH,
  });
});

test('sanitizeDownloadFilename strips illegal path characters and appends extension when requested', () => {
  assert.equal(sanitizeDownloadFilename('系统架构设计文档 v1.0.md', '.md'), '系统架构设计文档 v1.0.md');
  assert.equal(sanitizeDownloadFilename('架构:设计/方案?v2', '.md'), '架构_设计_方案_v2.md');
  assert.equal(sanitizeDownloadFilename('   ', '.md'), 'document.md');
});

test('openGoalTab and closeGoalTab isolate tabs per goal and switch to adjacent tab on close', () => {
  let state = openGoalTab({}, 'goal-1', 'tab-a');
  state = openGoalTab(state, 'goal-1', 'tab-b');
  state = openGoalTab(state, 'goal-1', 'tab-c');
  state = openGoalTab(state, 'goal-2', 'tab-x');

  // Re-opening existing tab activates without duplicating
  state = openGoalTab(state, 'goal-1', 'tab-b');
  assert.deepEqual(state['goal-1'], {
    tabIds: ['tab-a', 'tab-b', 'tab-c'],
    activeTabId: 'tab-b',
  });
  assert.deepEqual(state['goal-2'], {
    tabIds: ['tab-x'],
    activeTabId: 'tab-x',
  });

  // Closing active middle tab switches to left neighbor (tab-a)
  state = closeGoalTab(state, 'goal-1', 'tab-b');
  assert.deepEqual(state['goal-1'], {
    tabIds: ['tab-a', 'tab-c'],
    activeTabId: 'tab-a',
  });

  // Closing first active tab switches to next neighbor (tab-c)
  state = closeGoalTab(state, 'goal-1', 'tab-a');
  assert.deepEqual(state['goal-1'], {
    tabIds: ['tab-c'],
    activeTabId: 'tab-c',
  });

  // Closing last tab leaves activeTabId null; goal-2 untouched
  state = closeGoalTab(state, 'goal-1', 'tab-c');
  assert.deepEqual(state['goal-1'], { tabIds: [], activeTabId: null });
  assert.deepEqual(state['goal-2'], { tabIds: ['tab-x'], activeTabId: 'tab-x' });
});

test('buildGoalContextData builds progress, rich outputs (markdown, diff, binary, draft), and used resources', () => {
  const collabGoal = INITIAL_CONVERSATIONS[0];
  const data = buildGoalContextData({
    goal: collabGoal,
    project: INITIAL_PROJECTS[0],
    tasks: INITIAL_TASKS,
    evidenceFiles: INITIAL_EVIDENCE_FILES,
    runs: INITIAL_RUNS,
    workflows: INITIAL_WORKFLOWS,
    executors: INITIAL_EXECUTORS,
    modelProviders: INITIAL_MODEL_PROVIDERS,
    activeProviderId: 'codex',
    selectedModel: 'gpt-5.3-codex',
    dailyUsedRmb: 12.6,
  });

  assert.ok(data.progress.totalCount > 0, 'collab goal should have progress tasks');
  assert.ok(data.outputs.length >= 2, 'collab goal should list multiple outputs');
  const mdOutput = data.outputs.find((o) => o.isMarkdown);
  assert.ok(mdOutput && mdOutput.content && mdOutput.content.includes('#'), 'markdown output includes raw markdown source');
  const diffOutput = data.outputs.find((o) => o.kind === 'diff');
  assert.ok(diffOutput && diffOutput.fileDiff, 'diff output includes structured FileDiffItem');
  const nonPreviewOutput = data.outputs.find((o) => o.isNonPreviewable);
  assert.ok(nonPreviewOutput, 'binary/screenshot output marked non-previewable');

  const draftGoal: Conversation = {
    ...INITIAL_CONVERSATIONS[5],
    id: 'conv-draft-test',
    title: '起草客户回复',
    goalTaskIds: [],
    messages: [
      {
        id: 'dm-1',
        senderType: 'agent',
        agentName: 'Codex',
        timestamp: '14:30',
        content: '已生成客户回复草稿',
        customerReplyDraft: {
          id: 'draft-test-1',
          customerMessage: '请问订单何时发货？',
          draftText: '您好，您的订单预计明日安排发货。',
          references: [{ title: '发货 SLA 指南', snippet: '工作日 24 小时内发出' }],
          sensitiveMatches: [],
          status: 'ready',
        },
      },
    ],
  };

  const draftData = buildGoalContextData({
    goal: draftGoal,
    project: INITIAL_PROJECTS[0],
    tasks: INITIAL_TASKS,
    evidenceFiles: INITIAL_EVIDENCE_FILES,
    runs: INITIAL_RUNS,
    workflows: INITIAL_WORKFLOWS,
    executors: INITIAL_EXECUTORS,
    modelProviders: INITIAL_MODEL_PROVIDERS,
    activeProviderId: 'codex',
    selectedModel: 'gpt-5.3-codex',
    dailyUsedRmb: 12.6,
  });

  assert.equal(draftData.progress.items.length, 0);
  const draftItem = draftData.outputs.find((o) => o.kind === 'draft');
  assert.ok(draftItem && draftItem.tag === '草稿' && draftItem.content?.includes('明日安排发货'));
});

test('openPanelTab & closePanelTab enforce singletons, in-place newtab replacement, and per-goal isolation', () => {
  let map = openPanelTab({}, 'g1', { id: 'tasks', kind: 'tasks', title: '任务' });
  map = openPanelTab(map, 'g1', { id: 'newtab-1', kind: 'newtab', title: '新标签页' });
  map = openPanelTab(map, 'g1', { id: 'newtab-2', kind: 'newtab', title: '新标签页' });
  assert.equal(map.g1.tabs.length, 3, 'multiple newtab tabs are allowed');

  // Replacing newtab-2 with changes replaces in-place without leaving an empty tab
  map = openPanelTab(
    map,
    'g1',
    { id: 'changes', kind: 'changes', title: '变更', filterSubAgentId: 'sa-ast-scanner' },
    { replaceTabId: 'newtab-2' }
  );
  assert.equal(map.g1.tabs.length, 3);
  assert.equal(map.g1.tabs[2].kind, 'changes');
  assert.equal(map.g1.tabs[2].filterSubAgentId, 'sa-ast-scanner');
  assert.equal(map.g1.activeTabId, 'changes');

  // Opening singleton changes again from newtab-1 deduplicates and drops newtab-1
  map = openPanelTab(
    map,
    'g1',
    { id: 'changes', kind: 'changes', title: '变更', filterSubAgentId: undefined },
    { replaceTabId: 'newtab-1' }
  );
  assert.equal(map.g1.tabs.length, 2);
  assert.equal(map.g1.tabs.filter((t) => t.kind === 'changes').length, 1);
  assert.equal(map.g1.tabs.find((t) => t.kind === 'changes')?.filterSubAgentId, undefined);

  // Sidechat allows multiple instances
  map = openPanelTab(map, 'g1', { id: 'sidechat-1', kind: 'sidechat', title: '侧边聊天' });
  map = openPanelTab(map, 'g1', { id: 'sidechat-2', kind: 'sidechat', title: '侧边聊天 2' });
  assert.equal(map.g1.tabs.filter((t) => t.kind === 'sidechat').length, 2);

  // Another goal is completely isolated
  map = openPanelTab(map, 'g2', { id: 'subagents', kind: 'subagents', title: '子智能体' });
  assert.equal(map.g2.tabs.length, 1);
  assert.equal(map.g1.tabs.length, 4);

  // Closing active tab selects left neighbor
  map = closePanelTab(map, 'g1', 'sidechat-2');
  assert.equal(map.g1.activeTabId, 'sidechat-1');
});

test('hasGoalPendingOrBlocker and ensureInitialGoalTab default to tasks tab vs direct newtab', () => {
  const collabGoalWithBlocker = INITIAL_CONVERSATIONS[0];
  const quietGoal = INITIAL_CONVERSATIONS[3]; // conv-4 has no pending approvals or blocked tasks

  assert.equal(
    hasGoalPendingOrBlocker(collabGoalWithBlocker, INITIAL_TASKS, INITIAL_APPROVALS),
    true
  );
  assert.equal(
    hasGoalPendingOrBlocker(quietGoal, INITIAL_TASKS, INITIAL_APPROVALS),
    false
  );

  const initBlocker = ensureInitialGoalTab({}, collabGoalWithBlocker.id, true);
  assert.equal(initBlocker[collabGoalWithBlocker.id].tabs.length, 1);
  assert.equal(initBlocker[collabGoalWithBlocker.id].tabs[0].kind, 'tasks');
  assert.equal(initBlocker[collabGoalWithBlocker.id].activeTabId, 'tasks');

  // Re-running after user closes all tabs does not resurrect tasks tab
  const afterUserClose = closePanelTab(initBlocker, collabGoalWithBlocker.id, 'tasks');
  const reInit = ensureInitialGoalTab(afterUserClose, collabGoalWithBlocker.id, true);
  assert.equal(reInit[collabGoalWithBlocker.id].tabs.length, 0);

  const initQuiet = ensureInitialGoalTab({}, quietGoal.id, false);
  assert.equal(initQuiet[quietGoal.id].tabs.length, 0);
  assert.equal(initQuiet[quietGoal.id].activeTabId, null);
});

test('buildGoalChanges, filterGoalChanges, sortGoalChanges, and summarizeGoalChanges work across scopes & sub-agents', () => {
  const goal = INITIAL_CONVERSATIONS[0];
  const changes = buildGoalChanges({
    goal,
    tasks: INITIAL_TASKS,
    evidenceFiles: INITIAL_EVIDENCE_FILES,
    branchFallback: 'release/v1.0',
  });

  assert.ok(changes.length >= 4);

  const lastTurn = filterGoalChanges({ changes, scope: 'last_turn' });
  const allGoal = filterGoalChanges({ changes, scope: 'all_goal' });
  const uncommitted = filterGoalChanges({ changes, scope: 'uncommitted' });

  assert.ok(allGoal.length > lastTurn.length, 'all_goal should include more files than last_turn');
  assert.ok(uncommitted.length >= 1);

  const lastTurnSummary = summarizeGoalChanges(lastTurn);
  const allGoalSummary = summarizeGoalChanges(allGoal);
  assert.ok(allGoalSummary.additions > lastTurnSummary.additions);

  // Filter by sub-agent
  const auditorOnly = filterGoalChanges({
    changes,
    scope: 'last_turn',
    filterSubAgentId: 'sa-diff-auditor',
  });
  assert.ok(auditorOnly.length >= 1);
  assert.ok(auditorOnly.every((c) => c.subAgentId === 'sa-diff-auditor'));

  // Revert removes file cleanly
  const firstId = allGoal[0].id;
  const afterRevert = filterGoalChanges({
    changes,
    scope: 'all_goal',
    revertedIds: [firstId],
  });
  assert.equal(afterRevert.length, allGoal.length - 1);

  // Sorting by delta puts largest diff first
  const byDelta = sortGoalChanges(allGoal, 'delta');
  assert.ok(
    byDelta[0].additions + byDelta[0].deletions >=
      byDelta[byDelta.length - 1].additions + byDelta[byDelta.length - 1].deletions
  );
  const byPath = sortGoalChanges(allGoal, 'path');
  assert.ok(byPath[0].filePath.localeCompare(byPath[byPath.length - 1].filePath) <= 0);
});

test('buildGoalSubAgents, groupSubAgentsByStatus, and searchNewTabItems provide live structured data', () => {
  const goal = INITIAL_CONVERSATIONS[0];
  const changes = buildGoalChanges({
    goal,
    tasks: INITIAL_TASKS,
    evidenceFiles: INITIAL_EVIDENCE_FILES,
  });
  const subAgents = buildGoalSubAgents({
    goal,
    tasks: INITIAL_TASKS,
    executors: INITIAL_EXECUTORS,
    changes,
  });

  const grouped = groupSubAgentsByStatus(subAgents);
  assert.ok(grouped.active.length >= 1);
  assert.ok(grouped.completed.length >= 2);
  assert.ok(grouped.failed.length >= 1);

  // Status override moves running sub-agent to completed/failed cleanly
  const overridden = buildGoalSubAgents({
    goal,
    tasks: INITIAL_TASKS,
    executors: INITIAL_EXECUTORS,
    changes,
    statusOverrides: { 'sa-ast-scanner': 'completed' },
  });
  const groupedAfter = groupSubAgentsByStatus(overridden);
  assert.equal(groupedAfter.active.length, 0);

  const ctx = buildGoalContextData({
    goal,
    project: INITIAL_PROJECTS[0],
    tasks: INITIAL_TASKS,
    evidenceFiles: INITIAL_EVIDENCE_FILES,
    runs: INITIAL_RUNS,
    workflows: INITIAL_WORKFLOWS,
    executors: INITIAL_EXECUTORS,
    modelProviders: INITIAL_MODEL_PROVIDERS,
    activeProviderId: 'codex',
    selectedModel: 'gpt-5.3-codex',
    dailyUsedRmb: 12.6,
  });

  const fileMatches = searchNewTabItems({
    query: 'SettingsModule',
    outputs: ctx.outputs,
    changes,
    tasks: INITIAL_TASKS,
    subAgents,
  });
  assert.ok(fileMatches.some((r) => r.kind === 'file' && r.title.includes('SettingsModule')));

  const saMatches = searchNewTabItems({
    query: 'AST',
    outputs: ctx.outputs,
    changes,
    tasks: INITIAL_TASKS,
    subAgents,
  });
  assert.ok(saMatches.some((r) => r.kind === 'subagent'));

  const emptyMatches = searchNewTabItems({
    query: '   ',
    outputs: ctx.outputs,
    changes,
    tasks: INITIAL_TASKS,
    subAgents,
  });
  assert.equal(emptyMatches.length, 0);
});

test('buildGoalChanges and buildGoalSubAgents omit fabricated data in real mode', () => {
  const goal = INITIAL_CONVERSATIONS[0];
  const demoChanges = buildGoalChanges({
    goal,
    tasks: INITIAL_TASKS,
    evidenceFiles: INITIAL_EVIDENCE_FILES,
  });
  const realChanges = buildGoalChanges({
    goal,
    tasks: INITIAL_TASKS,
    evidenceFiles: INITIAL_EVIDENCE_FILES,
    isRealMode: true,
  });

  assert.equal(realChanges.some((item) => item.id.startsWith('chg-sup-')), false);
  assert.ok(realChanges.length > 0);
  assert.ok(realChanges.every((item) => item.subAgentId === undefined));

  const evidenceWithoutSlash = INITIAL_EVIDENCE_FILES.find(
    (file) => file.type === '代码Diff' && !file.name.includes('/')
  );
  assert.ok(evidenceWithoutSlash);
  const evidenceChange = realChanges.find(
    (item) => item.id === `chg-ev-${evidenceWithoutSlash.id}`
  );
  assert.equal(evidenceChange?.filePath, evidenceWithoutSlash.name);
  assert.equal(evidenceChange?.subAgentId, undefined);

  const realSubAgents = buildGoalSubAgents({
    goal,
    tasks: INITIAL_TASKS,
    executors: INITIAL_EXECUTORS,
    changes: realChanges,
    isRealMode: true,
  });
  assert.deepEqual(realSubAgents, []);

  const demoSubAgents = buildGoalSubAgents({
    goal,
    tasks: INITIAL_TASKS,
    executors: INITIAL_EXECUTORS,
    changes: demoChanges,
  });
  assert.equal(demoChanges.filter((item) => item.id.startsWith('chg-sup-')).length, 4);
  assert.equal(demoSubAgents.length, 5);
});

test('buildGoalChanges parses real-mode diff prefixes without fabricating add lines', () => {
  const goal = INITIAL_CONVERSATIONS[0];
  const baseEvidence = INITIAL_EVIDENCE_FILES.find((file) => file.type === '代码Diff');
  assert.ok(baseEvidence);

  const prefixedEvidence = {
    ...baseEvidence,
    id: 'ev-real-prefixed-diff',
    name: 'real-prefixed-diff.ts',
    previewContent: '@@ -1,2 +1,2 @@\n line0\n-old\n+new',
    additions: undefined,
    deletions: undefined,
  };
  const prefixedChanges = buildGoalChanges({
    goal,
    tasks: INITIAL_TASKS,
    evidenceFiles: [prefixedEvidence],
    isRealMode: true,
  });
  const prefixedChange = prefixedChanges.find(
    (item) => item.id === `chg-ev-${prefixedEvidence.id}`
  );
  assert.ok(prefixedChange?.diff);
  const prefixedLines = prefixedChange.diff.lines;
  assert.deepEqual(
    prefixedLines.map((line) => line.type),
    ['context', 'context', 'del', 'add']
  );
  assert.equal(prefixedLines[2].newLine, undefined);
  assert.equal(prefixedLines[3].oldLine, undefined);
  assert.equal(prefixedChange.diff.additions, 1);
  assert.equal(prefixedChange.diff.deletions, 1);

  const rawContextData = buildGoalContextData({
    goal,
    project: INITIAL_PROJECTS[0],
    tasks: INITIAL_TASKS,
    evidenceFiles: [prefixedEvidence],
    runs: INITIAL_RUNS,
    workflows: INITIAL_WORKFLOWS,
    executors: INITIAL_EXECUTORS,
    modelProviders: INITIAL_MODEL_PROVIDERS,
    activeProviderId: 'codex',
    selectedModel: 'gpt-5.3-codex',
    dailyUsedRmb: 12.6,
    isRealMode: true,
  });
  const prefixedOutput = rawContextData.outputs.find(
    (output) => output.evidenceId === prefixedEvidence.id
  );
  assert.ok(prefixedOutput?.content?.includes('\n-old\n+new'));

  const plainEvidence = {
    ...baseEvidence,
    id: 'ev-real-plain-diff',
    name: 'real-plain-diff.ts',
    previewContent: 'alpha\nbeta',
    additions: undefined,
    deletions: undefined,
  };
  const plainChanges = buildGoalChanges({
    goal,
    tasks: INITIAL_TASKS,
    evidenceFiles: [plainEvidence],
    isRealMode: true,
  });
  const plainChange = plainChanges.find((item) => item.id === `chg-ev-${plainEvidence.id}`);
  assert.ok(plainChange?.diff);
  assert.deepEqual(
    plainChange.diff.lines.map((line) => line.type),
    ['context', 'context']
  );
  assert.equal(plainChange.diff.additions, 0);
  assert.equal(plainChange.diff.deletions, 0);

  const demoChanges = buildGoalChanges({
    goal,
    tasks: INITIAL_TASKS,
    evidenceFiles: [prefixedEvidence],
  });
  const demoChange = demoChanges.find((item) => item.id === `chg-ev-${prefixedEvidence.id}`);
  assert.ok(demoChange?.diff);
  assert.equal(demoChange.diff.lines[1].type, 'add');
});

test('buildGoalChanges parses real-mode hunk headers and line numbers', () => {
  const goal = INITIAL_CONVERSATIONS[0];
  const baseEvidence = INITIAL_EVIDENCE_FILES.find((file) => file.type === '代码Diff');
  assert.ok(baseEvidence);

  const evidence = {
    ...baseEvidence,
    id: 'ev-real-hunk-header',
    name: 'x.ts',
    previewContent: '--- a/x.ts\n+++ b/x.ts\n@@ -3,2 +3,2 @@\n line0\n-old\n+new\n',
    additions: undefined,
    deletions: undefined,
  };
  const changes = buildGoalChanges({
    goal,
    tasks: INITIAL_TASKS,
    evidenceFiles: [evidence],
    isRealMode: true,
  });
  const change = changes.find((item) => item.id === `chg-ev-${evidence.id}`);
  assert.ok(change?.diff);
  const lines = change.diff.lines;
  assert.deepEqual(
    lines.map((line) => line.type),
    ['context', 'context', 'del', 'add']
  );
  assert.equal(lines[0].oldLine, undefined);
  assert.equal(lines[0].newLine, undefined);
  assert.equal(lines[1].content, 'line0');
  assert.equal(lines[1].oldLine, 3);
  assert.equal(lines[1].newLine, 3);
  assert.equal(lines[2].oldLine, 4);
  assert.equal(lines[2].newLine, undefined);
  assert.equal(lines[3].oldLine, undefined);
  assert.equal(lines[3].newLine, 4);
  assert.equal(change.diff.additions, 1);
  assert.equal(change.diff.deletions, 1);
  assert.equal(
    lines.some((line) => line.content.startsWith('--- ') || line.content.startsWith('+++ ')),
    false
  );
});

test('buildGoalChanges keeps hunk-internal triple-dash lines as deletions', () => {
  const goal = INITIAL_CONVERSATIONS[0];
  const baseEvidence = INITIAL_EVIDENCE_FILES.find((file) => file.type === '代码Diff');
  assert.ok(baseEvidence);

  const evidence = {
    ...baseEvidence,
    id: 'ev-real-hunk-dashes',
    name: 'y.ts',
    previewContent:
      'diff --git a/y.ts b/y.ts\nindex 111..222 100644\n--- a/y.ts\n+++ b/y.ts\n@@ -1,1 +1,1 @@\n--- dashes\n+kept\n',
    additions: undefined,
    deletions: undefined,
  };
  const changes = buildGoalChanges({
    goal,
    tasks: INITIAL_TASKS,
    evidenceFiles: [evidence],
    isRealMode: true,
  });
  const change = changes.find((item) => item.id === `chg-ev-${evidence.id}`);
  assert.ok(change?.diff);
  assert.deepEqual(
    change.diff.lines.map((line) => line.type),
    ['context', 'del', 'add']
  );
  assert.equal(change.diff.lines[1].content, '-- dashes');
  assert.equal(change.diff.deletions, 1);
});

test('buildGoalContextData preserves real-mode hunk headers in raw output', () => {
  const goal = INITIAL_CONVERSATIONS[0];
  const baseEvidence = INITIAL_EVIDENCE_FILES.find((file) => file.type === '代码Diff');
  assert.ok(baseEvidence);

  const evidence = {
    ...baseEvidence,
    id: 'ev-real-raw-header',
    name: 'x.ts',
    previewContent: '--- a/x.ts\n+++ b/x.ts\n@@ -3,2 +3,2 @@\n line0\n-old\n+new\n',
    additions: undefined,
    deletions: undefined,
  };
  const contextData = buildGoalContextData({
    goal,
    project: INITIAL_PROJECTS[0],
    tasks: INITIAL_TASKS,
    evidenceFiles: [evidence],
    runs: INITIAL_RUNS,
    workflows: INITIAL_WORKFLOWS,
    executors: INITIAL_EXECUTORS,
    modelProviders: INITIAL_MODEL_PROVIDERS,
    activeProviderId: 'codex',
    selectedModel: 'gpt-5.3-codex',
    dailyUsedRmb: 12.6,
    isRealMode: true,
  });
  const output = contextData.outputs.find((item) => item.evidenceId === evidence.id);
  assert.ok(output?.content);
  assert.ok(output.content.includes('\n@@ -3,2 +3,2 @@\n line0\n-old\n+new'));
  assert.equal(output.content.includes('  line0'), false);
  assert.equal((output.content.match(/--- a\//g) || []).length, 1);
});

test('buildGoalChanges keeps the original demo classification for file-header input', () => {
  const goal = INITIAL_CONVERSATIONS[0];
  const baseEvidence = INITIAL_EVIDENCE_FILES.find((file) => file.type === '代码Diff');
  assert.ok(baseEvidence);

  const evidence = {
    ...baseEvidence,
    id: 'ev-demo-header',
    name: 'x.ts',
    previewContent: '--- a/x.ts\n+++ b/x.ts\n@@ -3,2 +3,2 @@\n line0\n-old\n+new\n',
    additions: undefined,
    deletions: undefined,
  };
  const changes = buildGoalChanges({
    goal,
    tasks: INITIAL_TASKS,
    evidenceFiles: [evidence],
  });
  const change = changes.find((item) => item.id === `chg-ev-${evidence.id}`);
  assert.ok(change?.diff);
  assert.equal(change.diff.lines.length, 7);
  assert.deepEqual(
    change.diff.lines.map((line) => line.type),
    ['context', 'add', 'context', 'context', 'add', 'context', 'context']
  );
});

test('buildGoalContextData uses a non-demo fallback for real-mode attachment previews', () => {
  const goalWithAttachment: Conversation = {
    ...INITIAL_CONVERSATIONS[0],
    id: 'conv-attachment-fallback',
    messages: [
      {
        id: 'msg-attachment-fallback',
        senderType: 'agent',
        timestamp: '10:00',
        content: '',
        attachments: [{ id: 'att-fallback', title: '无正文交付说明.md', size: '1 KB' }],
      },
    ],
  };
  const buildData = (isRealMode?: boolean) =>
    buildGoalContextData({
      goal: goalWithAttachment,
      project: INITIAL_PROJECTS[0],
      tasks: INITIAL_TASKS,
      evidenceFiles: INITIAL_EVIDENCE_FILES,
      runs: INITIAL_RUNS,
      workflows: INITIAL_WORKFLOWS,
      executors: INITIAL_EXECUTORS,
      modelProviders: INITIAL_MODEL_PROVIDERS,
      activeProviderId: 'codex',
      selectedModel: 'gpt-5.3-codex',
      dailyUsedRmb: 12.6,
      isRealMode,
    });
  const realOutput = buildData(true).outputs.find((output) => output.id === 'att:att-fallback');
  const demoOutput = buildData().outputs.find((output) => output.id === 'att:att-fallback');

  assert.ok(realOutput?.content?.includes('（暂无可预览内容）'));
  assert.equal(realOutput?.content?.includes('（演示内容）'), false);
  assert.ok(demoOutput?.content?.includes('该文档由当前目标执行过程生成（演示内容）。'));
});

test('resolveRightPanelLayout covers 8 viewports (1536..700), side-by-side priority, and manual left-list override', () => {
  const viewports = [1536, 1440, 1366, 1280, 1152, 1024, 900, 700];

  for (const vp of viewports) {
    const workspace = vp - 64;
    const chatAuto = resolveRightPanelLayout({
      containerWidth: workspace,
      viewportWidth: vp,
      preferredPanelWidth: 420,
      leftListWidth: 260,
      leftListManualState: 'auto',
      minMainWidth: RIGHT_PANEL_CHAT_MIN_MAIN_WIDTH,
    });
    const chatCollapsed = resolveRightPanelLayout({
      containerWidth: workspace,
      viewportWidth: vp,
      preferredPanelWidth: 420,
      leftListWidth: 260,
      leftListManualState: 'collapsed',
      minMainWidth: RIGHT_PANEL_CHAT_MIN_MAIN_WIDTH,
    });
    const tableAuto = resolveRightPanelLayout({
      containerWidth: workspace,
      viewportWidth: vp,
      preferredPanelWidth: 420,
      leftListWidth: 248,
      leftListManualState: 'auto',
      minMainWidth: RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH,
    });

    if (vp >= RIGHT_PANEL_DRAWER_VIEWPORT_BREAKPOINT) {
      assert.equal(chatAuto.drawer, false, `chat auto at ${vp}px must stay side-by-side`);
      assert.equal(chatCollapsed.drawer, false, `chat collapsed at ${vp}px must stay side-by-side`);
      assert.equal(tableAuto.drawer, false, `table auto at ${vp}px must stay side-by-side`);
      assert.ok(
        chatAuto.panelWidth >= RIGHT_PANEL_MIN_WIDTH && chatAuto.panelWidth <= 420,
        `chat panel width within [320, 420] at ${vp}px`
      );
      assert.ok(
        tableAuto.panelWidth >= RIGHT_PANEL_MIN_WIDTH && tableAuto.panelWidth <= 420,
        `table panel width within [320, 420] at ${vp}px`
      );
    } else {
      assert.equal(chatAuto.drawer, true, `chat at ${vp}px (<760) enters drawer`);
      assert.equal(chatCollapsed.drawer, true, `chat collapsed at ${vp}px (<760) enters drawer`);
      assert.equal(tableAuto.drawer, true, `table at ${vp}px (<760) enters drawer`);
    }
  }

  // 1280px with preferredPanelWidth = 420 is strictly side-by-side with full 420px panel & left list open
  const chat1280 = resolveRightPanelLayout({
    containerWidth: 1280 - 64,
    viewportWidth: 1280,
    preferredPanelWidth: 420,
    leftListWidth: 260,
    minMainWidth: RIGHT_PANEL_CHAT_MIN_MAIN_WIDTH,
  });
  assert.equal(chat1280.drawer, false);
  assert.equal(chat1280.collapseLeftList, false);
  assert.equal(chat1280.panelWidth, 420);

  // 1024px Chat: Priority 1 shrinks panel width to 340 while keeping left list open
  const chat1024 = resolveRightPanelLayout({
    containerWidth: 1024 - 64,
    viewportWidth: 1024,
    preferredPanelWidth: 420,
    leftListWidth: 260,
    minMainWidth: RIGHT_PANEL_CHAT_MIN_MAIN_WIDTH,
  });
  assert.equal(chat1024.drawer, false);
  assert.equal(chat1024.collapseLeftList, false);
  assert.equal(chat1024.panelWidth, 340);

  // Widening back to 1366 automatically restores preferredPanelWidth (420)
  const chat1366 = resolveRightPanelLayout({
    containerWidth: 1366 - 64,
    viewportWidth: 1366,
    preferredPanelWidth: 420,
    leftListWidth: 260,
    minMainWidth: RIGHT_PANEL_CHAT_MIN_MAIN_WIDTH,
  });
  assert.equal(chat1366.panelWidth, 420);
  assert.equal(chat1366.collapseLeftList, false);

  // 900px Chat: Priority 2 auto-collapses left list and keeps side-by-side
  const chat900Auto = resolveRightPanelLayout({
    containerWidth: 900 - 64,
    viewportWidth: 900,
    preferredPanelWidth: 420,
    leftListWidth: 260,
    leftListManualState: 'auto',
    minMainWidth: RIGHT_PANEL_CHAT_MIN_MAIN_WIDTH,
  });
  assert.equal(chat900Auto.drawer, false);
  assert.equal(chat900Auto.collapseLeftList, true);
  assert.equal(chat900Auto.panelWidth, 420);

  // Manual expand at 900px: respects user override (collapseLeftList === false) and stays side-by-side
  const chat900ManualExpand = resolveRightPanelLayout({
    containerWidth: 900 - 64,
    viewportWidth: 900,
    preferredPanelWidth: 420,
    leftListWidth: 260,
    leftListManualState: 'expanded',
    minMainWidth: RIGHT_PANEL_CHAT_MIN_MAIN_WIDTH,
  });
  assert.equal(chat900ManualExpand.drawer, false);
  assert.equal(chat900ManualExpand.collapseLeftList, false);
  assert.equal(chat900ManualExpand.panelWidth, RIGHT_PANEL_MIN_WIDTH);
});

test('openPanelTab deduplicates evidence tabs and updates focus file metadata on changes tab', () => {
  let map = openPanelTab({}, 'g1', {
    id: 'evidence:ev-1',
    kind: 'evidence',
    title: '系统架构设计文档 v1.0.md',
    evidenceId: 'ev-1',
  });
  assert.equal(map.g1.tabs.length, 1);
  assert.equal(map.g1.activeTabId, 'evidence:ev-1');

  // Re-opening same evidenceId does not duplicate tab
  map = openPanelTab(map, 'g1', {
    id: 'evidence:ev-1',
    kind: 'evidence',
    title: '系统架构设计文档 v1.0.md',
    evidenceId: 'ev-1',
  });
  assert.equal(map.g1.tabs.length, 1);

  // Opening a second evidence file opens a distinct tab
  map = openPanelTab(map, 'g1', {
    id: 'evidence:ev-2',
    kind: 'evidence',
    title: 'stream_engine.ts',
    evidenceId: 'ev-2',
  });
  assert.equal(map.g1.tabs.length, 2);
  assert.equal(map.g1.activeTabId, 'evidence:ev-2');

  // Opening changes tab with focus file metadata propagates focusChangeFileId/Path and increments seq
  map = openPanelTab(map, 'g1', {
    id: 'changes',
    kind: 'changes',
    title: '变更',
    focusChangeFileId: 'chg-sup-settings',
    focusChangeFilePath: 'src/components/modules/SettingsModule.tsx',
    focusChangeSeq: 1,
  });
  const chgTab1 = map.g1.tabs.find((t) => t.kind === 'changes');
  assert.equal(chgTab1?.focusChangeFileId, 'chg-sup-settings');
  assert.equal(chgTab1?.focusChangeFilePath, 'src/components/modules/SettingsModule.tsx');

  map = openPanelTab(map, 'g1', {
    id: 'changes',
    kind: 'changes',
    title: '变更',
    focusChangeFileId: 'chg-ev-ev-2',
    focusChangeFilePath: 'src/components/modules/stream_engine.ts',
    focusChangeSeq: 2,
  });
  const chgTab2 = map.g1.tabs.find((t) => t.kind === 'changes');
  assert.equal(map.g1.tabs.filter((t) => t.kind === 'changes').length, 1);
  assert.equal(chgTab2?.focusChangeFileId, 'chg-ev-ev-2');
  assert.equal(chgTab2?.focusChangeSeq, 2);
});


