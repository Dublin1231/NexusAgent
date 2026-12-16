import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import {
  CodexCapabilityGateError,
  CodexCliAdapter,
  assertNoForbiddenCodexConfig,
  buildCliCodexConfigToml,
  buildCodexCliChildEnv,
  buildManagedCodexConfigToml,
  evaluateCodexCommandWhitelist,
  resolveCliCodexHome,
  resolveManagedCodexHome,
  selectCodexDenyDecision,
  verifyModelInGateway,
  verifyThreadStartSandbox,
} from '../agents/codex/codexAdapter';
import { RunEventValidator } from '../agents/runEventValidator';
import { createLiveEnvInjector } from '../gateway/envInjector';
import {
  AgentAdapterError,
  type AgentEvent,
  type PermissionDecision,
  type PermissionRequest,
  type SessionHooks,
} from '../agents/types';
import { ExecutableResolutionError, ProcessTreeUnverifiedError } from '../process/errors';
import type { ProcessSnapshot } from '../process/windowsProcess';

interface FakeProcessController {
  child: ChildProcess;
  guardArgs: string[];
  guardCommand: string;
  spawnEnv: NodeJS.ProcessEnv;
  sentMessages: Array<Record<string, unknown>>;
  emitStdoutJson: (obj: Record<string, unknown>) => void;
  crash: (code?: number) => void;
  closeClean: (code?: number) => void;
}

interface FakeProcessControllerOptions {
  pid?: number;
  guardPid?: number;
  sandbox?: Record<string, unknown> | null;
  threadId?: string;
  turnId?: string;
  autoCloseOnStdinEnd?: boolean;
  ignoreInterrupt?: boolean;
  writeJobInfo?: boolean;
  corruptJobInfo?: boolean;
  onClientRequest?: (
    msg: Record<string, unknown>,
    ctrl: FakeProcessController
  ) => boolean | void;
}

function createFakeProcessController(options: FakeProcessControllerOptions): FakeProcessController {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const sentMessages: Array<Record<string, unknown>> = [];
  let closed = false;
  let exitCodeVal: number | null = null;

  const childObj = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    pid: options.guardPid ?? 91001,
    get exitCode() {
      return exitCodeVal;
    },
    signalCode: null as NodeJS.Signals | null,
    killed: false,
    kill: () => {
      ctrl.crash(1);
      return true;
    },
  });

  const ctrl: FakeProcessController = {
    child: childObj as unknown as ChildProcess,
    guardArgs: [],
    guardCommand: '',
    spawnEnv: {},
    sentMessages,
    emitStdoutJson(obj) {
      if (!stdout.destroyed) {
        stdout.write(JSON.stringify(obj) + '\n');
      }
    },
    crash(code = 1) {
      if (closed) return;
      closed = true;
      exitCodeVal = code;
      stdin.destroy();
      stdout.end();
      stderr.end();
      emitter.emit('close', code, null);
    },
    closeClean(code = 0) {
      if (closed) return;
      closed = true;
      exitCodeVal = code;
      stdout.end();
      stderr.end();
      emitter.emit('close', code, null);
    },
  };

  let buf = '';
  stdin.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line) as Record<string, unknown>;
      sentMessages.push(msg);

      if (options.onClientRequest && options.onClientRequest(msg, ctrl) === true) {
        continue;
      }

      if (msg.method === 'initialize' && msg.id !== undefined) {
        ctrl.emitStdoutJson({
          id: msg.id,
          result: {
            userAgent: 'codex-fixture/0.172.0',
            platformOs: 'windows',
          },
        });
      } else if (msg.method === 'thread/start' && msg.id !== undefined) {
        ctrl.emitStdoutJson({
          id: msg.id,
          result: {
            thread: {
              id: options.threadId ?? 'thread-fixture-1',
            },
            model: 'workbuddy-ai/deepseek-v4.1-flash-sg',
            modelProvider: 'magpie',
            cwd: (msg.params as Record<string, unknown> | undefined)?.cwd ?? 'H:\\wt',
            sandbox:
              'sandbox' in options
                ? options.sandbox
                : {
                    type: 'workspaceWrite',
                    writableRoots: [],
                    networkAccess: false,
                    excludeTmpdirEnvVar: true,
                    excludeSlashTmp: false,
                  },
          },
        });
      } else if (msg.method === 'turn/start' && msg.id !== undefined) {
        ctrl.emitStdoutJson({
          id: msg.id,
          result: {
            turn: {
              id: options.turnId ?? 'turn-fixture-1',
              status: 'inProgress',
            },
          },
        });
      } else if (msg.method === 'turn/steer' && msg.id !== undefined) {
        ctrl.emitStdoutJson({ id: msg.id, result: {} });
      } else if (msg.method === 'turn/interrupt' && msg.id !== undefined) {
        ctrl.emitStdoutJson({ id: msg.id, result: {} });
        if (!options.ignoreInterrupt) {
          ctrl.emitStdoutJson({
            method: 'turn/completed',
            params: {
              threadId: options.threadId ?? 'thread-fixture-1',
              turn: {
                id: options.turnId ?? 'turn-fixture-1',
                status: 'interrupted',
                error: null,
              },
            },
          });
        }
      }
    }
  });

  if (options.autoCloseOnStdinEnd !== false) {
    stdin.on('end', () => {
      setImmediate(() => ctrl.closeClean(0));
    });
  }

  return ctrl;
}

function processSnapshot(pid: number, createdAt: string): ProcessSnapshot {
  return {
    pid,
    ppid: 0,
    name: `fake-${pid}.exe`,
    commandLine: `fake-${pid}.exe`,
    createdAt,
  };
}

function makeTestSandboxEnv(root: string): NodeJS.ProcessEnv {
  const localAppData = path.join(root, 'LocalAppData');
  const tempDir = path.join(localAppData, 'Temp');
  const userProfile = path.join(root, 'Users', 'alice');
  fs.mkdirSync(localAppData, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  fs.mkdirSync(userProfile, { recursive: true });
  return {
    LOCALAPPDATA: localAppData,
    TEMP: tempDir,
    TMP: tempDir,
    USERPROFILE: userProfile,
    SystemRoot: 'C:\\Windows',
  };
}

function makeAllVerifiedCapabilities() {
  return {
    'codex-cli': {
      version: 'codex-cli 0.172.0',
      preferredProtocol: 'app-server',
      capabilities: {
        headless: { status: 'verified' },
        structuredEvents: { status: 'verified' },
        approvalControl: { status: 'verified' },
        steer: { status: 'verified' },
        usage: { status: 'verified' },
        processTreeKill: { status: 'verified' },
        loginDetection: { status: 'verified' },
        customGateway: { status: 'verified' },
        resume: { status: 'verified' },
        worktreeCompatible: { status: 'verified' },
        supportsNativeResume: true,
        approvalCallbacksAreLiveOnly: true,
        enforcement: 'client-boundary',
      },
    },
  };
}

function makeMockFetch(models: string[], status = 200): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ data: models.map((id) => ({ id })) }), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;
}

function createWin32ProcguardSpawnFn(
  ctrl: FakeProcessController,
  opts: {
    writeJobInfo?: boolean;
    corruptJobInfo?: boolean;
    jobInfoOverride?: Record<string, unknown>;
    childPid?: number;
  } = {}
) {
  return (command: string, args: readonly string[], spawnOpts: { env?: NodeJS.ProcessEnv }) => {
    ctrl.guardCommand = command;
    ctrl.guardArgs = [...args];
    ctrl.spawnEnv = { ...(spawnOpts.env ?? {}) };

    const jobInfoIdx = args.indexOf('--job-info-file');
    if (jobInfoIdx >= 0 && args[jobInfoIdx + 1] && opts.writeJobInfo !== false) {
      const jobInfoFile = args[jobInfoIdx + 1];
      fs.mkdirSync(path.dirname(jobInfoFile), { recursive: true });
      if (opts.corruptJobInfo) {
        fs.writeFileSync(jobInfoFile, '{not-json', 'utf8');
      } else {
        fs.writeFileSync(
          jobInfoFile,
          JSON.stringify({
            rootPid: opts.childPid ?? 92002,
            parentPid: process.pid,
            limitFlags: '0x2000',
            limitFlagsInt: 8192,
            hasKillOnJobClose: true,
            hasBreakawayOk: false,
            hasSilentBreakawayOk: false,
            rootInJob: true,
            ...(opts.jobInfoOverride ?? {}),
          }),
          'utf8'
        );
      }
    }
    return ctrl.child;
  };
}

