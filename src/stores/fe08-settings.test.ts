import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createSettingsStore,
  describeAgentDetection,
  isDevSpecsVisible,
  type AgentDetectionEntry,
} from './settingsStore';
import {
  RuntimePolicyPanel,
  type ExtendedSettingsState,
} from '../components/modules/SettingsExtendedPanels';
import type {
  AgentCapabilityResponse,
  AgentDetectResult,
} from '../services/api/settingsApi';

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ code: 0, message: 'OK', data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function makeStore(isRealMode: boolean) {
  return createSettingsStore(isRealMode, () => ({
    isRealMode,
    addToast: () => {},
    refreshRealSnapshot: async () => {},
  }));
}

const DETECT_RESULT: AgentDetectResult = {
  adapterId: 'codex-cli',
  displayName: 'Codex CLI',
  installed: true,
  executablePath: 'C:/bin/codex.exe',
  version: 'codex 1.2.3',
  loginState: 'detected',
  detail: '已登录',
  checkedAt: '2026-12-11T10:00:00.000Z',
  durationMs: 120,
  timedOut: false,
};

const CAPABILITY: AgentCapabilityResponse = {
  adapterId: 'codex-cli',
  capabilities: { write: true, readCommand: false },
  capabilityStatus: {},
  unverifiedCapabilities: ['processTreeKill'],
  gates: {
    write: {
      allowed: true,
      code: null,
      adapterId: 'codex-cli',
      missingCapabilities: [],
      reason: null,
    },
    readCommand: {
      allowed: false,
      code: 42230,
      adapterId: 'codex-cli',
      missingCapabilities: ['processTreeKill'],
      reason: '进程树回收能力尚未验证',
    },
  },
};

const RUNTIME_EXT = {
  runTimeoutChatMin: 5,
  runTimeoutCodingMin: 30,
  runTimeoutLongMin: 120,
  runQueueTimeoutMin: 0,
  mergeStrategy: 'merge',
  closeStrategy: 'graceful',
} as unknown as ExtendedSettingsState;

function updateExtNoop<K extends keyof ExtendedSettingsState>(
  _key: K,
  _value: ExtendedSettingsState[K]
): void {}

function renderRuntimePolicy(isRealDataMode: boolean): string {
  const html = renderToStaticMarkup(
    React.createElement(RuntimePolicyPanel, {
      ext: RUNTIME_EXT,
      updateExt: updateExtNoop,
      isRealDataMode,
    })
  );
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
}

test('isDevSpecsVisible 只认 ?dev=1，中文、空格、&、=、# 值不误判', () => {
  assert.equal(isDevSpecsVisible(''), false);
  assert.equal(isDevSpecsVisible('?dev=1'), true);
  assert.equal(isDevSpecsVisible('?dev=1&from=start'), true);
  assert.equal(isDevSpecsVisible('?dev=10'), false);
  assert.equal(isDevSpecsVisible('?note=dev%3D1'), false);

  const encoded = encodeURIComponent('中文 空格 & = #');
  assert.equal(isDevSpecsVisible(`?note=${encoded}`), false);
  assert.equal(isDevSpecsVisible(`?note=${encoded}&dev=0`), false);
  assert.equal(isDevSpecsVisible(`?note=${encoded}&dev=1`), true);
});

test('real 执行与合并策略可见文案不含演示/仿真/模拟并保留未接入', () => {
  const realText = renderRuntimePolicy(true);
  assert.match(realText, /执行与合并策略/);
  assert.match(realText, /未接入/);
  assert.doesNotMatch(realText, /演示|仿真|模拟/);

  const demoText = renderRuntimePolicy(false);
  assert.match(demoText, /演示配置/);
  assert.doesNotMatch(demoText, /未接入/);
});

test('demo/real 初始状态：real 下 custom-api 网关为 null，demo 保持演示状态', () => {
  const demoStore = makeStore(false);
  const demoProvider = demoStore
    .getState()
    .modelProviders.find((provider) => provider.id === 'custom-api');
  assert.equal(demoStore.getState().isRealDataMode, false);
  assert.equal(demoProvider?.gatewayStatus, 'running');
  assert.equal(demoProvider?.gatewayActualPort, 64288);
  assert.deepEqual(demoStore.getState().agentDetections, {});

  const realStore = makeStore(true);
  const realProvider = realStore
    .getState()
    .modelProviders.find((provider) => provider.id === 'custom-api');
  assert.equal(realStore.getState().isRealDataMode, true);
  assert.equal(realProvider?.gatewayStatus, null);
  assert.equal(realProvider?.gatewayActualPort, null);
  assert.deepEqual(realStore.getState().agentDetections, {});
});

test('real 执行者检测调用真实接口并写入三态与能力门禁', async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url === '/api/v1/agents/detect?ids=codex-cli') {
      return jsonResponse({ items: [DETECT_RESULT], total: 1, timeoutMs: 10000 });
    }
    if (url === '/api/v1/agents/codex-cli/capabilities') {
      return jsonResponse(CAPABILITY);
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    const store = makeStore(true);
    await store.getState().detectExecutors(['codex']);

    assert.deepEqual(calls, [
      { url: '/api/v1/agents/detect?ids=codex-cli', method: 'GET' },
      { url: '/api/v1/agents/codex-cli/capabilities', method: 'GET' },
    ]);

    const entry = store.getState().agentDetections.codex;
    assert.equal(entry.status, 'done');
    assert.equal(entry.result?.installed, true);
    assert.equal(entry.result?.loginState, 'detected');
    assert.equal(entry.capability?.gates.readCommand.allowed, false);
    assert.equal(
      entry.capability?.gates.readCommand.reason,
      '进程树回收能力尚未验证'
    );
    assert.equal(describeAgentDetection(entry).label, '已安装 · 已登录');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('describeAgentDetection 未检测、未安装、超时与失败不伪造成功', () => {
  assert.equal(describeAgentDetection(undefined).label, '未检测');
  assert.equal(describeAgentDetection({ status: 'idle' }).label, '未检测');
  assert.equal(describeAgentDetection({ status: 'detecting' }).label, '检测中');
  assert.equal(
    describeAgentDetection({ status: 'error', error: '网络错误' }).label,
    '检测失败'
  );

  const notInstalled: AgentDetectionEntry = {
    status: 'done',
    result: { ...DETECT_RESULT, installed: false, loginState: 'unknown' },
  };
  assert.equal(describeAgentDetection(notInstalled).label, '未安装');

  assert.equal(
    describeAgentDetection({
      status: 'done',
      result: { ...DETECT_RESULT, timedOut: true },
    }).label,
    '检测超时'
  );
  assert.equal(
    describeAgentDetection({
      status: 'done',
      result: { ...DETECT_RESULT, loginState: 'unknown' },
    }).label,
    '已安装 · 登录态未知'
  );
});
