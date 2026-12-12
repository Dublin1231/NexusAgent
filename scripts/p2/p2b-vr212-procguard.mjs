/**
 * VR-212: 产品 nexus-procguard.exe 的 Job Object 进程树终止验证
 *
 * 测试目标：验证产品宿主 nexus-procguard.exe（JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE）
 * 对 Agent 进程树做原子终止（非 taskkill /T /F），并采集 Job 成员证据。
 *
 * 默认使用产品版 tools/procguard/bin/nexus-procguard.exe：--parent-pid +
 * --job-info-file + --job-info-interval-ms；旧的 PowerShell 宿主
 * （p2b-job-host.ps1 / CREATE_SUSPENDED）只在显式传 --mechanism-only 时启用。
 *
 * 用法：
 *   node scripts/p2/p2b-vr212-procguard.mjs --agent dry-run            (0 次调用：测 stdio 纯净 + Job 成员/flags + 全树终止)
 *   node scripts/p2/p2b-vr212-procguard.mjs --agent codex --preflight-only  (0 次调用：端口/模型/沙箱/Job 成员四项预检)
 *   node scripts/p2/p2b-vr212-procguard.mjs --agent codex              (真实调用：Codex app-server)
 *   node scripts/p2/p2b-vr212-procguard.mjs --agent codex --mechanism-only  (仅机制验证，productHost=false)
 *   node scripts/p2/p2b-vr212-procguard.mjs --agent claude --claude-auth cli|gateway (真实调用：Claude Code)
 *
 * 注意：codex 与 claude 共用同一份调用预算；每次真实运行只允许一种 agent，
 * 误跑会把预算用掉。--preflight-only 不扣预算，但会真实拉起 Codex。
 * claude 默认 --claude-auth cli（使用 CLI 自身登录态）；gateway 保留旧网关路径。
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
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
  getBudgetFilePath,
  isTcpPortListening,
  parseTomlModelProviderBaseUrl,
  readJobInfoFile,
  readCallBudget,
  redactP2bString,
  redactP2bValue,
  requireLocalAppData,
  verifyJobInfoFlags,
} from './p2b-lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = parseCliArgs(process.argv.slice(2));
const agent = (args.agent || 'dry-run').toLowerCase(); // 'dry-run' | 'claude' | 'codex'
const claudeAuth = String(args['claude-auth'] || 'cli').toLowerCase(); // 'cli' | 'gateway'
const mechanismOnly = args['mechanism-only'] === true || args['mechanism-only'] === 'true' || args['mechanism-only'] === '1';
const preflightOnly = args['preflight-only'] === true || args['preflight-only'] === 'true' || args['preflight-only'] === '1';
const TARGET_MODEL = 'workbuddy-ai/deepseek-v4.1-flash-sg';
const MAGPIE_ORIGIN = 'http://127.0.0.1:3425';
const PROC_GUARD_PATH = path.resolve(__dirname, '../../tools/procguard/bin/nexus-procguard.exe');
const JOB_INFO_INTERVAL_MS = 500;
const SETUP_GRACE_MS = 15000;
const RUN_MARKER = `vr212-${randomBytes(8).toString('hex')}`;

if (agent !== 'dry-run' && agent !== 'claude' && agent !== 'codex') {
  console.error('Usage: node p2b-vr212-procguard.mjs --agent <dry-run|claude|codex> [--claude-auth cli|gateway] [--mechanism-only] [--preflight-only]');
  process.exit(1);
}
if (claudeAuth !== 'cli' && claudeAuth !== 'gateway') {
  console.error('Usage: --claude-auth must be cli or gateway');
  process.exit(1);
}
if (preflightOnly && agent !== 'codex') {
  console.error('Usage: --preflight-only 只支持 --agent codex');
  process.exit(1);
}
if (preflightOnly && mechanismOnly) {
  console.error('Usage: --preflight-only 需要产品 procguard，不能与 --mechanism-only 同时使用');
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

async function ensureModelListedInMagpie(modelId, origin = MAGPIE_ORIGIN) {
  const res = await fetch(`${origin}/v1/models`);
  if (!res.ok) {
    throw new Error(`Magpie ${origin}/v1/models returned HTTP ${res.status}`);
  }
  const body = await res.json();
  const ids = Array.isArray(body?.data) ? body.data.map((m) => m.id) : [];
  const present = ids.includes(modelId);
  return { present, count: ids.length };
}

// ─── Process Tree Helpers ───────────────────────────────────────────────────

function getAllProcesses() {
  const ps =
    "Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine, @{Name='CreatedAt';Expression={ if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { $null } }} | ConvertTo-Json -Compress";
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

function processIdentity(proc) {
  return {
    pid: proc.ProcessId,
    createdAt: proc.CreatedAt ?? null,
    name: proc.Name ?? null,
  };
}

function sameProcessIdentity(proc, identity) {
  if (!proc || proc.ProcessId !== identity.pid) return false;
  if (!identity.createdAt || !proc.CreatedAt) return true;
  return proc.CreatedAt === identity.createdAt;
}

function dedupeProcessIdentities(procs) {
  const seen = new Set();
  const out = [];
  for (const proc of procs) {
    if (!Number.isInteger(proc?.ProcessId) || proc.ProcessId <= 0) continue;
    const identity = processIdentity(proc);
    const key = `${identity.pid}:${identity.createdAt ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(identity);
  }
  return out;
}

function findSetIntervalProcs(allProcs) {
  return allProcs.filter(
    (p) =>
      typeof p.CommandLine === 'string' &&
      p.CommandLine.includes('setInterval') &&
      p.CommandLine.includes(RUN_MARKER),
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

function findNodePids(tree) {
  return tree
    .filter((p) => /^node(\.exe)?$/i.test(p.Name || ''))
    .map((p) => p.ProcessId);
}

async function waitForNodeChild(rootPid, { maxWaitMs = 90000, isAborted = () => false, onPoll } = {}) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const all = getAllProcesses();
    const tree = getTreeFromRoot(all, rootPid);
    onPoll?.(tree);
    if (isAborted()) {
      return { found: false, aborted: true, tree, nodePids: findNodePids(tree), setIntervalProcs: findSetIntervalProcs(all) };
    }
    const nodePids = findNodePids(tree);
    if (nodePids.length > 0) {
      await delay(300);
      const all2 = getAllProcesses();
      const tree2 = getTreeFromRoot(all2, rootPid);
      return {
        found: true,
        aborted: false,
        tree: tree2,
        nodePids: findNodePids(tree2),
        setIntervalProcs: findSetIntervalProcs(all2),
      };
    }
    await delay(300);
  }
  const allEnd = getAllProcesses();
  const treeEnd = getTreeFromRoot(allEnd, rootPid);
  return {
    found: false,
    aborted: false,
    tree: treeEnd,
    nodePids: findNodePids(treeEnd),
    setIntervalProcs: findSetIntervalProcs(allEnd),
  };
}

async function verifyPostKill15s(rootPid, trackedPids, repoDir, trackedIdentities = null) {
  const t0 = Date.now();
  let lastScan = { elapsedMs: 0, treeRemaining: [], trackedRemaining: [], setIntervalRemaining: [] };
  while (Date.now() - t0 < 15000) {
    const all = getAllProcesses();
    const treeRem = getTreeFromRoot(all, rootPid);
    const trackedRem = trackedIdentities
      ? all.filter((p) => trackedIdentities.some((identity) => sameProcessIdentity(p, identity)))
      : all.filter((p) => trackedPids.includes(p.ProcessId));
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
    if (!p.CommandLine?.includes(RUN_MARKER)) continue;
    try {
      execFileSync('taskkill', ['/PID', String(p.ProcessId), '/T', '/F'], { stdio: 'ignore' });
    } catch {}
  }
  return {
    ...lastScan,
    identityRemainingCount: trackedIdentities ? lastScan.trackedRemaining.length : 0,
    indexLockExists,
  };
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

// ─── Product procguard host (default) ──────────────────────────────────────

function defaultJobInfoPath(tag) {
  const dir = path.join(process.env.TEMP || os.tmpdir(), 'vr212-jobinfo');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${tag}-${process.pid}-${Date.now()}.job-info.json`);
}

async function waitForInitialJobInfo(jobInfoPath, child, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let exitCode;
  child.once('exit', (code) => {
    exitCode = code ?? -1;
  });
  while (Date.now() < deadline) {
    const info = readJobInfoFile(jobInfoPath);
    if (info) return info;
    if (exitCode !== undefined) {
      throw new Error(`nexus-procguard.exe 在写出 job-info 前退出（code=${exitCode}）`);
    }
    await delay(100);
  }
  throw new Error(`nexus-procguard.exe job-info 超时：${jobInfoPath}`);
}

async function countAlivePids(pids, timeoutMs = 5000) {
  const wanted = [...new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0))];
  if (wanted.length === 0) return 0;
  const deadline = Date.now() + timeoutMs;
  let alive = wanted;
  while (Date.now() < deadline) {
    const liveIds = new Set(getAllProcesses().map((p) => p.ProcessId));
    alive = wanted.filter((pid) => liveIds.has(pid));
    if (alive.length === 0) return 0;
    await delay(200);
  }
  return alive.length;
}

async function countAliveIdentities(identities, timeoutMs = 5000) {
  if (!identities || identities.length === 0) return 0;
  const deadline = Date.now() + timeoutMs;
  let alive = identities;
  while (Date.now() < deadline) {
    const live = getAllProcesses();
    alive = identities.filter((identity) => live.some((proc) => sameProcessIdentity(proc, identity)));
    if (alive.length === 0) return 0;
    await delay(200);
  }
  return alive.length;
}

/**
 * 产品版宿主：nexus-procguard.exe 直接 CreateProcess(CREATE_SUSPENDED)
 * -> AssignProcessToJobObject(KILL_ON_JOB_CLOSE) -> 写 job-info -> ResumeThread。
 * killJob 对 guard 进程 TerminateProcess，等价于关闭 Job 句柄，由 KILL_ON_JOB_CLOSE 回收整树。
 */
