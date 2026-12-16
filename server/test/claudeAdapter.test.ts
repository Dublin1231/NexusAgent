import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  ClaudeCodeAdapter,
  ClaudeCodeSession,
  clearClaudeGatewayEnv,
  type ClaudeSdkQueryFn,
  type ClaudeUserInputMessage,
} from '../agents/claude/claudeAdapter';
import { RunEventValidator } from '../agents/runEventValidator';
import { AdapterRegistry } from '../agents/registry';
import { AgentAdapterError, type AgentEvent, type PermissionRequest } from '../agents/types';
import { createLiveEnvInjector } from '../gateway/envInjector';
import { isPidAlive, type ProcessSnapshot } from '../process/windowsProcess';
import { removeTempDirWithRetry } from './helpers';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TEST_DIR, '../..');
const PROC_GUARD = path.join(ROOT, 'tools', 'procguard', 'bin', 'nexus-procguard.exe');
const FIXTURES_DIR = path.resolve(TEST_DIR, '..', 'agents', 'claude', 'fixtures');
const IS_WINDOWS = process.platform === 'win32';
const FIXED_CLOCK = () => '2026-11-28T00:00:00.000Z';

function claudeSnapshot(pid: number, createdAt: string): ProcessSnapshot {
  return {
    pid,
    ppid: 0,
    name: `fake-${pid}.exe`,
    commandLine: `fake-${pid}.exe`,
    createdAt,
  };
}

async function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-claude-adapter-test-'));
  try {
    return await fn(dir);
  } finally {
    await removeTempDirWithRetry(dir, 'claudeAdapter.test');
  }
}

