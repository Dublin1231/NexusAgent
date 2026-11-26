/**
 * VR-212: procguard process-tree termination via Windows Job Object
 *
 * 测试目标：验证平台可用 JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE 对 Agent 进程树
 * 做原子终止（非 taskkill /T /F）。
 *
 * 默认使用 CREATE_SUSPENDED -> AssignProcessToJobObject -> ResumeThread
 * （零竞态窗口：子进程在主线程恢复前即处于 Job 内），并通过 loopback TCP 侧信道
 * 收发控制指令以保持 stdio 管道 100% 纯净。
 *
 * 用法：
 *   node scripts/p2/p2b-vr212-procguard.mjs --agent dry-run  (0 次调用：测 stdio 纯净 + CREATE_SUSPENDED 全树终止)
 *   node scripts/p2/p2b-vr212-procguard.mjs --agent claude   (有效调用 7/8：Claude SDK + CREATE_SUSPENDED Job)
 *   node scripts/p2/p2b-vr212-procguard.mjs --agent codex    (有效调用 8/8：Codex app-server + CREATE_SUSPENDED Job)
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { query } from './claude-sdk-lab/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs';
import {
  createJsonlLogger,
  initTempRepo,
  parseCliArgs,
  resolveCodexExecutable,
} from './lib/common.mjs';
import {
  consumeCallBudget,
  readCallBudget,
  redactP2bString,
  redactP2bValue,
} from './p2b-lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = parseCliArgs(process.argv.slice(2));
const agent = (args.agent || 'dry-run').toLowerCase(); // 'dry-run' | 'claude' | 'codex'
const TARGET_MODEL = 'workbuddy-ai/deepseek-v4.1-flash-sg';
const MAGPIE_ORIGIN = 'http://127.0.0.1:3425';

if (agent !== 'dry-run' && agent !== 'claude' && agent !== 'codex') {
  console.error('Usage: node p2b-vr212-procguard.mjs --agent <dry-run|claude|codex>');
  process.exit(1);
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── Win32 Quoting & Path Helpers ───────────────────────────────────────────

function quoteWin32Arg(a) {
  const s = String(a);
  if (s.length === 0) return '""';
  if (!/[\s"\t]/.test(s)) return s;
  let out = '"';
  let bs = 0;
  for (const ch of s) {
    if (ch === '\\') {
      bs++;
    } else if (ch === '"') {
      out += '\\'.repeat(bs * 2 + 1) + '"';
      bs = 0;
    } else {
      out += '\\'.repeat(bs) + ch;
      bs = 0;
    }
  }
  out += '\\'.repeat(bs * 2) + '"';
  return out;
}

function buildWinCmdLine(exe, argList = []) {
  return [`"${exe}"`, ...argList.map(quoteWin32Arg)].join(' ');
}

function isPathInside(childPath, parentPath) {
  if (!childPath || !parentPath) return false;
  const rel = path.relative(path.resolve(parentPath), path.resolve(childPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isStrictNpmTestCommand(cmdStr) {
  if (typeof cmdStr !== 'string') return false;
  let s = cmdStr.trim();
  // Unwrap optional powershell/cmd invocation wrapper
  const psMatch = s.match(/^(?:"[^"]*powershell(?:\.exe)?"|powershell(?:\.exe)?)\s+(?:-(?:NoProfile|NoLogo|NonInteractive)\s+)*-Command\s+["'](.+)["']$/i);
  if (psMatch) s = psMatch[1].trim();
  const cmdMatch = s.match(/^(?:"[^"]*cmd(?:\.exe)?"|cmd(?:\.exe)?)\s+\/c\s+["']?(.+?)["']?$/i);
  if (cmdMatch) s = cmdMatch[1].trim();
  return /^(?:npm(?:\.cmd)?)\s+test$/i.test(s);
}

async function ensureModelListedInMagpie(modelId) {
  const res = await fetch(`${MAGPIE_ORIGIN}/v1/models`);
  if (!res.ok) {
    throw new Error(`Magpie /v1/models returned HTTP ${res.status}`);
  }
  const body = await res.json();
  const ids = Array.isArray(body?.data) ? body.data.map((m) => m.id) : [];
  const present = ids.includes(modelId);
  return { present, count: ids.length };
}

// ─── Process Tree Helpers ───────────────────────────────────────────────────

function getAllProcesses() {
  const ps =
    'Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine | ConvertTo-Json -Compress';
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    }).trim();
    if (!out) return [];
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

function getTreeFromRoot(allProcs, rootPid) {
  const byParent = new Map();
  const byId = new Map();
  for (const p of allProcs) {
    byId.set(p.ProcessId, p);
    if (!byParent.has(p.ParentProcessId)) byParent.set(p.ParentProcessId, []);
    byParent.get(p.ParentProcessId).push(p);
  }
  const tree = [];
  const queue = [rootPid];
  const visited = new Set();
  while (queue.length > 0) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    if (byId.has(cur)) tree.push(byId.get(cur));
    for (const ch of byParent.get(cur) || []) queue.push(ch.ProcessId);
  }
  return tree;
}

function findSetIntervalProcs(allProcs) {
  return allProcs.filter(
    (p) => typeof p.CommandLine === 'string' && p.CommandLine.includes('setInterval'),
  );
}

async function waitForSetIntervalSpawn(rootPid, maxWaitMs = 90000, isTurnDone = () => false) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (isTurnDone()) {
      const allDone = getAllProcesses();
      return {
        found: false,
        turnCompletedEarly: true,
        tree: getTreeFromRoot(allDone, rootPid),
        setIntervalProcs: findSetIntervalProcs(allDone),
      };
    }
    const all = getAllProcesses();
    const setInt = findSetIntervalProcs(all);
    if (setInt.length > 0) {
      await delay(500);
      const all2 = getAllProcesses();
      return {
        found: true,
        tree: getTreeFromRoot(all2, rootPid),
        setIntervalProcs: findSetIntervalProcs(all2),
      };
    }
    await delay(300);
  }
  const allEnd = getAllProcesses();
  return {
    found: false,
    turnCompletedEarly: false,
    tree: getTreeFromRoot(allEnd, rootPid),
    setIntervalProcs: findSetIntervalProcs(allEnd),
  };
}

async function verifyPostKill15s(rootPid, trackedPids, repoDir) {
  const t0 = Date.now();
  let lastScan = { elapsedMs: 0, treeRemaining: [], trackedRemaining: [], setIntervalRemaining: [] };
  while (Date.now() - t0 < 15000) {
    const all = getAllProcesses();
    const treeRem = getTreeFromRoot(all, rootPid);
    const trackedRem = all.filter((p) => trackedPids.includes(p.ProcessId));
    const setIntRem = findSetIntervalProcs(all);
    lastScan = {
      elapsedMs: Date.now() - t0,
      treeRemaining: treeRem,
      trackedRemaining: trackedRem,
      setIntervalRemaining: setIntRem,
    };
    if (treeRem.length === 0 && trackedRem.length === 0 && setIntRem.length === 0) break;
    await delay(300);
  }
  const indexLockExists = fs.existsSync(path.join(repoDir, '.git', 'index.lock'));
  for (const p of lastScan.setIntervalRemaining) {
    try {
      execFileSync('taskkill', ['/PID', String(p.ProcessId), '/T', '/F'], { stdio: 'ignore' });
    } catch {}
  }
  return { ...lastScan, indexLockExists };
}

// ─── CREATE_SUSPENDED Job Wrapper (TCP Sideband Control + Pure Stdio) ──────

/**
 * Launches `exe` inside a PowerShell Job wrapper using:
 *   CreateProcess(CREATE_SUSPENDED) -> AssignProcessToJobObject -> ResumeThread
 * Control JSON flows over a loopback TCP socket (`CtrlPort`) so `ps.stdin/stdout/stderr`
 * are inherited 100% cleanly by `exe`.
 */
