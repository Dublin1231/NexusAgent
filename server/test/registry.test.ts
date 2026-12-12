import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AdapterRegistry,
  CAPABILITY_GATE_ERROR_CODE,
  DEFAULT_CAPABILITIES_PATH,
  WRITE_REQUIRED_CAPABILITIES,
  createAdapterRegistry,
  resolveAdapterModeTargets,
} from '../agents/registry';
import { FakeAgentAdapter } from '../agents/fakeAgentAdapter';
import { loadDefaultResumeChecker } from '../worktree/worktreeService';

function makeCapEntry(overrides: Record<string, unknown> = {}) {
  return {
    version: '1.0.0',
    preferredProtocol: 'test',
    capabilities: {
      headless: { status: 'verified', evidence: 'TEST#1' },
      customGateway: { status: 'verified', evidence: 'TEST#1' },
      structuredEvents: { status: 'verified', evidence: 'TEST#1' },
      approvalControl: { status: 'verified', evidence: 'TEST#1' },
      loginDetection: { status: 'verified', evidence: 'TEST#1' },
      worktreeCompatible: { status: 'verified', evidence: 'TEST#1' },
      processTreeKill: { status: 'verified', evidence: 'TEST#1' },
      steer: { status: 'verified', evidence: 'TEST#1' },
      usage: { status: 'verified', evidence: 'TEST#1' },
      resume: { status: 'verified', evidence: 'TEST#1' },
      ...overrides,
    },
  };
}

function historicalCapabilityRegistry() {
  const raw = JSON.parse(fs.readFileSync(DEFAULT_CAPABILITIES_PATH, 'utf8'));
  raw['codex-cli'].capabilities.worktreeCompatible.status = 'verified (elevated, ~/.codex)';
  raw['codex-cli'].capabilities.worktreeCompatible.variants.managed_unelevated = {
    status: 'unverified',
    evidence: 'TEST#historical',
  };
  raw['claude-code'].capabilities.processTreeKill = {
    status: 'verified (caveat: historical pre-RA2)',
    evidence: 'TEST#historical',
  };
  return createAdapterRegistry({ rawCapabilities: raw });
}

test('capabilities.json：codex-cli 与 claude-code 的三个新字段类型正确且取值合法', () => {
  const raw = JSON.parse(fs.readFileSync(DEFAULT_CAPABILITIES_PATH, 'utf8'));

  for (const id of ['codex-cli', 'claude-code'] as const) {
    const entry = raw[id];
    assert.ok(entry && typeof entry === 'object', `缺少 ${id} 条目`);
    const caps = entry.capabilities;
    assert.ok(caps && typeof caps === 'object', `${id} 缺少 capabilities`);

    assert.equal(typeof caps.supportsNativeResume, 'boolean', `${id}.supportsNativeResume 必须为 boolean`);
    assert.equal(
      typeof caps.approvalCallbacksAreLiveOnly,
      'boolean',
      `${id}.approvalCallbacksAreLiveOnly 必须为 boolean`
    );
    assert.ok(
      caps.enforcement === 'native' || caps.enforcement === 'client-boundary',
      `${id}.enforcement 必须是 native 或 client-boundary，实际为 ${String(caps.enforcement)}`
    );
  }

  const realResumeChecker = loadDefaultResumeChecker(DEFAULT_CAPABILITIES_PATH);
  assert.equal(realResumeChecker('codex-cli'), true);
  assert.equal(realResumeChecker('claude-code'), true);
});

test('AdapterRegistry：按 adapterId 查 capabilities / capabilityStatus 与注入的历史能力快照门禁口径一致', () => {
  const registry = historicalCapabilityRegistry();
  assert.deepEqual(registry.listAdapterIds().sort(), ['claude-code', 'codex-cli']);

  const claudeCaps = registry.getCapabilities('claude-code');
  const claudeStatus = registry.getCapabilityStatus('claude');
  assert.ok(claudeCaps && claudeStatus);
  assert.equal(claudeCaps.approvalControl, true);
  assert.equal(claudeCaps.processTreeKill, true);
  assert.equal(claudeCaps.worktreeCompatible, true);
  assert.equal(claudeStatus.processTreeKill.status, 'verified');
  assert.match(claudeStatus.processTreeKill.rawStatus ?? '', /caveat/);

  const codexCaps = registry.getCapabilities('codex');
  const codexStatus = registry.getCapabilityStatus('codex-cli');
  assert.ok(codexCaps && codexStatus);
  assert.equal(codexCaps.approvalControl, true);
  assert.equal(codexCaps.processTreeKill, true);
  assert.equal(codexCaps.worktreeCompatible, false);
  assert.equal(codexStatus.processTreeKill.status, 'verified');
  assert.equal(codexStatus.worktreeCompatible.status, 'unverified');
  assert.equal(codexStatus.worktreeCompatible.rawStatus, 'verified (elevated, ~/.codex)');

  // 门禁实际结果：Claude 可写放行；Codex 可写仍拦截 42230（worktreeCompatible），
  // 只读命令任务放行，非命令只读放行
  assert.equal(registry.checkCapabilityGate({ adapterId: 'claude-code', permission: '可写' }).allowed, true);
  assert.equal(registry.checkCapabilityGate({ adapterId: 'claude-code', permission: '需审批' }).allowed, true);

  const codexWriteGate = registry.checkCapabilityGate({ adapterId: 'codex-cli', permission: '可写' });
  assert.equal(codexWriteGate.allowed, false);
  assert.equal(codexWriteGate.code, CAPABILITY_GATE_ERROR_CODE);
  assert.deepEqual(codexWriteGate.missingCapabilities, ['worktreeCompatible']);

  const codexCmdReadGate = registry.checkCapabilityGate({
    adapterId: 'codex-cli',
    permission: '只读',
    willExecuteCommand: true,
  });
  assert.equal(codexCmdReadGate.allowed, true);
  assert.equal(codexCmdReadGate.code, null);
  assert.deepEqual(codexCmdReadGate.missingCapabilities, []);

  const codexPureReadGate = registry.checkCapabilityGate({
    adapterId: 'codex-cli',
    permission: '只读',
    willExecuteCommand: false,
  });
  assert.equal(codexPureReadGate.allowed, true);
});