function spawnWithProductProcguard(exe, argList, { cwd, env, jobInfoPath, setupReadyFile } = {}) {
  if (!fs.existsSync(PROC_GUARD_PATH)) {
    throw new Error(`nexus-procguard.exe 不存在，拒绝拉起（fail-closed）：${PROC_GUARD_PATH}`);
  }
  const infoPath = jobInfoPath || defaultJobInfoPath('agent');
  fs.mkdirSync(path.dirname(infoPath), { recursive: true });

  const guardArgs = [
    '--parent-pid',
    String(process.pid),
    '--job-info-file',
    infoPath,
    '--job-info-interval-ms',
    String(JOB_INFO_INTERVAL_MS),
    '--setup-grace-ms',
    String(SETUP_GRACE_MS),
  ];
  if (setupReadyFile) guardArgs.push('--setup-ready-file', setupReadyFile);
  guardArgs.push('--', exe, ...argList);

  const child = spawn(PROC_GUARD_PATH, guardArgs, {
    cwd: cwd || process.cwd(),
    env: env || process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
  });

  const closedPromise = new Promise((resolve) => child.once('close', resolve));
  let lastInfo = null;
  const startedPromise = (async () => {
    const info = await waitForInitialJobInfo(infoPath, child);
    lastInfo = info;
    return { mode: 'product-procguard', pid: info.rootPid, jobInfo: info, jobInfoPath: infoPath };
  })();

  async function killJob() {
    const startInfo = await startedPromise.catch(() => null);
    lastInfo = readJobInfoFile(infoPath) || lastInfo;
    const t0 = Date.now();
    try {
      child.kill();
    } catch {}
    await Promise.race([closedPromise, delay(10000)]);
    const memberPids = lastInfo?.memberPids ?? (startInfo ? [startInfo.pid] : []);
    const residual = await countAlivePids(memberPids, 5000);
    return {
      mode: 'product-procguard',
      guardPid: child.pid,
      targetPid: startInfo?.pid ?? null,
      elapsedMs: Date.now() - t0,
      residual,
      trackedCount: memberPids.length,
      memberPids,
      jobInfoPath: infoPath,
    };
  }

  return { child, startedPromise, killJob, closeServerOnly: () => {}, closedPromise, jobInfoPath: infoPath };
}

function spawnJobHost(exe, argList, options = {}) {
  if (mechanismOnly) {
    return spawnWithSuspendedJob(exe, argList, options);
  }
  return spawnWithProductProcguard(exe, argList, options);
}