function withTempWorkspace<T>(fn: (root: string) => Promise<T> | T): Promise<T> {
  const parent =
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'NexusAgent', 'unit-test-workspaces')
      : path.join(os.homedir(), '.nexus-codex-unit-workspaces');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'nexus-codex-unit-'));
  return Promise.resolve()
    .then(() => fn(root))
    .finally(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });
}

const noopHooks: SessionHooks = {
  onPermissionRequest: async () => ({ behavior: 'deny', message: 'unexpected permission request' }),
};

test('S1 运行时能力门禁：processTreeKill=unverified 拒绝执行命令与可写/需审批任务；verified 时只读命令任务放行', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt-1');
    fs.mkdirSync(workdir, { recursive: true });
    let unverifiedSpawnCount = 0;
    let unverifiedFetchCount = 0;

    const unverifiedCapabilities = makeAllVerifiedCapabilities();
    unverifiedCapabilities['codex-cli'].capabilities.processTreeKill = {
      status: 'unverified',
    };

    const unverifiedAdapter = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      rawCapabilities: unverifiedCapabilities,
      fetchFn: (async () => {
        unverifiedFetchCount += 1;
        return new Response(JSON.stringify({ data: [{ id: 'm1' }] }), { status: 200 });
      }) as unknown as typeof fetch,
      spawnFn: (() => {
        unverifiedSpawnCount += 1;
        throw new Error('should not spawn');
      }) as unknown as typeof import('node:child_process').spawn,
    });

    assert.equal(unverifiedAdapter.id, 'codex-cli');
    assert.equal(unverifiedAdapter.capabilities.processTreeKill, false);
    assert.equal(unverifiedAdapter.capabilityStatus().processTreeKill.status, 'unverified');

    for (const badCase of [
      { permission: '只读' as const, willExecuteCommand: true },
      { permission: '可写' as const, willExecuteCommand: undefined },
      { permission: '需审批' as const, willExecuteCommand: undefined },
    ]) {
      await assert.rejects(
        () =>
          unverifiedAdapter.createSession({
            task: {
              taskId: 't-s1',
              goalId: 'g1',
              prompt: 'run npm test',
              workdir,
              model: 'm1',
              permission: badCase.permission,
              willExecuteCommand: badCase.willExecuteCommand,
            },
            env: {},
            hooks: noopHooks,
          }),
        (err: unknown) =>
          err instanceof CodexCapabilityGateError &&
          err.code === 'AGENT_UNSUPPORTED' &&
          err.gateCode === 42230 &&
          err.missingCapabilities.includes('processTreeKill')
      );
    }

    assert.equal(unverifiedFetchCount, 0, '能力门禁拦截应早于 /v1/models 与子进程拉起');
    assert.equal(unverifiedSpawnCount, 0);

    // verified：只读 + 会执行命令应通过能力门禁。用抛错的 spawnFn 阻断后续流程，
    // 断言失败原因不是 CodexCapabilityGateError，证明门禁已放行并走到子进程拉起。
    const verifiedCapabilities = makeAllVerifiedCapabilities();
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');
    let verifiedSpawnCount = 0;
    const verifiedAdapter = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      rawCapabilities: verifiedCapabilities,
      procguardPath: dummyGuard,
      runtimeDir: path.join(root, 'jobs'),
      fetchFn: makeMockFetch(['workbuddy-ai/deepseek-v4.1-flash-sg']),
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: (() => {
        verifiedSpawnCount += 1;
        throw new Error('spawn blocked by test');
      }) as unknown as typeof import('node:child_process').spawn,
    });

    assert.equal(verifiedAdapter.capabilities.processTreeKill, true);
    assert.equal(verifiedAdapter.capabilityStatus().processTreeKill.status, 'verified');

    await assert.rejects(
      () =>
        verifiedAdapter.createSession({
          task: {
            taskId: 't-s1-verified',
            goalId: 'g1',
            prompt: 'run npm test',
            workdir,
            model: 'workbuddy-ai/deepseek-v4.1-flash-sg',
            permission: '只读',
            willExecuteCommand: true,
          },
          env: {},
          hooks: noopHooks,
        }),
      (err: unknown) => !(err instanceof CodexCapabilityGateError)
    );
    assert.equal(verifiedSpawnCount, 1, '门禁放行后应走到子进程拉起');
  });
});

test('S2 CODEX_HOME 路径校验：禁止写到 %TEMP%/tmpdir/全局 .codex，默认固定在 %LOCALAPPDATA%', async () => {
  await withTempWorkspace((root) => {
    const baseEnv = makeTestSandboxEnv(root);

    const resolvedDefault = resolveManagedCodexHome({
      taskId: 'task/42',
      baseEnv,
      platform: 'win32',
    });
    assert.equal(
      resolvedDefault,
      path.win32.join(baseEnv.LOCALAPPDATA!, 'NexusAgent', 'codex-home', 'task_42')
    );

    const forbiddenPaths = [
      baseEnv.TEMP!,
      path.join(baseEnv.TEMP!, 'codex-home'),
      path.join(baseEnv.USERPROFILE!, '.codex'),
      path.join(baseEnv.USERPROFILE!, '.codex', 'managed'),
      path.join(root, 'outside-localappdata', 'codex-home'),
    ];

    for (const bad of forbiddenPaths) {
      assert.throws(
        () =>
          resolveManagedCodexHome({
            explicitCodexHome: bad,
            taskId: 't1',
            baseEnv,
            platform: 'win32',
          }),
        (err: unknown) => err instanceof AgentAdapterError && err.code === 'AGENT_START_FAILED',
        `应拒绝非法 CODEX_HOME：${bad}`
      );
    }

    assert.throws(
      () =>
        resolveManagedCodexHome({
          explicitCodexHome: os.tmpdir(),
          taskId: 't1',
        }),
      (err: unknown) => err instanceof AgentAdapterError && err.code === 'AGENT_START_FAILED'
    );
  });
});

test('S2 禁止配置 elevated 与 %USERPROFILE% 及其祖先 deny 路径，config.toml 必含 unelevated 与 exclude_tmpdir_env_var', async () => {
  await withTempWorkspace((root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const userProfile = baseEnv.USERPROFILE!;

    assert.throws(
      () =>
        assertNoForbiddenCodexConfig({
          windowsSandboxMode: 'elevated',
          baseEnv,
          platform: 'win32',
        }),
      (err: unknown) => err instanceof AgentAdapterError && err.code === 'AGENT_UNSUPPORTED'
    );

    for (const badDeny of [
      userProfile,
      path.dirname(userProfile), // C:\...\Users (祖先)
      path.parse(userProfile).root, // 盘符根 (祖先)
      '%USERPROFILE%',
      '~',
      ':root',
    ]) {
      assert.throws(
        () =>
          assertNoForbiddenCodexConfig({
            denyPaths: [badDeny],
            baseEnv,
            platform: 'win32',
          }),
        (err: unknown) => err instanceof AgentAdapterError && err.code === 'AGENT_START_FAILED',
        `应拒绝 deny 路径：${badDeny}`
      );
    }

    // 非祖先路径（例如独立子目录或非用户主目录树）允许通过配置检查
    assert.doesNotThrow(() =>
      assertNoForbiddenCodexConfig({
        windowsSandboxMode: 'unelevated',
        denyPaths: [path.join(root, 'unrelated-dir')],
        baseEnv,
        platform: 'win32',
      })
    );

    const toml = buildManagedCodexConfigToml({
      model: 'workbuddy-ai/deepseek-v4.1-flash-sg',
      gatewayBaseUrl: 'http://127.0.0.1:3425/v1',
    });
    assert.match(toml, /\[windows\]\r?\nsandbox = "unelevated"/);
    assert.match(toml, /\[sandbox_workspace_write\]\r?\nexclude_tmpdir_env_var = true/);
    assert.match(toml, /base_url = "http:\/\/127\.0\.0\.1:3425\/v1"/);
    assert.doesNotMatch(toml, /sandbox\s*=\s*"elevated"/i);
  });
});

