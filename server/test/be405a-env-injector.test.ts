import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeCodeAdapter, type ClaudeSdkQueryFn } from '../agents/claude/claudeAdapter';
import { CodexCliAdapter } from '../agents/codex/codexAdapter';
import type { AgentEnvInjection, AgentEnvInjector } from '../agents/types';
import {
  buildClaudeEnvInjection,
  buildCodexEnvInjection,
  createEnvInjector,
} from '../gateway/envInjector';
import { removeTempDirWithRetry } from './helpers';

function makeRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-be405a-'));
}

function makeBaseEnv(root: string): NodeJS.ProcessEnv {
  const userProfile = path.join(root, 'Users', 'alice');
  return {
    LOCALAPPDATA: path.join(root, 'LocalAppData'),
    APPDATA: path.join(root, 'AppData', 'Roaming'),
    TEMP: path.join(root, 'Temp'),
    TMP: path.join(root, 'Temp'),
    USERPROFILE: userProfile,
    HOME: userProfile,
    PATH: 'C:\\Windows\\System32',
    SystemRoot: 'C:\\Windows',
    KEEP_BASE: 'base',
    OPENAI_API_KEY: 'inherited-openai-secret',
    UNLISTED_SECRET: 'must-not-inherit',
    ANTHROPIC_AUTH_TOKEN: 'inherited-anthropic-token',
  };
}