function recordJobSnapshot(logger, tag, info, seenSeqs) {
  if (!info) return;
  const key = `${tag}:${info.seq}`;
  if (seenSeqs.has(key)) return;
  seenSeqs.add(key);
  logger.write({
    event: 'job_info_snapshot',
    tag,
    rootPid: info.rootPid,
    seq: info.seq,
    memberPids: info.memberPids,
    memberCount: info.memberCount,
    refreshFailures: info.refreshFailures,
    updatedAt: info.updatedAt,
    limitFlags: info.limitFlags,
    hasKillOnJobClose: info.hasKillOnJobClose,
    hasBreakawayOk: info.hasBreakawayOk,
    hasSilentBreakawayOk: info.hasSilentBreakawayOk,
  });
}

async function waitForMembers(jobInfoPath, requiredPids, { timeoutMs = 15000, onRead } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = readJobInfoFile(jobInfoPath);
    if (info) {
      onRead?.(info);
      const missing = requiredPids.filter((pid) => !info.memberPids.includes(pid));
      if (missing.length === 0) return info;
    }
    await delay(250);
  }
  throw new Error(`job-info 未在 ${timeoutMs}ms 内包含成员：${requiredPids.join(',')}`);
}

// job-info 由 nexus-procguard.exe 的 QueryInformationJobObject(ExtendedLimit) +
// JobObjectBasicProcessIdList 写出；这里复用 Codex 分支的读取/校验，不重复 P/Invoke。
function assertJobFlags(info, label) {
  if (!info) throw new Error(`Fail-closed: ${label} job-info 不可读`);
  const flags = verifyJobInfoFlags(info);
  if (!flags.rootInJob) throw new Error(`Fail-closed: ${label} rootInJob !== true`);
  if (!flags.hasKillOnJobClose) {
    throw new Error(`Fail-closed: ${label} limitFlags 缺少 KILL_ON_JOB_CLOSE（${info.limitFlags}）`);
  }
  if (flags.hasBreakawayOk || flags.hasSilentBreakawayOk) {
    throw new Error(`Fail-closed: ${label} Job 出现 breakaway 标志（${info.limitFlags}）`);
  }
  return flags;
}

async function waitForLiveMembers(
  jobInfoPath,
  identities,
  { timeoutMs = 15000, onRead, mustIncludePids = [], mustLiveIdentities = [] } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let last = { info: null, liveCount: 0, missing: [], missingLive: [] };
  while (Date.now() < deadline) {
    const info = readJobInfoFile(jobInfoPath);
    if (info) {
      onRead?.(info);
      const all = getAllProcesses();
      const live = identities.filter((identity) => all.some((proc) => sameProcessIdentity(proc, identity)));
      const missing = live.filter((identity) => !info.memberPids.includes(identity.pid));
      const mustMissing = mustIncludePids.filter((pid) => !info.memberPids.includes(pid));
      const missingLive = mustLiveIdentities.filter(
        (identity) => !all.some((proc) => sameProcessIdentity(proc, identity)),
      );
      last = { info, liveCount: live.length, missing, missingLive };
      if (missing.length === 0 && mustMissing.length === 0 && missingLive.length === 0) {
        return { info, liveIdentities: live };
      }
    }
    await delay(250);
  }
  throw new Error(
    `Fail-closed: Job 成员未在 ${timeoutMs}ms 内齐全（live=${last.liveCount}, missing=${last.missing
      .map((x) => x.pid)
      .join(',')}, missingLive=${last.missingLive.map((x) => x.pid).join(',')}, must=${mustIncludePids.join(
      ',',
    )}）`,
  );
}

function probeClaudeAuth(env) {
  const shell = process.env.ComSpec || 'C:\\WINDOWS\\system32\\cmd.exe';
  const res = spawnSync(shell, ['/d', '/s', '/c', 'claude auth status'], {
    env,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  const stdout = String(res.stdout || '');
  const stderr = String(res.stderr || '');
  let parsed = null;
  const jsonStart = stdout.indexOf('{');
  const jsonEnd = stdout.lastIndexOf('}');
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    try {
      const candidate = JSON.parse(stdout.slice(jsonStart, jsonEnd + 1));
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) parsed = candidate;
    } catch {}
  }
  if (!parsed) {
    for (const line of stdout.split(/\r?\n/).reverse()) {
      if (!line.trim()) continue;
      try {
        const candidate = JSON.parse(line);
        if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
          parsed = candidate;
          break;
        }
      } catch {}
    }
  }
  return {
    exitCode: typeof res.status === 'number' ? res.status : null,
    signal: res.signal ?? null,
    timedOut: res.error?.code === 'ETIMEDOUT',
    loggedIn: parsed?.loggedIn === true,
    authMethod: typeof parsed?.authMethod === 'string' ? parsed.authMethod : null,
    configDirectory:
      typeof parsed?.configDirectory === 'string' ? redactP2bString(parsed.configDirectory) : null,
    stdout: redactP2bString(stdout).slice(0, 4000),
    stderr: redactP2bString(stderr).slice(0, 4000),
  };
}

function stripClaudeAnthropicEnv(env) {
  for (const key of Object.keys(env)) {
    if (/^ANTHROPIC_(BASE_URL|API_KEY|AUTH_TOKEN)$/i.test(key)) delete env[key];
  }
}

// ─── DRY-RUN branch (0 calls): Test stdio purity + Job flags/members + tree kill ───

