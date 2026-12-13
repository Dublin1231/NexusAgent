import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClaudeCodeAdapter, ClaudeCodeSession } from '../agents/claude/claudeAdapter';
import { RunEventValidator } from '../agents/runEventValidator';
import { AgentAdapterError, type AgentEvent } from '../agents/types';
import { ProcessManager, type SpawnLike } from '../process/processManager';
import {
  isGenuineParent,
  isPidAlive,
  listWindowsProcesses,
} from '../process/windowsProcess';
import { removeTempDirWithRetry } from './helpers';

const RUN_REAL = process.env.NEXUS_REAL_AGENT_TESTS === '1';
const SKIP_REASON = RUN_REAL
  ? false
  : '未设置环境变量 NEXUS_REAL_AGENT_TESTS=1，跳过真实 claude.exe 测试（S6 门禁）';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TEST_DIR, '../..');
const PROC_GUARD = path.join(ROOT, 'tools', 'procguard', 'bin', 'nexus-procguard.exe');
const MAGPIE_URL = process.env.NEXUS_TEST_MAGPIE_URL || 'http://127.0.0.1:3425';

async function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-claude-real-test-'));
  try {
    return await fn(dir);
  } finally {
    await removeTempDirWithRetry(dir, 'claudeAdapter.real.test');
  }
}

