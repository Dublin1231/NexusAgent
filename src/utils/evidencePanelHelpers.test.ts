import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_EVIDENCE_FILES } from '../data/initialData';
import {
  EvidencePanelState,
  buildAllEvidenceChainEvents,
  closeEvidenceTab,
  formatSha256Short,
  getEvidenceScreenshotUrl,
  getMemoryEvidencePanelState,
  isMarkdownEvidence,
  openEvidenceTab,
  pruneDeletedEvidenceTab,
  resolveEvidencePreviousDiff,
  searchEvidenceItems,
  setMemoryEvidencePanelState,
} from './evidencePanelHelpers';

test('openEvidenceTab deduplicates same evidenceId and supports multiple distinct tabs', () => {
  let state: EvidencePanelState = { tabs: [], activeTabId: null };

  state = openEvidenceTab(state, {
    id: 'evidence:ev-8',
    kind: 'evidence',
    title: '接口安全审计报告.md',
    evidenceId: 'ev-8',
  });
  assert.equal(state.tabs.length, 1);
  assert.equal(state.activeTabId, 'evidence:ev-8');

  state = openEvidenceTab(state, {
    id: 'evidence:ev-3',
    kind: 'evidence',
    title: 'chat.ts',
    evidenceId: 'ev-3',
  });
  assert.equal(state.tabs.length, 2);
  assert.equal(state.activeTabId, 'evidence:ev-3');

  // Re-opening ev-8 should switch to existing tab without duplicating
  state = openEvidenceTab(state, {
    id: 'evidence:ev-8',
    kind: 'evidence',
    title: '接口安全审计报告.md',
    evidenceId: 'ev-8',
  });
  assert.equal(state.tabs.length, 2);
  assert.equal(state.activeTabId, 'evidence:ev-8');
});

test('openEvidenceTab replaces newtab in-place and enforces singleton special tabs', () => {
  let state: EvidencePanelState = {
    tabs: [{ id: 'newtab-1', kind: 'newtab', title: '新标签页' }],
    activeTabId: 'newtab-1',
  };

  state = openEvidenceTab(
    state,
    { id: 'filter_pending', kind: 'filter_pending', title: '待归档' },
    { replaceTabId: 'newtab-1' }
  );
  assert.equal(state.tabs.length, 1);
  assert.equal(state.tabs[0].kind, 'filter_pending');
  assert.equal(state.activeTabId, 'filter_pending');

  // Opening singleton filter_pending again does not duplicate
  state = openEvidenceTab(state, {
    id: 'filter_pending',
    kind: 'filter_pending',
    title: '待归档',
  });
  assert.equal(state.tabs.length, 1);
});

test('closeEvidenceTab and pruneDeletedEvidenceTab fall back to adjacent tab or null', () => {
  let state: EvidencePanelState = {
    tabs: [
      { id: 'evidence:ev-1', kind: 'evidence', title: 'a.md', evidenceId: 'ev-1' },
      { id: 'evidence:ev-2', kind: 'evidence', title: 'b.tsx', evidenceId: 'ev-2' },
    ],
    activeTabId: 'evidence:ev-2',
  };

  state = pruneDeletedEvidenceTab(state, 'ev-2');
  assert.equal(state.tabs.length, 1);
  assert.equal(state.activeTabId, 'evidence:ev-1');

  state = closeEvidenceTab(state, 'evidence:ev-1');
  assert.equal(state.tabs.length, 0);
  assert.equal(state.activeTabId, null);
});

test('resolveEvidencePreviousDiff returns distinct real diffs for ev-2/ev-3 and null for ev-4/ev-5/ev-6', () => {
  const ev2 = INITIAL_EVIDENCE_FILES.find((f) => f.id === 'ev-2')!;
  const ev3 = INITIAL_EVIDENCE_FILES.find((f) => f.id === 'ev-3')!;
  const ev4 = INITIAL_EVIDENCE_FILES.find((f) => f.id === 'ev-4')!;
  const ev5 = INITIAL_EVIDENCE_FILES.find((f) => f.id === 'ev-5')!;
  const ev6 = INITIAL_EVIDENCE_FILES.find((f) => f.id === 'ev-6')!;

  const diff2 = resolveEvidencePreviousDiff(ev2, []);
  const diff3 = resolveEvidencePreviousDiff(ev3, []);
  assert.ok(diff2, 'ev-2 should have a previous version diff');
  assert.ok(diff3, 'ev-3 should have a previous version diff');
  assert.notEqual(diff2.filePath, diff3.filePath);
  assert.notEqual(diff2.additions, diff3.additions);
  assert.notDeepEqual(diff2.lines, diff3.lines);

  assert.equal(resolveEvidencePreviousDiff(ev4, []), null);
  assert.equal(resolveEvidencePreviousDiff(ev5, []), null);
  assert.equal(resolveEvidencePreviousDiff(ev6, []), null);
});

test('getEvidenceScreenshotUrl rejects placeholder strings and accepts real image URLs', () => {
  const ev5 = INITIAL_EVIDENCE_FILES.find((f) => f.id === 'ev-5')!;
  assert.equal(getEvidenceScreenshotUrl(ev5), null);
  assert.equal(
    getEvidenceScreenshotUrl({ ...ev5, previewContent: '/assets/screenshots/demo.png' }),
    '/assets/screenshots/demo.png'
  );
  assert.equal(
    getEvidenceScreenshotUrl({ ...ev5, previewContent: 'data:image/png;base64,abc' }),
    'data:image/png;base64,abc'
  );
});

test('formatSha256Short, isMarkdownEvidence, searchEvidenceItems, and buildAllEvidenceChainEvents', () => {
  assert.equal(formatSha256Short('8f4a2e9c1b7d3a04998c1e2a3b4c5d6e'), '8f4a2e9c1b7d…');
  assert.equal(formatSha256Short('short'), 'short');

  const ev1 = INITIAL_EVIDENCE_FILES.find((f) => f.id === 'ev-1')!;
  const ev3 = INITIAL_EVIDENCE_FILES.find((f) => f.id === 'ev-3')!;
  assert.equal(isMarkdownEvidence(ev1), true);
  assert.equal(isMarkdownEvidence(ev3), false);

  const ev8 = INITIAL_EVIDENCE_FILES.find((f) => f.id === 'ev-8')!;
  const byHash = searchEvidenceItems(INITIAL_EVIDENCE_FILES, ev8.hash.slice(0, 8));
  assert.ok(byHash.some((f) => f.id === 'ev-8'));

  const byTask = searchEvidenceItems(INITIAL_EVIDENCE_FILES, '集成联调');
  assert.ok(byTask.some((f) => f.id === 'ev-6'));

  const chainEvents = buildAllEvidenceChainEvents(INITIAL_EVIDENCE_FILES);
  assert.ok(chainEvents.length > 5);
  // Missing timestamps '-' should sort after concrete timestamps
  const lastEvent = chainEvents[chainEvents.length - 1];
  assert.equal(lastEvent.step.timestamp, '-');
});

test('memory evidence panel state persists across reads within process', () => {
  const snapshot: EvidencePanelState = {
    tabs: [{ id: 'evidence:ev-1', kind: 'evidence', title: 'doc.md', evidenceId: 'ev-1' }],
    activeTabId: 'evidence:ev-1',
  };
  setMemoryEvidencePanelState(snapshot);
  assert.deepEqual(getMemoryEvidencePanelState(), snapshot);
  // reset cleanly
  setMemoryEvidencePanelState({ tabs: [], activeTabId: null });
});