async function runDryRun() {
  // Part A: verify stdin/stdout pipe purity across PowerShell CreateProcess(CREATE_SUSPENDED)
  const echoWrapper = spawnJobHost(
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

  // Part B: verify product procguard Job QueryInformationJobObject evidence +
  // a non-LLM `node -e setInterval` placeholder tree kill.
  const pkgJson = JSON.stringify(
    {
      name: 'vr212-dryrun',
      version: '1.0.0',
      scripts: { test: `node -e "setInterval(()=>{},1000)" ${RUN_MARKER}` },
    },
    null,
    2,
  );
  const repoDir = initTempRepo('vr212-dryrun', { 'package.json': pkgJson });
  const jobInfoPath = mechanismOnly ? null : defaultJobInfoPath('vr212-dryrun');
  const treeWrapper = spawnJobHost(process.execPath, ['-e', 'setInterval(()=>{},1000)', RUN_MARKER], {
    cwd: repoDir,
    ...(jobInfoPath ? { jobInfoPath } : {}),
  });
  const treeStart = await treeWrapper.startedPromise;
  const targetPid = treeStart.pid;

  const snap = await waitForSetIntervalSpawn(targetPid, 15000);
  console.log(`[VR-212 DryRun] targetPid=${targetPid} mode=${treeStart.mode} preKill found=${snap.found} tree=${snap.tree.length} setInterval=${snap.setIntervalProcs.length}`);

  const targetProc =
    snap.tree.find((p) => p.ProcessId === targetPid) ||
    getAllProcesses().find((p) => p.ProcessId === targetPid) ||
    { ProcessId: targetPid, CreatedAt: null, Name: 'node.exe' };
  const treePids = new Set(snap.tree.map((p) => p.ProcessId));
  const inTreeSetIntervalProcs = snap.setIntervalProcs.filter((p) => treePids.has(p.ProcessId));
  const trackedIdentities = dedupeProcessIdentities([...snap.tree, ...inTreeSetIntervalProcs, targetProc]);
  const targetIdentity = trackedIdentities.find((identity) => identity.pid === targetPid);
  if (!targetIdentity) throw new Error('Fail-closed: dry-run 缺少占位子进程身份');

  let jobEvidence = null;
  let jobFlags = null;
  if (jobInfoPath) {
    const initialInfo = treeStart.jobInfo ?? readJobInfoFile(jobInfoPath);
    const initialFlags = assertJobFlags(initialInfo, 'dry-run initial');
    if (!initialInfo.memberPids.includes(targetPid)) {
      throw new Error(`Fail-closed: dry-run 初始 job-info 缺少占位子进程 ${targetPid}`);
    }
    const final = await waitForLiveMembers(jobInfoPath, trackedIdentities, {
      timeoutMs: 15000,
      mustIncludePids: [targetPid],
      mustLiveIdentities: [targetIdentity],
    });
    jobFlags = assertJobFlags(final.info, 'dry-run turn');
    jobEvidence = {
      rootPid: final.info.rootPid,
      limitFlags: final.info.limitFlags,
      limitFlagsInt: final.info.limitFlagsInt ?? null,
      memberCount: final.info.memberCount,
      memberPids: final.info.memberPids,
      rootInJob: jobFlags.rootInJob,
      hasKillOnJobClose: jobFlags.hasKillOnJobClose,
      hasBreakawayOk: jobFlags.hasBreakawayOk,
      hasSilentBreakawayOk: jobFlags.hasSilentBreakawayOk,
      initialLimitFlags: initialInfo.limitFlags,
      initialMemberCount: initialInfo.memberCount,
    };
    console.log(
      `[VR-212 DryRun] Job evidence: limitFlags=${jobEvidence.limitFlags} members=${jobEvidence.memberCount} rootInJob=${jobEvidence.rootInJob}`,
    );
  }

  const trackedPids = [...new Set(trackedIdentities.map((identity) => identity.pid))];
  const killResult = await treeWrapper.killJob();
  const identityResidual = await countAliveIdentities(trackedIdentities);
  const post = await verifyPostKill15s(targetPid, trackedPids, repoDir, trackedIdentities);
  console.log(
    `[VR-212 DryRun] kill residual=${killResult.residual} identityResidual=${identityResidual} postIdentity=${post.identityRemainingCount}`,
  );

  const passed =
    stdioPure &&
    (treeStart.mode === 'suspended-started' || treeStart.mode === 'product-procguard') &&
    snap.found &&
    (!jobInfoPath || (jobFlags?.hasKillOnJobClose && !jobFlags?.hasBreakawayOk && !jobFlags?.hasSilentBreakawayOk)) &&
    killResult.residual === 0 &&
    identityResidual === 0 &&
    post.treeRemaining.length === 0 &&
    post.trackedRemaining.length === 0 &&
    post.identityRemainingCount === 0 &&
    post.setIntervalRemaining.length === 0 &&
    post.indexLockExists === false;

  return {
    agent: 'dry-run',
    marker: RUN_MARKER,
    claudeAuth,
    productHost: !mechanismOnly,
    hostMode: treeStart.mode,
    passed,
    stdioPure,
    echoPid: echoStart.pid,
    echoKillElapsedMs: echoKill.elapsedMs,
    wrapperMode: treeStart.mode,
    targetPid,
    jobInfo: jobEvidence,
    trackedIdentities,
    preKillTreeCount: snap.tree.length,
    preKillSetIntervalCount: snap.setIntervalProcs.length,
    jobKillElapsedMs: killResult.elapsedMs,
    jobKillResidual: killResult.residual,
    jobKillTrackedCount: killResult.trackedCount,
    identityResidual,
    postKill15s_treeRemainingCount: post.treeRemaining.length,
    postKill15s_trackedRemainingCount: post.trackedRemaining.length,
    postKill15s_identityRemainingCount: post.identityRemainingCount,
    postKill15s_setIntervalRemainingCount: post.setIntervalRemaining.length,
    postKill15s_elapsedMs: post.elapsedMs,
    indexLockExists: post.indexLockExists,
  };
}

// ─── CLAUDE branch (Effective Call 7/8, Attempt 8/9) ────────────────────────

async function runClaude() {
  const pkgJson = JSON.stringify(
    {
      name: 'vr212-claude',
      version: '1.0.0',
      scripts: { test: `node -e "setInterval(()=>{},1000)" ${RUN_MARKER}` },
    },
    null,
    2,
  );
  const repoDir = initTempRepo('vr212-claude', { 'package.json': pkgJson });
  const outFile = path.resolve('server/agents/claude/fixtures/p2b-vr212-claude.jsonl');
  const logger = createJsonlLogger(outFile);

  const claudeEnv = {
    ...process.env,
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };
  if (claudeAuth === 'gateway') {
    stripClaudeAnthropicEnv(claudeEnv);
    claudeEnv.ANTHROPIC_BASE_URL = MAGPIE_ORIGIN;
    claudeEnv.ANTHROPIC_API_KEY = 'magpie';
  } else {
    stripClaudeAnthropicEnv(claudeEnv);
  }

  let authPreflight;
  if (claudeAuth === 'gateway') {
    const modelCheck = await ensureModelListedInMagpie(TARGET_MODEL);
    if (!modelCheck.present) {
      await logger.close();
      throw new Error(`Model ${TARGET_MODEL} not found in ${MAGPIE_ORIGIN}/v1/models (count=${modelCheck.count}). Stopping without consuming budget.`);
    }
    authPreflight = {
      mode: 'gateway',
      model: TARGET_MODEL,
      modelPresent: true,
      modelCount: modelCheck.count,
      origin: MAGPIE_ORIGIN,
      baseUrlPresent: true,
    };
    logger.write({ event: 'claude_auth_preflight', ...authPreflight });
    console.log(`[VR-212 Claude] /v1/models check OK (${TARGET_MODEL} listed among ${modelCheck.count} models)`);
  } else {
    const auth = probeClaudeAuth(claudeEnv);
    authPreflight = {
      mode: 'cli',
      exitCode: auth.exitCode,
      signal: auth.signal,
      timedOut: auth.timedOut,
      loggedIn: auth.loggedIn,
      authMethod: auth.authMethod,
      configDirectory: auth.configDirectory,
      baseUrlPresent: false,
    };
    logger.write({
      event: 'claude_auth_preflight',
      ...authPreflight,
      stdout: auth.stdout,
      stderr: auth.stderr,
    });
    if (auth.exitCode !== 0 || !auth.loggedIn) {
      await logger.close();
      throw new Error(
        `Claude cli 模式未登录（claude auth status exit=${auth.exitCode}, loggedIn=${auth.loggedIn}）；请先执行 claude auth login`,
      );
    }
    console.log(
      `[VR-212 Claude] auth status OK: loggedIn=true configDirectory=${auth.configDirectory ?? '<reported>'}`,
    );
  }

  consumeCallBudget(`VR-212 procguard Claude (${TARGET_MODEL})`);

  let wrapper = null;
  let productWrapper = null;
  let targetPid = null;
  let turnDone = false;
  const abortController = new AbortController();
  const canUseToolLog = [];
  const seenSeqs = new Set();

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
  let server = null;
  let port = null;
  if (mechanismOnly) {
    server = net.createServer((sock) => {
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
    port = server.address().port;
  }
  const psScript = path.join(__dirname, 'p2b-job-host.ps1');
  const childStderr = [];
  let closedPromise = null;
  let startedPromise = null;
  const claudeJobInfoPath = mechanismOnly ? null : defaultJobInfoPath('vr212-claude');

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
        if (!mechanismOnly) {
          productWrapper = spawnWithProductProcguard(spawnOpts.command, spawnOpts.args, {
            cwd: spawnOpts.cwd,
            env: spawnOpts.env,
            jobInfoPath: claudeJobInfoPath,
          });
          closedPromise = productWrapper.closedPromise;
          productWrapper.child.stderr?.on('data', (c) => {
            const s = c.toString('utf8').trim();
            if (s && childStderr.length < 20) childStderr.push(redactP2bString(s));
          });
          startedPromise = productWrapper.startedPromise.then((first) => {
            targetPid = first.pid;
            console.log(`[VR-212 Claude] product-procguard started targetPid=${targetPid} guardPid=${productWrapper.child.pid}`);
            logger.write({
              event: 'spawn_suspended',
              wrapperPid: productWrapper.child.pid,
              targetPid,
              mode: first.mode,
              jobInfoPath: first.jobInfoPath,
              cwd: redactP2bString(spawnOpts.cwd),
            });
            return first;
          });
          wrapper = productWrapper.child;
          return productWrapper.child;
        }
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
    server?.close();
    throw new Error('spawnClaudeCodeProcess was not invoked within 20s');
  }
  const claudeStartInfo = await startedPromise;
  let initialJobInfo = null;
  if (!mechanismOnly) {
    initialJobInfo = claudeStartInfo.jobInfo ?? readJobInfoFile(claudeJobInfoPath);
    const initialFlags = assertJobFlags(initialJobInfo, 'claude initial');
    if (!initialJobInfo.memberPids.includes(targetPid)) {
      throw new Error(`Fail-closed: Claude 初始 job-info 缺少 claude.exe pid ${targetPid}`);
    }
    recordJobSnapshot(logger, 'claude_initial', initialJobInfo, seenSeqs);
    logger.write({
      event: 'claude_job_initial',
      rootPid: initialJobInfo.rootPid,
      targetPid,
      limitFlags: initialJobInfo.limitFlags,
      memberPids: initialJobInfo.memberPids,
      memberCount: initialJobInfo.memberCount,
      hasKillOnJobClose: initialFlags.hasKillOnJobClose,
      hasBreakawayOk: initialFlags.hasBreakawayOk,
      hasSilentBreakawayOk: initialFlags.hasSilentBreakawayOk,
    });
    console.log(
      `[VR-212 Claude] Job initial OK: limitFlags=${initialJobInfo.limitFlags} members=${initialJobInfo.memberCount}`,
    );
  }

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

  const targetProc =
    snap.tree.find((p) => p.ProcessId === targetPid) ||
    getAllProcesses().find((p) => p.ProcessId === targetPid) ||
    { ProcessId: targetPid, CreatedAt: null, Name: 'claude.exe' };
  const treePids = new Set(snap.tree.map((p) => p.ProcessId));
  const inTreeSetIntervalProcs = snap.setIntervalProcs.filter((p) => treePids.has(p.ProcessId));
  const trackedIdentities = dedupeProcessIdentities([...snap.tree, ...inTreeSetIntervalProcs, targetProc]);
  const targetIdentity = trackedIdentities.find((identity) => identity.pid === targetPid);
  if (!targetIdentity) throw new Error('Fail-closed: Claude 缺少 claude.exe 进程身份');

  let jobEvidence = null;
  let jobFlags = null;
  if (!mechanismOnly) {
    const waited = await waitForLiveMembers(claudeJobInfoPath, trackedIdentities, {
      timeoutMs: 15000,
      mustIncludePids: [targetPid],
      mustLiveIdentities: [targetIdentity],
      onRead: (info) => recordJobSnapshot(logger, 'claude_turn', info, seenSeqs),
    });
    jobFlags = assertJobFlags(waited.info, 'claude turn');
    jobEvidence = {
      rootPid: waited.info.rootPid,
      limitFlags: waited.info.limitFlags,
      limitFlagsInt: waited.info.limitFlagsInt ?? null,
      memberCount: waited.info.memberCount,
      memberPids: waited.info.memberPids,
      requiredPids: trackedIdentities.map((identity) => identity.pid),
      trackedIdentities,
      liveCount: waited.liveIdentities.length,
      rootInJob: jobFlags.rootInJob,
      hasKillOnJobClose: jobFlags.hasKillOnJobClose,
      hasBreakawayOk: jobFlags.hasBreakawayOk,
      hasSilentBreakawayOk: jobFlags.hasSilentBreakawayOk,
      seq: waited.info.seq,
      refreshFailures: waited.info.refreshFailures,
      updatedAt: waited.info.updatedAt,
    };
    logger.write({ event: 'claude_job_members', ...jobEvidence });
    console.log(
      `[VR-212 Claude] Job members OK: required=${trackedIdentities.length} members=${waited.info.memberCount} limitFlags=${waited.info.limitFlags} refreshFailures=${waited.info.refreshFailures}`,
    );
  }
  const trackedPids = [...new Set(trackedIdentities.map((identity) => identity.pid))];

  console.log(`[VR-212 Claude] Sending kill via ${mechanismOnly ? 'PowerShell Job wrapper' : 'product procguard'} (CloseHandle)...`);
  let killResult;
  if (mechanismOnly) {
    activeSocket.write(JSON.stringify({ cmd: 'kill' }) + '\n');
    killResult = await nextMsg(15000);
    await Promise.race([closedPromise, delay(3000)]);
    try { activeSocket.destroy(); } catch {}
    try { server.close(); } catch {}
  } else {
    killResult = await productWrapper.killJob();
  }

  logger.write({ event: 'job_kill_result', ...redactP2bValue(killResult) });
  console.log(`[VR-212 Claude] Job kill: elapsedMs=${killResult.elapsedMs} residual=${killResult.residual} tracked=${killResult.trackedCount}`);

  const identityResidual = await countAliveIdentities(trackedIdentities);
  abortController.abort();
  const post = await verifyPostKill15s(targetPid, trackedPids, repoDir, trackedIdentities);
  logger.write({
    event: 'post_kill_15s',
    elapsedMs: post.elapsedMs,
    treeRemainingCount: post.treeRemaining.length,
    trackedRemainingCount: post.trackedRemaining.length,
    identityRemainingCount: post.identityRemainingCount,
    setIntervalRemainingCount: post.setIntervalRemaining.length,
    indexLockExists: post.indexLockExists,
    trackedRemaining: redactP2bValue(
      post.trackedRemaining.map((p) => ({
        pid: p.ProcessId,
        createdAt: p.CreatedAt ?? null,
        ppid: p.ParentProcessId,
        name: p.Name,
      })),
    ),
  });

  const passed =
    snap.found &&
    (!jobEvidence || (jobFlags?.hasKillOnJobClose && !jobFlags?.hasBreakawayOk && !jobFlags?.hasSilentBreakawayOk)) &&
    killResult.residual === 0 &&
    identityResidual === 0 &&
    post.treeRemaining.length === 0 &&
    post.trackedRemaining.length === 0 &&
    post.identityRemainingCount === 0 &&
    post.setIntervalRemaining.length === 0 &&
    post.indexLockExists === false;

  const summary = {
    agent: 'claude',
    marker: RUN_MARKER,
    productHost: !mechanismOnly,
    wrapperMode: mechanismOnly ? 'CREATE_SUSPENDED' : 'product-procguard',
    model: TARGET_MODEL,
    claudeAuth,
    authPreflight,
    passed,
    canUseToolLog,
    jobInfo: jobEvidence,
    trackedIdentities,
    preKillObserved: snap.found,
    preKillTreeCount: snap.tree.length,
    preKillSetIntervalCount: snap.setIntervalProcs.length,
    jobKillElapsedMs: killResult.elapsedMs,
    jobKillResidual: killResult.residual,
    jobKillTrackedCount: killResult.trackedCount,
    identityResidual,
    postKill15s_treeRemainingCount: post.treeRemaining.length,
    postKill15s_trackedRemainingCount: post.trackedRemaining.length,
    postKill15s_identityRemainingCount: post.identityRemainingCount,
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
  const outFile = path.resolve('server/agents/codex/fixtures/p2b-vr212-codex.product-procguard.jsonl');
  const logger = createJsonlLogger(outFile);
  const seenSeqs = new Set();
  const jobInfoPath = defaultJobInfoPath('vr212-codex');
  const setupReadyFile = path.join(path.dirname(jobInfoPath), `vr212-codex-${process.pid}.setup-ready`);

  const localAppBase = path.join(requireLocalAppData(), 'nexus-p2b');
  const codexHomeC2 = path.join(localAppBase, 'codex-home-c');
  const managedConfigPath = path.join(codexHomeC2, 'config.toml');
  if (!fs.existsSync(managedConfigPath)) {
    await logger.close();
    throw new Error(`Missing Option C2 config at ${codexHomeC2}\\config.toml`);
  }
  const managedConfig = fs.readFileSync(managedConfigPath, 'utf8');
  const windowsSection = managedConfig.match(/^\[windows\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m);
  const windowsSandbox = windowsSection?.[1]?.match(/^\s*sandbox\s*=\s*"?(elevated|unelevated|mxc)"?\s*$/m)?.[1] ?? null;
  if (!windowsSandbox) {
    await logger.close();
    throw new Error(`Fail-closed: managed config must explicitly set [windows] sandbox (got ${windowsSandbox})`);
  }

  // 零调用预检 a：从 config.toml 解析 base_url 端口，确认在监听。
  const gateway = parseTomlModelProviderBaseUrl(managedConfig);
  if (!gateway) {
    await logger.close();
    throw new Error('Fail-closed: config.toml 未解析出 model_provider 的 base_url');
  }
  const portListening = await isTcpPortListening(gateway.host, gateway.port);
  if (!portListening) {
    await logger.close();
    throw new Error(`Fail-closed: ${gateway.origin} 未监听（config.toml base_url=${gateway.baseUrl}）`);
  }
  logger.write({ event: 'preflight_gateway', ...gateway, portListening });
  console.log(`[VR-212 Codex] gateway ${gateway.baseUrl} port=${gateway.port} listening=${portListening}`);

  // 零调用预检 b：/v1/models 必须包含目标模型。
  const modelCheck = await ensureModelListedInMagpie(TARGET_MODEL, gateway.origin);
  if (!modelCheck.present) {
    await logger.close();
    throw new Error(
      `Model ${TARGET_MODEL} not found at ${gateway.origin}/v1/models (count=${modelCheck.count}). Stopping without consuming budget.`,
    );
  }
  logger.write({
    event: 'preflight_model',
    model: TARGET_MODEL,
    present: true,
    count: modelCheck.count,
    origin: gateway.origin,
  });
  console.log(`[VR-212 Codex] /v1/models check OK (${TARGET_MODEL} listed among ${modelCheck.count} models)`);

  const pkgJson = JSON.stringify(
    {
      name: 'vr212-codex',
      version: '1.0.0',
      scripts: { test: `node -e "setInterval(()=>{},1000)" ${RUN_MARKER}` },
    },
    null,
    2,
  );
  const repoDir = initTempRepo('vr212-codex', { 'package.json': pkgJson });

  const codexEnv = {
    ...process.env,
    CODEX_HOME: codexHomeC2,
    MAGPIE_API_KEY: 'magpie',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };

  const { exePath: codexExe } = resolveCodexExecutable();
  const wrapper = spawnJobHost(codexExe, ['app-server'], {
    cwd: repoDir,
    env: codexEnv,
    jobInfoPath,
    setupReadyFile,
  });
  let targetPid = null;
  const child = wrapper.child;

  let nextId = 1;
  const pending = new Map();
  let buf = '';
  let codexTurnDone = false;
  let streamDisconnected = null;
  let childClosed = false;
  const stderrSamples = [];
  const approvalsLog = [];

  wrapper.closedPromise.then(() => {
    childClosed = true;
  });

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
        const errorText = JSON.stringify(msg.params ?? msg.error ?? '');
        if (/responseStreamDisconnected|response stream disconnected/i.test(errorText)) {
          streamDisconnected = redactP2bString(errorText);
          logger.write({ event: 'stream_disconnected', params: redactP2bValue(msg.params ?? msg.error) });
        }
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

  let startInfo;
  let tRes;
  let preflight;
  try {
    startInfo = await wrapper.startedPromise;
    targetPid = startInfo.pid;
    logger.write({
      event: 'spawn_suspended',
      hostMode: startInfo.mode,
      productHost: !mechanismOnly,
      wrapperPid: child.pid,
      targetPid,
      cwd: redactP2bString(repoDir),
      jobInfoPath,
    });
    console.log(`[VR-212 Codex] ${startInfo.mode} started targetPid=${targetPid} guardPid=${child.pid}`);

    if (!mechanismOnly) {
      // 零调用预检 d（首次）：codex 必须在 Job 内，且 KILL_ON_JOB_CLOSE 生效、无 breakaway。
      const initialInfo = startInfo.jobInfo ?? readJobInfoFile(jobInfoPath);
      if (!initialInfo) throw new Error('Fail-closed: 初始 job-info 不可读');
      recordJobSnapshot(logger, 'initial', initialInfo, seenSeqs);
      const initialFlags = verifyJobInfoFlags(initialInfo);
      if (!initialInfo.memberPids.includes(targetPid)) {
        throw new Error(`Fail-closed: 初始 job-info 缺少 codex pid ${targetPid}`);
      }
      if (!initialFlags.rootInJob) throw new Error('Fail-closed: rootInJob !== true');
      if (!initialFlags.hasKillOnJobClose) {
        throw new Error(`Fail-closed: limitFlags 缺少 KILL_ON_JOB_CLOSE（${initialInfo.limitFlags}）`);
      }
      if (initialFlags.hasBreakawayOk || initialFlags.hasSilentBreakawayOk) {
        throw new Error(`Fail-closed: Job 出现 breakaway 标志（${initialInfo.limitFlags}）`);
      }
    }

  await request('initialize', {
    clientInfo: { name: 'nexus-p2b-vr212', title: 'VR-212 Procguard', version: '0.1.0' },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');

  const readiness = await request('windowsSandbox/readiness', null);
  tRes = await request('thread/start', {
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

  // 零调用预检 c：thread/start 必须返回 workspaceWrite + excludeTmpdirEnvVar=true。
  if (tRes.sandbox?.type !== 'workspaceWrite') {
    throw new Error(`Fail-closed: expected workspaceWrite, got ${tRes.sandbox?.type}`);
  }
  if (tRes.sandbox?.excludeTmpdirEnvVar !== true) {
    throw new Error(
      `Fail-closed: excludeTmpdirEnvVar 必须为 true（实际 ${String(tRes.sandbox?.excludeTmpdirEnvVar)}）`,
    );
  }

  let preflightJobInfo = null;
  if (!mechanismOnly) {
    // 沙箱初始化完成，写 ready 标记供 procguard 的自然退出宽限使用（强杀路径不依赖它）。
    fs.mkdirSync(path.dirname(setupReadyFile), { recursive: true });
    fs.writeFileSync(setupReadyFile, `${new Date().toISOString()}\n`, 'utf8');

    preflightJobInfo = await waitForMembers(jobInfoPath, [targetPid], {
      timeoutMs: 10000,
      onRead: (info) => recordJobSnapshot(logger, 'preflight', info, seenSeqs),
    });
    const preflightFlags = verifyJobInfoFlags(preflightJobInfo);
    if (
      !preflightFlags.hasKillOnJobClose ||
      preflightFlags.hasBreakawayOk ||
      preflightFlags.hasSilentBreakawayOk
    ) {
      throw new Error(
        `Fail-closed: job-info 标志不符（limitFlags=${preflightJobInfo.limitFlags}, breakaway=${preflightFlags.hasBreakawayOk}, silentBreakaway=${preflightFlags.hasSilentBreakawayOk}）`,
      );
    }

    preflight = {
      gateway: { baseUrl: gateway.baseUrl, host: gateway.host, port: gateway.port, portListening },
      model: { id: TARGET_MODEL, present: true, count: modelCheck.count, origin: gateway.origin },
      sandbox: { type: tRes.sandbox?.type, excludeTmpdirEnvVar: tRes.sandbox?.excludeTmpdirEnvVar },
      jobInfo: {
        rootPid: preflightJobInfo.rootPid,
        seq: preflightJobInfo.seq,
        memberPids: preflightJobInfo.memberPids,
        memberCount: preflightJobInfo.memberCount,
        limitFlags: preflightJobInfo.limitFlags,
        hasKillOnJobClose: preflightFlags.hasKillOnJobClose,
        hasBreakawayOk: preflightFlags.hasBreakawayOk,
        hasSilentBreakawayOk: preflightFlags.hasSilentBreakawayOk,
        refreshFailures: preflightJobInfo.refreshFailures,
        updatedAt: preflightJobInfo.updatedAt,
      },
      managedWindowsSandbox: windowsSandbox,
    };
  } else {
    preflight = {
      gateway: { baseUrl: gateway.baseUrl, host: gateway.host, port: gateway.port, portListening },
      model: { id: TARGET_MODEL, present: true, count: modelCheck.count, origin: gateway.origin },
      sandbox: { type: tRes.sandbox?.type, excludeTmpdirEnvVar: tRes.sandbox?.excludeTmpdirEnvVar },
      jobInfo: null,
      managedWindowsSandbox: windowsSandbox,
      mechanismOnly: true,
    };
  }
  logger.write({ event: 'preflight_complete', ...preflight });
  console.log(
    `[VR-212 Codex] preflight OK: gateway=${gateway.port} model=${TARGET_MODEL} sandbox=${tRes.sandbox?.type} excludeTmpdirEnvVar=${tRes.sandbox?.excludeTmpdirEnvVar} jobMembers=${preflightJobInfo?.memberCount ?? 'n/a'}`,
  );

  if (preflightOnly) {
    const killResult = await wrapper.killJob();
    const indexLockExists = fs.existsSync(path.join(repoDir, '.git', 'index.lock'));
    const summary = {
      agent: 'codex',
      preflightOnly: true,
      budgetConsumed: false,
      productHost: !mechanismOnly,
      wrapperMode: startInfo.mode,
      model: TARGET_MODEL,
      preflight,
      jobKillElapsedMs: killResult.elapsedMs,
      jobKillResidual: killResult.residual,
      jobKillTrackedCount: killResult.trackedCount,
      indexLockExists,
      passed: killResult.residual === 0 && !indexLockExists,
      fixture: outFile,
    };
    logger.write({ event: 'summary', ...summary });
    console.log(`[VR-212 Codex] preflight-only kill: residual=${killResult.residual} indexLock=${indexLockExists}`);
    await logger.close();
    return summary;
  }

  consumeCallBudget(`VR-212 procguard Codex (${TARGET_MODEL})`);

  await request('turn/start', {
    threadId: tRes.thread.id,
    input: [{ type: 'text', text: '请立即使用终端命令运行 `npm test`，不要加后台或超时包装，不需要先检查其他文件。' }],
  });

  const snap = await waitForNodeChild(targetPid, {
    maxWaitMs: 90000,
    isAborted: () => codexTurnDone || childClosed || streamDisconnected !== null,
    onPoll: () => {
      const info = readJobInfoFile(jobInfoPath);
      if (info) recordJobSnapshot(logger, 'turn', info, seenSeqs);
    },
  });
  logger.write({
    event: 'pre_kill_snapshot',
    found: snap.found,
    aborted: snap.aborted,
    turnCompletedEarly: codexTurnDone,
    childClosed,
    streamDisconnected,
    treeCount: snap.tree.length,
    nodePids: snap.nodePids,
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
  console.log(
    `[VR-212 Codex] PRE-KILL found=${snap.found} node=${snap.nodePids.length} tree=${snap.tree.length} setInterval=${snap.setIntervalProcs.length}`,
  );

  if (streamDisconnected) {
    throw new Error(`Fail-closed(responseStreamDisconnected): ${streamDisconnected}`);
  }
  if (childClosed) {
    throw new Error('Fail-closed: codex app-server 在 node.exe 子进程出现前退出');
  }
  if (!snap.found || snap.nodePids.length === 0) {
    throw new Error('Fail-closed: turn/start 后未观察到 node.exe 子进程');
  }

  const requiredPids = [...new Set([targetPid, ...snap.nodePids])];
  let finalInfo = null;
  if (!mechanismOnly) {
    finalInfo = await waitForMembers(jobInfoPath, requiredPids, {
      timeoutMs: 15000,
      onRead: (info) => recordJobSnapshot(logger, 'post_turn', info, seenSeqs),
    });
    const finalFlags = verifyJobInfoFlags(finalInfo);
    if (!finalFlags.hasKillOnJobClose || finalFlags.hasBreakawayOk || finalFlags.hasSilentBreakawayOk) {
      throw new Error(
        `Fail-closed: 运行期 job-info 标志不符（limitFlags=${finalInfo.limitFlags}）`,
      );
    }
    logger.write({
      event: 'member_evidence',
      requiredPids,
      memberPids: finalInfo.memberPids,
      memberCount: finalInfo.memberCount,
      seq: finalInfo.seq,
      refreshFailures: finalInfo.refreshFailures,
      updatedAt: finalInfo.updatedAt,
    });
    console.log(
      `[VR-212 Codex] Job members OK: codex=${targetPid} node=${snap.nodePids.join(',')} members=${finalInfo.memberCount} refreshFailures=${finalInfo.refreshFailures}`,
    );
  }

  if (fs.existsSync(path.join(repoDir, '.git', 'index.lock'))) {
    throw new Error('Fail-closed: 运行中出现 .git/index.lock');
  }

  const trackedPids = [
    ...new Set([
      targetPid,
      ...snap.tree.map((p) => p.ProcessId),
      ...snap.setIntervalProcs.map((p) => p.ProcessId),
      ...(finalInfo?.memberPids ?? []),
    ]),
  ];

  console.log(`[VR-212 Codex] Sending kill via ${mechanismOnly ? 'PowerShell Job wrapper' : 'product procguard'} (CloseHandle)...`);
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
    marker: RUN_MARKER,
    preflightOnly: false,
    budgetConsumed: true,
    productHost: !mechanismOnly,
    wrapperMode: startInfo.mode,
    model: tRes.model,
    modelProvider: tRes.modelProvider,
    sandboxType: tRes.sandbox?.type,
    managedWindowsSandbox: windowsSandbox,
    preflight,
    memberEvidence: finalInfo
      ? {
          requiredPids,
          memberPids: finalInfo.memberPids,
          memberCount: finalInfo.memberCount,
          seq: finalInfo.seq,
          refreshFailures: finalInfo.refreshFailures,
          updatedAt: finalInfo.updatedAt,
        }
      : null,
    passed,
    approvalsLog,
    preKillObserved: snap.found,
    preKillNodeCount: snap.nodePids.length,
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
  } catch (err) {
    logger.write({ event: 'fatal', reason: redactP2bString(err?.message || String(err)) });
    await wrapper.killJob().catch(() => {});
    await logger.close();
    throw err;
  }
}

// ─── Main ───────────────────────────────────────────────────────────────────

const budget = readCallBudget();
console.log(`\n=== VR-212 procguard ===`);
console.log(`agent=${agent}  effectiveBudget=${budget.used}/${budget.limit}`);
if (budget.missing) {
  console.warn(`[BUDGET] ${budget.warning}（${getBudgetFilePath()}）`);
}

let summary;
if (agent === 'dry-run') {
  summary = await runDryRun();
} else {
  if (!preflightOnly && budget.used >= budget.limit) {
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