function envValue(env: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

test('BE-405a Codex：托管 CODEX_HOME/config.toml、env 合并与 OPENAI_* 清理', async () => {
  const root = makeRoot();
  try {
    const baseEnv = makeBaseEnv(root);
    const injection = buildCodexEnvInjection(
      {
        gatewayBaseUrl: 'http://127.0.0.1:3425/v1/',
        apiKey: 'magpie',
        modelProvider: 'magpie',
        gatewayEnvKey: 'MAGPIE_API_KEY',
      },
      {
        adapterId: 'codex-cli',
        baseEnv,
        callerEnv: {
          CALLER_KEEP: 'caller',
          CODEX_HOME: path.join(String(baseEnv.USERPROFILE), '.codex'),
          OPENAI_BASE_URL: 'https://caller.invalid',
          OPENAI_ORG_ID: 'caller-org',
          NO_PROXY: 'corp.internal',
        },
        model: 'gateway/model-a',
        taskId: 'task/../1',
        platform: 'win32',
      }
    );

    const expectedHome = path.win32.join(
      String(baseEnv.LOCALAPPDATA),
      'NexusAgent',
      'codex-home',
      'task_.._1'
    );
    assert.equal(injection.codexHome, expectedHome);
    assert.equal(envValue(injection.env, 'CODEX_HOME'), expectedHome);
    assert.equal(envValue(injection.env, 'MAGPIE_API_KEY'), 'magpie');
    assert.equal(envValue(injection.env, 'PATH'), 'C:\\Windows\\System32');
    assert.equal(envValue(injection.env, 'KEEP_BASE'), undefined);
    assert.equal(envValue(injection.env, 'CALLER_KEEP'), 'caller');
    assert.equal(envValue(injection.env, 'UNLISTED_SECRET'), undefined);
    assert.equal(envValue(injection.env, 'OPENAI_API_KEY'), undefined);
    assert.equal(envValue(injection.env, 'OPENAI_BASE_URL'), undefined);
    assert.equal(envValue(injection.env, 'OPENAI_ORG_ID'), undefined);
    assert.equal(envValue(injection.env, 'NO_PROXY'), 'corp.internal,127.0.0.1,localhost');
    assert.equal(envValue(injection.env, 'no_proxy'), 'corp.internal,127.0.0.1,localhost');

    assert.match(injection.codexConfigToml, /\[windows\]\nsandbox = "unelevated"/);
    assert.match(
      injection.codexConfigToml,
      /\[sandbox_workspace_write\]\nexclude_tmpdir_env_var = true/
    );
    assert.match(injection.codexConfigToml, /base_url = "http:\/\/127\.0\.0\.1:3425\/v1"/);
    assert.match(injection.codexConfigToml, /env_key = "MAGPIE_API_KEY"/);
    assert.doesNotMatch(injection.codexConfigToml, /\bdeny\b/i);
    assert.doesNotMatch(injection.codexConfigToml, /USERPROFILE/i);

    const tempRoot = path.win32.resolve(String(baseEnv.TEMP));
    assert.equal(
      expectedHome === tempRoot ||
        expectedHome.toLowerCase().startsWith(tempRoot.toLowerCase() + '\\'),
      false,
      'CODEX_HOME 不得落入 %TEMP%'
    );
    assert.equal(
      expectedHome.toLowerCase().startsWith(String(baseEnv.USERPROFILE).toLowerCase() + '\\.codex'),
      false,
      'CODEX_HOME 不得复用用户全局 .codex'
    );
  } finally {
    await removeTempDirWithRetry(root, 'be405a-env-injector.test');
  }
});

test('BE-405a Codex：缺少 LOCALAPPDATA 时 fail closed，不回落临时目录或用户目录', async () => {
  const root = makeRoot();
  try {
    assert.throws(
      () =>
        buildCodexEnvInjection(
          { gatewayBaseUrl: 'http://127.0.0.1:3425', apiKey: 'magpie' },
          {
            adapterId: 'codex-cli',
            baseEnv: { TEMP: path.join(root, 'Temp'), USERPROFILE: path.join(root, 'Users', 'alice') },
            callerEnv: {},
            model: 'gateway/model-a',
            taskId: 'task-missing-localappdata',
            platform: 'win32',
          }
        ),
      /LOCALAPPDATA/
    );
  } finally {
    await removeTempDirWithRetry(root, 'be405a-env-injector.test');
  }
});

test('BE-405a Claude：settingSources、base URL、假 key、NO_PROXY 与 AUTH_TOKEN 清理', async () => {
  const root = makeRoot();
  try {
    const injection = buildClaudeEnvInjection(
      { gatewayBaseUrl: 'http://127.0.0.1:3567/v1', apiKey: 'magpie' },
      {
        adapterId: 'claude-code',
        baseEnv: makeBaseEnv(root),
        callerEnv: {
          ANTHROPIC_AUTH_TOKEN: 'caller-token-must-be-cleared',
          ANTHROPIC_API_KEY: 'caller-key-must-be-replaced',
          ANTHROPIC_BASE_URL: 'http://old.invalid',
          CALLER_KEEP: 'caller',
          NO_PROXY: 'corp.internal',
        },
        model: 'gateway/claude-a',
        platform: 'win32',
      }
    );

    assert.deepEqual(injection.settingSources, []);
    assert.equal(envValue(injection.env, 'ANTHROPIC_BASE_URL'), 'http://127.0.0.1:3567');
    assert.equal(envValue(injection.env, 'ANTHROPIC_API_KEY'), 'magpie');
    assert.equal(envValue(injection.env, 'ANTHROPIC_AUTH_TOKEN'), undefined);
    assert.equal(envValue(injection.env, 'CALLER_KEEP'), 'caller');
    assert.equal(envValue(injection.env, 'NO_PROXY'), 'corp.internal,127.0.0.1,localhost');
    assert.equal(envValue(injection.env, 'no_proxy'), 'corp.internal,127.0.0.1,localhost');
    assert.equal(envValue(injection.env, 'UNLISTED_SECRET'), undefined);
  } finally {
    await removeTempDirWithRetry(root, 'be405a-env-injector.test');
  }
});

test('BE-405a 注入器按 adapterId 分派，且不读取真实目录', async () => {
  const root = makeRoot();
  try {
    const injector = createEnvInjector({
      gatewayBaseUrl: 'http://127.0.0.1:3425',
      apiKey: 'magpie',
    });
    const baseEnv = makeBaseEnv(root);
    const codex = injector.forRun({
      adapterId: 'codex-cli',
      baseEnv,
      callerEnv: {},
      model: 'gateway/model-a',
      taskId: 'dispatch-codex',
      platform: 'win32',
    });
    const claude = injector.forRun({
      adapterId: 'claude-code',
      baseEnv,
      callerEnv: {},
      platform: 'win32',
    });

    assert.equal(codex.kind, 'codex-cli');
    assert.equal(claude.kind, 'claude-code');
    assert.equal(fs.existsSync(codex.codexHome), false, '纯注入器不得创建目录');
    assert.equal(fs.existsSync(path.join(root, 'LocalAppData')), false, '不得读取或创建 LOCALAPPDATA');
  } finally {
    await removeTempDirWithRetry(root, 'be405a-env-injector.test');
  }
});

test('BE-405a CodexAdapter：显式注入时使用注入 env/config，默认分支由现有测试覆盖', async () => {
  const root = makeRoot();
  try {
    const workdir = path.join(root, 'work');
    const runtimeDir = path.join(root, 'jobs');
    const guard = path.join(root, 'nexus-procguard.exe');
    const injectedHome = path.join(root, 'managed-codex');
    fs.mkdirSync(workdir, { recursive: true });
    fs.writeFileSync(guard, 'MZ');

    let capturedEnv: NodeJS.ProcessEnv | undefined;
    let capturedRequest: Parameters<AgentEnvInjector['forRun']>[0] | undefined;
    const envInjector: AgentEnvInjector = {
      forRun(request) {
        capturedRequest = request;
        return {
          kind: 'codex-cli',
          env: {
            CODEX_HOME: injectedHome,
            MAGPIE_API_KEY: 'magpie',
            INJECTED_ONLY: 'yes',
          },
          codexHome: injectedHome,
          codexConfigToml: '# injected-codex-config\n',
        };
      },
    };

    const adapter = new CodexCliAdapter({
      baseEnv: makeBaseEnv(root),
      platform: 'win32',
      procguardPath: guard,
      runtimeDir,
      skipModelCheck: true,
      envInjector,
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: ((_command: string, _args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => {
        capturedEnv = options.env;
        throw new Error('stop-after-env-build');
      }) as unknown as typeof import('node:child_process').spawn,
    });

    await assert.rejects(
      () =>
        adapter.createSession({
          task: {
            taskId: 'task-codex-inject',
            goalId: 'goal-1',
            prompt: 'read only',
            workdir,
            model: 'gateway/model-a',
            permission: '只读',
          },
          env: { CALLER_KEY: 'caller' },
          hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
        }),
      /stop-after-env-build/
    );

    assert.equal(capturedRequest?.adapterId, 'codex-cli');
    assert.equal(capturedRequest?.callerEnv.CALLER_KEY, 'caller');
    assert.deepEqual(capturedEnv, {
      CODEX_HOME: injectedHome,
      MAGPIE_API_KEY: 'magpie',
      INJECTED_ONLY: 'yes',
    });
    assert.equal(
      fs.readFileSync(path.join(injectedHome, 'config.toml'), 'utf8'),
      '# injected-codex-config\n'
    );
  } finally {
    await removeTempDirWithRetry(root, 'be405a-env-injector.test');
  }
});

test('BE-405a ClaudeCodeAdapter：显式注入时 env 与 settingSources 生效', async () => {
  const root = makeRoot();
  try {
    const workdir = path.join(root, 'work');
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(workdir, { recursive: true });

    let capturedEnv: Record<string, string | undefined> | undefined;
    let capturedSettingSources: string[] | undefined;
    const sdkQueryFn: ClaudeSdkQueryFn = ({ options }) => {
      capturedEnv = options.env;
      capturedSettingSources = options.settingSources;
      return {
        async interrupt() {
          return {};
        },
        async *[Symbol.asyncIterator]() {
          yield {
            type: 'system',
            subtype: 'init',
            session_id: 'be405a-sdk',
            model: 'gateway/claude-a',
          };
          yield {
            type: 'result',
            subtype: 'success',
            is_error: false,
            session_id: 'be405a-sdk',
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
    };

    const envInjector: AgentEnvInjector = {
      forRun() {
        return {
          kind: 'claude-code',
          env: {
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:3567',
            ANTHROPIC_API_KEY: 'magpie',
            INJECTED_ONLY: 'yes',
          },
          settingSources: [],
        };
      },
    };

    const adapter = new ClaudeCodeAdapter({
      dataDir,
      executablePath: process.execPath,
      sdkQueryFn,
      envInjector,
      fetchFn: (async () =>
        new Response(JSON.stringify({ data: [{ id: 'gateway/claude-a' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch,
    });

    const session = await adapter.createSession({
      task: {
        taskId: 'task-claude-inject',
        goalId: 'goal-1',
        prompt: 'hi',
        workdir,
        model: 'gateway/claude-a',
        permission: '只读',
      },
      env: { CALLER_KEY: 'caller' },
      hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
    });
    for await (const _event of session.events()) {
      // drain
    }

    assert.equal(capturedEnv?.ANTHROPIC_BASE_URL, 'http://127.0.0.1:3567');
    assert.equal(capturedEnv?.ANTHROPIC_API_KEY, 'magpie');
    assert.equal(capturedEnv?.INJECTED_ONLY, 'yes');
    assert.deepEqual(capturedSettingSources, []);
  } finally {
    await removeTempDirWithRetry(root, 'be405a-env-injector.test');
  }
});