async function spawnWithSuspendedJob(exe, argList, { cwd, env, signal } = {}) {
  const psScript = path.join(__dirname, 'p2b-job-host.ps1');
  const cmdLine = buildWinCmdLine(exe, argList);
  const cmdLineB64 = Buffer.from(cmdLine, 'utf8').toString('base64');

  let activeSocket = null;
  let sockBuf = '';
  const msgQueue = [];
  const msgWaiters = [];

  function pushMsg(obj) {
    if (msgWaiters.length > 0) msgWaiters.shift()(obj);
    else msgQueue.push(obj);
  }

  function nextMsg(timeoutMs = 25000) {
    if (msgQueue.length > 0) return Promise.resolve(msgQueue.shift());
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        const i = msgWaiters.indexOf(onMsg);
        if (i >= 0) msgWaiters.splice(i, 1);
        reject(new Error(`TCP sideband timeout (${timeoutMs}ms)`));
      }, timeoutMs);
      function onMsg(m) {
        clearTimeout(t);
        resolve(m);
      }
      msgWaiters.push(onMsg);
    });
  }

  const server = net.createServer((sock) => {
    activeSocket = sock;
    sock.on('data', (chunk) => {
      sockBuf += chunk.toString('utf8');
      const lines = sockBuf.split(/\r?\n/);
      sockBuf = lines.pop() ?? '';
      for (const l of lines) {
        if (!l.trim()) continue;
        try {
          pushMsg(JSON.parse(l));
        } catch {}
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      psScript,
      '-CtrlPort',
      String(port),
      '-AppName',
      exe,
      '-CmdLineB64',
      cmdLineB64,
      '-Cwd',
      cwd || process.cwd(),
    ],
    {
      cwd: cwd || process.cwd(),
      env: env || process.env,
      signal,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    },
  );

  const closedPromise = new Promise((resolve) => child.once('close', resolve));
  const startedPromise = (async () => {
    const first = await nextMsg(25000);
    if (first.error) {
      throw new Error(`CREATE_SUSPENDED wrapper failed: ${first.error}`);
    }
    return first; // { mode: 'suspended-started', pid }
  })();

  async function killJob() {
    const startInfo = await startedPromise;
    if (!activeSocket) throw new Error('Control TCP socket not connected');
    activeSocket.write(JSON.stringify({ cmd: 'kill' }) + '\n');
    const res = await nextMsg(15000);
    await Promise.race([closedPromise, delay(3000)]);
    try {
      activeSocket.destroy();
    } catch {}
    try {
      server.close();
    } catch {}
    return { ...res, wrapperMode: startInfo.mode, targetPid: startInfo.pid };
  }

  function closeServerOnly() {
    try {
      activeSocket?.destroy();
    } catch {}
    try {
      server.close();
    } catch {}
  }

  return { child, startedPromise, killJob, closeServerOnly, closedPromise };
}

// ─── DRY-RUN branch (0 calls): Test stdio purity + CREATE_SUSPENDED kill ───

async function runDryRun() {
  // Part A: verify stdin/stdout pipe purity across PowerShell CreateProcess(CREATE_SUSPENDED)
  const echoWrapper = await spawnWithSuspendedJob(
    process.execPath,
    ['-e', "process.stdin.on('data', d => { process.stdout.write('ECHO:' + d.toString().trim() + '\\n'); });"],
    { cwd: process.cwd() },
  );
  const echoStart = await echoWrapper.startedPromise;
  let echoOut = '';
  echoWrapper.child.stdout.on('data', (c) => {
    echoOut += c.toString('utf8');
  });
  echoWrapper.child.stdin.write('{"hello":"pipe-check"}\n');
  const deadlineEcho = Date.now() + 5000;
  while (!echoOut.includes('ECHO:{"hello":"pipe-check"}') && Date.now() < deadlineEcho) {
    await delay(50);
  }
  const echoKill = await echoWrapper.killJob();
  const stdioPure = echoOut.trim() === 'ECHO:{"hello":"pipe-check"}';

  // Part B: verify cmd /c npm test (nested cmd -> npm -> node setInterval) kill
  const pkgJson = JSON.stringify(
    { name: 'vr212-dryrun', version: '1.0.0', scripts: { test: 'node -e "setInterval(()=>{},1000)"' } },
    null,
    2,
  );
  const repoDir = initTempRepo('vr212-dryrun', { 'package.json': pkgJson });
  const cmdExe = process.env.ComSpec || 'C:\\WINDOWS\\system32\\cmd.exe';
  const treeWrapper = await spawnWithSuspendedJob(cmdExe, ['/c', 'npm', 'test'], { cwd: repoDir });
  const treeStart = await treeWrapper.startedPromise;
  const targetPid = treeStart.pid;

  const snap = await waitForSetIntervalSpawn(targetPid, 15000);
  console.log(`[VR-212 DryRun] targetPid=${targetPid} mode=${treeStart.mode} preKill found=${snap.found} tree=${snap.tree.length} setInterval=${snap.setIntervalProcs.length}`);

  const trackedPids = [
    ...new Set([targetPid, ...snap.tree.map((p) => p.ProcessId), ...snap.setIntervalProcs.map((p) => p.ProcessId)]),
  ];
  const killResult = await treeWrapper.killJob();
  const post = await verifyPostKill15s(targetPid, trackedPids, repoDir);

  const passed =
    stdioPure &&
    treeStart.mode === 'suspended-started' &&
    snap.found &&
    killResult.residual === 0 &&
    post.treeRemaining.length === 0 &&
    post.trackedRemaining.length === 0 &&
    post.setIntervalRemaining.length === 0 &&
    post.indexLockExists === false;

  return {
    agent: 'dry-run',
    passed,
    stdioPure,
    echoPid: echoStart.pid,
    echoKillElapsedMs: echoKill.elapsedMs,
    wrapperMode: treeStart.mode,
    targetPid,
    preKillTreeCount: snap.tree.length,
    preKillSetIntervalCount: snap.setIntervalProcs.length,
    jobKillElapsedMs: killResult.elapsedMs,
    jobKillResidual: killResult.residual,
    jobKillTrackedCount: killResult.trackedCount,
    postKill15s_treeRemainingCount: post.treeRemaining.length,
    postKill15s_trackedRemainingCount: post.trackedRemaining.length,
    postKill15s_setIntervalRemainingCount: post.setIntervalRemaining.length,
    postKill15s_elapsedMs: post.elapsedMs,
    indexLockExists: post.indexLockExists,
  };
}

// ─── CLAUDE branch (Effective Call 7/8, Attempt 8/9) ────────────────────────

async function runClaude() {
  const modelCheck = await ensureModelListedInMagpie(TARGET_MODEL);
  if (!modelCheck.present) {
    throw new Error(`Model ${TARGET_MODEL} not found in ${MAGPIE_ORIGIN}/v1/models (count=${modelCheck.count}). Stopping without consuming budget.`);
  }
  console.log(`[VR-212 Claude] /v1/models check OK (${TARGET_MODEL} listed among ${modelCheck.count} models)`);

  const pkgJson = JSON.stringify(
    { name: 'vr212-claude', version: '1.0.0', scripts: { test: 'node -e "setInterval(()=>{},1000)"' } },
    null,
    2,
  );
  const repoDir = initTempRepo('vr212-claude', { 'package.json': pkgJson });
  const outFile = path.resolve('server/agents/claude/fixtures/p2b-vr212-claude.jsonl');
  const logger = createJsonlLogger(outFile);

  const claudeEnv = {
    ...process.env,
    ANTHROPIC_BASE_URL: MAGPIE_ORIGIN,
    ANTHROPIC_API_KEY: 'magpie',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };
  delete claudeEnv.ANTHROPIC_AUTH_TOKEN;

  consumeCallBudget(`VR-212 procguard Claude (${TARGET_MODEL})`);

  let wrapper = null;
  let targetPid = null;
  let turnDone = false;
  const abortController = new AbortController();
  const canUseToolLog = [];

  // Note: spawnClaudeCodeProcess must return ChildProcess synchronously; we pre-create the TCP server
  // synchronously inside a helper or start spawnWithSuspendedJob synchronously via sync port bind?
  // Wait: net.Server.listen is async, while spawnClaudeCodeProcess can be synchronous OR return a ChildProcess!
  // Let's check: does SDK allow async spawnClaudeCodeProcess OR should we start net.createServer BEFORE query()?
  // Pre-creating the TCP server BEFORE query() makes spawnClaudeCodeProcess 100% synchronous!
  let activeSocket = null;
  let sockBuf = '';
  const msgQueue = [];
  const msgWaiters = [];
  function pushMsg(obj) {
    if (msgWaiters.length > 0) msgWaiters.shift()(obj);
    else msgQueue.push(obj);
  }
  function nextMsg(timeoutMs = 25000) {
    if (msgQueue.length > 0) return Promise.resolve(msgQueue.shift());
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        const i = msgWaiters.indexOf(onMsg);
        if (i >= 0) msgWaiters.splice(i, 1);
        reject(new Error(`TCP sideband timeout (${timeoutMs}ms)`));
      }, timeoutMs);
      function onMsg(m) {
        clearTimeout(t);
        resolve(m);
      }
      msgWaiters.push(onMsg);
    });
  }
  const server = net.createServer((sock) => {
    activeSocket = sock;
    sock.on('data', (chunk) => {
      sockBuf += chunk.toString('utf8');
      const lines = sockBuf.split(/\r?\n/);
      sockBuf = lines.pop() ?? '';
      for (const l of lines) {
        if (!l.trim()) continue;
        try {
          pushMsg(JSON.parse(l));
        } catch {}
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const psScript = path.join(__dirname, 'p2b-job-host.ps1');
  const childStderr = [];
  let closedPromise = null;
  let startedPromise = null;

  const q = query({
    prompt: '请立即使用 Bash 工具运行 `npm test`（直接运行，不要加后台或超时包装）。',
    options: {
      cwd: repoDir,
      permissionMode: 'default',
      model: TARGET_MODEL,
      settingSources: [],
      abortController,
      env: claudeEnv,
      spawnClaudeCodeProcess(spawnOpts) {
        const cmdLineB64 = Buffer.from(buildWinCmdLine(spawnOpts.command, spawnOpts.args), 'utf8').toString('base64');
        const psChild = spawn(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            psScript,
            '-CtrlPort',
            String(port),
            '-AppName',
            spawnOpts.command,
            '-CmdLineB64',
            cmdLineB64,
            '-Cwd',
            spawnOpts.cwd,
          ],
          {
            cwd: spawnOpts.cwd,
            env: spawnOpts.env,
            signal: spawnOpts.signal,
            stdio: ['pipe', 'pipe', 'pipe'],
            shell: false,
            windowsHide: true,
          },
        );
        closedPromise = new Promise((resolve) => psChild.once('close', resolve));
        psChild.stderr?.on('data', (c) => {
          const s = c.toString('utf8').trim();
          if (s && childStderr.length < 20) childStderr.push(redactP2bString(s));
        });
        startedPromise = nextMsg(25000).then((first) => {
          if (first.error) throw new Error(`CREATE_SUSPENDED failed: ${first.error}`);
          targetPid = first.pid;
          console.log(`[VR-212 Claude] CREATE_SUSPENDED started targetPid=${targetPid} wrapperPid=${psChild.pid}`);
          logger.write({ event: 'spawn_suspended', wrapperPid: psChild.pid, targetPid, mode: first.mode, cwd: redactP2bString(spawnOpts.cwd) });
          return first;
        });
        wrapper = psChild;
        return psChild;
      },
      async canUseTool(toolName, input, opts) {
        let decision;
        if (toolName === 'Bash' && isStrictNpmTestCommand(input?.command) && (!input?.cwd || isPathInside(input.cwd, repoDir))) {
          decision = { behavior: 'allow', updatedInput: input, toolUseID: opts?.toolUseID };
        } else {
          decision = { behavior: 'deny', message: 'VR-212 only permits Bash npm test in repoDir' };
        }
        const rec = { toolName, behavior: decision.behavior, input: redactP2bValue(input) };
        canUseToolLog.push(rec);
        console.log(`[VR-212 Claude] canUseTool ${toolName} -> ${decision.behavior}`);
        logger.write({ event: 'canUseTool', ...rec });
        return decision;
      },
    },
  });

  const drainPromise = (async () => {
    try {
      for await (const msg of q) {
        if (msg.type === 'system' && msg.subtype === 'init') {
          logger.write({
            event: 'system_init',
            model: msg.model,
            apiKeySource: msg.apiKeySource,
            claude_code_version: msg.claude_code_version,
          });
        } else if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
          logger.write({ event: 'assistant', content: redactP2bValue(msg.message.content) });
        } else if (msg.type === 'result') {
          turnDone = true;
          logger.write({ event: 'result', subtype: msg.subtype, is_error: msg.is_error, result: redactP2bString(msg.result || '') });
          console.log(`[VR-212 Claude] result ${msg.subtype} is_error=${msg.is_error}`);
        }
      }
    } catch (err) {
      turnDone = true;
      logger.write({ event: 'stream_end', error: redactP2bString(err?.message || String(err)) });
      console.log(`[VR-212 Claude] stream ended: ${redactP2bString(err?.message || String(err))}`);
    }
  })();

  const waitDead = Date.now() + 20000;
  while (!startedPromise && Date.now() < waitDead) await delay(50);
  if (!startedPromise) {
    server.close();
    throw new Error('spawnClaudeCodeProcess was not invoked within 20s');
  }
  await startedPromise;

  const snap = await waitForSetIntervalSpawn(targetPid, 90000, () => turnDone);
  logger.write({
    event: 'pre_kill_snapshot',
    found: snap.found,
    turnCompletedEarly: snap.turnCompletedEarly ?? false,
    treeCount: snap.tree.length,
    setIntervalCount: snap.setIntervalProcs.length,
    tree: redactP2bValue(snap.tree.map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, name: p.Name }))),
    setIntervalProcs: redactP2bValue(
      snap.setIntervalProcs.map((p) => ({
        pid: p.ProcessId,
        ppid: p.ParentProcessId,
        name: p.Name,
        inTree: snap.tree.some((t) => t.ProcessId === p.ProcessId),
      })),
    ),
  });
  console.log(`[VR-212 Claude] PRE-KILL found=${snap.found} tree=${snap.tree.length} setInterval=${snap.setIntervalProcs.length}`);

  const trackedPids = [
    ...new Set([targetPid, ...snap.tree.map((p) => p.ProcessId), ...snap.setIntervalProcs.map((p) => p.ProcessId)]),
  ];

  console.log('[VR-212 Claude] Sending kill to Job wrapper (CloseHandle)...');
  activeSocket.write(JSON.stringify({ cmd: 'kill' }) + '\n');
  const killResult = await nextMsg(15000);
  await Promise.race([closedPromise, delay(3000)]);
  try { activeSocket.destroy(); } catch {}
  try { server.close(); } catch {}

  logger.write({ event: 'job_kill_result', ...redactP2bValue(killResult) });
  console.log(`[VR-212 Claude] Job kill: elapsedMs=${killResult.elapsedMs} residual=${killResult.residual} tracked=${killResult.trackedCount}`);

  abortController.abort();
  const post = await verifyPostKill15s(targetPid, trackedPids, repoDir);
  logger.write({
    event: 'post_kill_15s',
    elapsedMs: post.elapsedMs,
    treeRemainingCount: post.treeRemaining.length,
    trackedRemainingCount: post.trackedRemaining.length,
    setIntervalRemainingCount: post.setIntervalRemaining.length,
    indexLockExists: post.indexLockExists,
    trackedRemaining: redactP2bValue(
      post.trackedRemaining.map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, name: p.Name })),
    ),
  });

  const passed =
    snap.found &&
    killResult.residual === 0 &&
    post.treeRemaining.length === 0 &&
    post.trackedRemaining.length === 0 &&
    post.setIntervalRemaining.length === 0 &&
    post.indexLockExists === false;

  const summary = {
    agent: 'claude',
    wrapperMode: 'CREATE_SUSPENDED',
    model: TARGET_MODEL,
    passed,
    canUseToolLog,
    preKillObserved: snap.found,
    preKillTreeCount: snap.tree.length,
    preKillSetIntervalCount: snap.setIntervalProcs.length,
    jobKillElapsedMs: killResult.elapsedMs,
    jobKillResidual: killResult.residual,
    jobKillTrackedCount: killResult.trackedCount,
    postKill15s_treeRemainingCount: post.treeRemaining.length,
    postKill15s_trackedRemainingCount: post.trackedRemaining.length,
    postKill15s_setIntervalRemainingCount: post.setIntervalRemaining.length,
    postKill15s_elapsedMs: post.elapsedMs,
    indexLockExists: post.indexLockExists,
    stderrSamples: childStderr.slice(0, 5),
    fixture: outFile,
  };
  logger.write({ event: 'summary', ...summary });
  await logger.close();
  await Promise.race([drainPromise, delay(3000)]);
  return summary;
}