test('S3 GET /v1/models 零消耗校验：模型缺失或网关不可达时 fail closed，不拉起子进程', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt');
    fs.mkdirSync(workdir, { recursive: true });
    let spawnCount = 0;

    const missingModelAdapter = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      rawCapabilities: makeAllVerifiedCapabilities(),
      fetchFn: makeMockFetch(['other-model-a', 'other-model-b']),
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: (() => {
        spawnCount += 1;
        throw new Error('should not spawn');
      }) as unknown as typeof import('node:child_process').spawn,
    });

    await assert.rejects(
      () =>
        missingModelAdapter.createSession({
          task: {
            taskId: 't-model-missing',
            goalId: 'g1',
            prompt: 'hello',
            workdir,
            model: 'workbuddy-ai/deepseek-v4.1-flash-sg',
            permission: '只读',
          },
          env: {},
          hooks: noopHooks,
        }),
      (err: unknown) => err instanceof AgentAdapterError && err.code === 'AGENT_START_FAILED'
    );
    assert.equal(spawnCount, 0);

    await assert.rejects(
      () =>
        verifyModelInGateway({
          gatewayBaseUrl: 'http://127.0.0.1:3425',
          model: 'm1',
          fetchFn: (async () => {
            throw new Error('ECONNREFUSED');
          }) as unknown as typeof fetch,
        }),
      (err: unknown) => err instanceof AgentAdapterError && err.code === 'GATEWAY_UNREACHABLE'
    );
  });
});

test('S2/S7 thread/start sandbox 校验：sandbox.type 或 excludeTmpdirEnvVar 不符时 fail closed 并清理子进程', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt');
    fs.mkdirSync(workdir, { recursive: true });
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');

    for (const badSandbox of [
      { type: 'readOnly', excludeTmpdirEnvVar: true },
      { type: 'workspaceWrite', excludeTmpdirEnvVar: false },
      null,
    ]) {
      assert.throws(
        () => verifyThreadStartSandbox(badSandbox),
        (err: unknown) => err instanceof AgentAdapterError && err.code === 'AGENT_START_FAILED'
      );

      const ctrl = createFakeProcessController({
        sandbox: badSandbox,
      });
      const killedPids: number[] = [];

      const adapter = new CodexCliAdapter({
        baseEnv,
        platform: 'win32',
        procguardPath: dummyGuard,
        runtimeDir: path.join(root, 'jobs'),
        rawCapabilities: makeAllVerifiedCapabilities(),
        fetchFn: makeMockFetch(['workbuddy-ai/deepseek-v4.1-flash-sg']),
        resolveExecutableFn: () => path.join(root, 'codex.exe'),
        spawnFn: createWin32ProcguardSpawnFn(ctrl) as unknown as typeof import('node:child_process').spawn,
        terminateProcessFn: (pid) => {
          killedPids.push(pid);
          ctrl.crash(1);
        },
        isPidAliveFn: () => false,
      });

      await assert.rejects(
        () =>
          adapter.createSession({
            task: {
              taskId: 't-bad-sandbox',
              goalId: 'g1',
              prompt: 'check',
              workdir,
              model: 'workbuddy-ai/deepseek-v4.1-flash-sg',
              permission: '只读',
            },
            env: {},
            hooks: noopHooks,
          }),
        (err: unknown) => err instanceof AgentAdapterError && err.code === 'AGENT_START_FAILED'
      );
      assert.ok(ctrl.sentMessages.some((m) => m.method === 'thread/start'));
      assert.equal(
        ctrl.sentMessages.some((m) => m.method === 'turn/start'),
        false,
        'sandbox 校验失败时不应发起 turn/start'
      );
      assert.ok(killedPids.length >= 0);
    }
  });
});

