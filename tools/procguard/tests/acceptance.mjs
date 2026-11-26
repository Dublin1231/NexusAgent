import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCodexExecutable } from '../../../scripts/p2/lib/common.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROCGUARD_DIR = path.resolve(__dirname, '..');
const REPO = path.resolve(PROCGUARD_DIR, '..', '..');
const PROCGUARD = path.join(PROCGUARD_DIR, 'bin', 'nexus-procguard.exe');
const FAKE_TREE = path.join(REPO, 'scripts', 'p2', 'fake-tree.mjs');

if (!fs.existsSync(PROCGUARD)) {
  console.error(
    `[acceptance] Missing ${PROCGUARD}.\n` +
      'Please run "node tools/procguard/build.mjs" first to generate nexus-procguard.exe.',
  );
  process.exit(1);
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function killPidForce(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    // Process may have already exited.
  }
}

function removeDirSafe(dirPath) {
  if (!dirPath) return;
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup for temporary test directories.
  }
}

function getWin32Processes() {
  const out = execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine | ConvertTo-Json -Compress',
    ],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  ).trim();
  if (!out) return [];
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function getTreeFromRoot(procs, rootPid) {
  const byParent = new Map();
  const byId = new Map();
  for (const p of procs) {
    byId.set(p.ProcessId, p);
    if (!byParent.has(p.ParentProcessId)) byParent.set(p.ParentProcessId, []);
    byParent.get(p.ParentProcessId).push(p);
  }
  const tree = [];
  const q = [rootPid];
  const seen = new Set();
  while (q.length > 0) {
    const cur = q.shift();
    if (seen.has(cur)) continue;
    seen.add(cur);
    if (byId.has(cur)) tree.push(byId.get(cur));
    for (const ch of byParent.get(cur) || []) q.push(ch.ProcessId);
  }
  return tree;
}

function extractCapabilitySids(icaclsOut) {
  const sids = new Set();
  if (!icaclsOut) return [];
  for (const m of icaclsOut.matchAll(/\bS-1-(?:15-3|5-21)-[0-9-]+(?=:|\s|$)/g)) {
    sids.add(m[0]);
  }
  return [...sids];
}