test('能力门禁：三项缺一即不放行（42230）；全 verified 才放行', () => {
  const rawCapabilities: Record<string, unknown> = {
    'all-verified': makeCapEntry({ enforcement: 'native' }),
  };

  for (const missingKey of WRITE_REQUIRED_CAPABILITIES) {
    rawCapabilities[`missing-${missingKey}`] = makeCapEntry({
      [missingKey]: { status: 'unverified', evidence: 'TEST#missing' },
    });
  }

  const registry = new AdapterRegistry({ rawCapabilities });

  for (const permission of ['可写', '需审批'] as const) {
    const pass = registry.checkCapabilityGate({ adapterId: 'all-verified', permission });
    assert.equal(pass.allowed, true);
    assert.equal(pass.code, null);
    assert.deepEqual(pass.missingCapabilities, []);
    assert.equal(pass.policy.enforcement, 'native');

    for (const missingKey of WRITE_REQUIRED_CAPABILITIES) {
      const blocked = registry.checkCapabilityGate({
        adapterId: `missing-${missingKey}`,
        permission,
      });
      assert.equal(blocked.allowed, false, `${permission} 缺少 ${missingKey} 时必须拦截`);
      assert.equal(blocked.code, 42230);
      assert.deepEqual(blocked.missingCapabilities, [missingKey]);
      assert.match(blocked.reason ?? '', new RegExp(missingKey));
    }
  }

  const unknownBlocked = registry.checkCapabilityGate({ adapterId: 'non-existent', permission: '可写' });
  assert.equal(unknownBlocked.allowed, false);
  assert.equal(unknownBlocked.code, 42230);
  assert.deepEqual(unknownBlocked.missingCapabilities, ['approvalControl', 'processTreeKill', 'worktreeCompatible']);
});

test('AdapterRegistry：未声明的 enforcement 一律按 client-boundary 处理', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-registry-enf-'));
  try {
    const capPath = path.join(tmpDir, 'capabilities.json');
    fs.writeFileSync(
      capPath,
      JSON.stringify({
        'undeclared-adapter': makeCapEntry(),
        'invalid-enforcement': makeCapEntry({ enforcement: 'strict-os' }),
        'native-adapter': makeCapEntry({ enforcement: 'native' }),
        'client-adapter': makeCapEntry({ enforcement: 'client-boundary' }),
      }),
      'utf8'
    );

    const registry = createAdapterRegistry({ capabilitiesPath: capPath });
    assert.equal(registry.getPolicy('undeclared-adapter').enforcement, 'client-boundary');
    assert.equal(registry.getPolicy('invalid-enforcement').enforcement, 'client-boundary');
    assert.equal(registry.getPolicy('native-adapter').enforcement, 'native');
    assert.equal(registry.getPolicy('client-adapter').enforcement, 'client-boundary');
    assert.equal(registry.getPolicy('never-registered').enforcement, 'client-boundary');

    const gate = registry.checkCapabilityGate({ adapterId: 'undeclared-adapter', permission: '可写' });
    assert.equal(gate.policy.enforcement, 'client-boundary');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AdapterRegistry：支持注册内存 FakeAgentAdapter 与解析 NEXUS_ADAPTER 模式目标', () => {
  const registry = createAdapterRegistry({ rawCapabilities: {} });
  const fake = new FakeAgentAdapter({ capabilities: { worktreeCompatible: false, processTreeKill: false } });
  registry.registerAdapter(fake);

  assert.equal(registry.has('fake'), true);
  assert.equal(registry.getCapabilities('fake')?.approvalControl, true);
  assert.equal(registry.getPolicy('fake').enforcement, 'client-boundary');

  const fakeWriteGate = registry.checkCapabilityGate({ adapterId: 'fake', permission: '可写' });
  assert.equal(fakeWriteGate.allowed, false);
  assert.equal(fakeWriteGate.code, 42230);
  assert.deepEqual(fakeWriteGate.missingCapabilities, ['processTreeKill', 'worktreeCompatible']);

  assert.deepEqual(resolveAdapterModeTargets('none'), []);
  assert.deepEqual(resolveAdapterModeTargets('fake'), ['fake']);
  assert.deepEqual(resolveAdapterModeTargets('codex-cli'), ['codex-cli']);
  assert.deepEqual(resolveAdapterModeTargets('claude-code'), ['claude-code']);
  assert.deepEqual(resolveAdapterModeTargets('auto'), ['claude-code', 'codex-cli']);
});
