import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { CodexCliAdapter } from '../agents/codex/codexAdapter';
import { AgentAdapterError, type SessionHooks } from '../agents/types';

const noopHooks: SessionHooks = {
  onPermissionRequest: async () => ({ behavior: 'deny', message: 'unexpected permission request' }),
};

function makeTestEnv(root: string): NodeJS.ProcessEnv {
  const localAppData = path.join(root, 'LocalAppData');
  const tempDir = path.join(localAppData, 'Temp');
  const userProfile = path.join(root, 'Users', 'alice');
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

function allVerifiedCapabilities() {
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

function createFakeProcess(threadId: string) {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const sentMessages: Array<Record<string, unknown>> = [];
  let closed = false;

  const child = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    pid: 93001,
    get exitCode() {
      return closed ? 0 : null;
    },
    signalCode: null as NodeJS.Signals | null,
    killed: false,
    kill: () => {
      ctrl.close();
      return true;
    },
  });

  const ctrl = {
    child: child as unknown as ChildProcess,
    sentMessages,
    emit(obj: Record<string, unknown>) {
      if (!stdout.destroyed) stdout.write(`${JSON.stringify(obj)}\n`);
    },
    close() {
      if (closed) return;
      closed = true;
      stdin.destroy();
      stdout.end();
      stderr.end();
      emitter.emit('close', 0, null);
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
      if (msg.method === 'initialize' && msg.id !== undefined) {
        ctrl.emit({ id: msg.id, result: { userAgent: 'codex-fixture/0.172.0', platformOs: 'windows' } });
      } else if (msg.method === 'thread/resume' && msg.id !== undefined) {
        ctrl.emit({
          id: msg.id,
          result: {
            thread: { id: threadId },
            model: 'm',
            modelProvider: 'magpie',
            cwd: 'H:\\wt',
            sandbox: {
              type: 'workspaceWrite',
              writableRoots: [],
              networkAccess: false,
              excludeTmpdirEnvVar: true,
              excludeSlashTmp: false,
            },
          },
        });
      } else if (msg.method === 'turn/start' && msg.id !== undefined) {
        ctrl.emit({ id: msg.id, result: { turn: { id: 'turn-1', status: 'inProgress' } } });
      }
    }
  });

  return ctrl;
}

function spawnFn(ctrl: ReturnType<typeof createFakeProcess>) {
  return (command: string, args: readonly string[]) => {
    void command;
    const jobInfoIdx = args.indexOf('--job-info-file');
    if (jobInfoIdx >= 0 && args[jobInfoIdx + 1]) {
      const jobInfoFile = args[jobInfoIdx + 1];
      fs.mkdirSync(path.dirname(jobInfoFile), { recursive: true });
      fs.writeFileSync(
        jobInfoFile,
        JSON.stringify({
          rootPid: 93002,
          parentPid: process.pid,
          limitFlags: '0x2000',
          limitFlagsInt: 8192,
          hasKillOnJobClose: true,
          hasBreakawayOk: false,
          hasSilentBreakawayOk: false,
          rootInJob: true,
        }),
        'utf8'
      );
    }
    return ctrl.child;
  };
}

test('RL-1c Codex thread/resume 返回 threadId 不一致：fail closed，不回退 thread/start', async () => {
  const parent =
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'NexusAgent', 'unit-test-workspaces')
      : path.join(os.homedir(), '.nexus-codex-unit-workspaces');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'rl1c-codex-resume-'));
  try {
    const baseEnv = makeTestEnv(root);
    const workdir = path.join(root, 'wt');
    fs.mkdirSync(workdir, { recursive: true });
    const guard = path.join(root, 'nexus-procguard.exe');
    fs.writeFileSync(guard, 'MZ');
    const ctrl = createFakeProcess('thread-returned-other');

    const adapter = new CodexCliAdapter({
      baseEnv,
      platform: 'win32',
      procguardPath: guard,
      runtimeDir: path.join(root, 'jobs'),
      rawCapabilities: allVerifiedCapabilities(),
      skipModelCheck: true,
      resolveExecutableFn: () => path.join(root, 'codex.exe'),
      spawnFn: spawnFn(ctrl) as unknown as typeof import('node:child_process').spawn,
      terminateProcessFn: () => ctrl.close(),
      isPidAliveFn: () => false,
    });

    await assert.rejects(
      () =>
        adapter.createSession({
          task: {
            taskId: 't-rl1c-resume',
            goalId: 'g-rl1c',
            prompt: 'second turn',
            workdir,
            model: 'm1',
            permission: '只读',
          },
          env: {},
          resumeSessionRef: 'thread-requested',
          hooks: noopHooks,
        }),
      (err: unknown) =>
        err instanceof AgentAdapterError &&
        err.code === 'AGENT_START_FAILED' &&
        /thread\.id 与请求 session_ref 不一致/.test(err.message)
    );
    assert.ok(ctrl.sentMessages.some((msg) => msg.method === 'thread/resume'));
    assert.equal(
      ctrl.sentMessages.some((msg) => msg.method === 'thread/start'),
      false,
      'resume 失败后不得回退 thread/start'
    );
    assert.equal(ctrl.sentMessages.some((msg) => msg.method === 'turn/start'), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
