import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createAgentRouter } from '../routes/agentRoutes';
import {
  AdapterRegistry,
  createAdapterRegistry,
  CAPABILITY_GATE_ERROR_CODE,
  DEFAULT_CAPABILITIES_PATH,
} from '../agents/registry';
import { startTestServer, TEST_TOKEN } from './helpers';

const REAL = { NEXUS_DATA_MODE: 'real', NEXUS_FS_MODE: 'real' };

function historicalCapabilityRegistry(): AdapterRegistry {
  const raw = JSON.parse(fs.readFileSync(DEFAULT_CAPABILITIES_PATH, 'utf8'));
  raw['codex-cli'].capabilities.worktreeCompatible.status = 'verified (elevated, ~/.codex)';
  raw['codex-cli'].capabilities.worktreeCompatible.variants.managed_unelevated = {
    status: 'unverified',
    evidence: 'AGENT_ROUTES_TEST_INJECTED',
  };
  raw['claude-code'].capabilities.processTreeKill = {
    status: 'verified (caveat: historical pre-RA2)',
    evidence: 'AGENT_ROUTES_TEST_INJECTED',
  };
  return new AdapterRegistry({ rawCapabilities: raw });
}

test('agentRoutes：沿用本机鉴权（无 token 返回 401）与统一响应包络', async () => {
  const srv = await startTestServer(REAL);
  try {
    const unauthDetect = await fetch(`${srv.baseUrl}/api/v1/agents/detect`);
    assert.equal(unauthDetect.status, 401);
    const unauthDetectBody = (await unauthDetect.json()) as any;
    assert.equal(unauthDetectBody.code, 40100);
    assert.equal(unauthDetectBody.data, null);

    const unauthCap = await fetch(`${srv.baseUrl}/api/v1/agents/codex-cli/capabilities`);
    assert.equal(unauthCap.status, 401);
    const unauthCapBody = (await unauthCap.json()) as any;
    assert.equal(unauthCapBody.code, 40100);
    assert.equal(unauthCapBody.data, null);

    // 非法 token / 错误 Origin 同样拒绝
    const badOrigin = await fetch(`${srv.baseUrl}/api/v1/agents/codex-cli/capabilities`, {
      headers: {
        'x-nexus-local-token': TEST_TOKEN,
        origin: 'https://evil.example.com',
      },
    });
    assert.equal(badOrigin.status, 403);
    assert.equal(((await badOrigin.json()) as any).code, 40300);
  } finally {
    await srv.close();
  }
});

