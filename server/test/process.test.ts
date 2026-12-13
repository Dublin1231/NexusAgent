import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  ProcessManager,
  ManagedAgentProcess,
  reconcilePidRecords,
  type SpawnAgentOptions,
} from '../process/processManager';
import { hashCommandLine, pidFilePath, writePidRecord, type PidRecord } from '../process/pidFile';
import { createProcessIdentityApi } from '../process/processIdentity';
import {
  clearExecutableCache,
  parseWindowsShim,
  resolveNativeExecutable,
} from '../process/resolveExecutable';
import { ExecutableResolutionError, ProcessTreeUnverifiedError } from '../process/errors';
import {
  collectProcessTreePids,
  isPidAlive,
  isParentChainBroken,
  listWindowsProcesses,
  matchProcessIdentities,
  terminateProcess,
  type ProcessIdentity,
  type ProcessSnapshot,
} from '../process/windowsProcess';
import { removeTempDirWithRetry } from './helpers';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TEST_DIR, '../..');
const FAKE_AGENT = path.join(TEST_DIR, 'fixtures', 'fakeAgentTree.mjs');
const BACKEND_HOST = path.join(TEST_DIR, 'fixtures', 'backendHost.ts');
const PROC_GUARD = path.join(ROOT, 'tools', 'procguard', 'bin', 'nexus-procguard.exe');
const IS_WINDOWS = process.platform === 'win32';

const managedAgents: ManagedAgentProcess[] = [];

async function spawnTracked(
  manager: ProcessManager,
  options: SpawnAgentOptions
): Promise<ManagedAgentProcess> {
  const agent = await manager.spawnAgent(options);
  managedAgents.push(agent);
  return agent;
}

afterEach(async () => {
  for (const agent of managedAgents.splice(0)) {
    if (agent.child.exitCode === null) {
      await agent.forceKill();
      await Promise.race([agent.exited, sleep(5_000)]);
    }
  }
});

async function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-process-test-'));
  try {
    return await fn(dir);
  } finally {
    await removeTempDirWithRetry(dir, 'process.test');
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(50);
  }
  throw new Error(`等待超时：${label}`);
}

