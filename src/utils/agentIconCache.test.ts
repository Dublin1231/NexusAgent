import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearAgentIconCacheForTest,
  ensureAgentIconResolved,
  getAgentIconCandidateEntries,
  getAgentIconCandidates,
  getCachedAgentIcon,
  getCachedAgentIconUrl,
  resolveFirstAvailableIcon,
  shouldUseLightBackingPlate,
} from './agentIconCache';

test('getAgentIconCandidates returns only light svg/png in light mode and never includes -dark', () => {
  const codexCandidates = getAgentIconCandidates('codex', 'light');
  assert.deepEqual(codexCandidates, ['/assets/agents/codex.svg', '/assets/agents/codex.png']);

  const cursorCandidates = getAgentIconCandidates('cursor');
  assert.deepEqual(cursorCandidates, ['/assets/agents/cursor.svg', '/assets/agents/cursor.png']);

  assert.deepEqual(getAgentIconCandidates('custom-api', 'light'), []);
  assert.deepEqual(getAgentIconCandidates('custom-api', 'dark'), []);
  assert.deepEqual(getAgentIconCandidates(undefined, 'dark'), []);
});

test('getAgentIconCandidateEntries prioritizes -dark.svg and -dark.png before standard icons in dark mode', () => {
  const entries = getAgentIconCandidateEntries('cursor', 'dark');
  assert.deepEqual(entries, [
    { url: '/assets/agents/cursor-dark.svg', isDarkVariant: true },
    { url: '/assets/agents/cursor-dark.png', isDarkVariant: true },
    { url: '/assets/agents/cursor.svg', isDarkVariant: false },
    { url: '/assets/agents/cursor.png', isDarkVariant: false },
  ]);
});

test('resolveFirstAvailableIcon resolves immediately when svg succeeds without waiting on slower failing png', async () => {
  const winner = await resolveFirstAvailableIcon(
    ['/assets/agents/codex.svg', '/assets/agents/codex.png'],
    async (url) => {
      if (url.endsWith('.svg')) return true;
      await new Promise((r) => setTimeout(r, 80));
      return false;
    }
  );
  assert.equal(winner, '/assets/agents/codex.svg');
});

test('resolveFirstAvailableIcon returns null only when all candidates fail', async () => {
  const winner = await resolveFirstAvailableIcon(
    ['/assets/agents/codex.svg', '/assets/agents/codex.png'],
    async () => false
  );
  assert.equal(winner, null);
});

test('dark mode strictly prefers -dark icon even when standard icon finishes loading faster', async () => {
  clearAgentIconCacheForTest();
  const loader = async (url: string) => {
    if (url === '/assets/agents/cursor.svg') {
      return true; // Finishes immediately
    }
    if (url === '/assets/agents/cursor-dark.svg') {
      await new Promise((r) => setTimeout(r, 25));
      return true; // Slightly slower, but higher priority
    }
    return false;
  };

  const resolved = await ensureAgentIconResolved('cursor', 'dark', loader);
  assert.deepEqual(resolved, {
    url: '/assets/agents/cursor-dark.svg',
    isDarkVariant: true,
  });
  assert.equal(shouldUseLightBackingPlate(true, resolved), false);
  clearAgentIconCacheForTest();
});

test('dark mode falls back to standard icon with light backing plate when -dark files are missing', async () => {
  clearAgentIconCacheForTest();
  const loader = async (url: string) => url === '/assets/agents/opencode.svg';

  const resolved = await ensureAgentIconResolved('opencode', 'dark', loader);
  assert.deepEqual(resolved, {
    url: '/assets/agents/opencode.svg',
    isDarkVariant: false,
  });
  assert.equal(shouldUseLightBackingPlate(true, resolved), true);
  assert.equal(shouldUseLightBackingPlate(false, resolved), false);
  clearAgentIconCacheForTest();
});

test('dark mode supports -dark.png when -dark.svg is absent and skips backing plate', async () => {
  clearAgentIconCacheForTest();
  const loader = async (url: string) =>
    url === '/assets/agents/qoder-dark.png' || url === '/assets/agents/qoder.svg';

  const resolved = await ensureAgentIconResolved('qoder', 'dark', loader);
  assert.deepEqual(resolved, {
    url: '/assets/agents/qoder-dark.png',
    isDarkVariant: true,
  });
  assert.equal(shouldUseLightBackingPlate(true, resolved), false);
  clearAgentIconCacheForTest();
});

test('light mode never probes or selects -dark files even if they exist, and caches separately from dark mode', async () => {
  clearAgentIconCacheForTest();
  const requestedInLight: string[] = [];
  const lightLoader = async (url: string) => {
    requestedInLight.push(url);
    return url.endsWith('.svg');
  };

  const lightResolved = await ensureAgentIconResolved('cursor', 'light', lightLoader);
  assert.deepEqual(lightResolved, {
    url: '/assets/agents/cursor.svg',
    isDarkVariant: false,
  });
  assert.equal(
    requestedInLight.some((u) => u.includes('-dark')),
    false
  );
  assert.equal(shouldUseLightBackingPlate(false, lightResolved), false);

  // Dark mode resolves independently and can pick -dark.svg
  const darkResolved = await ensureAgentIconResolved('cursor', 'dark', async (url) =>
    url === '/assets/agents/cursor-dark.svg' || url === '/assets/agents/cursor.svg'
  );
  assert.deepEqual(darkResolved, {
    url: '/assets/agents/cursor-dark.svg',
    isDarkVariant: true,
  });
  assert.equal(getCachedAgentIconUrl('cursor', 'light'), '/assets/agents/cursor.svg');
  assert.equal(getCachedAgentIconUrl('cursor', 'dark'), '/assets/agents/cursor-dark.svg');
  assert.deepEqual(getCachedAgentIcon('cursor', 'dark'), {
    url: '/assets/agents/cursor-dark.svg',
    isDarkVariant: true,
  });
  clearAgentIconCacheForTest();
});

test('ensureAgentIconResolved caches resolved icon and deduplicates concurrent probes', async () => {
  clearAgentIconCacheForTest();
  let calls = 0;
  const loader = async (url: string) => {
    calls += 1;
    return url.endsWith('.svg');
  };

  assert.equal(getCachedAgentIconUrl('codex', 'light'), undefined);
  const [a, b] = await Promise.all([
    ensureAgentIconResolved('codex', 'light', loader),
    ensureAgentIconResolved('codex', 'light', loader),
  ]);
  assert.deepEqual(a, { url: '/assets/agents/codex.svg', isDarkVariant: false });
  assert.deepEqual(b, { url: '/assets/agents/codex.svg', isDarkVariant: false });
  assert.equal(getCachedAgentIconUrl('codex', 'light'), '/assets/agents/codex.svg');

  const prevCalls = calls;
  const c = await ensureAgentIconResolved('codex', 'light', loader);
  assert.deepEqual(c, { url: '/assets/agents/codex.svg', isDarkVariant: false });
  assert.equal(calls, prevCalls);
  clearAgentIconCacheForTest();
});