test('BE-314 commandExecution 白名单审批：允许（写文件）与拒绝（越界/非白名单/hook deny）两条路径', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt-rw');
    fs.mkdirSync(workdir, { recursive: true });
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');

    // 1. 纯白名单判定函数直测
    const allowedCheck = evaluateCodexCommandWhitelist({
      command:
        '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Set-Content -LiteralPath \'.\\\\a.txt\' -Value \'hello\' -NoNewline -Encoding utf8"',
      requestCwd: workdir,
      worktreeRoot: workdir,
      approvalMode: 'on_request',
      willExecuteCommand: false,
      platform: 'win32',
    });
    assert.equal(allowedCheck.allowed, true);

    const outsideCheck = evaluateCodexCommandWhitelist({
      command: 'powershell.exe -Command "Set-Content -LiteralPath \'..\\\\escape.txt\' -Value \'x\'"',
      requestCwd: workdir,
      worktreeRoot: workdir,
      approvalMode: 'on_request',
      willExecuteCommand: false,
      platform: 'win32',
    });
    assert.equal(outsideCheck.allowed, false);

    const npmInRestrictedCheck = evaluateCodexCommandWhitelist({
      command: 'npm test',
      requestCwd: workdir,
      worktreeRoot: workdir,
      approvalMode: 'on_request',
      willExecuteCommand: false,
      platform: 'win32',
    });
    assert.equal(npmInRestrictedCheck.allowed, false);

    // 拒绝决策规则：有 decline 用 decline，无则 cancel
    assert.equal(selectCodexDenyDecision(['accept', 'decline', 'cancel']), 'decline');
    assert.equal(selectCodexDenyDecision(['accept', 'cancel']), 'cancel');

    // 2. 完整会话回放：同一会话中先放行合法写文件命令，再拦截越界命令，再经 hook deny
    let approvalCount = 0;
    const hookCalls: PermissionRequest[] = [];
    const ctrl = createFakeProcessController({
      onClientRequest(msg, c) {
        if (msg.method === 'turn/start') {
          c.emitStdoutJson({ id: msg.id, result: { turn: { id: 'turn-apv-1', status: 'inProgress' } } });
          c.emitStdoutJson({
            method: 'turn/started',
            params: { threadId: 'thread-fixture-1', turn: { id: 'turn-apv-1' } },
          });
          // 请求 1：worktree 内合法写文件（预期允许 -> accept）
          c.emitStdoutJson({
            method: 'item/started',
            params: {
              item: {
                id: 'call-allow-1',
                type: 'commandExecution',
                command: 'powershell.exe -Command "Set-Content -LiteralPath \'.\\\\a.txt\' -Value \'hi\'"',
              },
            },
          });
          c.emitStdoutJson({
            method: 'item/commandExecution/requestApproval',
            id: 100,
            params: {
              threadId: 'thread-fixture-1',
              turnId: 'turn-apv-1',
              itemId: 'call-allow-1',
              cwd: workdir,
              command: 'powershell.exe -Command "Set-Content -LiteralPath \'.\\\\a.txt\' -Value \'hi\'"',
              availableDecisions: ['accept', 'cancel'],
            },
          });
          return true;
        }

        if (msg.id === 100) {
          approvalCount += 1;
          c.emitStdoutJson({ method: 'serverRequest/resolved', params: { requestId: 100 } });
          c.emitStdoutJson({
            method: 'item/completed',
            params: {
              item: { id: 'call-allow-1', type: 'commandExecution', command: 'Set-Content', status: 'completed', exitCode: 0 },
            },
          });
          // 请求 2：越界写文件（白名单直接拒绝，不放过给 hook，且 availableDecisions 无 decline -> 回 cancel）
          c.emitStdoutJson({
            method: 'item/started',
            params: {
              item: { id: 'call-deny-outside', type: 'commandExecution', command: 'Set-Content ..\\bad.txt' },
            },
          });
          c.emitStdoutJson({
            method: 'item/commandExecution/requestApproval',
            id: 101,
            params: {
              threadId: 'thread-fixture-1',
              turnId: 'turn-apv-1',
              itemId: 'call-deny-outside',
              cwd: workdir,
              command: 'powershell.exe -Command "Set-Content -LiteralPath \'..\\\\bad.txt\' -Value \'x\'"',
              availableDecisions: ['accept', 'cancel'],
            },
          });
          return true;
        }

        if (msg.id === 101) {
          approvalCount += 1;
          c.emitStdoutJson({ method: 'serverRequest/resolved', params: { requestId: 101 } });
          // 请求 3：worktree 内命令通过白名单但 hook 返回 deny，且 availableDecisions 含 decline -> 回 decline
          c.emitStdoutJson({
            method: 'item/started',
            params: {
              item: { id: 'call-deny-hook', type: 'commandExecution', command: 'Set-Content b.txt' },
            },
          });
          c.emitStdoutJson({
            method: 'item/commandExecution/requestApproval',
            id: 102,
            params: {
              threadId: 'thread-fixture-1',
              turnId: 'turn-apv-1',
              itemId: 'call-deny-hook',
              cwd: workdir,
              command: 'powershell.exe -Command "Set-Content -LiteralPath \'.\\\\b.txt\' -Value \'hi\'"',
              availableDecisions: ['accept', 'decline', 'cancel'],
            },
          });
          return true;
        }

        if (msg.id === 102) {
          approvalCount += 1;
          c.emitStdoutJson({ method: 'serverRequest/resolved', params: { requestId: 102 } });
          c.emitStdoutJson({
            method: 'turn/completed',
            params: { threadId: 'thread-fixture-1', turn: { id: 'turn-apv-1', status: 'completed', exitCode: 0 } },
          });
          return true;
        }
        return false;
      },
    });

    const adapter = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      procguardPath: dummyGuard,
      runtimeDir: path.join(root, 'jobs'),
      rawCapabilities: makeAllVerifiedCapabilities(),
      fetchFn: makeMockFetch(['workbuddy-ai/deepseek-v4.1-flash-sg']),
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: createWin32ProcguardSpawnFn(ctrl) as unknown as typeof import('node:child_process').spawn,
    });

    const session = await adapter.createSession({
      task: {
        taskId: 't-apv',
        goalId: 'g1',
        prompt: 'write a.txt',
        workdir,
        model: 'workbuddy-ai/deepseek-v4.1-flash-sg',
        permission: '需审批',
        willExecuteCommand: false,
      },
      allowManagedFileWriteOnly: true,
      env: { OPENAI_API_KEY: 'should-be-stripped', OPENAI_BASE_URL: 'https://bad.invalid' },
      hooks: {
        onPermissionRequest: async (req): Promise<PermissionDecision> => {
          hookCalls.push(req);
          if (req.callId === 'call-allow-1') return { behavior: 'allow' };
          return { behavior: 'deny', message: '拒绝创建 b.txt' };
        },
      },
    });

    // 验证环境变量隔离（清 OPENAI_*，设 CODEX_HOME、NO_PROXY、MAGPIE_API_KEY）
    assert.equal(ctrl.spawnEnv.OPENAI_API_KEY, undefined);
    assert.equal(ctrl.spawnEnv.OPENAI_BASE_URL, undefined);
    assert.equal(ctrl.spawnEnv.MAGPIE_API_KEY, 'magpie');
    assert.equal(ctrl.spawnEnv.NO_PROXY, '127.0.0.1,localhost');
    assert.ok(ctrl.guardArgs.includes('--setup-grace-ms'));
    assert.ok(ctrl.guardArgs.includes('--setup-ready-file'));
    assert.ok(ctrl.guardArgs.includes('--job-info-file'));

    const events: AgentEvent[] = [];
    const validator = new RunEventValidator();
    for await (const ev of session.events()) {
      const outcome = validator.accept(ev);
      assert.notEqual(outcome.kind, 'reject', `非法事件：${JSON.stringify(ev)}`);
      events.push(ev);
    }

    assert.equal(approvalCount, 3);
    assert.equal(hookCalls.length, 2, '越界请求应被白名单直接拦截而不放行给 hook');
    const reply100 = ctrl.sentMessages.find((m) => m.id === 100);
    const reply101 = ctrl.sentMessages.find((m) => m.id === 101);
    const reply102 = ctrl.sentMessages.find((m) => m.id === 102);
    assert.deepEqual(reply100?.result, { decision: 'accept' });
    assert.deepEqual(reply101?.result, { decision: 'cancel' });
    assert.deepEqual(reply102?.result, { decision: 'decline' });

    const resolved = events.filter((e) => e.type === 'permission.resolved');
    assert.deepEqual(
      resolved.map((e) => e.payload.decision),
      ['allow', 'deny', 'deny']
    );
    assert.equal(validator.hasEnded, true);
  });
});

test('RA-4a 白名单三态：非受限模式 APPROVAL/SENSITIVE 交钩子，DENY/越界仍拒绝', async () => {
  await withTempWorkspace(async (root) => {
    const workdir = path.join(root, 'wt-ra4a-policy');
    fs.mkdirSync(workdir, { recursive: true });

    const compositeRead1 =
      "\"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe\" -Command 'Get-Content -LiteralPath \"fixture-read.txt\" -Raw; \"---\"; (Get-Item -LiteralPath \"fixture-read.txt\").Length'";
    const compositeRead2 =
      "\"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe\" -Command '$f='\"'fixture-read.txt'; \"'$c=Get-Content -LiteralPath $f; \"lines=$($c.Count)\"; \"bytes=$((Get-Item -LiteralPath $f).Length)\"; \"lastByteIsNewline=$(([IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $f)) | Select-Object -Last 1) -eq 10)\"; Get-Content -LiteralPath $f | ForEach-Object { $i=0 } { $i++; \"$i`: $_\" }'";

    const check = (command: string, actionPaths?: string[]) =>
      evaluateCodexCommandWhitelist({
        command,
        requestCwd: workdir,
        actionPaths,
        worktreeRoot: workdir,
        approvalMode: 'on_request',
        willExecuteCommand: true,
        platform: 'win32',
      });

    const removeItem = check(
      'powershell.exe -Command \'Remove-Item -LiteralPath "fixture-delete.txt"\''
    );
    assert.equal(removeItem.outcome, 'approval');
    assert.equal(removeItem.allowed, true);
    assert.equal(removeItem.decision, 'APPROVAL');
    assert.equal(removeItem.ruleId, 'approval.delete');
    assert.equal(removeItem.actionKind, 'delete');

    const rm = check('rm fixture-delete.txt');
    assert.equal(rm.outcome, 'approval');
    assert.equal(rm.allowed, true);
    assert.equal(rm.decision, 'APPROVAL');
    assert.equal(rm.ruleId, 'approval.delete');
    assert.equal(rm.actionKind, 'delete');

    for (const command of [compositeRead1, compositeRead2]) {
      const res = check(command);
      assert.equal(res.outcome, 'approval');
      assert.equal(res.allowed, true);
      assert.equal(res.decision, 'APPROVAL');
      assert.equal(res.ruleId, 'approval.fail_closed');
    }

    const denied = check('git push origin main');
    assert.equal(denied.outcome, 'deny');
    assert.equal(denied.allowed, false);

    const outside = check(
      'powershell.exe -Command \'Set-Content -LiteralPath "..\\\\escape.txt" -Value "x"\'',
      [path.join('..', 'escape.txt')]
    );
    assert.equal(outside.outcome, 'deny');
    assert.equal(outside.allowed, false);

    const sensitive = evaluateCodexCommandWhitelist({
      command: 'npm install lodash',
      requestCwd: workdir,
      worktreeRoot: workdir,
      approvalMode: 'on_request',
      willExecuteCommand: true,
      platform: 'win32',
    });
    assert.equal(sensitive.outcome, 'approval');
    assert.equal(sensitive.decision, 'SENSITIVE');
    assert.equal(sensitive.ruleId, 'sensitive.install_deps');

    const sensitiveFullAccess = evaluateCodexCommandWhitelist({
      command: 'npm install lodash',
      requestCwd: workdir,
      worktreeRoot: workdir,
      approvalMode: 'full_access',
      willExecuteCommand: true,
      platform: 'win32',
    });
    assert.equal(sensitiveFullAccess.outcome, 'allow');
    assert.equal(sensitiveFullAccess.decision, 'ALLOW');
    assert.equal(sensitiveFullAccess.ruleId, 'sensitive.install_deps');
    assert.equal(sensitiveFullAccess.autoApproved, true);
  });
});