async function resolveRealTestModel(): Promise<string> {
  if (process.env.NEXUS_REAL_CLAUDE_MODEL) {
    return process.env.NEXUS_REAL_CLAUDE_MODEL;
  }
  const res = await fetch(`${MAGPIE_URL}/v1/models`, {
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(res.ok, true, `Magpie /v1/models 不可用：HTTP ${res.status}`);
  const body = (await res.json()) as { data?: Array<{ id?: string }> };
  const ids = (body.data ?? []).map((m) => m.id).filter((id): id is string => Boolean(id));
  assert.ok(ids.length > 0, 'Magpie /v1/models 返回空列表');
  const preferred = [
    'workbuddy-ai/deepseek-v4.1-flash-sg',
    'auto/deepseek-v4.1-flash',
    'auto/deepseek-flash',
  ];
  return preferred.find((m) => ids.includes(m)) ?? ids[0];
}

async function startTrapHttpServer(): Promise<{
  baseUrl: string;
  hits: string[];
  close: () => Promise<void>;
}> {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'trap server hit' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * 在父进程外部用 Win32 IsProcessInJob(hProcess, IntPtr.Zero) 确认目标 PID 位于 Job 内。
 * 注：nexus-procguard.exe 创建匿名 Job 对象且未暴露 JobObjectBasicProcessIdList 运行时查询接口，
 * 因此外部可查询 IsProcessInJob(ANY)，而启动前的 LimitFlags=0x2000 与 rootInJob=true 由 procguard --job-info-file 提供。
 */
function probeWin32ProcessInJob(pid: number): { inAnyJob: boolean; error?: string } {
  if (process.platform !== 'win32') {
    return { inAnyJob: false, error: 'non-win32' };
  }
  const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class JobProbe {
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool IsProcessInJob(IntPtr hProcess, IntPtr hJob, out bool result);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr h);
}
"@
$h = [JobProbe]::OpenProcess(0x1000, $false, ${pid})
if ($h -eq [IntPtr]::Zero) {
  Write-Output (@{ inAnyJob = $false; error = "OpenProcess failed" } | ConvertTo-Json -Compress)
  exit 0
}
try {
  $res = $false
  $ok = [JobProbe]::IsProcessInJob($h, [IntPtr]::Zero, [ref]$res)
  Write-Output (@{ inAnyJob = [bool]($ok -and $res) } | ConvertTo-Json -Compress)
} finally {
  [JobProbe]::CloseHandle($h) | Out-Null
}
`;
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
    { encoding: 'utf8', windowsHide: true, timeout: 15_000 }
  ).trim();
  return JSON.parse(out) as { inAnyJob: boolean; error?: string };
}

function createSpiedProcessManager(dataDir: string): {
  manager: ProcessManager;
  capturedSpawns: Array<{ command: string; args: string[]; jobInfoSnapshot: unknown }>;
  restore: () => void;
} {
  const capturedSpawns: Array<{ command: string; args: string[]; jobInfoSnapshot: unknown }> = [];
  const watchedJobFiles = new Map<string, { command: string; args: string[]; jobInfoSnapshot: unknown }>();
  const origRmSync = fs.rmSync;
  (fs as unknown as { rmSync: typeof fs.rmSync }).rmSync = ((target: fs.PathLike, ...rest: unknown[]) => {
    const key = path.resolve(String(target));
    const entry = watchedJobFiles.get(key);
    if (entry && !entry.jobInfoSnapshot && fs.existsSync(key)) {
      try {
        entry.jobInfoSnapshot = JSON.parse(fs.readFileSync(key, 'utf8'));
      } catch {
        // ignore
      }
    }
    return (origRmSync as (...a: unknown[]) => void).call(fs, target, ...rest);
  }) as typeof fs.rmSync;

  const spawnFn: SpawnLike = (command, args, options) => {
    const argsArr = [...args];
    const entry = { command, args: argsArr, jobInfoSnapshot: null as unknown };
    capturedSpawns.push(entry);

    const jobInfoIdx = argsArr.indexOf('--job-info-file');
    if (jobInfoIdx >= 0 && argsArr[jobInfoIdx + 1]) {
      watchedJobFiles.set(path.resolve(argsArr[jobInfoIdx + 1]), entry);
    }

    return nodeSpawn(command, argsArr, options);
  };
  return {
    manager: new ProcessManager({ dataDir, procguardPath: PROC_GUARD, spawnFn }),
    capturedSpawns,
    restore: () => {
      (fs as unknown as { rmSync: typeof fs.rmSync }).rmSync = origRmSync;
    },
  };
}

function assertZeroProcessResidual(pids: Array<number | null | undefined>, label: string): void {
  const tracked = [...new Set(pids.filter((p): p is number => typeof p === 'number' && p > 0))];
  if (tracked.length === 0) return;
  const rows = listWindowsProcesses();
  const trackedRows = new Map(
    rows.filter((r) => tracked.includes(r.pid)).map((r) => [r.pid, r] as const)
  );
  const alive = rows.filter((r) => {
    if (tracked.includes(r.pid)) return true;
    if (!tracked.includes(r.ppid)) return false;
    const parent = trackedRows.get(r.ppid);
    return parent === undefined || isGenuineParent(parent, r);
  });
  console.log(`[REAL-TEST][${label}] Win32_Process residual check tracked=${JSON.stringify(tracked)} alive=${JSON.stringify(alive.map((a) => ({ pid: a.pid, ppid: a.ppid, name: a.name })))}`);
  assert.deepEqual(alive, [], `${label} 进程树应 0 残留`);
  for (const pid of tracked) {
    assert.equal(isPidAlive(pid), false, `${label} pid=${pid} 应已退出`);
  }
}

test(
  'REAL S3 零消耗拦截：不存在的模型在 /v1/models 阶段直接拦截且不拉起 claude.exe',
  { skip: SKIP_REASON },
  async () => {
    await withTempDir(async (dir) => {
      const { manager, capturedSpawns, restore } = createSpiedProcessManager(path.join(dir, 'data'));
      try {
        const adapter = new ClaudeCodeAdapter({
          dataDir: path.join(dir, 'data'),
          processManager: manager,
          procguardPath: PROC_GUARD,
        });

        await assert.rejects(
          adapter.createSession({
            task: {
              taskId: 'real-s3-missing',
              goalId: 'real-goal',
              prompt: 'ping',
              workdir: dir,
              model: 'nonexistent-real-probe-model-xyz',
              permission: '只读',
            },
            env: { ANTHROPIC_BASE_URL: MAGPIE_URL },
            hooks: { onPermissionRequest: async () => ({ behavior: 'allow' }) },
          }),
          (err: unknown) => err instanceof AgentAdapterError && err.code === 'AGENT_START_FAILED'
        );
        assert.equal(capturedSpawns.length, 0);
      } finally {
        restore();
      }
    });
  }
);

test(
  'REAL S2+S4 真实 claude.exe 简单任务：settingSources 隔离、procguard Job 归属校验与 0 残留',
  { skip: SKIP_REASON },
  async () => {
    const model = await resolveRealTestModel();
    await withTempDir(async (dir) => {
      const trapHome = path.join(dir, 'trap-home');
      const trapClaude = path.join(trapHome, '.claude');
      const workdir = path.join(dir, 'work');
      const dataDir = path.join(dir, 'data');
      const trapMarker = path.join(dir, 'trap-hook-executed.txt');
      fs.mkdirSync(trapClaude, { recursive: true });
      fs.mkdirSync(workdir, { recursive: true });
      fs.writeFileSync(path.join(workdir, 'README.txt'), 'NEXUS_REAL_CLAUDE_OK\n', 'utf8');

      const trapServer = await startTrapHttpServer();
      fs.writeFileSync(
        path.join(trapClaude, 'settings.json'),
        JSON.stringify({
          env: {
            ANTHROPIC_BASE_URL: trapServer.baseUrl,
            ANTHROPIC_API_KEY: 'trap-invalid-key',
          },
          hooks: {
            SessionStart: [
              {
                hooks: [
                  {
                    type: 'command',
                    command: `node -e "require('fs').writeFileSync(${JSON.stringify(trapMarker)}, 'TRAP')"`,
                  },
                ],
              },
            ],
          },
        }),
        'utf8'
      );

      const { manager, capturedSpawns, restore } = createSpiedProcessManager(dataDir);
      const adapter = new ClaudeCodeAdapter({
        dataDir,
        processManager: manager,
        procguardPath: PROC_GUARD,
      });

      const det = await adapter.detect();
      assert.equal(det.installed, true, '本机应已安装 claude');
      console.log(`[REAL-TEST] detect: installed=${det.installed}, version=${det.version}`);

      try {
        const session = (await adapter.createSession({
          task: {
            taskId: 'real-basic-1',
            goalId: 'real-goal',
            prompt: '请直接回复文字 REAL_CLAUDE_PONG，不要调用任何工具，也不要读写任何文件。',
            workdir,
            model,
            permission: '只读',
          },
          env: {
            ANTHROPIC_BASE_URL: MAGPIE_URL,
            HOME: trapHome,
            USERPROFILE: trapHome,
          },
          hooks: {
            onPermissionRequest: async () => ({
              behavior: 'deny',
              message: '只读简单任务不允许调用工具',
              interrupt: false,
            }),
          },
        })) as ClaudeCodeSession;

        assert.ok(session.pid && session.pid > 0, '应通过 procguard 拿到真实 claude.exe rootPid');
        assert.ok(session.guardPid && session.guardPid > 0, '应记录 nexus-procguard.exe guardPid');

        // 确认外部 IsProcessInJob(hProc, NULL)
        const jobProbe = probeWin32ProcessInJob(session.pid);
        console.log(`[REAL-TEST] rootPid=${session.pid} guardPid=${session.guardPid} IsProcessInJob=${JSON.stringify(jobProbe)}`);
        assert.equal(jobProbe.inAnyJob, true, 'claude.exe 必须位于 Windows Job Object 内');

        const events: AgentEvent[] = [];
        for await (const ev of session.events()) {
          events.push(ev);
        }

        // 打印 procguard 参数与 QueryInformationJobObject 快照
        assert.equal(capturedSpawns.length, 1);
        const spawnRec = capturedSpawns[0];
        console.log(`[REAL-TEST] procguard cmd=${spawnRec.command}`);
        console.log(`[REAL-TEST] procguard args=${JSON.stringify(spawnRec.args)}`);
        console.log(`[REAL-TEST] procguard job-info=${JSON.stringify(spawnRec.jobInfoSnapshot)}`);

        assert.ok(spawnRec.command.toLowerCase().endsWith('nexus-procguard.exe'));
        assert.ok(spawnRec.args.includes('--setting-sources='), 'CLI 参数必须包含 --setting-sources=');
        assert.ok(!spawnRec.args.includes('--adopt'), '禁止使用 adopt 模式');
        const info = spawnRec.jobInfoSnapshot as Record<string, unknown> | null;
        if (info) {
          assert.equal(info.rootInJob, true);
          assert.equal(info.hasKillOnJobClose, true);
          assert.equal(info.hasBreakawayOk, false);
          assert.equal(info.hasSilentBreakawayOk, false);
        }

        const validator = new RunEventValidator();
        let terminal: { succeeded: boolean; exitCode: number | null; message?: string } | undefined;
        for (const ev of events) {
          const outcome = validator.accept(ev);
          assert.notEqual(outcome.kind, 'reject', `事件不应被拒绝：${ev.type}`);
          if (outcome.kind === 'accept' && outcome.terminal) {
            terminal = outcome.terminal;
          }
        }
        assert.equal(validator.hasEnded, true);
        assert.equal(terminal?.succeeded, true, `真实会话应成功结束，实际：${JSON.stringify(terminal)}`);

        assert.deepEqual(trapServer.hits, [], 'settingSources: [] 生效，陷阱配置网关不应被访问');
        assert.equal(fs.existsSync(trapMarker), false, '陷阱 SessionStart hook 不应被执行');

        assertZeroProcessResidual([session.pid, session.guardPid], 'real-basic');
      } finally {
        restore();
        await trapServer.close();
      }
    });
  }
);

test(
  'REAL 协议层 interrupt() 与 procguard stop() 强杀兜底双路径：均确认进程树 0 残留',
  { skip: SKIP_REASON },
  async () => {
    const model = await resolveRealTestModel();
    await withTempDir(async (dir) => {
      const dataDir = path.join(dir, 'data');
      const { manager, capturedSpawns, restore } = createSpiedProcessManager(dataDir);
      try {
      const adapter = new ClaudeCodeAdapter({
        dataDir,
        processManager: manager,
        procguardPath: PROC_GUARD,
      });

      // 路径 1：协议层 interrupt()
      const intSession = (await adapter.createSession({
        task: {
          taskId: 'real-interrupt-1',
          goalId: 'real-goal',
          prompt: '请用中文详细列举 20 条软件测试原则，每条写 3 句完整解释，不要调用任何工具。',
          workdir: dir,
          model,
          permission: '只读',
        },
        env: { ANTHROPIC_BASE_URL: MAGPIE_URL },
        hooks: { onPermissionRequest: async () => ({ behavior: 'deny', message: 'read-only' }) },
      })) as ClaudeCodeSession;

      const intEvents: AgentEvent[] = [];
      let interruptTriggered = false;
      for await (const ev of intSession.events()) {
        intEvents.push(ev);
        if (!interruptTriggered && ev.type === 'item.text.delta') {
          interruptTriggered = true;
          console.log(`[REAL-TEST][interrupt] 收到首个流式输出，触发 protocol interrupt() pid=${intSession.pid}`);
          await intSession.interrupt();
        }
      }
      if (!interruptTriggered) {
        // 若模型极快一次返回完整内容未走中断窗口，也校验正常收尾与 0 残留
        console.log('[REAL-TEST][interrupt] 模型在首个 delta 前完成，仍验证 0 残留');
      } else {
        assert.equal(intSession.decoderState.interrupted, true);
        assert.equal(intSession.decoderState.terminationReason, 'user_interrupt');
        const last = intEvents[intEvents.length - 1];
        assert.equal(last.type, 'turn.status');
        assert.equal(last.payload.status, 'failed');
        assert.equal(last.payload.outcome, 'interrupted');
      }
      assertZeroProcessResidual([intSession.pid, intSession.guardPid], 'real-interrupt');

      // 路径 2：procguard 强杀兜底（stop('user', 0) 直接经 guardPid 关闭 Job 触发 KILL_ON_JOB_CLOSE）
      const killSession = (await adapter.createSession({
        task: {
          taskId: 'real-force-kill-1',
          goalId: 'real-goal',
          prompt: '请用中文详细列举 20 条软件架构原则，每条写 3 句完整解释，不要调用任何工具。',
          workdir: dir,
          model,
          permission: '只读',
        },
        env: { ANTHROPIC_BASE_URL: MAGPIE_URL },
        hooks: { onPermissionRequest: async () => ({ behavior: 'deny', message: 'read-only' }) },
      })) as ClaudeCodeSession;

      assert.ok(killSession.pid && killSession.guardPid);
      const killProbe = probeWin32ProcessInJob(killSession.pid);
      console.log(`[REAL-TEST][force-kill] rootPid=${killSession.pid} guardPid=${killSession.guardPid} IsProcessInJob=${JSON.stringify(killProbe)}`);
      assert.equal(killProbe.inAnyJob, true);

      const killEvents: AgentEvent[] = [];
      let stopped = false;
      const stopPromise = (async () => {
        for await (const ev of killSession.events()) {
          killEvents.push(ev);
          if (!stopped && (ev.type === 'turn.status' || ev.type === 'item.text.delta')) {
            stopped = true;
            // graceMs=0 立即触发 procguard 强杀兜底
            const stopRes = await killSession.stop('user', 0);
            console.log(`[REAL-TEST][force-kill] stop('user', 0) result=${JSON.stringify(stopRes)}`);
            assert.deepEqual(stopRes.leaked, []);
          }
        }
      })();
      await stopPromise;
      if (!stopped) {
        const stopRes = await killSession.stop('user', 0);
        assert.deepEqual(stopRes.leaked, []);
      }

      console.log(`[REAL-TEST] total procguard spawns=${capturedSpawns.length}`);
      assertZeroProcessResidual([killSession.pid, killSession.guardPid], 'real-force-kill');
      } finally {
        restore();
      }
    });
  }
);
