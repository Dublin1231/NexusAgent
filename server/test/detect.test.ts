import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_DETECT_TIMEOUT_MS,
  DEFAULT_LOCATE_MIN_TIMEOUT_MS,
  detectAgent,
  detectAgents,
  type CommandRunner,
  type ProbeExecResult,
} from '../agents/detect';
import { createAdapterRegistry } from '../agents/registry';
import { FakeAgentAdapter } from '../agents/fakeAgentAdapter';
import { makeTempDir, removeTempDirWithRetry } from './helpers';

function writeCmdStub(dir: string, name: string, scriptBody: string): string {
  const filePath = path.join(dir, `${name}.cmd`);
  fs.writeFileSync(filePath, `@echo off\r\n${scriptBody}\r\n`, 'utf8');
  return filePath;
}

function buildIsolatedPathEnv(binDir: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const nodeDir = path.dirname(process.execPath);
  const system32 = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  return {
    SystemRoot: process.env.SystemRoot || 'C:\\Windows',
    ComSpec: process.env.ComSpec || path.win32.join(system32, 'cmd.exe'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    PATH: [binDir, nodeDir, system32].join(path.delimiter),
    ...extra,
  };
}

function spyFsCredentialAccess<T>(
  credPaths: string[],
  fn: (accessedPaths: string[]) => Promise<T>
): Promise<T> {
  const accessed: string[] = [];
  const record = (p: fs.PathLike | fs.promises.FileHandle | unknown) => {
    if (typeof p === 'string' || p instanceof URL || Buffer.isBuffer(p)) {
      accessed.push(String(p));
    }
  };

  const origReadFileSync = fs.readFileSync;
  const origExistsSync = fs.existsSync;
  const origOpenSync = fs.openSync;
  const origStatSync = fs.statSync;
  const origReaddirSync = fs.readdirSync;
  const origPromisesReadFile = fs.promises.readFile;
  const origPromisesAccess = fs.promises.access;
  const origPromisesStat = fs.promises.stat;
  const origPromisesOpen = fs.promises.open;

  (fs as any).readFileSync = (p: any, ...rest: any[]) => {
    record(p);
    return (origReadFileSync as any).call(fs, p, ...rest);
  };
  (fs as any).existsSync = (p: any) => {
    record(p);
    return origExistsSync.call(fs, p);
  };
  (fs as any).openSync = (p: any, ...rest: any[]) => {
    record(p);
    return (origOpenSync as any).call(fs, p, ...rest);
  };
  (fs as any).statSync = (p: any, ...rest: any[]) => {
    record(p);
    return (origStatSync as any).call(fs, p, ...rest);
  };
  (fs as any).readdirSync = (p: any, ...rest: any[]) => {
    record(p);
    return (origReaddirSync as any).call(fs, p, ...rest);
  };
  (fs.promises as any).readFile = (p: any, ...rest: any[]) => {
    record(p);
    return (origPromisesReadFile as any).call(fs.promises, p, ...rest);
  };
  (fs.promises as any).access = (p: any, ...rest: any[]) => {
    record(p);
    return (origPromisesAccess as any).call(fs.promises, p, ...rest);
  };
  (fs.promises as any).stat = (p: any, ...rest: any[]) => {
    record(p);
    return (origPromisesStat as any).call(fs.promises, p, ...rest);
  };
  (fs.promises as any).open = (p: any, ...rest: any[]) => {
    record(p);
    return (origPromisesOpen as any).call(fs.promises, p, ...rest);
  };

  return fn(accessed).finally(() => {
    (fs as any).readFileSync = origReadFileSync;
    (fs as any).existsSync = origExistsSync;
    (fs as any).openSync = origOpenSync;
    (fs as any).statSync = origStatSync;
    (fs as any).readdirSync = origReaddirSync;
    (fs.promises as any).readFile = origPromisesReadFile;
    (fs.promises as any).access = origPromisesAccess;
    (fs.promises as any).stat = origPromisesStat;
    (fs.promises as any).open = origPromisesOpen;
    for (const hit of accessed) {
      const norm = hit.toLowerCase();
      for (const forbidden of credPaths) {
        assert.ok(
          !norm.includes(forbidden.toLowerCase()),
          `detect 不得访问登录/凭据路径，却访问了：${hit}`
        );
      }
    }
  });
}

test('detect：真实子进程桩覆盖三态（detected / not_detected / unknown）且不读取任何凭据文件', async () => {
  const tmpRoot = makeTempDir('nexus-detect-states-');
  const binDir = path.join(tmpRoot, 'bin');
  const fakeHome = path.join(tmpRoot, 'home');
  const emptyBinDir = path.join(tmpRoot, 'empty-bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(emptyBinDir, { recursive: true });
  fs.mkdirSync(path.join(fakeHome, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true });

  const codexAuthFile = path.join(fakeHome, '.codex', 'auth.json');
  const claudeCredFile = path.join(fakeHome, '.claude', '.credentials.json');
  const sentinelSecret = 'sk-sentinel-must-never-be-read-123456';
  fs.writeFileSync(codexAuthFile, JSON.stringify({ OPENAI_API_KEY: sentinelSecret }), 'utf8');
  fs.writeFileSync(claudeCredFile, JSON.stringify({ claudeAiOauth: { accessToken: sentinelSecret } }), 'utf8');

  try {
    // 1. detected：codex login status exit 0；claude auth status JSON loggedIn=true
    writeCmdStub(
      binDir,
      'codex',
      [
        'if "%1"=="--version" (echo codex-cli 0.172.0 & exit /b 0)',
        'if "%1"=="login" if "%2"=="status" exit /b 0',
        'exit /b 2',
      ].join('\r\n')
    );
    writeCmdStub(
      binDir,
      'claude',
      [
        'if "%1"=="--version" (echo 2.1.331 ^(Claude Code^) & exit /b 0)',
        'if "%1"=="auth" if "%2"=="status" (echo {"loggedIn":true,"authMethod":"oauth_token"} & exit /b 0)',
        'exit /b 2',
      ].join('\r\n')
    );

    const envDetected = buildIsolatedPathEnv(binDir, {
      USERPROFILE: fakeHome,
      HOME: fakeHome,
      CODEX_HOME: path.join(fakeHome, '.codex'),
      CLAUDE_CONFIG_DIR: path.join(fakeHome, '.claude'),
    });

    await spyFsCredentialAccess(
      [codexAuthFile, claudeCredFile, '.codex', '.claude', 'auth.json', '.credentials.json'],
      async () => {
        const detectedList = await detectAgents({
          adapterIds: ['codex-cli', 'claude-code'],
          env: envDetected,
        });
        assert.equal(detectedList.length, 2);

        const codex = detectedList.find((x) => x.adapterId === 'codex-cli')!;
        assert.equal(codex.installed, true);
        assert.equal(codex.version, 'codex-cli 0.172.0');
        assert.equal(codex.loginState, 'detected');
        assert.equal(codex.timedOut, false);
        assert.match(codex.executablePath ?? '', /codex\.cmd$/i);

        const claude = detectedList.find((x) => x.adapterId === 'claude-code')!;
        assert.equal(claude.installed, true);
        assert.equal(claude.version, '2.1.331 (Claude Code)');
        assert.equal(claude.loginState, 'detected');
        assert.equal(claude.timedOut, false);
        assert.match(claude.executablePath ?? '', /claude\.cmd$/i);

        assert.ok(!JSON.stringify(detectedList).includes(sentinelSecret));
      }
    );

    // 2. not_detected：codex exit 1；claude JSON loggedIn=false + exit 1
    writeCmdStub(
      binDir,
      'codex',
      [
        'if "%1"=="--version" (echo codex-cli 0.172.0 & exit /b 0)',
        'if "%1"=="login" if "%2"=="status" (echo Not logged in 1>&2 & exit /b 1)',
        'exit /b 2',
      ].join('\r\n')
    );
    writeCmdStub(
      binDir,
      'claude',
      [
        'if "%1"=="--version" (echo 2.1.331 ^(Claude Code^) & exit /b 0)',
        'if "%1"=="auth" if "%2"=="status" (echo {"loggedIn":false,"authMethod":"none"} & exit /b 1)',
        'exit /b 2',
      ].join('\r\n')
    );

    const notDetectedList = await detectAgents({
      adapterIds: ['codex-cli', 'claude-code'],
      env: envDetected,
    });
    assert.equal(notDetectedList[0].installed, true);
    assert.equal(notDetectedList[0].loginState, 'not_detected');
    assert.equal(notDetectedList[1].installed, true);
    assert.equal(notDetectedList[1].loginState, 'not_detected');

    // 3. unknown：未安装 + 返回异常退出码/非法 JSON
    const missingEnv = buildIsolatedPathEnv(emptyBinDir);
    const missingRes = await detectAgents({
      adapterIds: ['codex-cli', 'claude-code'],
      env: missingEnv,
    });
    for (const item of missingRes) {
      assert.equal(item.installed, false);
      assert.equal(item.executablePath, undefined);
      assert.equal(item.loginState, 'unknown');
    }

    writeCmdStub(
      binDir,
      'codex',
      [
        'if "%1"=="--version" (echo codex-cli 0.172.0 & exit /b 0)',
        'if "%1"=="login" if "%2"=="status" exit /b 2',
      ].join('\r\n')
    );
    writeCmdStub(
      binDir,
      'claude',
      [
        'if "%1"=="--version" (echo 2.1.331 & exit /b 0)',
        'if "%1"=="auth" if "%2"=="status" (echo not-json-output & exit /b 0)',
      ].join('\r\n')
    );
    const malformedRes = await detectAgents({
      adapterIds: ['codex-cli', 'claude-code'],
      env: envDetected,
    });
    assert.equal(malformedRes[0].installed, true);
    assert.equal(malformedRes[0].loginState, 'unknown');
    assert.equal(malformedRes[1].installed, true);
    assert.equal(malformedRes[1].loginState, 'unknown');
  } finally {
    await removeTempDirWithRetry(tmpRoot, 'detect.test');
  }
});

test('detect：默认 10 秒超时参数与挂起子进程超时强杀生效', async () => {
  assert.equal(DEFAULT_DETECT_TIMEOUT_MS, 10_000);

  const recordedTimeouts: number[] = [];
  const fakeRunner: CommandRunner = async (params) => {
    recordedTimeouts.push(params.timeoutMs);
    if (params.command === 'which' || params.command.endsWith('where.exe')) {
      return { ok: true, exitCode: 0, stdout: 'C:\\tools\\codex.exe', stderr: '', timedOut: false };
    }
    if (params.args[0] === '--version') {
      return { ok: true, exitCode: 0, stdout: 'codex-cli 0.172.0', stderr: '', timedOut: false };
    }
    return { ok: false, exitCode: null, stdout: '', stderr: '', timedOut: true, errorMessage: '探测超时（10000ms）' };
  };

  const defaultTimeoutRes = await detectAgent('codex-cli', {
    platform: 'win32',
    runner: fakeRunner,
    env: { PATHEXT: '.EXE;.CMD' },
  });
  assert.deepEqual(recordedTimeouts, [10_000, 10_000, 10_000]);
  assert.equal(defaultTimeoutRes.installed, true);
  assert.equal(defaultTimeoutRes.version, 'codex-cli 0.172.0');
  assert.equal(defaultTimeoutRes.loginState, 'unknown');
  assert.equal(defaultTimeoutRes.timedOut, true);

  // 真实挂起子进程超时强杀测试（用 3000ms 容忍并跑下 cmd.exe 启动，同时验证对 15000ms 挂起进程的超时强杀与进程树清理）
  const tmpRoot = makeTempDir('nexus-detect-timeout-');
  try {
    writeCmdStub(
      tmpRoot,
      'codex',
      [
        'if "%1"=="--version" (echo codex-cli 0.172.0 & exit /b 0)',
        `if "%1"=="login" ("${process.execPath}" -e "setTimeout(() => {}, 15000)" & exit /b 0)`,
      ].join('\r\n')
    );

    const start = Date.now();
    const res = await detectAgent('codex-cli', {
      timeoutMs: 3000,
      env: buildIsolatedPathEnv(tmpRoot),
    });
    const elapsed = Date.now() - start;

    assert.ok(elapsed < 8000, `超时探测耗时过长：${elapsed}ms`);
    assert.equal(res.installed, true);
    assert.equal(res.version, 'codex-cli 0.172.0');
    assert.equal(res.loginState, 'unknown');
    assert.equal(res.timedOut, true);
    assert.match(res.detail ?? '', /超时/);
  } finally {
    await removeTempDirWithRetry(tmpRoot, 'detect.timeout');
  }
});

test('detect：多个执行者并发探测不互相阻塞也不互相污染', async () => {
  const createIsolatedRunner = (mode: 'A' | 'B'): CommandRunner => async ({
    command,
    args,
  }): Promise<ProbeExecResult> => {
    if (command === 'which') {
      await new Promise((r) => setTimeout(r, args[0] === 'codex' ? 40 : 10));
      return { ok: true, exitCode: 0, stdout: `/mock/${mode}/bin/${args[0]}`, stderr: '', timedOut: false };
    }
    if (args[0] === '--version') {
      await new Promise((r) => setTimeout(r, 40));
      const ver = command.includes('codex') ? `codex-${mode}-1.0` : `claude-${mode}-2.0`;
      return { ok: true, exitCode: 0, stdout: ver, stderr: '', timedOut: false };
    }
    await new Promise((r) => setTimeout(r, 40));
    if (command.includes('codex')) {
      return mode === 'A'
        ? { ok: true, exitCode: 0, stdout: '', stderr: '', timedOut: false }
        : { ok: false, exitCode: 1, stdout: '', stderr: 'Not logged in', timedOut: false };
    }
    return mode === 'A'
      ? { ok: false, exitCode: 1, stdout: '{"loggedIn":false}', stderr: '', timedOut: false }
      : { ok: true, exitCode: 0, stdout: '{"loggedIn":true}', stderr: '', timedOut: false };
  };

  const startedAt = Date.now();
  const [groupA, groupB] = await Promise.all([
    detectAgents({ adapterIds: ['codex-cli', 'claude-code'], platform: 'linux', runner: createIsolatedRunner('A') }),
    detectAgents({ adapterIds: ['codex-cli', 'claude-code'], platform: 'linux', runner: createIsolatedRunner('B') }),
  ]);
  const elapsed = Date.now() - startedAt;

  assert.ok(elapsed < 1000, `并发执行总耗时异常：${elapsed}ms`);

  const codexA = groupA.find((x) => x.adapterId === 'codex-cli')!;
  const claudeA = groupA.find((x) => x.adapterId === 'claude-code')!;
  const codexB = groupB.find((x) => x.adapterId === 'codex-cli')!;
  const claudeB = groupB.find((x) => x.adapterId === 'claude-code')!;

  assert.equal(codexA.executablePath, '/mock/A/bin/codex');
  assert.equal(codexA.version, 'codex-A-1.0');
  assert.equal(codexA.loginState, 'detected');

  assert.equal(claudeA.executablePath, '/mock/A/bin/claude');
  assert.equal(claudeA.version, 'claude-A-2.0');
  assert.equal(claudeA.loginState, 'not_detected');

  assert.equal(codexB.executablePath, '/mock/B/bin/codex');
  assert.equal(codexB.version, 'codex-B-1.0');
  assert.equal(codexB.loginState, 'not_detected');

  assert.equal(claudeB.executablePath, '/mock/B/bin/claude');
  assert.equal(claudeB.version, 'claude-B-2.0');
  assert.equal(claudeB.loginState, 'detected');
});

test('detect：已注册到 registry 的适配器（如 FakeAgentAdapter）走 adapter.detect 且受超时约束', async () => {
  const registry = createAdapterRegistry({ rawCapabilities: {} });
  registry.registerAdapter(new FakeAgentAdapter());

  const list = await detectAgents({
    registry,
    adapterIds: ['fake'],
  });
  assert.equal(list.length, 1);
  assert.equal(list[0].adapterId, 'fake');
  assert.equal(list[0].installed, true);
  assert.equal(list[0].loginState, 'unknown');
  assert.equal(list[0].timedOut, false);
});

test('detect：定位超时与探测超时解耦，小 timeoutMs 不压低定位超时下限且支持 locateTimeoutMs', async () => {
  const calls: Array<{ command: string; timeoutMs: number }> = [];
  const spyRunner: CommandRunner = async (params) => {
    calls.push({ command: params.command, timeoutMs: params.timeoutMs });
    if (params.command === 'which' || params.command.endsWith('where.exe')) {
      return { ok: true, exitCode: 0, stdout: 'C:\\tools\\codex.exe', stderr: '', timedOut: false };
    }
    if (params.args[0] === '--version') {
      return { ok: true, exitCode: 0, stdout: 'codex-cli 0.172.0', stderr: '', timedOut: false };
    }
    return { ok: false, exitCode: null, stdout: '', stderr: '', timedOut: true, errorMessage: '探测超时（250ms）' };
  };

  await detectAgent('codex-cli', {
    timeoutMs: 250,
    platform: 'win32',
    runner: spyRunner,
    env: { PATHEXT: '.EXE;.CMD' },
  });
  assert.deepEqual(
    calls.map((c) => c.timeoutMs),
    [DEFAULT_LOCATE_MIN_TIMEOUT_MS, 250, 250]
  );

  calls.length = 0;
  await detectAgent('codex-cli', {
    timeoutMs: 250,
    locateTimeoutMs: 900,
    platform: 'win32',
    runner: spyRunner,
    env: { PATHEXT: '.EXE;.CMD' },
  });
  assert.deepEqual(
    calls.map((c) => c.timeoutMs),
    [900, 250, 250]
  );
});
