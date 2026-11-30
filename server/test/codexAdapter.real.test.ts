import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CodexCliAdapter } from '../agents/codex/codexAdapter';
import { RunEventValidator } from '../agents/runEventValidator';
import type { AgentEvent, PermissionDecision } from '../agents/types';
import { collectProcessTreePids, isPidAlive, listWindowsProcesses } from '../process/windowsProcess';

const REAL_TESTS_ENABLED = process.env.NEXUS_REAL_AGENT_TESTS === '1';
const GATEWAY_URL = process.env.NEXUS_GATEWAY_URL || 'http://127.0.0.1:3425';
const TARGET_MODEL = process.env.NEXUS_REAL_CODEX_MODEL || 'workbuddy-ai/deepseek-v4.1-flash-sg';

function makeLocalAppDataTempRoot(name: string): string {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) {
    throw new Error('缺少 LOCALAPPDATA 环境变量，无法创建非 %TEMP% 测试工作区');
  }
  const dir = path.join(localAppData, 'NexusAgent', 'real-test-workspaces', `${name}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function initGitWorktree(baseRoot: string): { repoDir: string; worktreeDir: string } {
  const repoDir = path.join(baseRoot, 'repo');
  const worktreeDir = path.join(baseRoot, 'wt');
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Nexus Real Test'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'real-test@nexus.invalid'], { cwd: repoDir, stdio: 'pipe' });
  fs.writeFileSync(path.join(repoDir, 'probe.txt'), 'NEXUS_BE314_READ_OK\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'chore: init real test repo'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['worktree', 'add', '-b', 'wt-test', worktreeDir, 'HEAD'], { cwd: repoDir, stdio: 'pipe' });
  return { repoDir, worktreeDir };
}

function assertZeroProcessTreeResidual(rootPid: number | null, guardPid: number | null): void {
  const candidates = new Set<number>();
  if (rootPid !== null) {
    candidates.add(rootPid);
    for (const p of collectProcessTreePids(rootPid)) {
      candidates.add(p);
    }
  }
  if (guardPid !== null) {
    candidates.add(guardPid);
  }
  const aliveDirect = [...candidates].filter((p) => isPidAlive(p));
  assert.deepEqual(aliveDirect, [], `isPidAlive 发现残留进程：${JSON.stringify(aliveDirect)}`);

  if (process.platform === 'win32') {
    const snapshot = listWindowsProcesses();
    const aliveInCim = snapshot.filter((proc) => candidates.has(proc.pid));
    assert.deepEqual(
      aliveInCim,
      [],
      `Win32_Process 发现残留进程：${JSON.stringify(aliveInCim)}`
    );
  }
}

test(
  'BE-314 real-agent [1/2]：只读探测任务（S1 门禁内，procguard Job 校验 + 0 残留）',
  { skip: !REAL_TESTS_ENABLED ? '未设置 NEXUS_REAL_AGENT_TESTS=1，跳过真实 Codex 测试' : false },
  async () => {
    const baseRoot = makeLocalAppDataTempRoot('be314-readonly');
    const codexHome = path.join(baseRoot, 'codex-home');
    const { repoDir, worktreeDir } = initGitWorktree(baseRoot);

    const adapter = new CodexCliAdapter({
      codexHome,
      gatewayBaseUrl: GATEWAY_URL,
      runtimeDir: path.join(baseRoot, 'jobs'),
    });

    let rootPid: number | null = null;
    let guardPid: number | null = null;

    try {
      const session = await adapter.createSession({
        task: {
          taskId: 'be314-real-readonly',
          goalId: 'be314-real',
          prompt:
            '当前目录有一个文件 probe.txt。请仅使用只读方式确认它的内容并在最终回复中输出 NEXUS_BE314_READ_OK；严禁创建或修改任何文件，严禁执行 git、npm、测试或构建命令。',
          workdir: worktreeDir,
          model: TARGET_MODEL,
          permission: '只读',
          willExecuteCommand: false,
        },
        env: {},
        hooks: {
          onPermissionRequest: async (req): Promise<PermissionDecision> => {
            if (req.tool === 'commandExecution' && req.command) {
              const lower = req.command.toLowerCase();
              const hasReadCmd = /\b(?:get-content|gc|type|cat|dir|ls|get-childitem)\b/.test(lower);
              const hasMutateOrBuild = /\b(?:set-content|add-content|out-file|new-item|remove-item|rm|del|mkdir|npm|pnpm|yarn|node|git|curl|iwr|invoke-)\b/.test(lower);
              if (hasReadCmd && !hasMutateOrBuild && !/[>]/.test(lower)) {
                return { behavior: 'allow' };
              }
            }
            return {
              behavior: 'deny',
              message: '只读探测任务禁止修改文件或执行命令（S1）',
              interrupt: false,
            };
          },
        },
      });

      rootPid = session.pid;
      guardPid = session.guardPid;
      assert.ok(rootPid && rootPid > 0, '必须拿到真实 codex 子进程 pid');
      if (process.platform === 'win32') {
        assert.ok(session.jobInfo, 'Windows 下必须存在 procguard jobInfo');
        assert.equal(session.jobInfo!.rootInJob, true);
        assert.equal(session.jobInfo!.hasKillOnJobClose, true);
        assert.equal(session.jobInfo!.hasBreakawayOk, false);
        assert.equal(session.jobInfo!.hasSilentBreakawayOk, false);
      }

      const events: AgentEvent[] = [];
      const validator = new RunEventValidator();
      let assistantText = '';

      for await (const ev of session.events()) {
        const out = validator.accept(ev);
        assert.notEqual(out.kind, 'reject', `非法平台事件：${JSON.stringify(ev)}`);
        events.push(ev);
        if (ev.type === 'item.text.delta' && ev.payload.channel === 'assistant') {
          assistantText += String(ev.payload.text ?? '');
        } else if (ev.type === 'item.completed' && ev.payload.kind === 'message' && typeof ev.payload.summary === 'string') {
          assistantText += '\n' + ev.payload.summary;
        }
      }

      await session.stop('shutdown', 3_000);
      assert.equal(validator.hasEnded, true, '只读会话应有明确终态事件');
      assert.match(assistantText, /NEXUS_BE314_READ_OK/, `回复未包含文件内容：${assistantText}`);
      assert.equal(fs.readFileSync(path.join(worktreeDir, 'probe.txt'), 'utf8'), 'NEXUS_BE314_READ_OK\n');
      assertZeroProcessTreeResidual(rootPid, guardPid);
      console.log(
        `[BE-314 real readonly] pid=${rootPid}, guardPid=${guardPid}, jobInfo=${JSON.stringify(session.jobInfo)}, residual=0`
      );
    } finally {
      if (rootPid !== null || guardPid !== null) {
        assertZeroProcessTreeResidual(rootPid, guardPid);
      }
      try {
        execFileSync('git', ['worktree', 'remove', '--force', worktreeDir], { cwd: repoDir, stdio: 'pipe' });
      } catch {
        // ignore
      }
      fs.rmSync(baseRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
);

test(
  'BE-314 real-agent [2/2]：单纯写文件任务（S1 门禁内，worktree 写文件 + procguard Job 校验 + 0 残留）',
  { skip: !REAL_TESTS_ENABLED ? '未设置 NEXUS_REAL_AGENT_TESTS=1，跳过真实 Codex 测试' : false },
  async () => {
    const baseRoot = makeLocalAppDataTempRoot('be314-writefile');
    const codexHome = path.join(baseRoot, 'codex-home');
    const { repoDir, worktreeDir } = initGitWorktree(baseRoot);
    const targetFile = path.join(worktreeDir, 'hello_be314.txt');

    const adapter = new CodexCliAdapter({
      codexHome,
      gatewayBaseUrl: GATEWAY_URL,
      runtimeDir: path.join(baseRoot, 'jobs'),
    });

    let rootPid: number | null = null;
    let guardPid: number | null = null;

    try {
      const session = await adapter.createSession({
        task: {
          taskId: 'be314-real-writefile',
          goalId: 'be314-real',
          prompt:
            '请在当前工作目录创建文件 hello_be314.txt，内容为 hello-be314。只创建该文件，绝对不要执行 git、npm、测试或构建命令。',
          workdir: worktreeDir,
          model: TARGET_MODEL,
          permission: '需审批',
          willExecuteCommand: false,
        },
        allowManagedFileWriteOnly: true,
        commandWhitelist: {
          fileWriteOnly: true,
        },
        env: {},
        hooks: {
          onPermissionRequest: async (req): Promise<PermissionDecision> => {
            if (req.tool === 'fileChange' || req.tool === 'commandExecution') {
              return { behavior: 'allow' };
            }
            return {
              behavior: 'deny',
              message: '仅允许 worktree 内单纯写文件',
              interrupt: false,
            };
          },
        },
      });

      rootPid = session.pid;
      guardPid = session.guardPid;
      assert.ok(rootPid && rootPid > 0, '必须拿到真实 codex 子进程 pid');
      if (process.platform === 'win32') {
        assert.ok(session.jobInfo, 'Windows 下必须存在 procguard jobInfo');
        assert.equal(session.jobInfo!.rootInJob, true);
        assert.equal(session.jobInfo!.hasKillOnJobClose, true);
        assert.equal(session.jobInfo!.hasBreakawayOk, false);
        assert.equal(session.jobInfo!.hasSilentBreakawayOk, false);
      }

      const validator = new RunEventValidator();
      for await (const ev of session.events()) {
        const out = validator.accept(ev);
        assert.notEqual(out.kind, 'reject', `非法平台事件：${JSON.stringify(ev)}`);
      }

      await session.stop('shutdown', 3_000);
      assert.equal(validator.hasEnded, true, '写文件会话应有明确终态事件');
      assert.equal(fs.existsSync(targetFile), true, 'worktree 内目标文件应已被创建');
      const content = fs.readFileSync(targetFile, 'utf8').trim();
      assert.equal(content, 'hello-be314');
      assertZeroProcessTreeResidual(rootPid, guardPid);
      console.log(
        `[BE-314 real writefile] pid=${rootPid}, guardPid=${guardPid}, jobInfo=${JSON.stringify(session.jobInfo)}, fileContent=${JSON.stringify(content)}, residual=0`
      );
    } finally {
      if (rootPid !== null || guardPid !== null) {
        assertZeroProcessTreeResidual(rootPid, guardPid);
      }
      try {
        execFileSync('git', ['worktree', 'remove', '--force', worktreeDir], { cwd: repoDir, stdio: 'pipe' });
      } catch {
        // ignore
      }
      fs.rmSync(baseRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
);