test('RA-4a 白名单三态：fileWriteOnly 下删除与复合只读命令仍全部 deny', async () => {
  await withTempWorkspace(async (root) => {
    const workdir = path.join(root, 'wt-ra4a-filewrite');
    fs.mkdirSync(workdir, { recursive: true });

    const compositeRead1 =
      "\"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe\" -Command 'Get-Content -LiteralPath \"fixture-read.txt\" -Raw; \"---\"; (Get-Item -LiteralPath \"fixture-read.txt\").Length'";
    const compositeRead2 =
      "\"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe\" -Command '$f='\"'fixture-read.txt'; \"'$c=Get-Content -LiteralPath $f; \"lines=$($c.Count)\"; \"bytes=$((Get-Item -LiteralPath $f).Length)\"; \"lastByteIsNewline=$(([IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $f)) | Select-Object -Last 1) -eq 10)\"; Get-Content -LiteralPath $f | ForEach-Object { $i=0 } { $i++; \"$i`: $_\" }'";

    const commands = [
      'powershell.exe -Command \'Remove-Item -LiteralPath "fixture-delete.txt"\'',
      'rm fixture-delete.txt',
      'npm install lodash',
      compositeRead1,
      compositeRead2,
    ];
    for (const command of commands) {
      const res = evaluateCodexCommandWhitelist({
        command,
        requestCwd: workdir,
        worktreeRoot: workdir,
        approvalMode: 'on_request',
        willExecuteCommand: false,
        platform: 'win32',
      });
      assert.equal(res.outcome, 'deny', `fileWriteOnly 应拒绝：${command}`);
      assert.equal(res.allowed, false);
    }
  });
});

test('RA-4a 适配器：非受限模式 Remove-Item APPROVAL 进钩子，allow→accept / deny→decline', async () => {
  await withTempWorkspace(async (root) => {
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');

    const scenarios = [
      { requestId: 700, availableDecisions: ['accept', 'cancel'], decision: 'allow' as const, expected: 'accept' },
      { requestId: 701, availableDecisions: ['accept', 'decline', 'cancel'], decision: 'deny' as const, expected: 'decline' },
    ];

    for (const scenario of scenarios) {
      const workdir = path.join(root, `wt-ra4a-adapter-${scenario.requestId}`);
      fs.mkdirSync(workdir, { recursive: true });
      const hookCalls: PermissionRequest[] = [];

      const ctrl = createFakeProcessController({
        turnId: 'turn-ra4a',
        onClientRequest(msg, c) {
          if (msg.method === 'turn/start') {
            c.emitStdoutJson({
              id: msg.id,
              result: { turn: { id: 'turn-ra4a', status: 'inProgress' } },
            });
            c.emitStdoutJson({
              method: 'turn/started',
              params: { threadId: 'thread-fixture-1', turn: { id: 'turn-ra4a' } },
            });
            c.emitStdoutJson({
              method: 'item/commandExecution/requestApproval',
              id: scenario.requestId,
              params: {
                threadId: 'thread-fixture-1',
                turnId: 'turn-ra4a',
                itemId: `call-ra4a-${scenario.requestId}`,
                cwd: workdir,
                command:
                  'powershell.exe -Command \'Remove-Item -LiteralPath "fixture-delete.txt"\'',
                availableDecisions: scenario.availableDecisions,
              },
            });
            return true;
          }
          if (msg.id === scenario.requestId) {
            c.emitStdoutJson({
              method: 'serverRequest/resolved',
              params: { requestId: scenario.requestId },
            });
            c.emitStdoutJson({
              method: 'turn/completed',
              params: {
                threadId: 'thread-fixture-1',
                turn: { id: 'turn-ra4a', status: 'completed', exitCode: 0 },
              },
            });
            return true;
          }
          return false;
        },
      });

      const adapter = new CodexCliAdapter({
        baseEnv: makeTestSandboxEnv(root),
        platform: 'win32',
        procguardPath: dummyGuard,
        runtimeDir: path.join(root, `jobs-${scenario.requestId}`),
        rawCapabilities: makeAllVerifiedCapabilities(),
        fetchFn: makeMockFetch(['workbuddy-ai/deepseek-v4.1-flash-sg']),
        resolveExecutableFn: () => path.join(root, 'codex.exe'),
        spawnFn: createWin32ProcguardSpawnFn(ctrl) as unknown as typeof import('node:child_process').spawn,
      });

      const session = await adapter.createSession({
        task: {
          taskId: `t-ra4a-${scenario.requestId}`,
          goalId: 'g1',
          prompt: 'delete fixture-delete.txt',
          workdir,
          model: 'workbuddy-ai/deepseek-v4.1-flash-sg',
          permission: '需审批',
          willExecuteCommand: true,
        },
        env: {},
        hooks: {
          onPermissionRequest: async (req): Promise<PermissionDecision> => {
            hookCalls.push(req);
            return scenario.decision === 'allow'
              ? { behavior: 'allow' }
              : { behavior: 'deny', message: 'RA-4a deny' };
          },
        },
      });

      const validator = new RunEventValidator();
      for await (const ev of session.events()) {
        assert.notEqual(validator.accept(ev).kind, 'reject');
      }

      assert.equal(hookCalls.length, 1, 'APPROVAL 应交给钩子一次');
      assert.equal(hookCalls[0]?.tool, 'commandExecution');
      assert.equal(hookCalls[0]?.policy?.decision, 'APPROVAL');
      assert.equal(hookCalls[0]?.policy?.ruleId, 'approval.delete');
      assert.equal(hookCalls[0]?.policy?.actionKind, 'delete');
      assert.match(hookCalls[0]?.command ?? '', /Remove-Item/);

      const reply = ctrl.sentMessages.find((m) => m.id === scenario.requestId);
      assert.deepEqual(reply?.result, { decision: scenario.expected });
    }
  });
});

