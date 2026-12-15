import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlatformStores } from './platformStores';

test('createPlatformStores：demo 下六个 store 均为 apiBacked', () => {
  const stores = createPlatformStores(false);
  assert.deepEqual(stores.apiBackedStores, {
    budgetStore: true,
    settingsStore: true,
    goalsStore: true,
    runsStore: true,
    evidenceStore: true,
    inboxStore: true,
  });
});

test('createPlatformStores：real 下所有 store 保持 API backed', () => {
  const stores = createPlatformStores(true);
  assert.deepEqual(stores.apiBackedStores, {
    budgetStore: true,
    settingsStore: true,
    goalsStore: true,
    runsStore: true,
    evidenceStore: true,
    inboxStore: true,
  });
});
