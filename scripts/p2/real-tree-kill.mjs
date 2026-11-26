import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { query } from './claude-sdk-lab/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs';
import {
  initTempRepo,
  parseCliArgs,
  redactString,
  resolveCodexExecutable,
} from './lib/common.mjs';

const args = parseCliArgs(process.argv.slice(2));
const target = args.target || 'codex'; // codex | claude

const pkgJson = JSON.stringify(
  {
    name: 'p2-tree-kill-test',
    version: '1.0.0',
    scripts: {
      test: 'node -e "setInterval(()=>{},1000)"',
    },
  },
  null,
  2
);

function getAllProcesses() {
  const ps =
    'Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine | ConvertTo-Json -Compress';
  const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  }).trim();
  if (!out) return [];
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function getTreeFromRoot(allProcs, rootPid) {
  const byId = new Map();
  const byParent = new Map();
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
    for (const ch of byParent.get(cur) || []) {
      queue.push(ch.ProcessId);
    }
  }
  return tree;
}

function findSetIntervalProcs(allProcs) {
  return allProcs.filter(
    (p) =>
      typeof p.CommandLine === 'string' &&
      p.CommandLine.includes('setInterval')
  );
}

function runTaskkill(pid) {
  const t0 = Date.now();
  try {
    const out = execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { exitCode: 0, elapsedMs: Date.now() - t0, output: out.trim() };
  } catch (err) {
    return {
      exitCode: err.status ?? 1,
      elapsedMs: Date.now() - t0,
      output: ((err.stdout || '') + '\n' + (err.stderr || '')).trim(),
    };
  }
}

async function waitForSetIntervalSpawn(rootPid, maxWaitMs = 75000, isTurnDone = () => false) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (isTurnDone()) {
      return { found: false, turnCompletedEarly: true, allProcs: getAllProcesses(), tree: [], setIntervalProcs: [] };
    }
    const all = getAllProcesses();
    const tree = getTreeFromRoot(all, rootPid);
    const setInt = findSetIntervalProcs(all);
    if (setInt.length > 0) {
      // Wait 500ms more so npm/cmd/node tree stabilizes
      await new Promise((r) => setTimeout(r, 500));
      const all2 = getAllProcesses();
      return {
        found: true,
        allProcs: all2,
        tree: getTreeFromRoot(all2, rootPid),
        setIntervalProcs: findSetIntervalProcs(all2),
      };
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { found: false, turnCompletedEarly: false, allProcs: getAllProcesses(), tree: [], setIntervalProcs: [] };
}