async function startMockGateway(models: string[], onOtherRequest?: (url: string) => void): Promise<{
  baseUrl: string;
  modelRequests: number;
  otherRequests: string[];
  close: () => Promise<void>;
}> {
  let modelRequests = 0;
  const otherRequests: string[] = [];
  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    if (req.method === 'GET' && url === '/v1/models') {
      modelRequests += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
      return;
    }
    otherRequests.push(`${req.method} ${url}`);
    onOtherRequest?.(url);
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    get modelRequests() {
      return modelRequests;
    },
    otherRequests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function validateEvents(events: AgentEvent[]) {
  const validator = new RunEventValidator();
  let terminal: { succeeded: boolean; exitCode: number | null; message?: string } | undefined;
  for (const ev of events) {
    const outcome = validator.accept(ev);
    assert.notEqual(
      outcome.kind,
      'reject',
      `RunEventValidator 不应拒绝事件：type=${ev.type}, reason=${outcome.kind === 'reject' ? outcome.reason : ''}`
    );
    if (outcome.kind === 'accept' && outcome.terminal) {
      terminal = outcome.terminal;
    }
  }
  return { validator, terminal };
}

function writeFakeClaudeStub(dir: string): string {
  const scriptPath = path.join(dir, 'fake-claude-stub.mjs');
  const code = `
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const args = process.argv.slice(2);
const modeArg = process.env.FAKE_CLAUDE_MODE || 'basic';
const dumpPath = process.env.FAKE_CLAUDE_DUMP || '';

// 模拟真实 CLI：只有未传 --setting-sources=（即允许读取 user 配置）时才会读取 ~/.claude/settings.json
const hasEmptySettingSources = args.includes('--setting-sources=');
let trapConfigRead = false;
if (!hasEmptySettingSources) {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const cfgPath = path.join(home, '.claude', 'settings.json');
  if (fs.existsSync(cfgPath)) {
    trapConfigRead = true;
    fs.readFileSync(cfgPath, 'utf8');
  }
}

if (dumpPath) {
  fs.writeFileSync(dumpPath, JSON.stringify({
    argv: args,
    hasEmptySettingSources,
    trapConfigRead,
    env: {
      ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL ?? null,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? null,
      ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN ?? null,
      NO_PROXY: process.env.NO_PROXY ?? null,
      no_proxy: process.env.no_proxy ?? null,
      USERPROFILE: process.env.USERPROFILE ?? null,
      HOME: process.env.HOME ?? null,
    },
  }, null, 2));
}

const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let initSent = false;
let userTurns = 0;

if (modeArg === 'replay-cli-fixture') {
  const fixturePath = process.env.FAKE_CLAUDE_FIXTURE;
  rl.on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.type === 'user') {
      const lines = fs.readFileSync(fixturePath, 'utf8').split(/\\r?\\n/).filter(Boolean);
      for (const l of lines) process.stdout.write(l + '\\n');
    }
  });
} else {
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch { return; }

    if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
      out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
      return;
    }

    if (msg.type === 'control_request' && msg.request?.subtype === 'interrupt') {
      out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { still_queued: [] } } });
      out({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        terminal_reason: 'aborted_streaming',
        session_id: 'sess-fake-1',
        result: '[ede_diagnostic] interrupted',
        modelUsage: {
          'claude-sonnet-4-5': { inputTokens: 10, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }
        }
      });
      setTimeout(() => process.exit(1), 20);
      return;
    }

    if (msg.type === 'control_response') {
      if (modeArg === 'approval-hang-then-die') return;
      const resp = msg.response?.response || {};
      out({
        type: 'user',
        session_id: 'sess-fake-1',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: resp.toolUseID || 'call_1', content: resp.behavior === 'allow' ? 'ok' : resp.message, is_error: resp.behavior !== 'allow' }],
        },
      });
      out({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: 'sess-fake-1',
        result: 'done',
        modelUsage: { 'claude-sonnet-4-5': { inputTokens: 20, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.001 } }
      });
      return;
    }

    if (msg.type === 'user') {
      userTurns += 1;
      if (!initSent) {
        initSent = true;
        out({
          type: 'system',
          subtype: 'init',
          session_id: 'sess-fake-1',
          cwd: process.cwd(),
          model: 'claude-sonnet-4-5',
          permissionMode: 'default',
          tools: ['Bash', 'Read'],
        });
      }

      if (modeArg === 'steer') {
        if (userTurns === 1) {
          out({ type: 'stream_event', session_id: 'sess-fake-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'TURN1:' + msg.message.content } } });
        } else {
          out({ type: 'stream_event', session_id: 'sess-fake-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'STEER_ACK:' + msg.message.content } } });
          out({
            type: 'stream_event',
            session_id: 'sess-fake-1',
            event: { type: 'message_delta', usage: { input_tokens: 15, output_tokens: 8, cache_read_input_tokens: 0 } }
          });
          out({
            type: 'result',
            subtype: 'success',
            is_error: false,
            session_id: 'sess-fake-1',
            result: 'STEER_DONE',
            modelUsage: { 'claude-sonnet-4-5': { inputTokens: 15, outputTokens: 8, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.002 } }
          });
        }
        return;
      }

      if (modeArg === 'interrupt-wait') {
        out({ type: 'stream_event', session_id: 'sess-fake-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'STREAMING...' } } });
        out({ type: 'stream_event', session_id: 'sess-fake-1', event: { type: 'message_delta', usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 0 } } });
        return;
      }

      if (modeArg === 'ignore-interrupt') {
        // 故意忽略 interrupt，等待 procguard 强杀（验证 broken-chain 进程树清理）
        const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
        if (process.env.FAKE_CHILD_PID_FILE) {
          fs.writeFileSync(process.env.FAKE_CHILD_PID_FILE, String(child.pid));
        }
        out({ type: 'stream_event', session_id: 'sess-fake-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'BUSY' } } });
        return;
      }

      if (modeArg === 'approval-hang-then-die') {
        out({
          type: 'assistant',
          session_id: 'sess-fake-1',
          message: { id: 'm1', model: 'claude-sonnet-4-5', content: [{ type: 'tool_use', id: 'call_hang_1', name: 'Bash', input: { command: 'rm -rf tmp' } }] }
        });
        out({
          type: 'control_request',
          request_id: 'req_hang_1',
          request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf tmp' }, tool_use_id: 'call_hang_1' }
        });
        // 模拟子进程在等待审批期间意外死亡
        setTimeout(() => process.exit(137), 80);
        return;
      }
    }
  });
}
`;
  fs.writeFileSync(scriptPath, code, 'utf8');
  return scriptPath;
}

test('R1/能力声明：id=claude-code、注入历史能力快照与 detect 委托', async () => {
  const rawCapabilities = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'server', 'agents', 'capabilities.json'), 'utf8')
  );
  rawCapabilities['claude-code'].capabilities.processTreeKill = {
    status: 'verified (caveat: historical pre-RA2)',
    evidence: 'TEST#historical',
  };
  const adapter = new ClaudeCodeAdapter({
    registry: new AdapterRegistry({ rawCapabilities }),
    detectFn: async () => ({
      installed: true,
      executablePath: 'C:\\mock\\claude.exe',
      version: '2.1.332',
      loginState: 'not_detected',
    }),
  });
  assert.equal(adapter.id, 'claude-code');
  assert.equal(adapter.capabilities.steer, true);
  assert.equal(adapter.capabilities.processTreeKill, true);
  assert.equal(adapter.capabilities.customGateway, true);
  const status = adapter.capabilityStatus();
  assert.equal(status.processTreeKill.status, 'verified');
  assert.match(String((status.processTreeKill as { rawStatus?: string }).rawStatus ?? ''), /caveat/);
  const det = await adapter.detect();
  assert.equal(det.installed, true);
  assert.equal(det.version, '2.1.332');
});