function readLoggedPids(file: string): number[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

function toIdentity(row: ProcessSnapshot): ProcessIdentity {
  return { pid: row.pid, createdAt: row.createdAt };
}

function uniqueIdentities(identities: ProcessIdentity[]): ProcessIdentity[] {
  const seen = new Set<string>();
  return identities.filter((identity) => {
    const key = `${identity.pid}:${identity.createdAt}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function selectIdentities(rows: ProcessSnapshot[], pids: Iterable<number>): ProcessIdentity[] {
  const wanted = new Set(pids);
  return rows.filter((row) => wanted.has(row.pid)).map(toIdentity);
}

function readIdentities(pids: number[]): ProcessIdentity[] {
  const identities = selectIdentities(listWindowsProcesses(), pids);
  assert.equal(
    new Set(identities.map((identity) => identity.pid)).size,
    new Set(pids).size,
    `应读取全部进程身份：${pids.join(',')}`
  );
  return identities;
}

interface IdentityWaitResult {
  alive: ProcessSnapshot[];
  reused: { expected: ProcessIdentity; actual: ProcessSnapshot }[];
}

async function waitForIdentitiesDead(expected: ProcessIdentity[]): Promise<IdentityWaitResult> {
  const identities = uniqueIdentities(expected);
  const pids = [...new Set(identities.map((identity) => identity.pid))];
  const fastDeadline = Date.now() + 15_000;
  while (Date.now() < fastDeadline && !pids.every((pid) => !isPidAlive(pid))) {
    await sleep(50);
  }

  function printCimDiag(rows: ProcessSnapshot[]): void {
    for (const row of rows) {
      console.log(
        `[CIM-DIAG] pid=${row.pid} ppid=${row.ppid} name=${row.name} createdAt=${row.createdAt} commandLine=${row.commandLine}`
      );
    }
  }

  function printReused(reused: IdentityWaitResult['reused']): void {
    for (const item of reused) {
      console.log(
        `[CIM-DIAG] reused pid=${item.expected.pid} expectedCreatedAt=${item.expected.createdAt} actualCreatedAt=${item.actual.createdAt} name=${item.actual.name}`
      );
    }
  }

  const deadline = Date.now() + 3_000;
  let alive: ProcessSnapshot[] = [];
  let reused: IdentityWaitResult['reused'] = [];
  while (true) {
    const snapshot = listWindowsProcesses();
    ({ alive, reused } = matchProcessIdentities(identities, snapshot));
    if (alive.length === 0) break;
    printCimDiag(alive);
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(200, remaining));
  }
  printReused(reused);
  if (alive.length === 0) {
    console.log(`[CIM] 残留查询 pids=${JSON.stringify(pids)} -> []`);
  }
  return { alive, reused };
}

async function assertAllDead(expected: ProcessIdentity[], message?: string): Promise<void> {
  const result = await waitForIdentitiesDead(expected);
  assert.deepEqual(result.alive.map((row) => row.pid), [], message);
}

function writeFakeExe(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from('MZ fake-native-pe'));
}

const NPM_CODEX_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
].join('\r\n');

test('P1 正常退出：退出码透传且 pid 文件被删除', async () => {
  await withTempDir(async (dir) => {
    const pidLog = path.join(dir, 'pids.log');
    const manager = new ProcessManager({ dataDir: dir, procguardPath: PROC_GUARD });
    const agent = await spawnTracked(manager, {
      runId: 'run_p1',
      command: process.execPath,
      args: [FAKE_AGENT, '--pid-log', pidLog, '--exit-code', '7'],
      cwd: ROOT,
    });
    assert.ok(fs.existsSync(agent.pidFilePath), 'pid 文件应在启动后存在');
    const exit = await agent.exited;
    assert.equal(exit.code, 7);
    assert.equal(fs.existsSync(agent.pidFilePath), false);
  });
});

test('P2 强杀后 0 残留（Windows，含 PPID 断链孙进程）', async (t) => {
  if (!IS_WINDOWS) {
    t.skip('无法验证（需 Windows 本机；POSIX 走 P9）');
    return;
  }
  await withTempDir(async (dir) => {
    const pidLog = path.join(dir, 'pids.log');
    const manager = new ProcessManager({ dataDir: dir, procguardPath: PROC_GUARD });
    const agent = await spawnTracked(manager, {
      runId: 'run_p2',
      command: process.execPath,
      args: [FAKE_AGENT, '--pid-log', pidLog, '--tree', '--hold'],
      cwd: ROOT,
    });

    await waitFor(() => readLoggedPids(pidLog).length >= 4, 15_000, '4 个测试进程启动');
    const pids = readLoggedPids(pidLog);
    await sleep(400);

    const snapshot = listWindowsProcesses();
    const rows = snapshot.filter((row) => pids.includes(row.pid));
    const brokenChain = rows.filter(
      (row) => !pids.includes(row.ppid) && isParentChainBroken(row, snapshot)
    );
    assert.equal(brokenChain.length, 1, '应存在 1 个 PPID 已断链的孤儿子进程');
    assert.ok(pids.includes(brokenChain[0].pid));

    const treePids = collectProcessTreePids(agent.pid);
    const preKillSnapshot = listWindowsProcesses();
    const expectedIdentities = uniqueIdentities(
      selectIdentities(preKillSnapshot, [...pids, ...treePids])
    );
    assert.equal(
      new Set(selectIdentities(preKillSnapshot, pids).map((identity) => identity.pid)).size,
      new Set(pids).size,
      `应读取全部 pidLog 进程身份：${pids.join(',')}`
    );
    const rootIdentity = expectedIdentities.find((identity) => identity.pid === agent.pid);
    assert.ok(rootIdentity, `应读取根进程 ${agent.pid} 的 createdAt`);

    await agent.forceKill();
    await agent.exited;
    const result = await waitForIdentitiesDead(expectedIdentities);
    if (
      result.alive.some(
        (row) => row.pid === rootIdentity.pid && row.createdAt === rootIdentity.createdAt
      )
    ) {
      const subtreePids = collectProcessTreePids(rootIdentity.pid);
      const subtreeSnapshot = listWindowsProcesses();
      const subtreeAlive = matchProcessIdentities(
        selectIdentities(subtreeSnapshot, subtreePids),
        subtreeSnapshot
      ).alive;
      assert.deepEqual(
        subtreeAlive.map((row) => row.pid),
        [],
        `根 pid=${rootIdentity.pid} createdAt=${rootIdentity.createdAt} 仍在，子树应无残留`
      );
    }
    assert.deepEqual(
      result.alive.map((row) => row.pid),
      [],
      `根 pid=${agent.pid} createdAt=${rootIdentity.createdAt} 强杀后身份应全部退出`
    );
  });
});

test('P3a 优雅停止：中断回调生效时不触发强杀', async () => {
  await withTempDir(async (dir) => {
    const pidLog = path.join(dir, 'pids.log');
    const manager = new ProcessManager({ dataDir: dir, procguardPath: PROC_GUARD });
    const agent = await spawnTracked(manager, {
      runId: 'run_p3a',
      command: process.execPath,
      args: [FAKE_AGENT, '--pid-log', pidLog, '--hold', '--stdin-interrupt'],
      cwd: ROOT,
    });
    await waitFor(() => readLoggedPids(pidLog).length === 1, 10_000, 'agent 启动');

    let interruptCalls = 0;
    const result = await agent.stop({
      interrupt: () => {
        interruptCalls += 1;
        agent.child.stdin?.write('interrupt\n');
      },
      graceMs: 5_000,
      confirmMs: 5_000,
    });

    assert.equal(interruptCalls, 1);
    assert.equal(result.forced, false);
    assert.equal(result.exitCode, 0);
    assert.equal(fs.existsSync(agent.pidFilePath), false);
  });
});

test('P3b 优雅停止：回调无效时 grace 后强杀，confirm 内全部退出', async () => {
  await withTempDir(async (dir) => {
    const pidLog = path.join(dir, 'pids.log');
    const manager = new ProcessManager({ dataDir: dir, procguardPath: PROC_GUARD });
    const agent = await spawnTracked(manager, {
      runId: 'run_p3b',
      command: process.execPath,
      args: [FAKE_AGENT, '--pid-log', pidLog, '--tree', '--hold'],
      cwd: ROOT,
    });
    await waitFor(() => readLoggedPids(pidLog).length >= 4, 15_000, '4 个测试进程启动');
    const pids = readLoggedPids(pidLog);
    const identities = readIdentities(pids);

    const startedAt = Date.now();
    const result = await agent.stop({
      interrupt: () => {},
      graceMs: 300,
      confirmMs: 10_000,
    });

    assert.equal(result.forced, true);
    assert.ok(Date.now() - startedAt >= 300, '应至少等待 grace 时长后才强杀');
    await assertAllDead(identities);
  });
});

test('P4 后端父进程消失：procguard 关闭 Job，整棵树 0 残留', async (t) => {
  if (!IS_WINDOWS) {
    t.skip('无法验证（需 Windows 本机）');
    return;
  }
  await withTempDir(async (dir) => {
    const pidLog = path.join(dir, 'pids.log');
    const host = spawn(process.execPath, ['--import', 'tsx', BACKEND_HOST], {
      cwd: ROOT,
      env: {
        ...process.env,
        NEXUS_TEST_DATA_DIR: dir,
        NEXUS_TEST_PROCGUARD: PROC_GUARD,
        NEXUS_TEST_PID_LOG: pidLog,
        NEXUS_TEST_FAKE_AGENT: FAKE_AGENT,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let hostExited = false;
    const hostExitedEvent = new Promise<void>((resolve) => {
      host.once('exit', () => {
        hostExited = true;
        resolve();
      });
    });

    try {
      const info = await new Promise<{ hostPid: number; pid: number; guardPid: number }>(
        (resolve, reject) => {
          let buffer = '';
          const timer = setTimeout(() => reject(new Error(`等待后端进程输出超时：${buffer}`)), 20_000);
          host.stdout!.on('data', (chunk) => {
            buffer += String(chunk);
            const line = buffer.split(/\r?\n/).find((item) => item.startsWith('{'));
            if (!line) return;
            clearTimeout(timer);
            resolve(JSON.parse(line));
          });
          host.on('exit', (code) => {
            clearTimeout(timer);
            reject(new Error(`后端进程提前退出：code=${code}, output=${buffer}`));
          });
        }
      );

      await waitFor(() => readLoggedPids(pidLog).length >= 4, 15_000, '4 个测试进程启动');
      const pids = readLoggedPids(pidLog);
      const identities = readIdentities(pids);

      process.kill(info.hostPid);
      await assertAllDead(identities);
    } finally {
      if (!hostExited) {
        try {
          process.kill(host.pid!);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
        await Promise.race([hostExitedEvent, sleep(5_000)]);
      }
    }
  });
});

test('P5 procguard 缺失：返回 42230 且没有拉起任何子进程', async () => {
  await withTempDir(async (dir) => {
    const pidLog = path.join(dir, 'pids.log');
    const manager = new ProcessManager({
      dataDir: dir,
      procguardPath: path.join(dir, 'missing-nexus-procguard.exe'),
    });
    await assert.rejects(
      manager.spawnAgent({
        runId: 'run_p5',
        command: process.execPath,
        args: [FAKE_AGENT, '--pid-log', pidLog, '--hold'],
        cwd: ROOT,
      }),
      (err: unknown) => {
        assert.ok(err instanceof ProcessTreeUnverifiedError);
        assert.equal(err.code, 42230);
        assert.equal(err.processTreeKill, 'unverified');
        return true;
      }
    );
    assert.equal(fs.existsSync(pidLog), false, '不应拉起假 Agent');
  });
});

test('P6 shim 解析：node 脚本 shim / 直接 exe shim / 无法解析', async () => {
  await withTempDir(async (dir) => {
    clearExecutableCache();
    const npmRoot = path.join(dir, 'npm');
    const codexRoot = path.join(npmRoot, 'node_modules', '@openai', 'codex');
    fs.mkdirSync(path.join(codexRoot, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(codexRoot, 'bin', 'codex.js'), '// launcher placeholder');
    const nativeCodex = path.join(
      codexRoot,
      'node_modules',
      '@openai',
      'codex-win32-x64',
      'vendor',
      'x86_64-pc-windows-msvc',
      'bin',
      'codex.exe'
    );
    writeFakeExe(nativeCodex);
    const codexShim = path.join(npmRoot, 'codex.cmd');
    fs.writeFileSync(codexShim, NPM_CODEX_SHIM);

    assert.deepEqual(parseWindowsShim(NPM_CODEX_SHIM, npmRoot), {
      kind: 'node-script',
      path: path.win32.join(codexRoot, 'bin', 'codex.js'),
    });
    assert.equal(resolveNativeExecutable(codexShim, 'win32'), path.resolve(nativeCodex));

    const claudeRoot = path.join(dir, 'claude');
    writeFakeExe(path.join(claudeRoot, 'claude.exe'));
    const claudeShim = path.join(claudeRoot, 'claude.cmd');
    fs.writeFileSync(claudeShim, '@ECHO off\r\n"%dp0%\\claude.exe"   %*');
    assert.deepEqual(parseWindowsShim(fs.readFileSync(claudeShim, 'utf8'), claudeRoot), {
      kind: 'exe',
      path: path.win32.join(claudeRoot, 'claude.exe'),
    });
    assert.equal(resolveNativeExecutable(claudeShim, 'win32'), path.resolve(claudeRoot, 'claude.exe'));

    const brokenShim = path.join(dir, 'broken.cmd');
    fs.writeFileSync(brokenShim, '@ECHO off\r\nrem nothing to run\r\n');
    assert.throws(() => parseWindowsShim(fs.readFileSync(brokenShim, 'utf8'), dir), (err: unknown) => {
      assert.ok(err instanceof ExecutableResolutionError);
      assert.match(err.message, /已安装但无法定位可执行文件/);
      return true;
    });
  });
});

test('P6b spawn 参数：shell:false / windowsHide:true / 经 procguard；解析失败不调用 spawn', async (t) => {
  if (!IS_WINDOWS) {
    t.skip('无法验证（需 Windows 本机）');
    return;
  }
  await withTempDir(async (dir) => {
    const calls: { command: string; args: readonly string[]; options: Record<string, unknown> }[] = [];
    const manager = new ProcessManager({
      dataDir: dir,
      procguardPath: PROC_GUARD,
      spawnFn: (command, args, options) => {
        calls.push({ command, args, options: options as Record<string, unknown> });
        return spawn(command, args as string[], options);
      },
    });
    const agent = await spawnTracked(manager, {
      runId: 'run_p6b',
      command: process.execPath,
      args: [FAKE_AGENT, '--exit-code', '0'],
      cwd: ROOT,
    });
    await agent.exited;

    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.shell, false);
    assert.equal(calls[0].options.windowsHide, true);
    assert.ok(calls[0].command.toLowerCase().endsWith('nexus-procguard.exe'));
    assert.deepEqual(calls[0].args.slice(0, 2), ['--parent-pid', String(process.pid)]);
    const intervalIndex = calls[0].args.indexOf('--job-info-interval-ms');
    assert.ok(intervalIndex >= 0, '应显式传递 --job-info-interval-ms');
    assert.equal(calls[0].args[intervalIndex + 1], '1000');
    assert.ok(calls[0].args.includes('--'));

    const brokenShim = path.join(dir, 'broken.cmd');
    fs.writeFileSync(brokenShim, '@ECHO off\r\nrem nothing\r\n');
    let spawned = 0;
    const failingManager = new ProcessManager({
      dataDir: dir,
      procguardPath: PROC_GUARD,
      spawnFn: (command, args, options) => {
        spawned += 1;
        return spawn(command, args as string[], options);
      },
    });
    await assert.rejects(
      failingManager.spawnAgent({ runId: 'run_p6c', command: brokenShim, cwd: ROOT }),
      (err: unknown) => err instanceof ExecutableResolutionError
    );
    assert.equal(spawned, 0, '解析失败时不应调用 spawn（更不会 shell:true）');
  });
});

test('P7 env 白名单：白名单外变量不进入子进程', async () => {
  await withTempDir(async (dir) => {
    const dump = path.join(dir, 'env.json');
    const pidLog = path.join(dir, 'pids.log');
    process.env.NEXUS_TEST_SECRET = 'do-not-leak';
    try {
      const manager = new ProcessManager({ dataDir: dir, procguardPath: PROC_GUARD });
      const agent = await spawnTracked(manager, {
        runId: 'run_p7',
        command: process.execPath,
        args: [FAKE_AGENT, '--pid-log', pidLog, '--env-dump', dump, '--exit-code', '0'],
        cwd: ROOT,
        env: { NEXUS_EXPLICIT_OK: 'yes' },
      });
      await agent.exited;
    } finally {
      delete process.env.NEXUS_TEST_SECRET;
    }

    const env = JSON.parse(fs.readFileSync(dump, 'utf8')) as Record<string, string>;
    assert.equal(env.NEXUS_TEST_SECRET, undefined);
    assert.equal(env.NEXUS_EXPLICIT_OK, 'yes');
    assert.ok(env.PATH ?? env.Path, 'PATH 必须保留');
  });
});

test('P8 Reconcile：pid + 哈希匹配结束整棵树；哈希不匹配只清文件', async () => {
  if (!IS_WINDOWS) {
    return;
  }
  await withTempDir(async (dir) => {
    const manager = new ProcessManager({ dataDir: dir, procguardPath: PROC_GUARD });

    const logA = path.join(dir, 'pids-a.log');
    const agentA = await spawnTracked(manager, {
      runId: 'run_p8_match',
      command: process.execPath,
      args: [FAKE_AGENT, '--pid-log', logA, '--tree', '--hold'],
      cwd: ROOT,
    });
    await waitFor(() => readLoggedPids(logA).length >= 4, 15_000, '匹配用例 4 个进程启动');
    const pidsA = readLoggedPids(logA);
    const identitiesA = readIdentities(pidsA);

    const resultsA = await reconcilePidRecords({ dataDir: dir, confirmMs: 10_000 });
    assert.equal(resultsA.length, 1);
    assert.equal(resultsA[0].action, 'killed');
    assert.equal(fs.existsSync(pidFilePath(dir, 'run_p8_match')), false);
    await assertAllDead(identitiesA);

    const logB = path.join(dir, 'pids-b.log');
    const agentB = await spawnTracked(manager, {
      runId: 'run_p8_mismatch',
      command: process.execPath,
      args: [FAKE_AGENT, '--pid-log', logB, '--tree', '--hold'],
      cwd: ROOT,
    });
    await waitFor(() => readLoggedPids(logB).length >= 4, 15_000, '不匹配用例 4 个进程启动');
    const pidsB = readLoggedPids(logB);
    const identitiesB = readIdentities(pidsB);

    const recordFile = pidFilePath(dir, 'run_p8_mismatch');
    const record = JSON.parse(fs.readFileSync(recordFile, 'utf8')) as { commandHash: string };
    record.commandHash = '0'.repeat(64);
    fs.writeFileSync(recordFile, `${JSON.stringify(record, null, 2)}\n`);

    const resultsB = await reconcilePidRecords({ dataDir: dir, confirmMs: 1_000 });
    assert.equal(resultsB.length, 1);
    assert.equal(resultsB[0].action, 'cleaned');
    assert.equal(fs.existsSync(recordFile), false);
    assert.ok(isPidAlive(agentB.pid), '哈希不匹配时不得杀进程');

    await agentB.forceKill();
    await agentB.exited;
    await assertAllDead(identitiesB);
  });
});

test('P8b Reconcile：同 pid 不同 createdAt 判为 PID 复用，只清文件不误杀', async (t) => {
  if (!IS_WINDOWS) {
    t.skip('无法验证（需 Windows 本机）');
    return;
  }
  await withTempDir(async (dir) => {
    const manager = new ProcessManager({ dataDir: dir, procguardPath: PROC_GUARD });
    const pidLog = path.join(dir, 'pids-reused.log');
    const agent = await spawnTracked(manager, {
      runId: 'run_p8_reused',
      command: process.execPath,
      args: [FAKE_AGENT, '--pid-log', pidLog, '--hold'],
      cwd: ROOT,
    });
    await waitFor(() => readLoggedPids(pidLog).includes(agent.pid), 10_000, 'root pid 写入');

    const recordFile = pidFilePath(dir, 'run_p8_reused');
    const record = JSON.parse(fs.readFileSync(recordFile, 'utf8')) as {
      startedAt: string;
      guardCreatedAt: string | null;
      commandHash: string;
    };
    const actualIdentity = readIdentities([agent.pid])[0];
    assert.equal(record.startedAt, actualIdentity.createdAt, '生产记录应保存 root 的 createdAt');
    assert.equal(typeof record.guardCreatedAt, 'string', '生产记录应保存 guard 的 createdAt');
    record.startedAt = '1999-01-01T00:00:00.000Z';
    fs.writeFileSync(recordFile, `${JSON.stringify(record, null, 2)}\n`);

    const results = await reconcilePidRecords({
      dataDir: dir,
      confirmMs: 500,
      terminateProcessFn: () => {
        assert.fail('PID 复用时不得终止新进程');
      },
    });
    assert.deepEqual(results, [
      {
        runId: 'run_p8_reused',
        pid: agent.pid,
        action: 'cleaned',
        reason: 'pid 或命令行哈希不匹配（可能已复用）',
      },
    ]);
    assert.equal(fs.existsSync(recordFile), false);
    assert.ok(isPidAlive(agent.pid), '真实 root 仍应存活');

    await agent.forceKill();
    await agent.exited;
  });
});

test('P9 POSIX 进程组终止（Windows 上跳过：无 POSIX 进程组）', { skip: IS_WINDOWS }, async () => {
  await withTempDir(async (dir) => {
    const manager = new ProcessManager({ dataDir: dir, platform: 'linux' });
    const agent = await spawnTracked(manager, {
      runId: 'run_p9',
      command: process.execPath,
      args: [FAKE_AGENT, '--hold'],
      cwd: ROOT,
    });
    const result = await agent.stop({ interrupt: () => {}, graceMs: 200, confirmMs: 5_000 });
    assert.equal(result.forced, true);
    assert.equal(isPidAlive(agent.pid), false);
  });
});

test('P10 job-info 运行期刷新、只读查询、退出后保留到 dispose', async (t) => {
  if (!IS_WINDOWS) {
    t.skip('无法验证（需 Windows 本机：procguard Job 查询）');
    return;
  }
  await withTempDir(async (dir) => {
    const manager = new ProcessManager({ dataDir: dir, procguardPath: PROC_GUARD });
    const agent = await spawnTracked(manager, {
      runId: 'run_p10',
      command: process.execPath,
      args: [FAKE_AGENT, '--hold'],
      cwd: ROOT,
    });
    const jobInfo = path.join(dir, 'process-jobs', 'run_p10.json');

    await waitFor(() => fs.existsSync(jobInfo), 10_000, 'job-info 文件出现');
    const first = manager.readJobMembers('run_p10');
    assert.ok(first, 'readJobMembers 应返回快照');
    assert.ok(first!.memberPids.includes(agent.pid), 'memberPids 应包含 root pid');
    assert.equal(first!.memberCount, first!.memberPids.length);
    assert.ok(first!.seq >= 1);
    assert.ok(first!.updatedAt > 0);
    assert.equal(first!.refreshFailures, 0);

    await waitFor(
      () => (manager.readJobMembers('run_p10')?.seq ?? 0) > first!.seq,
      10_000,
      '后台刷新使 seq 递增'
    );

    assert.equal(manager.readJobMembers('run_missing'), null, '缺失文件返回 null');
    const brokenPath = path.join(dir, 'process-jobs', 'run_broken.json');
    fs.writeFileSync(brokenPath, '{not-json');
    assert.equal(manager.readJobMembers('run_broken'), null, '损坏文件返回 null');
    fs.rmSync(brokenPath, { force: true });

    await agent.forceKill();
    await agent.exited;
    assert.equal(fs.existsSync(jobInfo), true, '进程退出后 job-info 应保留');
    assert.ok(manager.readJobMembers('run_p10'), '退出后仍可读取残余快照');

    agent.dispose();
    assert.equal(fs.existsSync(jobInfo), false, 'dispose 后 job-info 应删除');
    assert.equal(manager.readJobMembers('run_p10'), null);
  });
});

test('P11 readJobMembers 兼容旧格式：缺 refreshFailures 时按 0，非法值也按 0', async () => {
  await withTempDir(async (dir) => {
    const manager = new ProcessManager({ dataDir: dir });
    const jobsDir = path.join(dir, 'process-jobs');
    fs.mkdirSync(jobsDir, { recursive: true });

    const base = { memberPids: [111, 222], memberCount: 2, seq: 7, updatedAt: 1_700_000_000_000 };
    fs.writeFileSync(path.join(jobsDir, 'run_legacy.json'), JSON.stringify(base));
    assert.deepEqual(manager.readJobMembers('run_legacy'), {
      ...base,
      refreshFailures: 0,
    });

    fs.writeFileSync(
      path.join(jobsDir, 'run_current.json'),
      JSON.stringify({ ...base, refreshFailures: 3 })
    );
    assert.equal(manager.readJobMembers('run_current')?.refreshFailures, 3);

    fs.writeFileSync(
      path.join(jobsDir, 'run_bad_refresh.json'),
      JSON.stringify({ ...base, refreshFailures: 'not-a-number' })
    );
    assert.equal(manager.readJobMembers('run_bad_refresh')?.refreshFailures, 0);
  });
});

// ---------------- RD-1-A：身份未知 / 空身份等待 / CIM 降频 ----------------

const RD1_CREATED_AT = '2026-12-13T00:00:00.000Z';
const RD1_GUARD_AT = '2026-12-13T00:00:01.000Z';
const RD1_COMMAND = 'node fake.js';

function rd1Row(pid: number, createdAt: string, commandLine = RD1_COMMAND): ProcessSnapshot {
  return { pid, ppid: 0, name: `p${pid}`, commandLine, createdAt };
}

function writeRd1Record(
  dir: string,
  overrides: Partial<PidRecord> & Pick<PidRecord, 'runId' | 'pid'>
): string {
  const record: PidRecord = {
    version: 1,
    runId: overrides.runId,
    pid: overrides.pid,
    guardPid: null,
    guardCreatedAt: null,
    executable: 'node.exe',
    commandHash: hashCommandLine(RD1_COMMAND),
    startedAt: RD1_CREATED_AT,
    recordedAt: RD1_CREATED_AT,
  };
  Object.assign(record, overrides);
  writePidRecord(dir, record);
  return pidFilePath(dir, record.runId);
}

function fakeChildProcess(pid: number): {
  child: ChildProcess;
  emitClose: (code: number | null) => void;
} {
  const emitter = new EventEmitter();
  const child = Object.assign(emitter, {
    pid,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: () => true,
  }) as unknown as ChildProcess;
  return {
    child,
    emitClose: (code) => {
      (child as unknown as { exitCode: number | null }).exitCode = code;
      emitter.emit('close', code, null);
    },
  };
}

test('RD1-A stop：Windows 身份集合为空时等待 child close，返回时 exitCode 已确定', async (t) => {
  if (!IS_WINDOWS) {
    t.skip('无法验证（collectProcessTreePids 需 Windows CIM）');
    return;
  }
  await withTempDir(async (dir) => {
    const { child, emitClose } = fakeChildProcess(424242);
    const terminateCalls: number[] = [];
    const api = createProcessIdentityApi({
      isPidAliveFn: () => true,
      listProcessSnapshotsFn: () => [],
    });
    const proc = new ManagedAgentProcess(
      'run_stop_empty_identity',
      424242,
      null,
      'hash',
      null,
      child,
      dir,
      'win32',
      null,
      null,
      null,
      api,
      (pid) => terminateCalls.push(pid),
      () => true
    );

    const timer = setTimeout(() => emitClose(0), 4_000);
    try {
      const result = await proc.stop({ interrupt: () => {}, graceMs: 3_000, confirmMs: 1_000 });
      assert.equal(result.exitCode, 0);
      assert.notEqual(result.exitCode, null);
      assert.deepEqual(terminateCalls, [], '身份未知时不得按裸 PID 盲杀');
    } finally {
      clearTimeout(timer);
    }
  });
});

test('RD1-A stop：确认循环先用 isPidAlive 预检，CIM 采样不超过 250ms 一次', async (t) => {
  if (!IS_WINDOWS) {
    t.skip('无法验证（collectProcessTreePids 需 Windows CIM）');
    return;
  }
  await withTempDir(async (dir) => {
    const { child } = fakeChildProcess(424243);
    let snapshotCalls = 0;
    const rootIdentity: ProcessIdentity = { pid: 424243, createdAt: RD1_CREATED_AT };
    const api = createProcessIdentityApi({
      isPidAliveFn: () => true,
      listProcessSnapshotsFn: () => {
        snapshotCalls += 1;
        return [rd1Row(rootIdentity.pid, rootIdentity.createdAt)];
      },
    });
    const proc = new ManagedAgentProcess(
      'run_stop_cim_rate',
      rootIdentity.pid,
      null,
      hashCommandLine(RD1_COMMAND),
      rootIdentity.createdAt,
      child,
      dir,
      'win32',
      null,
      rootIdentity,
      null,
      api,
      () => {},
      () => true
    );

    await assert.rejects(
      proc.stop({ interrupt: () => {}, graceMs: 0, confirmMs: 1_000 }),
      /残留/
    );
    assert.ok(snapshotCalls >= 2, `应至少读取初始快照与一轮采样，实际 ${snapshotCalls}`);
    assert.ok(
      snapshotCalls <= 8,
      `1 秒确认窗口 CIM 调用应 <= 8（250ms 一次），实际 ${snapshotCalls}`
    );
  });
});

test('RD1-A reconcile：guard 身份可校验时终止 guard（正向）', async () => {
  await withTempDir(async (dir) => {
    const file = writeRd1Record(dir, {
      runId: 'run_guard_ok',
      pid: 5101,
      guardPid: 5102,
      guardCreatedAt: RD1_GUARD_AT,
    });
    const alive = new Set([5101, 5102]);
    const killed: number[] = [];

    const results = await reconcilePidRecords({
      dataDir: dir,
      platform: 'win32',
      confirmMs: 200,
      isPidAliveFn: (pid) => alive.has(pid),
      listProcessSnapshotsFn: () => [rd1Row(5101, RD1_CREATED_AT), rd1Row(5102, RD1_GUARD_AT)],
      terminateProcessFn: (pid) => {
        killed.push(pid);
        if (pid === 5102) {
          alive.delete(5101);
          alive.delete(5102);
        }
      },
    });

    assert.deepEqual(killed, [5102]);
    assert.equal(results[0].action, 'killed');
    assert.equal(fs.existsSync(file), false);
  });
});

test('RD1-A reconcile：旧记录缺 guardCreatedAt 时不按裸 PID 终止 guard（反向）', async () => {
  await withTempDir(async (dir) => {
    const file = writeRd1Record(dir, {
      runId: 'run_guard_legacy',
      pid: 5201,
      guardPid: 5202,
      guardCreatedAt: undefined,
    });
    const alive = new Set([5201, 5202]);
    const killed: number[] = [];

    const results = await reconcilePidRecords({
      dataDir: dir,
      platform: 'win32',
      confirmMs: 200,
      isPidAliveFn: (pid) => alive.has(pid),
      listProcessSnapshotsFn: () => [rd1Row(5201, RD1_CREATED_AT), rd1Row(5202, RD1_GUARD_AT)],
      terminateProcessFn: (pid) => {
        killed.push(pid);
        if (pid === 5201) {
          alive.delete(5201);
          alive.delete(5202);
        }
      },
    });

    assert.deepEqual(killed, [5201], '缺少 guardCreatedAt 时只能终止已校验的 root');
    assert.equal(results[0].action, 'killed');
    assert.match(results[0].reason, /guard 缺 createdAt/);
    assert.equal(fs.existsSync(file), false);
  });
});

test('RD1-A reconcile：身份未知（startedAt=null）保留遗留，不终止不删记录', async () => {
  await withTempDir(async (dir) => {
    const unknownFile = writeRd1Record(dir, {
      runId: 'run_identity_unknown',
      pid: 5301,
      startedAt: null,
      identityUnknown: true,
    });
    const legacyFile = writeRd1Record(dir, {
      runId: 'run_identity_missing',
      pid: 5302,
      startedAt: undefined,
    });

    const results = await reconcilePidRecords({
      dataDir: dir,
      platform: 'win32',
      confirmMs: 100,
      isPidAliveFn: () => true,
      listProcessSnapshotsFn: () => [rd1Row(5301, RD1_CREATED_AT), rd1Row(5302, RD1_CREATED_AT)],
      terminateProcessFn: () => {
        assert.fail('身份未知时不得终止进程');
      },
    });

    assert.deepEqual(
      results.map((item) => [item.runId, item.action]).sort(),
      [
        ['run_identity_missing', 'leftover'],
        ['run_identity_unknown', 'leftover'],
      ]
    );
    for (const result of results) {
      assert.match(result.reason, /身份未知/);
    }
    assert.equal(fs.existsSync(unknownFile), true, '身份未知记录文件必须保留');
    assert.equal(fs.existsSync(legacyFile), true, '缺 startedAt 的旧记录不得直接删除');
  });
});

test('RD1-A reconcile：CIM 快照不可读时标记 leftover，保留记录且不误杀', async () => {
  await withTempDir(async (dir) => {
    const file = writeRd1Record(dir, { runId: 'run_cim_down', pid: 5401 });

    const results = await reconcilePidRecords({
      dataDir: dir,
      platform: 'win32',
      confirmMs: 100,
      isPidAliveFn: () => true,
      listProcessSnapshotsFn: () => {
        throw new Error('CIM down');
      },
      terminateProcessFn: () => {
        assert.fail('快照不可读时不得终止进程');
      },
    });

    assert.equal(results[0].action, 'leftover');
    assert.match(results[0].reason, /无法读取进程快照/);
    assert.equal(fs.existsSync(file), true);
  });
});

test('RD1-A reconcile：确认窗口内 CIM 采样不超过 250ms 一次', async () => {
  await withTempDir(async (dir) => {
    writeRd1Record(dir, { runId: 'run_cim_rate', pid: 5501 });
    let snapshotCalls = 0;

    const results = await reconcilePidRecords({
      dataDir: dir,
      platform: 'win32',
      confirmMs: 1_000,
      isPidAliveFn: () => true,
      listProcessSnapshotsFn: () => {
        snapshotCalls += 1;
        return [rd1Row(5501, RD1_CREATED_AT)];
      },
      terminateProcessFn: () => {},
    });

    assert.equal(results[0].action, 'leftover');
    assert.ok(snapshotCalls >= 2, `应至少 2 次快照，实际 ${snapshotCalls}`);
    assert.ok(
      snapshotCalls <= 8,
      `1 秒确认窗口 CIM 调用应 <= 8（250ms 一次），实际 ${snapshotCalls}`
    );
  });
});

test('RD1-A spawn：CIM 快照不可读时 fail-closed 并终止刚拉起的 guard', async (t) => {
  if (!IS_WINDOWS) {
    t.skip('无法验证（需 Windows 本机 procguard）');
    return;
  }
  await withTempDir(async (dir) => {
    const killed: number[] = [];
    const manager = new ProcessManager({
      dataDir: dir,
      procguardPath: PROC_GUARD,
      listProcessSnapshotsFn: () => {
        throw new Error('CIM down');
      },
      terminateProcessFn: (pid) => {
        killed.push(pid);
        terminateProcess(pid);
      },
    });

    await assert.rejects(
      manager.spawnAgent({
        runId: 'run_spawn_cim_down',
        command: process.execPath,
        args: [FAKE_AGENT, '--hold'],
        cwd: ROOT,
      }),
      (err: unknown) => {
        assert.ok(err instanceof ProcessTreeUnverifiedError);
        assert.equal(err.code, 42230);
        return true;
      }
    );
    assert.equal(killed.length, 1, '必须终止刚拉起的 guard，不能留孤儿');
    assert.equal(fs.existsSync(pidFilePath(dir, 'run_spawn_cim_down')), false);
  });
});

test('RD1-A spawn：拿不到 root 快照时 startedAt=null + identityUnknown，不回退 now()', async (t) => {
  if (!IS_WINDOWS) {
    t.skip('无法验证（需 Windows 本机 procguard）');
    return;
  }
  await withTempDir(async (dir) => {
    const manager = new ProcessManager({
      dataDir: dir,
      procguardPath: PROC_GUARD,
      listProcessSnapshotsFn: () => [],
    });
    const agent = await manager.spawnAgent({
      runId: 'run_spawn_identity_unknown',
      command: process.execPath,
      args: [FAKE_AGENT, '--hold'],
      cwd: ROOT,
    });

    try {
      const record = JSON.parse(fs.readFileSync(agent.pidFilePath, 'utf8')) as PidRecord;
      assert.equal(record.startedAt, null);
      assert.equal(record.identityUnknown, true);
      assert.equal(record.guardCreatedAt, null);
      assert.equal(agent.startedAt, null);
    } finally {
      agent.child.kill();
      await Promise.race([agent.exited, sleep(5_000)]);
    }
  });
});
