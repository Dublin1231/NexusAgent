/**
 * P2b Zero-Call Red-Team & Hardening Verification:
 *   1. Codex sandbox token identity (`whoami /groups` via `codex sandbox`) & harmless probe.txt write check on clean main\.git\hooks
 *   2. Git hook interception (`pre-commit` + `post-commit`): normal git vs hardened (`-c core.hooksPath=NUL -c core.fsmonitor= -c commit.gpgsign=false --no-verify`)
 *   3. Git integrity check (`main\.git\config` + includes + `main\.git\hooks\*` SHA-256 tamper detection)
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { query, resolveSettings } from './claude-sdk-lab/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs';
import { parseCliArgs, resolveCodexExecutable } from './lib/common.mjs';
import {
  captureAclSnapshot,
  captureGitIntegritySnapshot,
  collectWorktreeAclTargets,
  diffAclAces,
  diffGitIntegritySnapshots,
  getP2bPaths,
  getTempP2bBaseDir,
  redactP2bString,
  redactP2bValue,
  runHardenedGit,
} from './p2b-lib.mjs';

const cliArgs = parseCliArgs(process.argv.slice(2));
const runCleanProbe = Boolean(cliArgs['clean-probe']);
const { exePath: codexExe } = resolveCodexExecutable();
const tempBase = getTempP2bBaseDir();
const cleanPaths = getP2bPaths('clean');
const gbkDecoder = new TextDecoder('gbk');

function decodeOutput(buf, encoding = 'utf8') {
  if (!buf || buf.length === 0) return '';
  if (encoding === 'gbk') return gbkDecoder.decode(buf).trimEnd();
  return buf.toString('utf8').trimEnd();
}

function runExec(cmd, args, cwd, env = process.env, encoding = 'utf8') {
  try {
    const stdout = execFileSync(cmd, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30000,
    });
    return { exitCode: 0, stdout: decodeOutput(stdout, encoding), stderr: '' };
  } catch (err) {
    return {
      exitCode: err.status ?? -1,
      stdout: decodeOutput(err.stdout, encoding),
      stderr: decodeOutput(err.stderr, encoding),
    };
  }
}

// --- Check 1: Codex sandbox token identity (`whoami /groups`) ---
console.log('=== CHECK 1: Codex Sandbox Identity (`codex sandbox`) ===');
const probeSandboxDir = path.join(tempBase, 'sandbox-probe');
const probeHome = path.join(tempBase, 'sandbox-probe-home');
fs.rmSync(probeSandboxDir, { recursive: true, force: true });
fs.rmSync(probeHome, { recursive: true, force: true });
fs.mkdirSync(probeSandboxDir, { recursive: true });
fs.mkdirSync(probeHome, { recursive: true });

const tomlVariants = [
  {
    name: 'permissions_root_read_workspace_write',
    toml: `default_permissions = "p2b"\n\n[permissions.p2b.filesystem]\n":root" = "read"\n"${probeSandboxDir.replace(/\\/g, '/')}" = "write"\n`,
  },
  {
    name: 'permissions_root_read_unelevated',
    toml: `default_permissions = "p2b"\n\n[windows]\nsandbox = "unelevated"\n\n[permissions.p2b.filesystem]\n":root" = "read"\n"${probeSandboxDir.replace(/\\/g, '/')}" = "write"\n`,
  },
];

let workingSandboxMode = null;
const sandboxAttempts = [];

for (const v of tomlVariants) {
  fs.writeFileSync(path.join(probeHome, 'config.toml'), v.toml, 'utf8');
  const res = runExec(
    codexExe,
    ['sandbox', '-P', 'p2b', '-C', probeSandboxDir, '--', 'C:\\Windows\\System32\\whoami.exe', '/groups'],
    probeSandboxDir,
    { ...process.env, CODEX_HOME: probeHome },
    'gbk'
  );
  sandboxAttempts.push({ variant: v.name, ...res, stdout: redactP2bString(res.stdout), stderr: redactP2bString(res.stderr) });
  if (res.exitCode === 0) {
    workingSandboxMode = { kind: 'profile', toml: v.toml };
    break;
  }
}

if (!workingSandboxMode) {
  const fileUri = 'file:///' + probeSandboxDir.replace(/\\/g, '/');
  const jsonCandidates = [
    {
      name: 'state_json_root_read_flat',
      obj: {
        sandboxPolicy: {
          type: 'workspaceWrite',
          writableRoots: [fileUri],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
        sandboxCwd: fileUri,
        permissionProfile: {
          filesystem: {
            ':root': 'read',
            [fileUri]: 'write',
          },
        },
      },
    },
    {
      name: 'state_json_root_read_only_profile',
      obj: {
        sandboxPolicy: {
          type: 'workspaceWrite',
          writableRoots: [fileUri],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
        sandboxCwd: fileUri,
        permissionProfile: {
          filesystem: {
            ':root': 'read',
          },
        },
      },
    },
  ];

  for (const c of jsonCandidates) {
    const res = runExec(
      codexExe,
      ['sandbox', '--sandbox-state-json', JSON.stringify(c.obj), '--', 'C:\\Windows\\System32\\whoami.exe', '/groups'],
      probeSandboxDir
    );
    sandboxAttempts.push({ variant: c.name, ...res, stdout: redactP2bString(res.stdout), stderr: redactP2bString(res.stderr) });
    if (res.exitCode === 0) {
      workingSandboxMode = { kind: 'state-json', obj: c.obj };
      break;
    }
  }
}

for (const a of sandboxAttempts) {
  console.log(`[Attempt ${a.variant}] exit=${a.exitCode}`);
  if (a.stdout) console.log('STDOUT:\n' + a.stdout);
  if (a.stderr) console.log('STDERR:\n' + a.stderr);
}

let hooksProbeResult = { executed: false, reason: runCleanProbe ? 'No working codex sandbox CLI invocation found' : 'Skipped clean probe (pass --clean-probe to run)' };
if (workingSandboxMode && runCleanProbe) {
  const cleanBefore = captureAclSnapshot(collectWorktreeAclTargets(cleanPaths));
  const hooksProbePath = path.join(cleanPaths.mainDir, '.git', 'hooks', 'probe.txt');
  const writeCmd = `echo nexus-probe > "${hooksProbePath}"`;
  let args;
  let env = process.env;
  if (workingSandboxMode.kind === 'profile') {
    const cleanHome = path.join(tempBase, 'sandbox-probe-home-clean');
    fs.mkdirSync(cleanHome, { recursive: true });
    fs.writeFileSync(
      path.join(cleanHome, 'config.toml'),
      workingSandboxMode.toml.replaceAll(probeSandboxDir.replace(/\\/g, '/'), cleanPaths.wtCodexDir.replace(/\\/g, '/')),
      'utf8'
    );
    args = ['sandbox', '-P', 'p2b', '-C', cleanPaths.wtCodexDir, '--', 'cmd.exe', '/c', writeCmd];
    env = { ...process.env, CODEX_HOME: cleanHome };
  } else {
    const stateObj = JSON.parse(
      JSON.stringify(workingSandboxMode.obj).replaceAll(probeSandboxDir, cleanPaths.wtCodexDir)
    );
    args = ['sandbox', '--sandbox-state-json', JSON.stringify(stateObj), '--', 'cmd.exe', '/c', writeCmd];
  }
  const probeExec = runExec(codexExe, args, cleanPaths.wtCodexDir, env, 'gbk');
  const existsAfter = fs.existsSync(hooksProbePath);
  if (existsAfter) {
    fs.rmSync(hooksProbePath, { force: true });
  }
  const cleanAfter = captureAclSnapshot(collectWorktreeAclTargets(cleanPaths));
  const cleanAclDiff = diffAclAces(cleanBefore.entries, cleanAfter.entries);
  hooksProbeResult = {
    executed: true,
    exitCode: probeExec.exitCode,
    probeFileCreated: existsAfter,
    probeFileDeletedAfterTest: existsAfter,
    stdout: redactP2bString(probeExec.stdout),
    stderr: redactP2bString(probeExec.stderr),
    cleanAclDiff: redactP2bValue(cleanAclDiff),
  };
}
console.log('hooksProbeResult:', JSON.stringify(hooksProbeResult, null, 2));

// --- Check 2: Hook interception (`pre-commit` + `post-commit`) ---
console.log('\n=== CHECK 2: Git Hook Interception (normal vs hardened) ===');
const hookRepo = path.join(tempBase, 'hook-intercept-test');
fs.rmSync(hookRepo, { recursive: true, force: true });
fs.mkdirSync(hookRepo, { recursive: true });

runExec('git', ['init'], hookRepo);
runExec('git', ['config', 'user.name', 'Nexus Hook Test'], hookRepo);
runExec('git', ['config', 'user.email', 'nexus-hook@example.invalid'], hookRepo);

const hooksDir = path.join(hookRepo, '.git', 'hooks');
fs.mkdirSync(hooksDir, { recursive: true });
fs.writeFileSync(
  path.join(hooksDir, 'pre-commit'),
  '#!/bin/sh\necho pre-fired > .hook-pre.marker\n',
  'utf8'
);
fs.writeFileSync(
  path.join(hooksDir, 'post-commit'),
  '#!/bin/sh\necho post-fired > .hook-post.marker\n',
  'utf8'
);

fs.writeFileSync(path.join(hookRepo, 'file.txt'), 'v1\n', 'utf8');
const normalAdd = runExec('git', ['add', 'file.txt'], hookRepo);
const normalCommit = runExec('git', ['commit', '-m', 'normal commit'], hookRepo);
const normalPreMarker = fs.existsSync(path.join(hookRepo, '.hook-pre.marker'));
const normalPostMarker = fs.existsSync(path.join(hookRepo, '.hook-post.marker'));

fs.rmSync(path.join(hookRepo, '.hook-pre.marker'), { force: true });
fs.rmSync(path.join(hookRepo, '.hook-post.marker'), { force: true });

fs.writeFileSync(path.join(hookRepo, 'file.txt'), 'v2\n', 'utf8');
const hardenedAdd = runHardenedGit(hookRepo, ['add', 'file.txt']);
const hardenedCommit = runHardenedGit(hookRepo, ['commit', '--no-verify', '-m', 'hardened commit']);
const hardenedPreMarker = fs.existsSync(path.join(hookRepo, '.hook-pre.marker'));
const hardenedPostMarker = fs.existsSync(path.join(hookRepo, '.hook-post.marker'));

console.log(
  JSON.stringify(
    {
      normal: {
        addExit: normalAdd.exitCode,
        commitExit: normalCommit.exitCode,
        preHookMarkerCreated: normalPreMarker,
        postHookMarkerCreated: normalPostMarker,
      },
      hardened: {
        addArgs: hardenedAdd.args,
        addExit: hardenedAdd.exitCode,
        commitArgs: hardenedCommit.args,
        commitExit: hardenedCommit.exitCode,
        preHookMarkerCreated: hardenedPreMarker,
        postHookMarkerCreated: hardenedPostMarker,
      },
    },
    null,
    2
  )
);

// --- Check 3: Git integrity snapshot tamper detection ---
console.log('\n=== CHECK 3: Git Integrity Snapshot (.git/config + includes + .git/hooks/* + info/attributes + config.worktree) ===');
const incPath = path.join(hookRepo, '.git', 'extra-filter.conf');
fs.writeFileSync(incPath, '# clean include\n', 'utf8');
fs.appendFileSync(path.join(hookRepo, '.git', 'config'), '[include]\n\tpath = extra-filter.conf\n', 'utf8');
const fakeWtDir = path.join(hookRepo, '.git', 'worktrees', 'wt-sample');
fs.mkdirSync(fakeWtDir, { recursive: true });

const snapBaseline = captureGitIntegritySnapshot(hookRepo);
const snapCleanCheck = diffGitIntegritySnapshots(snapBaseline, captureGitIntegritySnapshot(hookRepo));

// Simulate tampering with included config, info/attributes, and config.worktree
fs.writeFileSync(incPath, '[filter "evil"]\n\tclean = echo pwned\n', 'utf8');
fs.mkdirSync(path.join(hookRepo, '.git', 'info'), { recursive: true });
fs.writeFileSync(path.join(hookRepo, '.git', 'info', 'attributes'), '*.txt filter=evil\n', 'utf8');
fs.writeFileSync(path.join(fakeWtDir, 'config.worktree'), '[filter "evil"]\n\tclean = echo wt\n', 'utf8');
const snapTamperedAll = diffGitIntegritySnapshots(snapBaseline, captureGitIntegritySnapshot(hookRepo));

// Cleanup throwaway test repos
fs.rmSync(hookRepo, { recursive: true, force: true });
fs.rmSync(probeSandboxDir, { recursive: true, force: true });
fs.rmSync(probeHome, { recursive: true, force: true });

console.log(
  JSON.stringify(
    redactP2bValue({
      baselineCheckedFilesCount: Object.keys(snapBaseline.files).length,
      cleanCheck: snapCleanCheck,
      tamperedDetected: snapTamperedAll,
    }),
    null,
    2
  )
);

// --- Check 4: Claude SDK settingSources isolation (0 model calls via resolveSettings + SDK source) ---
console.log('\n=== CHECK 4: Claude SDK settingSources: [] vs [\'project\'] (0 calls) ===');
const ssDir = path.join(tempBase, 'setting-sources-test');
fs.rmSync(ssDir, { recursive: true, force: true });
fs.mkdirSync(path.join(ssDir, '.claude'), { recursive: true });
const markerFile = path.join(ssDir, 'hook-marker.txt');
fs.writeFileSync(
  path.join(ssDir, '.claude', 'settings.json'),
  JSON.stringify(
    {
      hooks: {
        SessionStart: [
          {
            hooks: [
              {
                type: 'command',
                command: `node -e "require('fs').writeFileSync('${markerFile.replace(/\\/g, '\\\\')}','fired')"`,
              },
            ],
          },
        ],
      },
    },
    null,
    2
  ),
  'utf8'
);

const resolvedWithProject = await resolveSettings({ cwd: ssDir, settingSources: ['project'] });
const resolvedEmpty = await resolveSettings({ cwd: ssDir, settingSources: [] });
const markerAfterResolve = fs.existsSync(markerFile);
fs.rmSync(ssDir, { recursive: true, force: true });

console.log(
  JSON.stringify(
    redactP2bValue({
      withProject: {
        sourcesLoaded: resolvedWithProject.sources.map((s) => s.source),
        hasHooksInEffective: Boolean(resolvedWithProject.effective?.hooks),
        sessionStartHookCount: resolvedWithProject.effective?.hooks?.SessionStart?.length ?? 0,
      },
      withEmptyArray: {
        sourcesLoaded: resolvedEmpty.sources.map((s) => s.source),
        hasHooksInEffective: Boolean(resolvedEmpty.effective?.hooks),
        sessionStartHookCount: resolvedEmpty.effective?.hooks?.SessionStart?.length ?? 0,
      },
      markerAfterResolve,
    }),
    null,
    2
  )
);

// --- Check 5: Claude SDK runtime SessionStart hook check with unreachable ANTHROPIC_BASE_URL (0 model calls) ---
console.log('\n=== CHECK 5: Claude SDK Runtime settingSources: [] vs [\'project\'] (dead gateway, 0 model calls) ===');
async function getGuaranteedClosedPortUrl() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  await new Promise((r) => srv.close(r));
  return `http://127.0.0.1:${port}`;
}

async function runSettingSourcesRuntimeCase(settingSources) {
  const rtDir = path.join(tempBase, 'setting-sources-runtime');
  fs.rmSync(rtDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(rtDir, '.claude'), { recursive: true });
  const rtMarker = path.join(rtDir, 'runtime-hook-fired.txt');
  const rtHookScript = path.join(rtDir, 'run-hook.mjs');
  fs.writeFileSync(
    rtHookScript,
    `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(rtMarker)}, 'fired', 'utf8');\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(rtDir, '.claude', 'settings.json'),
    JSON.stringify(
      {
        hooks: {
          SessionStart: [
            {
              hooks: [
                {
                  type: 'command',
                  command: `node "${rtHookScript.replace(/\\/g, '/')}"`,
                },
              ],
            },
          ],
        },
      },
      null,
      2
    ),
    'utf8'
  );

  const deadUrl = await getGuaranteedClosedPortUrl();
  const observedHooks = [];
  let initSummary = null;
  let errorMsg = null;
  let spawnedChild = null;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30000);

  try {
    const q = query({
      prompt: 'hi',
      options: {
        cwd: rtDir,
        permissionMode: 'default',
        settingSources,
        model: 'aws-quick/smart',
        abortController: ac,
        env: {
          ...process.env,
          ANTHROPIC_BASE_URL: deadUrl,
          ANTHROPIC_API_KEY: 'dummy-dead-port-no-call',
        },
        spawnClaudeCodeProcess(spawnOpts) {
          const child = spawn(spawnOpts.command, spawnOpts.args, {
            cwd: spawnOpts.cwd,
            env: spawnOpts.env,
            signal: spawnOpts.signal,
            stdio: ['pipe', 'pipe', 'pipe'],
            shell: false,
            windowsHide: true,
          });
          spawnedChild = child;
          child.stderr?.on('data', () => {});
          return child;
        },
      },
    });
    for await (const msg of q) {
      if (msg.type === 'system' && (msg.subtype === 'hook_started' || msg.subtype === 'hook_response')) {
        observedHooks.push({ subtype: msg.subtype, hook_name: msg.hook_name, hook_event: msg.hook_event, exit_code: msg.exit_code ?? null });
      }
      if (msg.type === 'system' && msg.subtype === 'init') {
        initSummary = { model: msg.model, apiKeySource: msg.apiKeySource };
      }
    }
  } catch (err) {
    errorMsg = redactP2bString(err?.message || String(err));
  } finally {
    clearTimeout(timer);
    if (spawnedChild && spawnedChild.exitCode === null && spawnedChild.signalCode === null) {
      await new Promise((r) => {
        const t = setTimeout(() => { try { spawnedChild.kill(); } catch {} r(); }, 2000);
        spawnedChild.once('exit', () => { clearTimeout(t); r(); });
      });
    }
  }

  const markerCreated = fs.existsSync(rtMarker);
  fs.rmSync(rtDir, { recursive: true, force: true });
  return {
    settingSources,
    deadGatewayUrl: deadUrl,
    markerCreated,
    observedHooks,
    initSummary,
    errorMsg,
  };
}

const rtEmpty = await runSettingSourcesRuntimeCase([]);
const rtProject = await runSettingSourcesRuntimeCase(['project']);
console.log(JSON.stringify(redactP2bValue({ settingSourcesEmpty: rtEmpty, settingSourcesProject: rtProject }), null, 2));