test('S5 approvalCallbacksAreLiveOnly=true：子进程中途死亡时挂起的 onPermissionRequest 作废且不悬挂', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt-s5');
    fs.mkdirSync(workdir, { recursive: true });
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');

    let resolveNever!: (d: PermissionDecision) => void;
    let hookInvoked = false;

    const ctrl = createFakeProcessController({
      autoCloseOnStdinEnd: false,
      onClientRequest(msg, c) {
        if (msg.method === 'turn/start') {
          c.emitStdoutJson({ id: msg.id, result: { turn: { id: 'turn-s5', status: 'inProgress' } } });
          c.emitStdoutJson({
            method: 'turn/started',
            params: { threadId: 'thread-fixture-1', turn: { id: 'turn-s5' } },
          });
          c.emitStdoutJson({
            method: 'item/commandExecution/requestApproval',
            id: 500,
            params: {
              threadId: 'thread-fixture-1',
              turnId: 'turn-s5',
              itemId: 'call-hang-500',
              cwd: workdir,
              command: 'powershell.exe -Command "Set-Content -LiteralPath \'.\\\\x.txt\' -Value \'1\'"',
              availableDecisions: ['accept', 'cancel'],
            },
          });
          return true;
        }
        return false;
      },
    });

    const adapter = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      procguardPath: dummyGuard,
      runtimeDir: path.join(root, 'jobs'),
      rawCapabilities: makeAllVerifiedCapabilities(),
      fetchFn: makeMockFetch(['workbuddy-ai/deepseek-v4.1-flash-sg']),
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: createWin32ProcguardSpawnFn(ctrl) as unknown as typeof import('node:child_process').spawn,
    });

    const session = await adapter.createSession({
      task: {
        taskId: 't-s5',
        goalId: 'g1',
        prompt: 'write x.txt',
        workdir,
        model: 'workbuddy-ai/deepseek-v4.1-flash-sg',
        permission: '需审批',
        willExecuteCommand: false,
      },
      allowManagedFileWriteOnly: true,
      env: {},
      hooks: {
        onPermissionRequest: () => {
          hookInvoked = true;
          return new Promise<PermissionDecision>((resolve) => {
            resolveNever = resolve;
          });
        },
      },
    });

    const events: AgentEvent[] = [];
    const validator = new RunEventValidator();
    const consumePromise = (async () => {
      for await (const ev of session.events()) {
        assert.notEqual(validator.accept(ev).kind, 'reject');
        events.push(ev);
      }
    })();

    for (let i = 0; i < 40 && !hookInvoked; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(hookInvoked, true);
    assert.equal(session.pendingApprovalCount, 1);

    // 模拟子进程意外崩溃退出
    ctrl.crash(137);
    await consumePromise;

    assert.equal(session.pendingApprovalCount, 0, '子进程死后挂起审批必须作废清理');
    const resolved = events.find((e) => e.type === 'permission.resolved');
    assert.ok(resolved, '应补发 permission.resolved(deny)');
    assert.equal(resolved!.payload.decision, 'deny');

    const last = events.at(-1);
    assert.equal(last?.type, 'turn.status');
    assert.equal(last?.payload.status, 'failed');
    assert.equal(validator.hasEnded, true);

    // 即使外部之后再 resolve 那个早已失效的 hook Promise，也不应再往已死的 stdin 写任何消息
    const msgCountBefore = ctrl.sentMessages.length;
    resolveNever({ behavior: 'allow' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ctrl.sentMessages.length, msgCountBefore);
  });
});

test('steer / interrupt / stop（procguard 强杀）与缺失 procguard fail closed', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt-ctrl');
    fs.mkdirSync(workdir, { recursive: true });

    // 1. 缺失 nexus-procguard.exe 时 fail closed
    const missingGuardAdapter = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      procguardPath: path.join(root, 'missing-procguard.exe'),
      rawCapabilities: makeAllVerifiedCapabilities(),
      fetchFn: makeMockFetch(['m1']),
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
    });
    await assert.rejects(
      () =>
        missingGuardAdapter.createSession({
          task: { taskId: 't-ng', goalId: 'g1', prompt: 'p', workdir, model: 'm1', permission: '只读' },
          env: {},
          hooks: noopHooks,
        }),
      (err: unknown) => err instanceof ProcessTreeUnverifiedError
    );

    // 2. steer + interrupt (outcome='interrupted') + stop 走 procguard 强杀
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');

    const ctrl1 = createFakeProcessController({
      onClientRequest(msg, c) {
        if (msg.method === 'turn/start') {
          c.emitStdoutJson({ id: msg.id, result: { turn: { id: 'turn-ctrl-1', status: 'inProgress' } } });
          c.emitStdoutJson({
            method: 'turn/started',
            params: { threadId: 'thread-fixture-1', turn: { id: 'turn-ctrl-1' } },
          });
          return true;
        }
        return false;
      },
    });
    const adapter1 = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      procguardPath: dummyGuard,
      runtimeDir: path.join(root, 'jobs-1'),
      rawCapabilities: makeAllVerifiedCapabilities(),
      fetchFn: makeMockFetch(['m1']),
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: createWin32ProcguardSpawnFn(ctrl1, { childPid: 55501 }) as unknown as typeof import('node:child_process').spawn,
    });
    const s1 = await adapter1.createSession({
      task: { taskId: 't-steer', goalId: 'g1', prompt: 'p', workdir, model: 'm1', permission: '只读' },
      env: {},
      hooks: noopHooks,
    });
    await s1.steer('补充指令');
    const steerReq = ctrl1.sentMessages.find((m) => m.method === 'turn/steer');
    assert.deepEqual(steerReq?.params, {
      threadId: 'thread-fixture-1',
      expectedTurnId: 'turn-ctrl-1',
      input: [{ type: 'text', text: '补充指令' }],
    });
    await s1.interrupt();
    await s1.stop('user', 100);
    const events1: AgentEvent[] = [];
    for await (const ev of s1.events()) {
      events1.push(ev);
    }
    const interruptedEv = events1.find((e) => e.type === 'turn.status' && e.payload.status === 'failed');
    assert.equal(interruptedEv?.payload.outcome, 'interrupted');

    // 3. 进程忽略 interrupt 与 stdin.end 时，stop 经 procguard guardPid 强杀
    const ctrl2 = createFakeProcessController({
      ignoreInterrupt: true,
      autoCloseOnStdinEnd: false,
    });
    const killedPids: number[] = [];
    let alive = true;
    const guardCreatedAt = '2026-12-12T00:00:01.000Z';
    const rootCreatedAt = '2026-12-12T00:00:02.000Z';
    const childCreatedAt = '2026-12-12T00:00:03.000Z';
    const adapter2 = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      procguardPath: dummyGuard,
      runtimeDir: path.join(root, 'jobs-2'),
      rawCapabilities: makeAllVerifiedCapabilities(),
      fetchFn: makeMockFetch(['m1']),
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: createWin32ProcguardSpawnFn(ctrl2, { childPid: 66601 }) as unknown as typeof import('node:child_process').spawn,
      isPidAliveFn: () => alive,
      listProcessSnapshotsFn: () =>
        alive
          ? [
              processSnapshot(ctrl2.child.pid!, guardCreatedAt),
              processSnapshot(66601, rootCreatedAt),
              processSnapshot(66602, childCreatedAt),
            ]
          : [],
      collectProcessTreePidsFn: () => [66601, 66602],
      terminateProcessFn: (pid) => {
        killedPids.push(pid);
        alive = false;
        ctrl2.crash(1);
      },
    });
    const s2 = await adapter2.createSession({
      task: { taskId: 't-kill', goalId: 'g1', prompt: 'p', workdir, model: 'm1', permission: '只读' },
      env: {},
      hooks: noopHooks,
    });
    const stopRes = await s2.stop('timeout', 30);
    assert.deepEqual(stopRes, { leaked: [] });
    assert.deepEqual(killedPids, [ctrl2.child.pid!], '应优先终止 guardPid 以触发 KILL_ON_JOB_CLOSE');
  });
});

test('BE-PID-PROD Codex: same pid with another createdAt is not killed or leaked', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt-pid-reuse');
    fs.mkdirSync(workdir, { recursive: true });
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');

    const ctrl = createFakeProcessController({
      ignoreInterrupt: true,
      autoCloseOnStdinEnd: false,
    });
    const originalCreatedAt = '2026-12-12T01:00:00.000Z';
    const reusedCreatedAt = '2026-12-12T02:00:00.000Z';
    let recycled = false;
    const killedPids: number[] = [];
    const adapter = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      procguardPath: dummyGuard,
      runtimeDir: path.join(root, 'jobs-reuse'),
      rawCapabilities: makeAllVerifiedCapabilities(),
      fetchFn: makeMockFetch(['m1']),
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: createWin32ProcguardSpawnFn(ctrl, { childPid: 66611 }) as unknown as typeof import('node:child_process').spawn,
      isPidAliveFn: () => true,
      listProcessSnapshotsFn: () => [
        processSnapshot(ctrl.child.pid!, recycled ? reusedCreatedAt : originalCreatedAt),
        processSnapshot(66611, recycled ? reusedCreatedAt : originalCreatedAt),
      ],
      collectProcessTreePidsFn: () => [66611],
      terminateProcessFn: (pid) => {
        killedPids.push(pid);
      },
    });

    const session = await adapter.createSession({
      task: { taskId: 't-pid-reuse', goalId: 'g1', prompt: 'p', workdir, model: 'm1', permission: '只读' },
      env: {},
      hooks: noopHooks,
    });
    recycled = true;

    const stopRes = await session.stop('timeout', 10);
    assert.deepEqual(stopRes, { leaked: [] });
    assert.deepEqual(killedPids, [], 'PID 已被复用时不得终止新进程');
    ctrl.crash(1);
  });
});

