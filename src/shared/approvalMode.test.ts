import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalModeLabel } from './domain';

test('approvalModeLabel：中英文映射只在 approvalModeLabel 维护', () => {
  assert.equal(approvalModeLabel('full_access'), '完全访问');
  assert.equal(approvalModeLabel('on_request'), '按需确认');
  assert.equal(approvalModeLabel(undefined), '按需确认');
  assert.equal(approvalModeLabel(null), '按需确认');
});