test('agentRoutes：GET /api/v1/agents/:id/capabilities 返回注入历史能力快照的字段与门禁', async () => {
  const app = express();
  app.use(createAgentRouter({ registry: historicalCapabilityRegistry() }));
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const api = async (pathname: string) => {
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`);
    return { status: response.status, body: (await response.json()) as any };
  };
  try {
    const codexRes = await api('/api/v1/agents/codex-cli/capabilities');
    assert.equal(codexRes.status, 200, JSON.stringify(codexRes.body));
    assert.equal(codexRes.body.code, 0);
    assert.equal(codexRes.body.message, 'OK');
    assert.ok(typeof codexRes.body.traceId === 'string');
    assert.ok(typeof codexRes.body.timestamp === 'number');
    assert.ok(typeof codexRes.body.revision === 'number');

    const codex = codexRes.body.data;
    assert.equal(codex.adapterId, 'codex-cli');
    assert.equal(codex.preferredProtocol, 'app-server');
    assert.deepEqual(codex.policy, {
      supportsNativeResume: true,
      approvalCallbacksAreLiveOnly: true,
      enforcement: 'client-boundary',
    });
    assert.equal(codex.capabilities.steer, false);
    assert.equal(codex.capabilities.processTreeKill, true);
    assert.equal(codex.capabilities.worktreeCompatible, false);
    assert.equal(codex.capabilityStatus.steer.status, 'unverified');
    assert.equal(codex.capabilityStatus.processTreeKill.status, 'verified');
    assert.equal(codex.capabilityStatus.worktreeCompatible.status, 'unverified');
    assert.equal(codex.capabilityStatus.worktreeCompatible.rawStatus, 'verified (elevated, ~/.codex)');
    assert.deepEqual(codex.unverifiedCapabilities, ['worktreeCompatible', 'steer']);
    assert.equal(codex.gates.write.allowed, false);
    assert.equal(codex.gates.write.code, CAPABILITY_GATE_ERROR_CODE);
    assert.equal(codex.gates.readCommand.allowed, true);
    assert.equal(codex.gates.readCommand.code, null);

    // 别名 codex 解析与 codex-cli 一致
    const aliasRes = await api('/api/v1/agents/codex/capabilities');
    assert.equal(aliasRes.status, 200);
    assert.equal(aliasRes.body.data.adapterId, 'codex-cli');

    // claude-code 全项 verified
    const claudeRes = await api('/api/v1/agents/claude-code/capabilities');
    assert.equal(claudeRes.status, 200);
    assert.equal(claudeRes.body.code, 0);
    const claude = claudeRes.body.data;
    assert.equal(claude.adapterId, 'claude-code');
    assert.equal(claude.preferredProtocol, 'agent-sdk');
    assert.deepEqual(claude.unverifiedCapabilities, []);
    assert.equal(claude.gates.write.allowed, true);
    assert.match(claude.capabilityStatus.processTreeKill.rawStatus ?? '', /caveat/);

    // 未知适配器 404
    const unknownRes = await api('/api/v1/agents/non-existent/capabilities');
    assert.equal(unknownRes.status, 404);
    assert.equal(unknownRes.body.code, 40400);
    assert.equal(unknownRes.body.data, null);

    // 非法 id 422
    const invalidRes = await api('/api/v1/agents/bad$id/capabilities');
    assert.equal(invalidRes.status, 422);
    assert.equal(invalidRes.body.code, 40002);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('agentRoutes：GET /api/v1/agents/detect 挂载可用、参数校验严谨、不读凭据路径', async () => {
  const srv = await startTestServer(REAL);
  const accessed: string[] = [];
  const origReadFileSync = fs.readFileSync;
  const origExistsSync = fs.existsSync;
  const origOpenSync = fs.openSync;
  const origPromisesReadFile = fs.promises.readFile;
  (fs as any).readFileSync = (p: any, ...rest: any[]) => {
    accessed.push(String(p));
    return (origReadFileSync as any).call(fs, p, ...rest);
  };
  (fs as any).existsSync = (p: any) => {
    accessed.push(String(p));
    return origExistsSync.call(fs, p);
  };
  (fs as any).openSync = (p: any, ...rest: any[]) => {
    accessed.push(String(p));
    return (origOpenSync as any).call(fs, p, ...rest);
  };
  (fs.promises as any).readFile = (p: any, ...rest: any[]) => {
    accessed.push(String(p));
    return (origPromisesReadFile as any).call(fs.promises, p, ...rest);
  };

  try {
    const res = await srv.api('/api/v1/agents/detect');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.code, 0);
    assert.equal(res.body.data.timeoutMs, 10_000);
    assert.equal(res.body.data.total, res.body.data.items.length);

    const ids = (res.body.data.items as any[]).map((x) => x.adapterId).sort();
    assert.deepEqual(ids, ['claude-code', 'codex-cli']);
    for (const item of res.body.data.items as any[]) {
      assert.equal(typeof item.installed, 'boolean');
      assert.ok(['detected', 'not_detected', 'unknown'].includes(item.loginState));
      assert.equal(typeof item.timedOut, 'boolean');
      assert.equal(typeof item.durationMs, 'number');
    }

    // 参数校验
    const emptyIds = await srv.api('/api/v1/agents/detect?ids=');
    assert.equal(emptyIds.status, 422);
    assert.equal(emptyIds.body.code, 40002);

    const badIds = await srv.api('/api/v1/agents/detect?ids=codex,bad$id');
    assert.equal(badIds.status, 422);
    assert.equal(badIds.body.code, 40002);

    for (const hit of accessed) {
      const lower = hit.toLowerCase();
      assert.ok(!lower.includes('.codex'), `禁止访问 .codex 路径：${hit}`);
      assert.ok(!lower.includes('.claude'), `禁止访问 .claude 路径：${hit}`);
      assert.ok(!lower.includes('auth.json'), `禁止访问 auth.json：${hit}`);
      assert.ok(!lower.includes('.credentials.json'), `禁止访问 .credentials.json：${hit}`);
    }
  } finally {
    fs.readFileSync = origReadFileSync;
    fs.existsSync = origExistsSync;
    fs.openSync = origOpenSync;
    fs.promises.readFile = origPromisesReadFile;
    await srv.close();
  }
});

test('agentRoutes：detectFn 返回三态时路由原样封装并返回', async () => {
  const registry = createAdapterRegistry();
  const app = express();
  app.use(
    createAgentRouter({
      registry,
      detectTimeoutMs: 10_000,
      detectFn: async (opts) => {
        assert.equal(opts.timeoutMs, 10_000);
        assert.deepEqual(opts.adapterIds, ['codex-cli', 'claude-code', 'gemini-cli']);
        return [
          {
            adapterId: 'codex-cli',
            displayName: 'Codex CLI',
            installed: true,
            executablePath: 'C:\\bin\\codex.exe',
            version: 'codex-cli 0.172.0',
            loginState: 'detected',
            timedOut: false,
            durationMs: 12,
            checkedAt: '2026-11-28T00:00:00.000Z',
          },
          {
            adapterId: 'claude-code',
            displayName: 'Claude Code',
            installed: true,
            executablePath: 'C:\\bin\\claude.exe',
            version: '2.1.331',
            loginState: 'not_detected',
            timedOut: false,
            durationMs: 15,
            checkedAt: '2026-11-28T00:00:00.000Z',
          },
          {
            adapterId: 'gemini-cli',
            displayName: 'Gemini CLI',
            installed: false,
            loginState: 'unknown',
            timedOut: false,
            durationMs: 8,
            checkedAt: '2026-11-28T00:00:00.000Z',
          },
        ];
      },
    })
  );

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/agents/detect?ids=codex-cli,claude-code,gemini-cli`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.code, 0);
    assert.equal(body.data.total, 3);
    assert.deepEqual(
      body.data.items.map((i: any) => i.loginState),
      ['detected', 'not_detected', 'unknown']
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