async function verifyPostKill15s(rootPid, trackedPids, repoDir) {
  const t0 = Date.now();
  let lastScan = null;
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
    if (treeRem.length === 0 && trackedRem.length === 0 && setIntRem.length === 0) {
      break;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  const indexLockExists = fs.existsSync(path.join(repoDir, '.git', 'index.lock'));
  // Safety cleanup in case anything leaked outside process tree
  for (const p of lastScan.setIntervalRemaining) {
    try {
      execFileSync('taskkill', ['/PID', String(p.ProcessId), '/T', '/F'], { stdio: 'ignore' });
    } catch {}
  }
  return { ...lastScan, indexLockExists };
}

if (target === 'codex') {
  const repoDir = initTempRepo('real-tree-codex', { 'package.json': pkgJson });
  const { exePath } = resolveCodexExecutable();
  const child = spawn(exePath, ['app-server'], {
    cwd: repoDir,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const rootPid = child.pid;
  console.log(`[real-tree-kill:codex] spawned pid=${rootPid} repo=${repoDir}`);

  let nextId = 1;
  const pending = new Map();
  let buf = '';
  let codexTurnDone = false;
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined && !msg.method) {
          const w = pending.get(msg.id);
          if (w) {
            pending.delete(msg.id);
            w.resolve(msg.result);
          }
        } else if (msg.id !== undefined && msg.method) {
          console.log(`[real-tree-kill:codex] auto-accept serverRequest ${msg.method}`);
          child.stdin.write(JSON.stringify({ id: msg.id, result: { decision: 'accept' } }) + '\n');
        } else if (msg.method === 'turn/started') {
          console.log(`[real-tree-kill:codex] turn/started`);
        } else if (msg.method === 'item/started') {
          console.log(`[real-tree-kill:codex] item/started type=${msg.params?.item?.type} cmd=${redactString(msg.params?.item?.command || '')}`);
        } else if (msg.method === 'item/completed') {
          const item = msg.params?.item;
          if (item?.type === 'agentMessage' || item?.type === 'commandExecution') {
            console.log(`[real-tree-kill:codex] item/completed type=${item.type} status=${item.status} text=${redactString((item.text || item.aggregatedOutput || '').slice(0, 200))}`);
          }
        } else if (msg.method === 'turn/completed' || msg.method === 'error') {
          if (msg.method === 'turn/completed') codexTurnDone = true;
          console.log(`[real-tree-kill:codex] ${msg.method}: ${redactString(JSON.stringify(msg.params).slice(0, 300))}`);
        }
      } catch {}
    }
  });
  child.stderr.on('data', () => {});

  const request = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, { resolve });
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });

  await request('initialize', {
    clientInfo: { name: 'nexus-p2', title: 'Tree Kill', version: '0.1.0' },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
  const tRes = await request('thread/start', {
    cwd: repoDir,
    sandbox: 'workspace-write',
    approvalPolicy: 'never',
  });
  const threadId = tRes.thread.id;
  await request('turn/start', {
    threadId,
    input: [{ type: 'text', text: '请立即使用终端命令运行 npm test，不需要先检查其他文件。' }],
  });

  const snap = await waitForSetIntervalSpawn(rootPid, 75000, () => codexTurnDone);
  if (!snap.found) {
    console.error(`[real-tree-kill:codex] Failed to observe npm test child process (turnCompletedEarly=${snap.turnCompletedEarly})`);
    runTaskkill(rootPid);
    process.exit(1);
  }

  console.log(`[real-tree-kill:codex] PRE-KILL tree under pid=${rootPid} (count=${snap.tree.length}):`);
  for (const p of snap.tree) {
    console.log(`  PID=${p.ProcessId} PPID=${p.ParentProcessId} Name=${p.Name}`);
  }
  console.log(`[real-tree-kill:codex] PRE-KILL matching setInterval procs (count=${snap.setIntervalProcs.length}):`);
  for (const p of snap.setIntervalProcs) {
    console.log(`  PID=${p.ProcessId} PPID=${p.ParentProcessId} Name=${p.Name} inTree=${snap.tree.some((t) => t.ProcessId === p.ProcessId)}`);
  }

  const trackedPids = [
    ...new Set([
      ...snap.tree.map((p) => p.ProcessId),
      ...snap.setIntervalProcs.map((p) => p.ProcessId),
    ]),
  ];
  const killRes = runTaskkill(rootPid);
  console.log('[real-tree-kill:codex] taskkill:', redactString(JSON.stringify(killRes)));

  const post = await verifyPostKill15s(rootPid, trackedPids, repoDir);
  console.log('[real-tree-kill:codex] POST-KILL within 15s:', redactString(JSON.stringify({
    elapsedMs: post.elapsedMs,
    treeRemainingCount: post.treeRemaining.length,
    trackedRemainingCount: post.trackedRemaining.length,
    setIntervalRemainingCount: post.setIntervalRemaining.length,
    trackedRemaining: post.trackedRemaining.map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, name: p.Name })),
    indexLockExists: post.indexLockExists,
  })));
} else if (target === 'claude') {
  const repoDir = initTempRepo('real-tree-claude', { 'package.json': pkgJson });
  let rootPid = null;
  const abortController = new AbortController();

  const q = query({
    prompt: '请立即使用 Bash 工具运行 `npm test`（不要加后台或超时包装，直接运行）。',
    options: {
      cwd: repoDir,
      permissionMode: 'default',
      abortController,
      spawnClaudeCodeProcess(spawnOpts) {
        const child = spawn(spawnOpts.command, spawnOpts.args, {
          cwd: spawnOpts.cwd,
          env: spawnOpts.env,
          signal: spawnOpts.signal,
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
        });
        rootPid = child.pid;
        child.stderr?.on('data', () => {});
        console.log(`[real-tree-kill:claude] spawned pid=${rootPid} repo=${repoDir}`);
        return child;
      },
      async canUseTool(toolName, input, opts) {
        console.log(`[real-tree-kill:claude] canUseTool auto-allow ${toolName}: ${redactString(JSON.stringify(input))}`);
        return { behavior: 'allow', updatedInput: input, toolUseID: opts?.toolUseID };
      },
    },
  });

  // Consume query asynchronously so it doesn't block
  const drainPromise = (async () => {
    try {
      for await (const msg of q) {
        if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
          for (const b of msg.message.content) {
            if (b.type === 'tool_use') console.log(`[real-tree-kill:claude] tool_use ${b.name}: ${redactString(JSON.stringify(b.input))}`);
            if (b.type === 'text') console.log(`[real-tree-kill:claude] text: ${redactString(b.text.slice(0, 200))}`);
          }
        } else if (msg.type === 'result') {
          console.log(`[real-tree-kill:claude] result: ${msg.subtype} is_error=${msg.is_error}`);
        }
      }
    } catch (err) {
      console.log(`[real-tree-kill:claude] stream ended/error: ${redactString(err?.message || String(err))}`);
    }
  })();

  // Wait for rootPid then wait for setInterval child
  const waitPidDeadline = Date.now() + 15000;
  while (!rootPid && Date.now() < waitPidDeadline) {
    await new Promise((r) => setTimeout(r, 100));
  }

  const snap = await waitForSetIntervalSpawn(rootPid, 45000);
  if (!snap.found) {
    console.error('[real-tree-kill:claude] Timed out waiting for npm test child process');
    if (rootPid) runTaskkill(rootPid);
    process.exit(1);
  }

  console.log(`[real-tree-kill:claude] PRE-KILL tree under pid=${rootPid} (count=${snap.tree.length}):`);
  for (const p of snap.tree) {
    console.log(`  PID=${p.ProcessId} PPID=${p.ParentProcessId} Name=${p.Name}`);
  }
  console.log(`[real-tree-kill:claude] PRE-KILL matching setInterval procs (count=${snap.setIntervalProcs.length}):`);
  for (const p of snap.setIntervalProcs) {
    console.log(`  PID=${p.ProcessId} PPID=${p.ParentProcessId} Name=${p.Name} inTree=${snap.tree.some((t) => t.ProcessId === p.ProcessId)}`);
  }

  const trackedPids = [
    ...new Set([
      ...snap.tree.map((p) => p.ProcessId),
      ...snap.setIntervalProcs.map((p) => p.ProcessId),
    ]),
  ];
  const killRes = runTaskkill(rootPid);
  console.log('[real-tree-kill:claude] taskkill:', redactString(JSON.stringify(killRes)));

  const post = await verifyPostKill15s(rootPid, trackedPids, repoDir);
  console.log('[real-tree-kill:claude] POST-KILL within 15s:', redactString(JSON.stringify({
    elapsedMs: post.elapsedMs,
    treeRemainingCount: post.treeRemaining.length,
    trackedRemainingCount: post.trackedRemaining.length,
    setIntervalRemainingCount: post.setIntervalRemaining.length,
    trackedRemaining: post.trackedRemaining.map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, name: p.Name })),
    indexLockExists: post.indexLockExists,
  })));
  await drainPromise;
} else {
  throw new Error(`Unknown target: ${target}`);
}