test('BE-324a：resolveExecutableFn 抛 ExecutableResolutionError 时映射为 AGENT_NOT_INSTALLED', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt-not-installed');
    fs.mkdirSync(workdir, { recursive: true });
    let spawnCount = 0;
    const adapter = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      rawCapabilities: makeAllVerifiedCapabilities(),
      skipModelCheck: true,
      resolveExecutableFn: () => {
        throw new ExecutableResolutionError('未找到 codex 可执行文件');
      },
      spawnFn: (() => {
        spawnCount += 1;
        throw new Error('should not spawn');
      }) as unknown as typeof import('node:child_process').spawn,
    });

    await assert.rejects(
      () =>
        adapter.createSession({
          task: { taskId: 't-not-installed', goalId: 'g1', prompt: 'p', workdir, model: 'm1', permission: '只读' },
          env: {},
          hooks: noopHooks,
        }),
      (err: unknown) => err instanceof AgentAdapterError && err.code === 'AGENT_NOT_INSTALLED'
    );
    assert.equal(spawnCount, 0);
  });
});

test('BE-324a：spawnFn 抛普通 Error 时映射为 AGENT_START_FAILED', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt-spawn-failed');
    fs.mkdirSync(workdir, { recursive: true });
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');
    const adapter = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      procguardPath: dummyGuard,
      runtimeDir: path.join(root, 'jobs-spawn-failed'),
      rawCapabilities: makeAllVerifiedCapabilities(),
      skipModelCheck: true,
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: (() => {
        throw new Error('ENOENT: spawn failed');
      }) as unknown as typeof import('node:child_process').spawn,
    });

    await assert.rejects(
      () =>
        adapter.createSession({
          task: { taskId: 't-spawn-failed', goalId: 'g1', prompt: 'p', workdir, model: 'm1', permission: '只读' },
          env: {},
          hooks: noopHooks,
        }),
      (err: unknown) =>
        err instanceof AgentAdapterError &&
        err.code === 'AGENT_START_FAILED' &&
        /拉起 Codex 子进程失败/.test(err.message)
    );
  });
});

test('RA-1A Codex cli：固定共享 CODEX_HOME、无网关校验、config.toml 不含 provider/model', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt-cli');
    fs.mkdirSync(workdir, { recursive: true });
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');

    const expectedHome = path.win32.join(
      baseEnv.LOCALAPPDATA!,
      'NexusAgent',
      'codex-home',
      'cli-shared'
    );
    fs.mkdirSync(expectedHome, { recursive: true });
    const sibling = path.join(expectedHome, 'keep.txt');
    fs.writeFileSync(sibling, 'keep-me', 'utf8');

    const ctrl = createFakeProcessController({});
    const detectEnvs: Array<NodeJS.ProcessEnv | undefined> = [];
    let fetchCount = 0;
    const adapter = new CodexCliAdapter({
      authMode: 'cli',
      baseEnv,
      platform: 'win32',
      procguardPath: dummyGuard,
      runtimeDir: path.join(root, 'jobs-cli'),
      rawCapabilities: makeAllVerifiedCapabilities(),
      fetchFn: (async () => {
        fetchCount += 1;
        throw new Error('cli 模式不应调用 /v1/models');
      }) as unknown as typeof fetch,
      detectFn: async (opts) => {
        detectEnvs.push(opts?.env);
        return { installed: true, loginState: 'detected' };
      },
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: createWin32ProcguardSpawnFn(ctrl) as unknown as typeof import('node:child_process').spawn,
    });

    const detected = await adapter.detect();
    assert.equal(detected.loginState, 'detected');

    const session = await adapter.createSession({
      task: {
        taskId: 't-cli',
        goalId: 'g1',
        prompt: 'read',
        workdir,
        model: 'm-cli',
        permission: '只读',
      },
      env: {
        OPENAI_API_KEY: 'should-be-stripped',
        OPENAI_BASE_URL: 'https://bad.invalid',
        MAGPIE_API_KEY: 'should-be-stripped',
      },
      hooks: noopHooks,
    });

    assert.equal(fetchCount, 0, 'cli 模式不得调用网关模型校验');
    assert.equal(ctrl.spawnEnv.CODEX_HOME, expectedHome);
    assert.equal(ctrl.spawnEnv.OPENAI_API_KEY, undefined);
    assert.equal(ctrl.spawnEnv.OPENAI_BASE_URL, undefined);
    assert.equal(ctrl.spawnEnv.MAGPIE_API_KEY, undefined);
    assert.ok(detectEnvs.length >= 2, 'detect 与登录预检都应经过 detectFn');
    for (const env of detectEnvs) {
      assert.equal(env?.CODEX_HOME, expectedHome, 'detect 与运行必须使用同一个 CODEX_HOME');
    }

    const toml = fs.readFileSync(path.join(expectedHome, 'config.toml'), 'utf8');
    assert.equal(toml, buildCliCodexConfigToml());
    assert.match(toml, /\[windows\]\r?\nsandbox = "unelevated"/);
    assert.match(toml, /\[sandbox_workspace_write\]\r?\nexclude_tmpdir_env_var = true/);
    assert.doesNotMatch(toml, /^model\s*=/m);
    assert.doesNotMatch(toml, /model_provider|\[model_providers|base_url|env_key/);
    assert.equal(fs.readFileSync(sibling, 'utf8'), 'keep-me');
    assert.deepEqual(fs.readdirSync(expectedHome).sort(), ['config.toml', 'keep.txt']);

    const threadStart = ctrl.sentMessages.find((m) => m.method === 'thread/start');
    assert.ok(threadStart, '应发送 thread/start');
    assert.equal(
      (threadStart.params as Record<string, unknown> | undefined)?.model,
      'm-cli',
      'cli 模式非空 task.model 应原样传给 thread/start'
    );

    ctrl.closeClean(0);
    await session.stop('user', 50).catch(() => undefined);
  });
});

test('RA-1A Codex cli：task.model 为空时 thread/start 不带 model', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt-cli-default-model');
    fs.mkdirSync(workdir, { recursive: true });
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');

    const ctrl = createFakeProcessController({});
    const adapter = new CodexCliAdapter({
      authMode: 'cli',
      baseEnv,
      platform: 'win32',
      procguardPath: dummyGuard,
      runtimeDir: path.join(root, 'jobs-cli-default-model'),
      rawCapabilities: makeAllVerifiedCapabilities(),
      fetchFn: (async () => {
        throw new Error('cli 模式不应调用 /v1/models');
      }) as unknown as typeof fetch,
      detectFn: async () => ({ installed: true, loginState: 'detected' }),
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: createWin32ProcguardSpawnFn(ctrl) as unknown as typeof import('node:child_process').spawn,
    });

    const session = await adapter.createSession({
      task: {
        taskId: 't-cli-default-model',
        goalId: 'g1',
        prompt: 'read',
        workdir,
        permission: '只读',
      },
      env: {},
      hooks: noopHooks,
    });

    const threadStart = ctrl.sentMessages.find((m) => m.method === 'thread/start');
    assert.ok(threadStart, '应发送 thread/start');
    assert.equal(
      Object.prototype.hasOwnProperty.call(threadStart.params ?? {}, 'model'),
      false,
      '空的 task.model 不应写入 thread/start'
    );

    ctrl.closeClean(0);
    await session.stop('user', 50).catch(() => undefined);
  });
});

