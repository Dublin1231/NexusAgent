import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_CATALOG,
  INITIAL_EXECUTORS,
  createInitialModelProviders,
  getAgentCatalogItem,
  resolveProviderIdForExecutor,
} from './agentCatalog';

test('AGENT_CATALOG has zero verified entries and marks every non-custom Agent as unverified', () => {
  assert.equal(AGENT_CATALOG.length, 10);

  for (const item of AGENT_CATALOG) {
    assert.notEqual(
      item.integrationStatus,
      'verified',
      `${item.id} must not be marked verified before Windows verification`
    );
    assert.ok(
      !/官方|合作|认证|支持非交互编码|沙箱权限策略/.test(item.description),
      `${item.id} description must remain neutral and free of unverified capability or endorsement claims`
    );

    if (item.id === 'custom-api') {
      assert.equal(item.icon, undefined);
      assert.equal(item.integrationStatus, undefined);
    } else {
      assert.equal(item.integrationStatus, 'unverified');
      assert.equal(item.icon, `/assets/agents/${item.id}.png`);
    }
  }
});

test('Claude Code fallback shortBadge is CC (not A)', () => {
  const claude = getAgentCatalogItem('claude-code');
  assert.ok(claude);
  assert.equal(claude.shortBadge, 'CC');
  assert.equal(claude.icon, '/assets/agents/claude-code.png');
  assert.equal(claude.supportsCustomGateway, 'verified');

  const providers = createInitialModelProviders();
  const claudeProvider = providers.find((p) => p.id === 'claude-code');
  assert.equal(claudeProvider?.shortBadge, 'CC');
  assert.equal(claudeProvider?.integrationStatus, 'unverified');
  assert.equal(claudeProvider?.supportsCustomGateway, 'verified');
});

test('Codex catalog entry is scoped to CLI and keeps desktop explicitly unverified', () => {
  const codex = getAgentCatalogItem('codex');
  assert.ok(codex);
  assert.equal(codex.name, 'Codex CLI');
  assert.equal(codex.supportsCustomGateway, 'verified');
  assert.match(codex.supportsCustomGatewayDetail ?? '', /桌面版未验证/);

  const gemini = getAgentCatalogItem('gemini-cli');
  assert.ok(gemini);
  assert.equal(gemini.supportsCustomGateway, 'unverified');
});

test('resolveProviderIdForExecutor maps executor IDs and names to catalog provider IDs', () => {
  assert.equal(resolveProviderIdForExecutor('exec-codex', INITIAL_EXECUTORS), 'codex');
  assert.equal(resolveProviderIdForExecutor('exec-claude', INITIAL_EXECUTORS), 'claude-code');
  assert.equal(resolveProviderIdForExecutor('exec-codex-qa', INITIAL_EXECUTORS), 'codex');
  assert.equal(resolveProviderIdForExecutor('Codex · 测试'), 'codex');
  assert.equal(resolveProviderIdForExecutor('Claude Code'), 'claude-code');
  assert.equal(resolveProviderIdForExecutor('Gemini CLI'), 'gemini-cli');
  assert.equal(resolveProviderIdForExecutor('自定义模型'), 'custom-api');
});