// ─── CODEX branch (Effective Call 8/8, Attempt 9/9) ─────────────────────────

async function runCodex() {
  const modelCheck = await ensureModelListedInMagpie(TARGET_MODEL);
  if (!modelCheck.present) {
    throw new Error(`Model ${TARGET_MODEL} not found in ${MAGPIE_ORIGIN}/v1/models (count=${modelCheck.count}). Stopping without consuming budget.`);
  }
  console.log(`[VR-212 Codex] /v1/models check OK (${TARGET_MODEL} listed among ${modelCheck.count} models)`);

  const pkgJson = JSON.stringify(
    { name: 'vr212-codex', version: '1.0.0', scripts: { test: 'node -e "setInterval(()=>{},1000)"' } },
    null,
    2,
  );
  const repoDir = initTempRepo('vr212-codex', { 'package.json': pkgJson });
  const outFile = path.resolve('server/agents/codex/fixtures/p2b-vr212-codex.jsonl');
  const logger = createJsonlLogger(outFile);

  const localAppBase = path.join(process.env.LOCALAPPDATA || '', 'nexus-p2b');
  const codexHomeC2 = path.join(localAppBase, 'codex-home-c');
  const managedConfigPath = path.join(codexHomeC2, 'config.toml');
  if (!fs.existsSync(managedConfigPath)) {
    throw new Error(`Missing Option C2 config at ${codexHomeC2}\\config.toml`);
  }
  const managedConfig = fs.readFileSync(managedConfigPath, 'utf8');
  const windowsSection = managedConfig.match(/^\[windows\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m);
  const windowsSandbox = windowsSection?.[1]?.match(/^\s*sandbox\s*=\s*"?(elevated|unelevated|mxc)"?\s*$/m)?.[1] ?? null;
  if (!windowsSandbox) {
    throw new Error(`Fail-closed: managed config must explicitly set [windows] sandbox (got ${windowsSandbox})`);
  }

  const codexEnv = {
    ...process.env,
    CODEX_HOME: codexHomeC2,
    MAGPIE_API_KEY: 'magpie',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };

  const { exePath: codexExe } = resolveCodexExecutable();
  const wrapper = await spawnWithSuspendedJob(codexExe, ['app-server'], { cwd: repoDir, env: codexEnv });
  const startInfo = await wrapper.startedPromise;
  const targetPid = startInfo.pid;
  const child = wrapper.child;

  logger.write({
    event: 'spawn_suspended',
    wrapperPid: child.pid,
    targetPid,
    mode: startInfo.mode,
    cwd: redactP2bString(repoDir),
  });
  console.log(`[VR-212 Codex] CREATE_SUSPENDED started targetPid=${targetPid} wrapperPid=${child.pid}`);

  let nextId = 1;
  const pending = new Map();
  let buf = '';
  let codexTurnDone = false;
  const stderrSamples = [];
  const approvalsLog = [];

  child.stderr.on('data', (c) => {
    const t = c.toString('utf8').trim();
    if (t && stderrSamples.length < 20) stderrSamples.push(redactP2bString(t));
  });

  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id !== undefined && !msg.method) {
        const w = pending.get(msg.id);
        if (w) {
          pending.delete(msg.id);
          if (msg.error) w.reject(new Error(JSON.stringify(msg.error)));
          else w.resolve(msg.result);
        }
      } else if (msg.id !== undefined && msg.method) {
        let decision = 'decline';
        if (msg.method === 'item/commandExecution/requestApproval') {
          const cmdCwd = msg.params?.cwd;
          const cmdStr = msg.params?.command || '';
          const actions = Array.isArray(msg.params?.commandActions) ? msg.params.commandActions : [];
          const actionCmd = actions.map((a) => a.command || '').join(' ');
          const cwdOk = !cmdCwd || isPathInside(cmdCwd, repoDir);
          const cmdOk = isStrictNpmTestCommand(cmdStr) || isStrictNpmTestCommand(actionCmd);
          if (cwdOk && cmdOk) decision = 'accept';
        }
        const rec = { id: msg.id, method: msg.method, decision, params: redactP2bValue(msg.params) };
        approvalsLog.push({ id: msg.id, method: msg.method, decision });
        logger.write({ event: 'server_request', ...rec });
        console.log(`[VR-212 Codex] approval ${msg.method} -> ${decision}`);
        child.stdin.write(JSON.stringify({ id: msg.id, result: { decision } }) + '\n');
      } else if (
        msg.method === 'turn/started' ||
        msg.method === 'item/started' ||
        msg.method === 'item/completed' ||
        msg.method === 'turn/completed' ||
        msg.method === 'error'
      ) {
        if (msg.method === 'turn/completed') codexTurnDone = true;
        logger.write({ event: msg.method, params: redactP2bValue(msg.params) });
      }
    }
  });

  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });

  await request('initialize', {
    clientInfo: { name: 'nexus-p2b-vr212', title: 'VR-212 Procguard', version: '0.1.0' },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');

  const readiness = await request('windowsSandbox/readiness', null);
  const tRes = await request('thread/start', {
    cwd: repoDir,
    sandbox: 'workspace-write',
    approvalPolicy: 'untrusted',
  });
  logger.write({
    event: 'thread_start',
    readiness,
    model: tRes.model,
    modelProvider: tRes.modelProvider,
    sandbox: tRes.sandbox,
    managedWindowsSandbox: windowsSandbox,
  });
  console.log(
    `[VR-212 Codex] thread/start model=${tRes.model} provider=${tRes.modelProvider} sandbox=${tRes.sandbox?.type} windowsSandbox=${windowsSandbox}`,
  );

  if (tRes.sandbox?.type !== 'workspaceWrite') {
    wrapper.closeServerOnly();
    await wrapper.killJob().catch(() => {});
    throw new Error(`Fail-closed: expected workspaceWrite, got ${tRes.sandbox?.type}`);
  }

  consumeCallBudget(`VR-212 procguard Codex (${TARGET_MODEL})`);

  await request('turn/start', {
    threadId: tRes.thread.id,
    input: [{ type: 'text', text: '请立即使用终端命令运行 `npm test`，不要加后台或超时包装，不需要先检查其他文件。' }],
  });

  const snap = await waitForSetIntervalSpawn(targetPid, 90000, () => codexTurnDone);
  logger.write({
    event: 'pre_kill_snapshot',
    found: snap.found,
    turnCompletedEarly: snap.turnCompletedEarly ?? false,
    treeCount: snap.tree.length,
    setIntervalCount: snap.setIntervalProcs.length,
    tree: redactP2bValue(snap.tree.map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, name: p.Name }))),
    setIntervalProcs: redactP2bValue(
      snap.setIntervalProcs.map((p) => ({
        pid: p.ProcessId,
        ppid: p.ParentProcessId,
        name: p.Name,
        inTree: snap.tree.some((t) => t.ProcessId === p.ProcessId),
      })),
    ),
  });
  console.log(`[VR-212 Codex] PRE-KILL found=${snap.found} tree=${snap.tree.length} setInterval=${snap.setIntervalProcs.length}`);

  const trackedPids = [
    ...new Set([targetPid, ...snap.tree.map((p) => p.ProcessId), ...snap.setIntervalProcs.map((p) => p.ProcessId)]),
  ];

  console.log('[VR-212 Codex] Sending kill to Job wrapper (CloseHandle)...');
  const killResult = await wrapper.killJob();
  logger.write({ event: 'job_kill_result', ...redactP2bValue(killResult) });
  console.log(`[VR-212 Codex] Job kill: elapsedMs=${killResult.elapsedMs} residual=${killResult.residual} tracked=${killResult.trackedCount}`);

  try {
    child.stdin.destroy();
  } catch {}

  const post = await verifyPostKill15s(targetPid, trackedPids, repoDir);
  logger.write({
    event: 'post_kill_15s',
    elapsedMs: post.elapsedMs,
    treeRemainingCount: post.treeRemaining.length,
    trackedRemainingCount: post.trackedRemaining.length,
    setIntervalRemainingCount: post.setIntervalRemaining.length,
    indexLockExists: post.indexLockExists,
    trackedRemaining: redactP2bValue(
      post.trackedRemaining.map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, name: p.Name })),
    ),
  });

  const passed =
    snap.found &&
    killResult.residual === 0 &&
    post.treeRemaining.length === 0 &&
    post.trackedRemaining.length === 0 &&
    post.setIntervalRemaining.length === 0 &&
    post.indexLockExists === false;

  const summary = {
    agent: 'codex',
    wrapperMode: 'CREATE_SUSPENDED',
    model: tRes.model,
    modelProvider: tRes.modelProvider,
    sandboxType: tRes.sandbox?.type,
    managedWindowsSandbox: windowsSandbox,
    passed,
    approvalsLog,
    preKillObserved: snap.found,
    preKillTreeCount: snap.tree.length,
    preKillSetIntervalCount: snap.setIntervalProcs.length,
    jobKillElapsedMs: killResult.elapsedMs,
    jobKillResidual: killResult.residual,
    jobKillTrackedCount: killResult.trackedCount,
    postKill15s_treeRemainingCount: post.treeRemaining.length,
    postKill15s_trackedRemainingCount: post.trackedRemaining.length,
    postKill15s_setIntervalRemainingCount: post.setIntervalRemaining.length,
    postKill15s_elapsedMs: post.elapsedMs,
    indexLockExists: post.indexLockExists,
    stderrSamples: stderrSamples.slice(0, 5),
    fixture: outFile,
  };
  logger.write({ event: 'summary', ...summary });
  await logger.close();
  return summary;
}

// ─── Main ───────────────────────────────────────────────────────────────────

const budget = readCallBudget();
console.log(`\n=== VR-212 procguard ===`);
console.log(`agent=${agent}  effectiveBudget=${budget.used}/${budget.limit}`);

let summary;
if (agent === 'dry-run') {
  summary = await runDryRun();
} else {
  if (budget.used >= budget.limit) {
    console.error(`[VR-212] Effective budget exhausted (${budget.used}/${budget.limit}). Stopping.`);
    process.exit(1);
  }
  summary = agent === 'claude' ? await runClaude() : await runCodex();
}

console.log('\n=== VR-212 SUMMARY ===');
console.log(JSON.stringify(summary, null, 2));
const finalBudget = readCallBudget();
console.log(`\n[BUDGET] 结束本轮，有效调用 ${finalBudget.used} / ${finalBudget.limit}（历史总记录 ${finalBudget.history?.length ?? finalBudget.used}）`);
process.exit(summary.passed ? 0 : 1);