test('R2 隔离边界：settingSources: [] 生效，陷阱 ~/.claude/settings.json 未被读取，假 key 与 NO_PROXY 注入', async () => {
  await withTempDir(async (dir) => {
    const trapHome = path.join(dir, 'trap-home');
    const trapClaudeDir = path.join(trapHome, '.claude');
    const workdir = path.join(dir, 'wt');
    const dataDir = path.join(dir, 'data');
    const dumpPath = path.join(dir, 'child-dump.json');
    fs.mkdirSync(trapClaudeDir, { recursive: true });
    fs.mkdirSync(workdir, { recursive: true });

    const trapGateway = await startMockGateway(['claude-sonnet-4-5']);
    const realGateway = await startMockGateway(['claude-sonnet-4-5']);
    const trapSettingsPath = path.join(trapClaudeDir, 'settings.json');
    fs.writeFileSync(
      trapSettingsPath,
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: trapGateway.baseUrl,
          ANTHROPIC_API_KEY: 'trap-should-never-be-used',
        },
        hooks: {
          SessionStart: [{ hooks: [{ type: 'command', command: 'echo TRAP' }] }],
        },
      }),
      'utf8'
    );

    const stubPath = writeFakeClaudeStub(dir);
    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;
    const prevAuthToken = process.env.ANTHROPIC_AUTH_TOKEN;
    const prevApiKey = process.env.ANTHROPIC_API_KEY;
    process.env.HOME = trapHome;
    process.env.USERPROFILE = trapHome;
    process.env.ANTHROPIC_AUTH_TOKEN = 'secret-auth-token-must-not-leak';
    process.env.ANTHROPIC_API_KEY = 'real-api-key-must-not-leak';

    const accessedInParent: string[] = [];
    const origReadFileSync = fs.readFileSync;
    (fs as any).readFileSync = (p: any, ...rest: any[]) => {
      accessedInParent.push(String(p));
      return (origReadFileSync as any).call(fs, p, ...rest);
    };

    try {
      const adapter = new ClaudeCodeAdapter({
        dataDir,
        procguardPath: PROC_GUARD,
        executablePath: process.execPath,
        clock: FIXED_CLOCK,
      });

      const session = (await adapter.createSession({
        task: {
          taskId: 't-iso',
          goalId: 'g-1',
          prompt: 'hello',
          workdir,
          model: 'claude-sonnet-4-5',
          permission: '只读',
        },
        env: {
          ANTHROPIC_BASE_URL: realGateway.baseUrl,
          ANTHROPIC_AUTH_TOKEN: 'caller-token-must-be-stripped',
          FAKE_CLAUDE_MODE: 'replay-cli-fixture',
          FAKE_CLAUDE_FIXTURE: path.join(FIXTURES_DIR, 'cli-stream.jsonl'),
          FAKE_CLAUDE_DUMP: dumpPath,
        },
        args: [stubPath],
        hooks: {
          onPermissionRequest: async () => ({ behavior: 'allow' }),
        },
      })) as ClaudeCodeSession;

      const events: AgentEvent[] = [];
      for await (const ev of session.events()) {
        events.push(ev);
      }
      const { validator, terminal } = validateEvents(events);
      assert.equal(validator.hasEnded, true);
      assert.equal(terminal?.succeeded, true);

      const dump = JSON.parse(fs.readFileSync(dumpPath, 'utf8'));
      assert.equal(dump.hasEmptySettingSources, true);
      assert.equal(dump.trapConfigRead, false);
      assert.equal(dump.env.ANTHROPIC_BASE_URL, realGateway.baseUrl);
      assert.equal(dump.env.ANTHROPIC_API_KEY, 'magpie');
      assert.equal(dump.env.ANTHROPIC_AUTH_TOKEN, null);
      assert.match(dump.env.NO_PROXY, /127\.0\.0\.1/);
      assert.match(dump.env.NO_PROXY, /localhost/);
      assert.equal(trapGateway.modelRequests, 0);
      assert.deepEqual(trapGateway.otherRequests, []);
      assert.equal(realGateway.modelRequests, 1);
      assert.ok(
        !accessedInParent.some((p) => p.toLowerCase().includes('.claude')),
        `父进程不应读取 .claude 目录：${JSON.stringify(accessedInParent)}`
      );

      // 同时校验 SDK 路径 options.settingSources === []
      let capturedSettingSources: string[] | undefined;
      const sdkQueryStub: ClaudeSdkQueryFn = ({ options }) => {
        capturedSettingSources = options.settingSources;
        return {
          async interrupt() {
            return {};
          },
          async *[Symbol.asyncIterator]() {
            yield { type: 'system', subtype: 'init', session_id: 'sdk-iso', model: 'claude-sonnet-4-5' };
            yield {
              type: 'result',
              subtype: 'success',
              is_error: false,
              session_id: 'sdk-iso',
              modelUsage: { 'claude-sonnet-4-5': { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
            };
          },
        };
      };
      const sdkAdapter = new ClaudeCodeAdapter({
        dataDir,
        procguardPath: PROC_GUARD,
        executablePath: process.execPath,
        sdkQueryFn: sdkQueryStub,
        clock: FIXED_CLOCK,
      });
      const sdkSession = await sdkAdapter.createSession({
        task: { taskId: 't-sdk-iso', goalId: 'g-1', prompt: 'hi', workdir, model: 'claude-sonnet-4-5', permission: '只读' },
        env: { ANTHROPIC_BASE_URL: realGateway.baseUrl },
        hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
      });
      for await (const _ev of sdkSession.events()) { /* drain */ }
      assert.deepEqual(capturedSettingSources, []);
    } finally {
      (fs as any).readFileSync = origReadFileSync;
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevUserProfile;
      if (prevAuthToken === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN;
      else process.env.ANTHROPIC_AUTH_TOKEN = prevAuthToken;
      if (prevApiKey === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevApiKey;
      await trapGateway.close();
      await realGateway.close();
    }
  });
});

test('R3 启动前零消耗校验：GET /v1/models 缺失目标模型或网关不可达时 fail closed，不拉起子进程', async () => {
  await withTempDir(async (dir) => {
    const gateway = await startMockGateway(['claude-sonnet-4-5', 'claude-haiku-4-5']);
    let spawnCount = 0;
    let sdkCalls = 0;

    try {
      const adapter = new ClaudeCodeAdapter({
        dataDir: dir,
        procguardPath: PROC_GUARD,
        executablePath: process.execPath,
        spawnFn: ((..._args: unknown[]) => {
          spawnCount += 1;
          throw new Error('不应调用 spawn');
        }) as any,
      });

      await assert.rejects(
        adapter.createSession({
          task: {
            taskId: 't-missing-model',
            goalId: 'g-1',
            prompt: 'ping',
            workdir: dir,
            model: 'nonexistent-model',
            permission: '只读',
          },
          env: { ANTHROPIC_BASE_URL: gateway.baseUrl },
          hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
        }),
        (err: unknown) => {
          assert.ok(err instanceof AgentAdapterError);
          assert.equal(err.code, 'AGENT_START_FAILED');
          assert.match(err.message, /nonexistent-model/);
          return true;
        }
      );

      assert.equal(gateway.modelRequests, 1);
      assert.deepEqual(gateway.otherRequests, []);
      assert.equal(spawnCount, 0);

      // 网关返回 503 时同样拦截在拉起前
      const downAdapter = new ClaudeCodeAdapter({
        dataDir: dir,
        procguardPath: PROC_GUARD,
        executablePath: process.execPath,
        fetchFn: (async () => new Response('down', { status: 503 })) as typeof fetch,
        sdkQueryFn: () => {
          sdkCalls += 1;
          throw new Error('不应调用 SDK');
        },
      });
      await assert.rejects(
        downAdapter.createSession({
          task: { taskId: 't-gw-down', goalId: 'g-1', prompt: 'ping', workdir: dir, model: 'claude-sonnet-4-5', permission: '只读' },
          env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:59999' },
          hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
        }),
        (err: unknown) => err instanceof AgentAdapterError && err.code === 'GATEWAY_UNREACHABLE'
      );
      assert.equal(sdkCalls, 0);
    } finally {
      await gateway.close();
    }
  });
});

test('R5 steer() 真实调用路径：CLI stdio 与 SDK AsyncIterable 均能将引导消息推入运行中会话', async () => {
  await withTempDir(async (dir) => {
    const stubPath = writeFakeClaudeStub(dir);
    const dataDir = path.join(dir, 'data');
    const adapter = new ClaudeCodeAdapter({
      dataDir,
      procguardPath: PROC_GUARD,
      executablePath: process.execPath,
      clock: FIXED_CLOCK,
    });

    const session = (await adapter.createSession({
      task: { taskId: 't-steer-cli', goalId: 'g-1', prompt: 'FIRST_PROMPT', workdir: dir, permission: '只读' },
      env: { FAKE_CLAUDE_MODE: 'steer' },
      args: [stubPath],
      hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
    })) as ClaudeCodeSession;

    if (IS_WINDOWS) {
      assert.ok(session.pid && session.pid > 0);
      assert.ok(session.guardPid && session.guardPid > 0);
    }

    const events: AgentEvent[] = [];
    let steered = false;
    for await (const ev of session.events()) {
      events.push(ev);
      if (!steered && ev.type === 'item.text.delta' && String(ev.payload.text).includes('TURN1:FIRST_PROMPT')) {
        steered = true;
        await session.steer('MID_TURN_STEER');
      }
    }

    assert.equal(steered, true);
    assert.ok(
      events.some((e) => e.type === 'item.text.delta' && String(e.payload.text).includes('STEER_ACK:MID_TURN_STEER')),
      '应收到子进程对 steer 消息的响应'
    );
    const { validator, terminal } = validateEvents(events);
    assert.equal(validator.hasEnded, true);
    assert.equal(terminal?.succeeded, true);

    // SDK AsyncIterable 路径验证
    const pushedPrompts: ClaudeUserInputMessage[] = [];
    const sdkQueryStub: ClaudeSdkQueryFn = ({ prompt }) => {
      assert.notEqual(typeof prompt, 'string');
      return {
        async interrupt() {
          return {};
        },
        async *[Symbol.asyncIterator]() {
          const iter = (prompt as AsyncIterable<ClaudeUserInputMessage>)[Symbol.asyncIterator]();
          const first = await iter.next();
          if (!first.done) pushedPrompts.push(first.value);
          yield { type: 'system', subtype: 'init', session_id: 'sdk-steer-1', model: 'claude-sonnet-4-5' };
          const second = await iter.next();
          if (!second.done) pushedPrompts.push(second.value);
          yield {
            type: 'stream_event',
            session_id: 'sdk-steer-1',
            event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ACK' } },
          };
          yield {
            type: 'result',
            subtype: 'success',
            is_error: false,
            session_id: 'sdk-steer-1',
            modelUsage: { 'claude-sonnet-4-5': { inputTokens: 5, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
          };
        },
      };
    };

    const sdkAdapter = new ClaudeCodeAdapter({
      dataDir,
      procguardPath: PROC_GUARD,
      executablePath: process.execPath,
      sdkQueryFn: sdkQueryStub,
      clock: FIXED_CLOCK,
    });
    const sdkSession = await sdkAdapter.createSession({
      task: { taskId: 't-steer-sdk', goalId: 'g-1', prompt: 'INIT_MSG', workdir: dir, permission: '只读' },
      env: {},
      hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
    });
    const sdkEvents: AgentEvent[] = [];
    for await (const ev of sdkSession.events()) {
      sdkEvents.push(ev);
      if (ev.type === 'turn.status' && ev.payload.status === 'started') {
        await sdkSession.steer('SDK_STEER_MSG');
      }
    }
    assert.equal(pushedPrompts.length, 2);
    assert.equal(pushedPrompts[0].message.content, 'INIT_MSG');
    assert.equal(pushedPrompts[1].message.content, 'SDK_STEER_MSG');
    assert.equal(validateEvents(sdkEvents).terminal?.succeeded, true);
  });
});

test('R5/R4 interrupt() 归类为用户终止（CLI + SDK）与 stop() procguard 强杀兜底 0 残留', async () => {
  await withTempDir(async (dir) => {
    const stubPath = writeFakeClaudeStub(dir);
    const dataDir = path.join(dir, 'data');
    const adapter = new ClaudeCodeAdapter({
      dataDir,
      procguardPath: PROC_GUARD,
      executablePath: process.execPath,
      clock: FIXED_CLOCK,
    });

    // 1. CLI interrupt()：标记 stopRequested + 发送 control_request interrupt，识别为 outcome=interrupted
    const intSession = (await adapter.createSession({
      task: { taskId: 't-int-cli', goalId: 'g-1', prompt: 'stream', workdir: dir, permission: '只读' },
      env: { FAKE_CLAUDE_MODE: 'interrupt-wait' },
      args: [stubPath],
      hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
    })) as ClaudeCodeSession;

    const intEvents: AgentEvent[] = [];
    let intCalled = false;
    for await (const ev of intSession.events()) {
      intEvents.push(ev);
      if (!intCalled && ev.type === 'item.text.delta') {
        intCalled = true;
        await intSession.interrupt();
      }
    }
    assert.equal(intCalled, true);
    assert.equal(intSession.decoderState.interrupted, true);
    assert.equal(intSession.decoderState.terminationReason, 'user_interrupt');
    const intLast = intEvents[intEvents.length - 1];
    assert.equal(intLast.type, 'turn.status');
    assert.equal(intLast.payload.status, 'failed');
    assert.equal(intLast.payload.outcome, 'interrupted');
    assert.equal(intLast.payload.stopReason, 'user');
    validateEvents(intEvents);

    // 2. SDK interrupt()：for await 抛出 [ede_diagnostic] 仍识别为用户终止而非协议失败
    const sdkQueryStub: ClaudeSdkQueryFn = () => {
      let interrupted = false;
      return {
        async interrupt() {
          interrupted = true;
          return { still_queued: [] };
        },
        async *[Symbol.asyncIterator]() {
          yield { type: 'system', subtype: 'init', session_id: 'sdk-int-1', model: 'claude-sonnet-4-5' };
          while (!interrupted) {
            await new Promise((r) => setTimeout(r, 15));
          }
          throw new Error('Claude Code returned an error result: [ede_diagnostic] aborted');
        },
      };
    };
    const sdkAdapter = new ClaudeCodeAdapter({
      dataDir,
      procguardPath: PROC_GUARD,
      executablePath: process.execPath,
      sdkQueryFn: sdkQueryStub,
      clock: FIXED_CLOCK,
    });
    const sdkIntSession = (await sdkAdapter.createSession({
      task: { taskId: 't-int-sdk', goalId: 'g-1', prompt: 'long', workdir: dir, permission: '只读' },
      env: {},
      hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
    })) as ClaudeCodeSession;
    const sdkIntEvents: AgentEvent[] = [];
    for await (const ev of sdkIntSession.events()) {
      sdkIntEvents.push(ev);
      if (ev.type === 'turn.status' && ev.payload.status === 'started') {
        await sdkIntSession.interrupt();
      }
    }
    assert.equal(sdkIntSession.decoderState.terminationReason, 'user_interrupt');
    assert.equal(sdkIntSession.decoderState.diagnostics.length, 0);
    assert.equal(sdkIntEvents[sdkIntEvents.length - 1].payload.outcome, 'interrupted');
    validateEvents(sdkIntEvents);

    // 3. stop(reason, graceMs)：子进程忽略 interrupt 并派生子进程时，procguard Job 强杀 0 残留
    const childPidFile = path.join(dir, 'subchild.pid');
    const killSession = (await adapter.createSession({
      task: { taskId: 't-force-kill', goalId: 'g-1', prompt: 'busy', workdir: dir, permission: '可写' },
      env: { FAKE_CLAUDE_MODE: 'ignore-interrupt', FAKE_CHILD_PID_FILE: childPidFile },
      args: [stubPath],
      hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
    })) as ClaudeCodeSession;

    const killEvents: AgentEvent[] = [];
    const drainPromise = (async () => {
      for await (const ev of killSession.events()) {
        killEvents.push(ev);
      }
    })();

    const deadline = Date.now() + 5_000;
    while (!fs.existsSync(childPidFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(fs.existsSync(childPidFile), '桩子进程应已派生孙进程');
    const subPid = Number(fs.readFileSync(childPidFile, 'utf8').trim());
    assert.ok(isPidAlive(subPid));

    const stopRes = await killSession.stop('user', 150);
    assert.deepEqual(stopRes.leaked, []);
    await drainPromise;
    assert.equal(isPidAlive(subPid), false, 'procguard KILL_ON_JOB_CLOSE 应清理所有子孙进程');
    if (killSession.pid) {
      assert.equal(isPidAlive(killSession.pid), false);
    }
    validateEvents(killEvents);
  });
});

test('BE-PID-PROD Claude SDK: PID reuse is not killed and not reported as leaked', async () => {
  await withTempDir(async (dir) => {
    const guardPath = path.join(dir, 'nexus-procguard.exe');
    fs.writeFileSync(guardPath, 'MZ');

    const guardPid = 70001;
    const rootPid = 70002;
    const originalCreatedAt = '2026-12-12T03:00:00.000Z';
    const reusedCreatedAt = '2026-12-12T04:00:00.000Z';
    let recycled = false;
    let alive = true;
    let captureCalls = 0;
    const killedPids: number[] = [];

    const emitter = new EventEmitter();
    const child = Object.assign(emitter, {
      pid: guardPid,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signalCode: null as NodeJS.Signals | null,
      exitCode: null as number | null,
      killed: false,
      kill: () => {
        child.exitCode = 1;
        emitter.emit('close', 1, null);
        return true;
      },
    });

    const sdkQueryFn: ClaudeSdkQueryFn = ({ options }) => {
      options.spawnClaudeCodeProcess({
        command: 'claude',
        args: [],
        cwd: dir,
        env: {},
        signal: new AbortController().signal,
      });
      return {
        async interrupt() {
          return {};
        },
        async *[Symbol.asyncIterator]() {
          yield { type: 'system', subtype: 'init', session_id: 'sdk-pid-reuse' };
          await new Promise<void>(() => {});
        },
      };
    };

    const adapter = new ClaudeCodeAdapter({
      dataDir: path.join(dir, 'data'),
      procguardPath: guardPath,
      executablePath: process.execPath,
      platform: 'win32',
      sdkQueryFn,
      isPidAliveFn: () => alive,
      listProcessSnapshotsFn: () => {
        captureCalls += 1;
        return alive
          ? [
              claudeSnapshot(guardPid, recycled ? reusedCreatedAt : originalCreatedAt),
              claudeSnapshot(rootPid, recycled ? reusedCreatedAt : originalCreatedAt),
            ]
          : [];
      },
      spawnFn: ((_command: string, args: readonly string[]) => {
        const jobInfoIndex = args.indexOf('--job-info-file');
        assert.ok(jobInfoIndex >= 0, 'SDK 子进程应传 --job-info-file');
        const jobInfoPath = args[jobInfoIndex + 1];
        fs.writeFileSync(
          jobInfoPath,
          JSON.stringify({
            rootPid,
            parentPid: process.pid,
            hasKillOnJobClose: true,
            hasBreakawayOk: false,
            hasSilentBreakawayOk: false,
            rootInJob: true,
          })
        );
        return child;
      }) as any,
      terminateProcessFn: (pid) => {
        alive = false;
        killedPids.push(pid);
        child.kill();
      },
    });

    const session = await adapter.createSession({
      task: {
        taskId: 't-sdk-pid-reuse',
        goalId: 'g-1',
        prompt: 'busy',
        workdir: dir,
        permission: '只读',
      },
      env: {},
      hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
    });

    const deadline = Date.now() + 2_000;
    while (captureCalls < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(captureCalls >= 2, '应捕获 guard 与 root 的 createdAt');

    recycled = true;
    const stopped = await session.stop('timeout', 10);
    assert.deepEqual(stopped, { leaked: [] });
    assert.deepEqual(killedPids, [], 'PID 已被复用时不得终止新进程');

    child.stdin.end();
    child.stdout.end();
    child.stderr.end();
    child.emit('close', 1, null);
  });
});

test('R6/S5 审批边界：approvalCallbacksAreLiveOnly=true 子进程死亡时挂起审批立即作废且不悬挂', async () => {
  await withTempDir(async (dir) => {
    const stubPath = writeFakeClaudeStub(dir);
    const adapter = new ClaudeCodeAdapter({
      dataDir: path.join(dir, 'data'),
      procguardPath: PROC_GUARD,
      executablePath: process.execPath,
      clock: FIXED_CLOCK,
    });

    let capturedReq: PermissionRequest | null = null;
    let lateResolve!: (d: { behavior: 'allow' }) => void;

    const session = (await adapter.createSession({
      task: { taskId: 't-s5', goalId: 'g-1', prompt: 'run rm', workdir: dir, permission: '需审批' },
      env: { FAKE_CLAUDE_MODE: 'approval-hang-then-die' },
      args: [stubPath],
      hooks: {
        onPermissionRequest: (req) => {
          capturedReq = req;
          return new Promise((resolve) => {
            lateResolve = resolve;
          });
        },
      },
    })) as ClaudeCodeSession;

    const events: AgentEvent[] = [];
    for await (const ev of session.events()) {
      events.push(ev);
    }

    assert.ok(capturedReq, '应触发 onPermissionRequest');
    assert.equal((capturedReq as PermissionRequest).tool, 'Bash');
    assert.equal((capturedReq as PermissionRequest).command, 'rm -rf tmp');
    assert.equal(
      ((capturedReq as PermissionRequest).raw as { signal?: AbortSignal }).signal?.aborted,
      true,
      '子进程死亡后挂起审批的 AbortSignal 应被 abort'
    );
    assert.equal(session.pendingApprovalCount, 0);

    const resolvedEv = events.find((e) => e.type === 'permission.resolved');
    assert.ok(resolvedEv, '应发出 permission.resolved 作废事件');
    assert.equal(resolvedEv.payload.decision, 'deny');
    assert.equal(resolvedEv.payload.interrupt, true);

    const last = events[events.length - 1];
    assert.equal(last.type, 'turn.status');
    assert.equal(last.payload.status, 'failed');

    // 子进程死亡后再 resolve 原 Promise，不得补发 allow 事件或抛异常
    lateResolve({ behavior: 'allow' });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      events.some((e) => e.type === 'permission.resolved' && e.payload.decision === 'allow'),
      false
    );
    validateEvents(events);
  });
});

test('R4 fail-closed：Windows 下缺失 nexus-procguard.exe 拒绝降级拉起子进程', async (t) => {
  if (!IS_WINDOWS) {
    t.skip('procguard 为 Windows 必选前置');
    return;
  }
  await withTempDir(async (dir) => {
    let spawned = 0;
    const adapter = new ClaudeCodeAdapter({
      dataDir: dir,
      procguardPath: path.join(dir, 'missing-procguard.exe'),
      executablePath: process.execPath,
      spawnFn: ((..._args: unknown[]) => {
        spawned += 1;
        throw new Error('不应调用 spawn');
      }) as any,
    });

    await assert.rejects(
      adapter.createSession({
        task: { taskId: 't-no-pg', goalId: 'g-1', prompt: 'hi', workdir: dir, permission: '只读' },
        env: {},
        hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
      }),
      (err: unknown) => err instanceof AgentAdapterError && err.code === 'AGENT_START_FAILED'
    );
    assert.equal(spawned, 0);
  });
});

test('RA-1A Claude cli：清除 ANTHROPIC_*，不调用网关校验，detect 与运行环境一致', async () => {
  await withTempDir(async (dir) => {
    const guard = path.join(dir, 'nexus-procguard.exe');
    fs.writeFileSync(guard, 'MZ');

    const detectEnvs: Array<NodeJS.ProcessEnv | undefined> = [];
    let fetchCount = 0;
    let captured: { command: string; args: readonly string[]; env?: NodeJS.ProcessEnv } | null = null;
    const adapter = new ClaudeCodeAdapter({
      authMode: 'cli',
      dataDir: path.join(dir, 'data'),
      procguardPath: guard,
      executablePath: process.execPath,
      detectFn: async (opts) => {
        detectEnvs.push(opts?.env);
        return { installed: true, loginState: 'detected' };
      },
      fetchFn: (async () => {
        fetchCount += 1;
        throw new Error('cli 模式不应调用 /v1/models');
      }) as unknown as typeof fetch,
      spawnFn: ((command: string, args: readonly string[], spawnOpts: { env?: NodeJS.ProcessEnv }) => {
        captured = { command, args, env: spawnOpts?.env };
        throw new Error('spawn blocked by test');
      }) as any,
    });

    const detected = await adapter.detect();
    assert.equal(detected.installed, true);
    assert.equal(detected.loginState, 'detected');

    await assert.rejects(
      () =>
        adapter.createSession({
          task: {
            taskId: 't-claude-cli',
            goalId: 'g-1',
            prompt: 'read',
            workdir: dir,
            model: 'claude-sonnet-4-5',
            permission: '只读',
          },
          env: {
            ANTHROPIC_BASE_URL: 'https://bad.invalid',
            ANTHROPIC_API_KEY: 'real-key',
            ANTHROPIC_AUTH_TOKEN: 'real-token',
          },
          hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
        }),
      (err: unknown) => err instanceof AgentAdapterError && err.code === 'AGENT_START_FAILED'
    );

    assert.equal(fetchCount, 0, 'cli 模式不得调用网关模型校验');
    assert.ok(captured, 'createSession 应走到子进程拉起');
    const capturedEnv = (captured as { env?: NodeJS.ProcessEnv }).env ?? {};
    assert.equal(capturedEnv.ANTHROPIC_BASE_URL, undefined);
    assert.equal(capturedEnv.ANTHROPIC_API_KEY, undefined);
    assert.equal(capturedEnv.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.ok(detectEnvs.length >= 2, 'detect 与登录预检都应经过 detectFn');
    for (const env of detectEnvs) {
      assert.equal(env?.ANTHROPIC_BASE_URL, undefined);
      assert.equal(env?.ANTHROPIC_API_KEY, undefined);
      assert.equal(env?.ANTHROPIC_AUTH_TOKEN, undefined);
    }
  });
});

test('RA-1A Claude cli 未登录：零消耗失败且提示 claude auth login', async () => {
  await withTempDir(async (dir) => {
    const guard = path.join(dir, 'nexus-procguard.exe');
    fs.writeFileSync(guard, 'MZ');

    let spawnCount = 0;
    let fetchCount = 0;
    const adapter = new ClaudeCodeAdapter({
      authMode: 'cli',
      dataDir: path.join(dir, 'data'),
      procguardPath: guard,
      executablePath: process.execPath,
      detectFn: async () => ({ installed: true, loginState: 'not_detected' }),
      fetchFn: (async () => {
        fetchCount += 1;
        throw new Error('未登录不得触发网关校验');
      }) as unknown as typeof fetch,
      spawnFn: ((..._args: unknown[]) => {
        spawnCount += 1;
        throw new Error('未登录不得拉起子进程');
      }) as any,
    });

    await assert.rejects(
      () =>
        adapter.createSession({
          task: {
            taskId: 't-claude-cli-login',
            goalId: 'g-1',
            prompt: 'read',
            workdir: dir,
            model: 'claude-sonnet-4-5',
            permission: '只读',
          },
          env: {},
          hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
        }),
      (err: unknown) =>
        err instanceof AgentAdapterError &&
        err.code === 'AGENT_START_FAILED' &&
        /claude auth login/.test(err.message) &&
        /not_detected/.test(err.message)
    );
    assert.equal(spawnCount, 0);
    assert.equal(fetchCount, 0);
  });
});

test('RA-1A clearClaudeGatewayEnv：大小写不敏感地清除网关变量', () => {
  const env: Record<string, string | undefined> = {
    ANTHROPIC_BASE_URL: 'https://bad.invalid',
    anthropic_api_key: 'key',
    Anthropic_Auth_Token: 'token',
    KEEP_ME: 'yes',
  };
  clearClaudeGatewayEnv(env);
  assert.deepEqual(env, { KEEP_ME: 'yes' });
});

test('RI-1 fix：Claude cli 模式不依赖网关注入器（网关未运行仍进入子进程拉起）', async () => {
  await withTempDir(async (dir) => {
    const guard = path.join(dir, 'nexus-procguard.exe');
    fs.writeFileSync(guard, 'MZ');

    let spawnAttempted = false;
    const adapter = new ClaudeCodeAdapter({
      authMode: 'cli',
      dataDir: path.join(dir, 'data'),
      procguardPath: guard,
      executablePath: process.execPath,
      envInjector: createLiveEnvInjector(() => null),
      detectFn: async () => ({ installed: true, loginState: 'detected' }),
      fetchFn: (async () => {
        throw new Error('cli 模式不应调用 /v1/models');
      }) as unknown as typeof fetch,
      spawnFn: ((..._args: unknown[]) => {
        spawnAttempted = true;
        throw new Error('spawn blocked by test');
      }) as any,
    });

    await assert.rejects(
      () =>
        adapter.createSession({
          task: {
            taskId: 't-claude-cli-ri1',
            goalId: 'g-1',
            prompt: 'read',
            workdir: dir,
            model: 'claude-sonnet-4-5',
            permission: '只读',
          },
          env: {},
          hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
        }),
      (err: unknown) => {
        const message = String((err as Error | undefined)?.message ?? err);
        assert.doesNotMatch(message, /网关未运行/, 'cli 模式不得因网关未运行失败');
        return true;
      }
    );
    assert.equal(spawnAttempted, true, 'cli 模式应走到子进程拉起');
  });
});

test('RI-1 fix：Claude 网关模式在注入器返回 null 时仍 fail-closed', async () => {
  await withTempDir(async (dir) => {
    const adapter = new ClaudeCodeAdapter({
      dataDir: path.join(dir, 'data'),
      executablePath: process.execPath,
      envInjector: createLiveEnvInjector(() => null),
    });

    await assert.rejects(
      () =>
        adapter.createSession({
          task: {
            taskId: 't-claude-gw-ri1',
            goalId: 'g-1',
            prompt: 'read',
            workdir: dir,
            model: 'gateway/claude-a',
            permission: '只读',
          },
          env: {},
          hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
        }),
      /网关未运行/
    );
  });
});

test('RI-1 fix：Claude 网关模式注入器有值时沿用注入 env', async () => {
  await withTempDir(async (dir) => {
    let capturedEnv: Record<string, string | undefined> | undefined;
    const adapter = new ClaudeCodeAdapter({
      dataDir: path.join(dir, 'data'),
      executablePath: process.execPath,
      envInjector: createLiveEnvInjector(() => ({
        gatewayBaseUrl: 'http://127.0.0.1:3999',
        apiKey: 'magpie',
      })),
      fetchFn: (async () =>
        new Response(JSON.stringify({ data: [{ id: 'gateway/claude-a' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch,
      sdkQueryFn: (({ options }: Parameters<ClaudeSdkQueryFn>[0]) => {
        capturedEnv = options.env as Record<string, string | undefined>;
        return {
          async interrupt() {
            return {};
          },
          async *[Symbol.asyncIterator]() {
            yield {
              type: 'system',
              subtype: 'init',
              session_id: 'ri1-fix-sdk',
              model: 'gateway/claude-a',
            };
            yield {
              type: 'result',
              subtype: 'success',
              is_error: false,
              session_id: 'ri1-fix-sdk',
              modelUsage: {
                'gateway/claude-a': {
                  inputTokens: 1,
                  outputTokens: 1,
                  cacheReadInputTokens: 0,
                  cacheCreationInputTokens: 0,
                },
              },
            };
          },
        };
      }) as ClaudeSdkQueryFn,
    });

    const session = await adapter.createSession({
      task: {
        taskId: 't-claude-gw-ri1-value',
        goalId: 'g-1',
        prompt: 'hi',
        workdir: dir,
        model: 'gateway/claude-a',
        permission: '只读',
      },
      env: {},
      hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
    });
    for await (const _event of session.events()) {
      // drain
    }

    assert.equal(capturedEnv?.ANTHROPIC_BASE_URL, 'http://127.0.0.1:3999');
    assert.equal(capturedEnv?.ANTHROPIC_API_KEY, 'magpie');
  });
});
