import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlatformStores, shallowEqual } from './index';

test('shallowEqual：基础值、数组与浅层选择器对象比较', () => {
  assert.equal(shallowEqual(1, 1), true);
  assert.equal(shallowEqual(1, 2), false);
  assert.equal(shallowEqual({ a: 1, b: 'x' }, { a: 1, b: 'x' }), true);
  assert.equal(shallowEqual({ a: 1, b: 'x' }, { a: 1, b: 'y' }), false);
  assert.equal(shallowEqual({ a: 1 }, { a: 1, b: 2 }), false);
  const arr = [1, 2];
  assert.equal(shallowEqual(arr, [1, 2]), true);
  assert.equal(shallowEqual(arr, [1, 3]), false);
});

test('domain stores：各域独立订阅互不干扰通知', () => {
  const stores = createPlatformStores(false);
  let goalsCalls = 0;
  let runsCalls = 0;
  let evidenceCalls = 0;
  let inboxCalls = 0;
  let budgetCalls = 0;

  const u1 = stores.goalsStore.subscribe(() => {
    goalsCalls += 1;
  });
  const u2 = stores.runsStore.subscribe(() => {
    runsCalls += 1;
  });
  const u3 = stores.evidenceStore.subscribe(() => {
    evidenceCalls += 1;
  });
  const u4 = stores.inboxStore.subscribe(() => {
    inboxCalls += 1;
  });
  const u5 = stores.budgetStore.subscribe(() => {
    budgetCalls += 1;
  });

  stores.runsStore.getState().setActiveRunId('run-2');
  assert.equal(runsCalls, 1);
  assert.equal(goalsCalls, 0);
  assert.equal(evidenceCalls, 0);
  assert.equal(inboxCalls, 0);
  assert.equal(budgetCalls, 0);

  stores.budgetStore.getState().applyBudgetSnapshot(85, 100);
  assert.equal(budgetCalls, 1);
  assert.equal(stores.budgetStore.getState().isBudgetPaused, false);
  assert.equal(stores.budgetStore.getState().budgetLevel, 'warning');

  stores.budgetStore.getState().applyBudgetSnapshot(100, 100);
  assert.equal(budgetCalls, 2);
  assert.equal(stores.budgetStore.getState().isBudgetPaused, true);
  assert.equal(stores.budgetStore.getState().budgetLevel, 'paused');

  stores.budgetStore.getState().applyBudgetSnapshot(5, 100);
  assert.equal(stores.budgetStore.getState().budgetLevel, 'ok');
  stores.budgetStore.getState().applyBudgetSnapshot(5, null);
  assert.equal(stores.budgetStore.getState().budgetLevel, 'unset');
  assert.equal(stores.budgetStore.getState().budgetRatio, null);

  u1();
  u2();
  u3();
  u4();
  u5();
});

test('domain stores：跨域动作（saveRunStepAsEvidence 与 navigateToEntity）正确联动', () => {
  const stores = createPlatformStores(false, {
    apiBackedOverrides: { evidenceStore: false, goalsStore: false, runsStore: false },
  });
  const firstRun = stores.runsStore.getState().runs[0];
  const firstStep = firstRun.steps[0];
  const beforeCount = stores.evidenceStore.getState().evidenceFiles.length;

  stores.runsStore.getState().saveRunStepAsEvidence(firstRun.id, firstStep.id);
  const afterEvidence = stores.evidenceStore.getState().evidenceFiles;
  assert.equal(afterEvidence.length, beforeCount + 1);
  assert.equal(afterEvidence[0].id, stores.evidenceStore.getState().activeEvidenceId);

  stores.uiStore.getState().navigateToEntity('tasks', 'task-3a');
  assert.equal(stores.uiStore.getState().activeModule, 'tasks');
  assert.equal(stores.goalsStore.getState().activeTaskId, 'task-3a');
  assert.deepEqual(stores.uiStore.getState().navigationFocus, { type: 'task', id: 'task-3a' });
});
