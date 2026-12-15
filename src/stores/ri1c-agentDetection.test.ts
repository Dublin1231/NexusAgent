import test from 'node:test';
import assert from 'node:assert/strict';
import { describeAgentDetection, type AgentDetectionEntry } from './settingsStore';

function done(loginState: 'detected' | 'not_detected' | 'unknown'): AgentDetectionEntry {
  return {
    status: 'done',
    result: {
      adapterId: 'codex-cli',
      displayName: 'Codex CLI',
      installed: true,
      loginState,
      version: '1.2.3',
      detail: 'CLI 探测',
      checkedAt: '2026-12-15T00:00:00.000Z',
      durationMs: 12,
      timedOut: false,
    },
  };
}

test('describeAgentDetection 把真实 loginState 映射为登录态文案', () => {
  assert.equal(describeAgentDetection(undefined).label, '未检测');
  assert.equal(describeAgentDetection({ status: 'idle' }).label, '未检测');
  assert.equal(describeAgentDetection({ status: 'detecting' }).label, '检测中');

  const loggedIn = describeAgentDetection(done('detected'));
  assert.equal(loggedIn.label, '已安装 · 已登录');
  assert.equal(loggedIn.tone, 'success');

  const loggedOut = describeAgentDetection(done('not_detected'));
  assert.equal(loggedOut.label, '已安装 · 未登录');
  assert.equal(loggedOut.tone, 'warning');

  const unknown = describeAgentDetection(done('unknown'));
  assert.equal(unknown.label, '已安装 · 登录态未知');
  assert.equal(unknown.tone, 'warning');
});

test('describeAgentDetection 诚实展示接口失败与超时，不伪造已登录', () => {
  const failed = describeAgentDetection({ status: 'error', error: '接口不可用' });
  assert.equal(failed.label, '检测失败');
  assert.match(failed.detail, /接口不可用/);
  assert.equal(failed.tone, 'danger');

  const timedOut = describeAgentDetection({
    status: 'done',
    result: {
      adapterId: 'claude-code',
      displayName: 'Claude Code',
      installed: true,
      loginState: 'unknown',
      timedOut: true,
      detail: '登录态探测超时',
      checkedAt: '2026-12-15T00:00:00.000Z',
      durationMs: 10000,
    },
  });
  assert.equal(timedOut.label, '检测超时');
  assert.equal(timedOut.tone, 'warning');

  const notInstalled = describeAgentDetection({
    status: 'done',
    result: {
      adapterId: 'codex-cli',
      displayName: 'Codex CLI',
      installed: false,
      loginState: 'unknown',
      detail: '未找到 CLI',
      checkedAt: '2026-12-15T00:00:00.000Z',
      durationMs: 8,
      timedOut: false,
    },
  });
  assert.equal(notInstalled.label, '未安装');
  assert.equal(notInstalled.tone, 'muted');
});