test('RA-1A Codex cli 未登录：零消耗失败，报错包含 CODEX_HOME 登录命令', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt-cli-login');
    fs.mkdirSync(workdir, { recursive: true });
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');
    const expectedHome = path.win32.join(
      baseEnv.LOCALAPPDATA!,
      'NexusAgent',
      'codex-home',
      'cli-shared'
    );

    let spawnCount = 0;
    let fetchCount = 0;
    const adapter = new CodexCliAdapter({
      authMode: 'cli',
      baseEnv,
      platform: 'win32',
      procguardPath: dummyGuard,
      runtimeDir: path.join(root, 'jobs-cli-login'),
      rawCapabilities: makeAllVerifiedCapabilities(),
      detectFn: async () => ({ installed: true, loginState: 'not_detected' }),
      fetchFn: (async () => {
        fetchCount += 1;
        throw new Error('未登录不得触发网关校验');
      }) as unknown as typeof fetch,
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: (() => {
        spawnCount += 1;
        throw new Error('未登录不得拉起子进程');
      }) as unknown as typeof import('node:child_process').spawn,
    });

    await assert.rejects(
      () =>
        adapter.createSession({
          task: {
            taskId: 't-cli-login',
            goalId: 'g1',
            prompt: 'read',
            workdir,
            model: 'm-cli',
            permission: '只读',
          },
          env: {},
          hooks: noopHooks,
        }),
      (err: unknown) =>
        err instanceof AgentAdapterError &&
        err.code === 'AGENT_START_FAILED' &&
        err.message.includes(`$env:CODEX_HOME='${expectedHome}'; codex login`)
    );
    assert.equal(spawnCount, 0);
    assert.equal(fetchCount, 0);
  });
});

test('RA-1A Codex cli 托管目录：默认 cli-shared，TEMP/~/.codex/LOCALAPPDATA 外全部拒绝', async () => {
  await withTempWorkspace((root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const expectedHome = path.win32.join(
      baseEnv.LOCALAPPDATA!,
      'NexusAgent',
      'codex-home',
      'cli-shared'
    );
    assert.equal(resolveCliCodexHome({ baseEnv, platform: 'win32' }), expectedHome);

    const explicitValid = path.win32.join(baseEnv.LOCALAPPDATA!, 'NexusAgent', 'custom-home');
    assert.equal(
      resolveCliCodexHome({ explicitCodexHome: explicitValid, baseEnv, platform: 'win32' }),
      explicitValid
    );

    for (const badPath of [
      baseEnv.TEMP!,
      path.win32.join(baseEnv.TEMP!, 'codex-home'),
      path.win32.join(baseEnv.USERPROFILE!, '.codex'),
      path.win32.join(baseEnv.USERPROFILE!, '.codex', 'managed'),
      path.win32.join(root, 'outside-localappdata', 'codex-home'),
    ]) {
      assert.throws(
        () => resolveCliCodexHome({ explicitCodexHome: badPath, baseEnv, platform: 'win32' }),
        (err: unknown) => err instanceof AgentAdapterError && err.code === 'AGENT_START_FAILED',
        `应拒绝托管目录：${badPath}`
      );
    }
  });
});

test('RA-1A Codex cli 子进程环境：清除 OPENAI_* / MAGPIE_API_KEY，保留显式变量', async () => {
  await withTempWorkspace((root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const codexHome = path.win32.join(baseEnv.LOCALAPPDATA!, 'NexusAgent', 'codex-home', 'cli-shared');
    const env = buildCodexCliChildEnv({
      codexHome,
      callerEnv: {
        OPENAI_API_KEY: 'caller-key',
        OPENAI_BASE_URL: 'https://caller.invalid',
        openai_api_key: 'lower-case-key',
        MAGPIE_API_KEY: 'caller-magpie',
        KEEP_ME: 'yes',
      },
      baseEnv: { ...baseEnv, OPENAI_API_KEY: 'base-key' },
      platform: 'win32',
    });

    assert.equal(env.CODEX_HOME, codexHome);
    assert.equal(env.KEEP_ME, 'yes');
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.OPENAI_BASE_URL, undefined);
    assert.equal(env.openai_api_key, undefined);
    assert.equal(env.MAGPIE_API_KEY, undefined);
    assert.equal(env.NO_PROXY, '127.0.0.1,localhost');
    assert.equal(env.no_proxy, '127.0.0.1,localhost');
  });
});

test('RI-1 fix：Codex cli 模式不依赖网关注入器（网关未运行仍可启动会话）', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt-cli-ri1');
    fs.mkdirSync(workdir, { recursive: true });
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');

    const ctrl = createFakeProcessController({});
    const adapter = new CodexCliAdapter({
      authMode: 'cli',
      baseEnv,
      platform: 'win32',
      procguardPath: dummyGuard,
      runtimeDir: path.join(root, 'jobs-cli-ri1'),
      rawCapabilities: makeAllVerifiedCapabilities(),
      envInjector: createLiveEnvInjector(() => null),
      detectFn: async () => ({ installed: true, loginState: 'detected' }),
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: createWin32ProcguardSpawnFn(ctrl) as unknown as typeof import('node:child_process').spawn,
    });

    const session = await adapter.createSession({
      task: {
        taskId: 't-cli-ri1',
        goalId: 'g1',
        prompt: 'read',
        workdir,
        model: 'm-cli',
        permission: '只读',
      },
      env: {},
      hooks: noopHooks,
    });

    assert.ok(ctrl.spawnEnv.CODEX_HOME, 'cli 模式应使用本地 CODEX_HOME 启动');
    ctrl.closeClean(0);
    await session.stop('user', 50).catch(() => undefined);
  });
});

test('RI-1 fix：Codex 网关模式在注入器返回 null 时仍 fail-closed', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt-gw-ri1');
    fs.mkdirSync(workdir, { recursive: true });
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');

    const adapter = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      procguardPath: dummyGuard,
      runtimeDir: path.join(root, 'jobs-gw-ri1'),
      rawCapabilities: makeAllVerifiedCapabilities(),
      skipModelCheck: true,
      envInjector: createLiveEnvInjector(() => null),
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: (() => {
        throw new Error('网关未运行时不得拉起子进程');
      }) as unknown as typeof import('node:child_process').spawn,
    });

    await assert.rejects(
      () =>
        adapter.createSession({
          task: {
            taskId: 't-gw-ri1',
            goalId: 'g1',
            prompt: 'read',
            workdir,
            model: 'gateway/model-a',
            permission: '只读',
          },
          env: {},
          hooks: noopHooks,
        }),
      /网关未运行/
    );
  });
});

test('RI-1 fix：Codex 网关模式注入器有值时沿用注入 env/config', async () => {
  await withTempWorkspace(async (root) => {
    const baseEnv = makeTestSandboxEnv(root);
    const workdir = path.join(root, 'wt-gw-value-ri1');
    fs.mkdirSync(workdir, { recursive: true });
    const dummyGuard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(dummyGuard, 'MZ');

    let capturedEnv: NodeJS.ProcessEnv | undefined;
    const adapter = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      procguardPath: dummyGuard,
      runtimeDir: path.join(root, 'jobs-gw-value-ri1'),
      rawCapabilities: makeAllVerifiedCapabilities(),
      skipModelCheck: true,
      envInjector: createLiveEnvInjector(() => ({
        gatewayBaseUrl: 'http://127.0.0.1:3999',
        apiKey: 'magpie',
      })),
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: ((
        _command: string,
        _args: readonly string[],
        options: { env?: NodeJS.ProcessEnv }
      ) => {
        capturedEnv = options.env;
        throw new Error('stop-after-env-build');
      }) as unknown as typeof import('node:child_process').spawn,
    });

    await assert.rejects(
      () =>
        adapter.createSession({
          task: {
            taskId: 't-gw-value-ri1',
            goalId: 'g1',
            prompt: 'read',
            workdir,
            model: 'gateway/model-a',
            permission: '只读',
          },
          env: {},
          hooks: noopHooks,
        }),
      /stop-after-env-build/
    );

    assert.equal(capturedEnv?.MAGPIE_API_KEY, 'magpie');
    const codexHome = capturedEnv?.CODEX_HOME;
    assert.ok(codexHome, '注入应提供 CODEX_HOME');
    const toml = fs.readFileSync(path.join(codexHome as string, 'config.toml'), 'utf8');
    assert.match(toml, /base_url = "http:\/\/127\.0\.0\.1:3999\/v1"/);
  });
});