async function testBrokenParentAndTreeKill() {
  console.log('=== TEST 1: win-job-test fake-tree + parent PID kill ===');
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-be310-test1-'));
  const jobInfoFile = path.join(testDir, 'fake-tree-job.json');
  const readyFile = path.join(testDir, 'fake-tree-leaf.txt');
  let backend = null;

  try {
    const backendCode = `
      const { spawn } = require('node:child_process');
      const fs = require('node:fs');
      const guard = spawn(${JSON.stringify(PROCGUARD)}, [
        '--parent-pid', String(process.pid),
        '--job-info-file', ${JSON.stringify(jobInfoFile)},
        '--',
        process.execPath, ${JSON.stringify(FAKE_TREE)}
      ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      guard.stdout.on('data', (d) => fs.appendFileSync(${JSON.stringify(readyFile)}, d.toString()));
      setInterval(() => {}, 10000);
    `;
    backend = spawn(process.execPath, ['-e', backendCode], {
      cwd: REPO,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (fs.existsSync(readyFile) && fs.readFileSync(readyFile, 'utf8').includes('leaf-node')) {
        break;
      }
      await delay(100);
    }
    await delay(300);

    if (!fs.existsSync(jobInfoFile) || !fs.existsSync(readyFile)) {
      throw new Error('Timed out waiting for fake-tree jobInfo or leaf-node output');
    }

    const jobInfo = JSON.parse(fs.readFileSync(jobInfoFile, 'utf8'));
    const leafLine = fs
      .readFileSync(readyFile, 'utf8')
      .split(/\r?\n/)
      .find((l) => l.includes('leaf-node'));
    if (!leafLine) {
      throw new Error('leaf-node marker line missing in fake-tree output');
    }
    const leafInfo = JSON.parse(leafLine);

    const beforeProcs = getWin32Processes();
    const treeBefore = getTreeFromRoot(beforeProcs, jobInfo.rootPid);
    console.log('Backend PID:', backend.pid);
    console.log('JobInfo:', JSON.stringify(jobInfo));
    console.log('Tree BEFORE killing backend parent (count=' + treeBefore.length + '):');
    for (const p of treeBefore) {
      console.log(`  PID=${p.ProcessId} PPID=${p.ParentProcessId} Name=${p.Name}`);
    }

    const trackedPids = [
      ...new Set([
        jobInfo.rootPid,
        leafInfo.pid,
        leafInfo.ppid,
        leafInfo.pingPid,
        ...treeBefore.map((p) => p.ProcessId),
      ]),
    ];

    const t0 = Date.now();
    execFileSync('taskkill', ['/PID', String(backend.pid), '/F'], { stdio: 'pipe' });

    let remaining = [];
    while (Date.now() - t0 < 5000) {
      const nowProcs = getWin32Processes();
      remaining = nowProcs.filter((p) => trackedPids.includes(p.ProcessId));
      if (remaining.length === 0) break;
      await delay(50);
    }
    const elapsed = Date.now() - t0;
    console.log(`After killing backend parent: elapsedMs=${elapsed} remaining=${remaining.length}`);
    if (remaining.length > 0) {
      for (const p of remaining) killPidForce(p.ProcessId);
      console.error('LEAKED:', remaining);
      return false;
    }
    return true;
  } catch (err) {
    console.error('TEST 1 FAILED:', err);
    return false;
  } finally {
    killPidForce(backend?.pid);
    removeDirSafe(testDir);
  }
}

async function testBrokenPpidChain() {
  console.log('\n=== TEST 2: Intermediate process exit (broken PPID chain) + parent kill ===');
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-be310-test2-'));
  const marker = `NEXUS_BROKEN_PPID_${Date.now()}`;
  const leafPidFile = path.join(testDir, 'broken-leaf.pid');
  const interPidFile = path.join(testDir, 'broken-inter.pid');
  const jobInfoFile = path.join(testDir, 'broken-job.json');
  const rootScript = path.join(testDir, 'broken-root.mjs');
  const interScript = path.join(testDir, 'broken-inter.mjs');

  let backend = null;
  let guard = null;
  let leafPid = null;

  try {
    // root (stays alive) -> intermediate (spawns leaf and exits -> breaks PPID chain!) -> leaf (setInterval)
    fs.writeFileSync(
      interScript,
      `
      import { spawn } from 'node:child_process';
      import fs from 'node:fs';
      fs.writeFileSync(${JSON.stringify(interPidFile)}, String(process.pid));
      const leaf = spawn(process.execPath, ['-e', "/* ${marker} */ setInterval(()=>{},1000)"], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      fs.writeFileSync(${JSON.stringify(leafPidFile)}, String(leaf.pid));
      leaf.unref();
      setTimeout(() => process.exit(0), 100);
      `,
      'utf8',
    );

    fs.writeFileSync(
      rootScript,
      `
      import { spawn } from 'node:child_process';
      spawn(process.execPath, [${JSON.stringify(interScript)}], {
        stdio: 'ignore',
        windowsHide: true,
      });
      setInterval(() => {}, 10000);
      `,
      'utf8',
    );

    backend = spawn(process.execPath, ['-e', 'setInterval(()=>{},10000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    guard = spawn(
      PROCGUARD,
      ['--parent-pid', String(backend.pid), '--job-info-file', jobInfoFile, '--', process.execPath, rootScript],
      { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );

    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && !fs.existsSync(leafPidFile)) {
      await delay(50);
    }
    await delay(400); // wait for intermediate process to exit and break PPID chain!

    if (!fs.existsSync(interPidFile) || !fs.existsSync(leafPidFile) || !fs.existsSync(jobInfoFile)) {
      throw new Error('Timed out waiting for broken-PPID test files');
    }

    const interPid = Number(fs.readFileSync(interPidFile, 'utf8').trim());
    leafPid = Number(fs.readFileSync(leafPidFile, 'utf8').trim());
    const jobInfo = JSON.parse(fs.readFileSync(jobInfoFile, 'utf8'));
    const procsBefore = getWin32Processes();
    const interAliveBefore = procsBefore.some((p) => p.ProcessId === interPid);
    const leafBefore = procsBefore.find((p) => p.ProcessId === leafPid);
    const ppidTreeBefore = getTreeFromRoot(procsBefore, jobInfo.rootPid);
    const leafInPpidTree = ppidTreeBefore.some((p) => p.ProcessId === leafPid);

    console.log('JobInfo:', JSON.stringify(jobInfo));
    console.log(`Intermediate PID=${interPid} aliveBefore=${interAliveBefore}`);
    console.log(`Leaf PID=${leafPid} aliveBefore=${Boolean(leafBefore)} inPpidTree=${leafInPpidTree}`);

    const t0 = Date.now();
    execFileSync('taskkill', ['/PID', String(backend.pid), '/F'], { stdio: 'pipe' });
    await new Promise((r) => guard.once('close', r));

    let leafRemaining = [];
    while (Date.now() - t0 < 5000) {
      const procsAfter = getWin32Processes();
      leafRemaining = procsAfter.filter(
        (p) =>
          p.ProcessId === jobInfo.rootPid ||
          p.ProcessId === leafPid ||
          (typeof p.CommandLine === 'string' && p.CommandLine.includes(marker)),
      );
      if (leafRemaining.length === 0) break;
      await delay(50);
    }
    console.log(`After backend parent kill: elapsedMs=${Date.now() - t0} remaining=${leafRemaining.length}`);
    if (interAliveBefore || !leafBefore || leafInPpidTree || leafRemaining.length > 0) {
      for (const p of leafRemaining) killPidForce(p.ProcessId);
      console.error('FAILED broken-PPID test');
      return false;
    }
    return true;
  } catch (err) {
    console.error('TEST 2 FAILED:', err);
    return false;
  } finally {
    killPidForce(leafPid);
    killPidForce(guard?.pid);
    killPidForce(backend?.pid);
    removeDirSafe(testDir);
  }
}

async function testRealCodexSandboxAndAppServer() {
  console.log('\n=== TEST 3: Real codex.exe sandbox ACL + app-server inside nexus-procguard (0 LLM calls) ===');
  let codexExe;
  try {
    ({ exePath: codexExe } = resolveCodexExecutable());
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.log(`SKIP TEST 3: codex executable not found (${reason})`);
    return true;
  }

  // Per BE-310 rework contract: create the workspace under os.tmpdir() and leave it (and its capability SID)
  // uncleaned so BE-310b can use it as a real cleanup sample.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-procguard-codex-test-'));
  const runTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-be310-test3-run-'));
  const codexHome = path.join(base, 'codex-home');
  const ws = path.join(base, 'ws');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(ws, { recursive: true });

  let appChild = null;
  let crashBackend = null;
  let crashRootPid = null;

  try {
    fs.writeFileSync(
      path.join(codexHome, 'config.toml'),
      [
        'default_permissions = "p2b"',
        '',
        '[windows]',
        'sandbox = "unelevated"',
        '',
        '[sandbox_workspace_write]',
        'exclude_tmpdir_env_var = true',
        '',
        '[permissions.p2b.filesystem]',
        '":root" = "read"',
        `"${ws.replace(/\\/g, '/')}" = "write"`,
        '',
      ].join('\n'),
      'utf8',
    );

    // 3A: Real codex sandbox (writes capability SID ACL onto ws & executes inside nested Job)
    const jobInfoSandbox = path.join(runTempDir, 'codex-sandbox-job.json');
    const sandboxOut = execFileSync(
      PROCGUARD,
      [
        '--parent-pid',
        String(process.pid),
        '--job-info-file',
        jobInfoSandbox,
        '--',
        codexExe,
        'sandbox',
        '-P',
        'p2b',
        '-C',
        ws,
        '--',
        'cmd.exe',
        '/c',
        'echo PROCGUARD_CODEX_OK > sandbox-out.txt && type sandbox-out.txt',
      ],
      { cwd: ws, env: { ...process.env, CODEX_HOME: codexHome }, encoding: 'utf8' },
    );
    console.log('codex sandbox stdout:', JSON.stringify(sandboxOut.trim()));
    console.log('codex sandbox jobInfo:', fs.readFileSync(jobInfoSandbox, 'utf8').trim());

    // 3B: Real codex app-server (initialize -> windowsSandbox/readiness -> thread/start) with setup-ready-file
    const readyFile = path.join(runTempDir, 'codex-appserver.ready');
    const jobInfoApp = path.join(runTempDir, 'codex-appserver-job.json');
    appChild = spawn(
      PROCGUARD,
      [
        '--parent-pid',
        String(process.pid),
        '--setup-grace-ms',
        '15000',
        '--setup-ready-file',
        readyFile,
        '--job-info-file',
        jobInfoApp,
        '--',
        codexExe,
        'app-server',
      ],
      {
        cwd: ws,
        env: { ...process.env, CODEX_HOME: codexHome },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    let buf = '';
    let nextId = 1;
    const pending = new Map();
    appChild.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const l of lines) {
        if (!l.trim()) continue;
        const msg = JSON.parse(l);
        if (msg.id !== undefined && !msg.method && pending.has(msg.id)) {
          const w = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) w.reject(new Error(JSON.stringify(msg.error)));
          else w.resolve(msg.result);
        }
      }
    });
    const req = (method, params) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        appChild.stdin.write(JSON.stringify({ id, method, params }) + '\n');
      });

    const initRes = await req('initialize', {
      clientInfo: { name: 'nexus-procguard-check', title: 'Procguard Check', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    appChild.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    const readiness = await req('windowsSandbox/readiness', null);
    const tRes = await req('thread/start', {
      cwd: ws,
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });
    fs.writeFileSync(readyFile, 'ready\n', 'utf8');
    console.log('app-server userAgent:', initRes.userAgent);
    console.log('windowsSandbox/readiness:', JSON.stringify(readiness));
    console.log('thread/start sandbox:', JSON.stringify(tRes.sandbox));
    console.log('app-server jobInfo:', fs.readFileSync(jobInfoApp, 'utf8').trim());

    appChild.stdin.end();
    const appExit = await new Promise((r) => appChild.once('close', r));
    console.log('app-server exit code:', appExit);
    if (appExit !== 0) {
      throw new Error(`app-server exited with non-zero code ${appExit}`);
    }

    // 3C: Real codex app-server where parent dies DURING startup before setup-ready-file is created
    const readyFileCrash = path.join(runTempDir, 'codex-crash.ready');
    const crashOutFile = path.join(runTempDir, 'codex-crash-stdout.txt');
    const crashJobInfo = path.join(runTempDir, 'codex-crash-job.json');
    const crashBackendCode = `
      const { spawn } = require('node:child_process');
      const fs = require('node:fs');
      const guard = spawn(${JSON.stringify(PROCGUARD)}, [
        '--parent-pid', String(process.pid),
        '--setup-grace-ms', '5000',
        '--setup-ready-file', ${JSON.stringify(readyFileCrash)},
        '--job-info-file', ${JSON.stringify(crashJobInfo)},
        '--',
        ${JSON.stringify(codexExe)}, 'app-server'
      ], {
        cwd: ${JSON.stringify(ws)},
        env: { ...process.env, CODEX_HOME: ${JSON.stringify(codexHome)} },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
      guard.stdout.on('data', (d) => fs.appendFileSync(${JSON.stringify(crashOutFile)}, d.toString()));
      guard.stdin.write(JSON.stringify({
        id: 1,
        method: 'initialize',
        params: { clientInfo: { name: 'crash-probe', title: 'Crash Probe', version: '0.1.0' }, capabilities: { experimentalApi: true } }
      }) + '\\n');
      setInterval(() => {}, 10000);
    `;
    crashBackend = spawn(process.execPath, ['-e', crashBackendCode], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const waitInfo = Date.now() + 8000;
    while (Date.now() < waitInfo && !fs.existsSync(crashJobInfo)) {
      await delay(50);
    }
    if (!fs.existsSync(crashJobInfo)) {
      throw new Error('Timed out waiting for crashJobInfo');
    }
    await delay(250);
    const crashInfoObj = JSON.parse(fs.readFileSync(crashJobInfo, 'utf8'));
    crashRootPid = crashInfoObj.rootPid;
    execFileSync('taskkill', ['/PID', String(crashBackend.pid), '/F'], { stdio: 'pipe' });
    await delay(800);
    const procsPostCrash = getWin32Processes();
    const codexLeaked = procsPostCrash.filter((p) => p.ProcessId === crashRootPid);
    console.log('3C mid-setup parent kill: codex rootPid=' + crashRootPid + ' remaining=' + codexLeaked.length);
    if (codexLeaked.length > 0) {
      console.error('LEAKED codex rootPid after mid-setup parent kill!');
      return false;
    }

    const icaclsOut = execFileSync('icacls', [ws], { encoding: 'utf8' }).trim();
    const sddlOut = execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `(Get-Acl -LiteralPath '${ws.replace(/'/g, "''")}').Sddl`],
      { encoding: 'utf8' },
    ).trim();
    const sids = extractCapabilitySids(icaclsOut);

    console.log('Retained ws (cleanup owned by BE-310b):', ws);
    console.log('New capability/sandbox SID(s):', sids.length > 0 ? sids.join(', ') : '(none detected)');
    console.log('icacls ws:\n' + icaclsOut);
    console.log('SDDL ws:\n' + sddlOut);

    const sandboxLogDir = path.join(codexHome, '.sandbox');
    if (fs.existsSync(sandboxLogDir)) {
      for (const f of fs.readdirSync(sandboxLogDir)) {
        console.log(`--- ${f} ---`);
        console.log(fs.readFileSync(path.join(sandboxLogDir, f), 'utf8').trim());
      }
    }

    return true;
  } catch (err) {
    console.error('TEST 3 FAILED:', err);
    return false;
  } finally {
    killPidForce(appChild?.pid);
    killPidForce(crashBackend?.pid);
    killPidForce(crashRootPid);
    removeDirSafe(runTempDir);
  }
}

const results = [
  await testBrokenParentAndTreeKill(),
  await testBrokenPpidChain(),
  await testRealCodexSandboxAndAppServer(),
];

if (results.some((ok) => !ok)) {
  process.exitCode = 1;
}
