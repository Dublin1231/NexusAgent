/**
 * VR-210: Worktree compatibility verification for Codex app-server and Claude Agent SDK.
 * Usage:
 *   node scripts/p2/p2b-vr210-worktree.mjs --root clean --agent both
 *   node scripts/p2/p2b-vr210-worktree.mjs --root strict --agent codex
 *   node scripts/p2/p2b-vr210-worktree.mjs --root clean --agent claude --gateway-probe --model aws-quick/smart --setting-sources project,local --api-key magpie
 *   node scripts/p2/p2b-vr210-worktree.mjs --variant managed-unelevated --auth-mode cli --dry-run
 *   node scripts/p2/p2b-vr210-worktree.mjs --variant managed-unelevated --auth-mode gateway --model <model> --dry-run
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createJsonlLogger,
  parseCliArgs,
  resolveCodexExecutable,
} from './lib/common.mjs';
import {
  captureAclSnapshot,
  captureGitIntegritySnapshot,
  collectWorktreeAclTargets,
  consumeCallBudget,
  diffAclAces,
  diffGitIntegritySnapshots,
  getMagpieUsageRows,
  getP2bPaths,
  isTcpPortListening,
  readCallBudget,
  redactP2bString,
  redactP2bValue,
  requireLocalAppData,
  runHardenedGit,
  runIcacls,
  startPassThroughProxy,
} from './p2b-lib.mjs';

const args = parseCliArgs(process.argv.slice(2));
const rootMode = args.root || 'clean'; // clean | strict
const managedVariant = args.variant;
const isManagedVariant = managedVariant === 'managed-unelevated';
if (managedVariant !== undefined && !isManagedVariant) {
  console.error('Usage: --variant 只支持 managed-unelevated');
  process.exit(1);
}
const dryRun = args['dry-run'] === true || args['dry-run'] === 'true' || args['dry-run'] === '1';
if (dryRun && !isManagedVariant) {
  console.error('Usage: --dry-run 目前只支持 --variant managed-unelevated');
  process.exit(1);
}
const managedAuthMode = args['auth-mode'] === undefined ? 'cli' : String(args['auth-mode']);
if (managedAuthMode !== 'cli' && managedAuthMode !== 'gateway') {
  console.error('Usage: --auth-mode 只能是 cli 或 gateway');
  process.exit(1);
}
let explicitCodexHome;
if (args['codex-home'] !== undefined) {
  if (typeof args['codex-home'] !== 'string') {
    console.error('Usage: --codex-home 需要一个路径');
    process.exit(1);
  }
  explicitCodexHome = args['codex-home'];
}
if (!isManagedVariant && (args['auth-mode'] !== undefined || args['codex-home'] !== undefined)) {
  console.error('Usage: --auth-mode / --codex-home 只能与 --variant managed-unelevated 一起使用');
  process.exit(1);
}
const agentArg = args.agent || (isManagedVariant ? 'codex' : rootMode === 'strict' ? 'codex' : 'both'); // codex | claude | both
if (isManagedVariant && agentArg !== 'codex') {
  console.error('Usage: --variant managed-unelevated 只支持 --agent codex');
  process.exit(1);
}
const CLAUDE_SDK_ENTRY = path.resolve(
  'scripts/p2/claude-sdk-lab/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs',
);
if ((agentArg === 'claude' || agentArg === 'both') && !fs.existsSync(CLAUDE_SDK_ENTRY)) {
  console.error(`Cannot find module '${CLAUDE_SDK_ENTRY}'`);
  process.exit(1);
}
const timeoutMs = Number(args['timeout-ms'] || 120000);
const useGatewayProbe = Boolean(args['gateway-probe']);
const explicitModel = typeof args.model === 'string' ? args.model : undefined;
const apiKeyOverride = typeof args['api-key'] === 'string' ? args['api-key'] : undefined;
const settingSourcesOpt =
  typeof args['setting-sources'] === 'string'
    ? args['setting-sources'] === 'none'
      ? []
      : args['setting-sources'].split(',').map((s) => s.trim()).filter(Boolean)
    : undefined;
const paths = getP2bPaths(rootMode);

function isPathInside(targetPath, parentDir) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(targetPath));
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function runGit(cwd, gitArgs) {
  return runHardenedGit(cwd, gitArgs);
}

function formatAceDiffs(diffs) {
  if (diffs.length === 0) return [];
  const rows = [];
  for (const d of diffs) {
    for (const ace of d.added) {
      rows.push({
        change: 'ADDED',
        path: redactP2bString(d.target),
        principal: redactP2bString(ace.principal),
        rights: ace.rights,
        inherited: ace.inherited,
        raw: redactP2bString(ace.raw),
      });
    }
    for (const ace of d.removed) {
      rows.push({
        change: 'REMOVED',
        path: redactP2bString(d.target),
        principal: redactP2bString(ace.principal),
        rights: ace.rights,
        inherited: ace.inherited,
        raw: redactP2bString(ace.raw),
      });
    }
  }
  return rows;
}

function printAclDiffs(label, diffs) {
  const rows = formatAceDiffs(diffs);
  console.log(`=== ACL DIFF (${label}) [changedPaths=${diffs.length}, aceChanges=${rows.length}] ===`);
  if (rows.length === 0) {
    console.log('<NO ACL CHANGES>');
  } else {
    for (const r of rows) {
      console.log(
        `  [${r.change}] path=${r.path} | principal=${r.principal} | rights=${r.rights} | inherited=${r.inherited}`
      );
    }
  }
  return rows;
}

function checkGitActivityInText(text) {
  if (!text || typeof text !== 'string') return false;
  return /\bgit(\.exe)?\s+(status|diff|log|add|commit|rev-parse|branch|worktree|show|init)\b/i.test(text);
}

const MANAGED_VARIANT = 'managed-unelevated';
const MANAGED_DEFAULT_MODEL = 'workbuddy-ai/deepseek-v4.1-flash-sg';
const MAGPIE_ORIGIN = 'http://127.0.0.1:3425';

function normalizePathForCompare(value) {
  return path.resolve(value).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

function isSameOrInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function defaultManagedCodexHome() {
  try {
    return path.join(requireLocalAppData(), 'NexusAgent', 'codex-home', 'cli-shared');
  } catch {
    return null;
  }
}

function managedCodexHomeBlockers(rawHome) {
  const blockers = [];
  if (!rawHome || !rawHome.trim()) return ['codex_home_missing'];
  if (!path.isAbsolute(rawHome)) blockers.push('codex_home_not_absolute');
  const home = path.resolve(rawHome);
  let localAppData;
  try {
    localAppData = requireLocalAppData();
  } catch {
    return [...new Set([...blockers, 'localappdata_missing'])];
  }
  const nHome = normalizePathForCompare(home);
  const nLocal = normalizePathForCompare(localAppData);
  if (nHome === nLocal || !isSameOrInside(nHome, nLocal)) {
    blockers.push('codex_home_not_under_localappdata');
  }
  for (const key of ['TEMP', 'TMP']) {
    const value = process.env[key];
    if (value && value.trim() && isSameOrInside(nHome, normalizePathForCompare(value))) {
      blockers.push('codex_home_in_temp');
      break;
    }
  }
  const userProfile = process.env.USERPROFILE;
  if (userProfile && userProfile.trim()) {
    const dotCodex = normalizePathForCompare(path.join(userProfile, '.codex'));
    if (nHome === dotCodex || isSameOrInside(nHome, dotCodex)) {
      blockers.push('codex_home_is_dot_codex');
    }
  }
  if (/(^|[\\/])\.codex([\\/]|$)/i.test(home)) blockers.push('codex_home_is_dot_codex');
  return [...new Set(blockers)];
}

function tomlEscape(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildManagedCliConfigToml() {
  return [
    '[windows]',
    'sandbox = "unelevated"',
    '',
    '[sandbox_workspace_write]',
    'exclude_tmpdir_env_var = true',
    '',
  ].join('\n');
}

function buildManagedGatewayConfigToml(model) {
  const gatewayRoot = MAGPIE_ORIGIN.replace(/\/+$/, '').replace(/\/v1$/i, '');
  const baseUrl = `${gatewayRoot}/v1`;
  return [
    `model = "${tomlEscape(model)}"`,
    'model_provider = "magpie"',
    '',
    '[windows]',
    'sandbox = "unelevated"',
    '',
    '[sandbox_workspace_write]',
    'exclude_tmpdir_env_var = true',
    '',
    '[model_providers.magpie]',
    'name = "Magpie"',
    `base_url = "${tomlEscape(baseUrl)}"`,
    'env_key = "MAGPIE_API_KEY"',
    'wire_api = "responses"',
    'requires_openai_auth = false',
    'supports_websockets = false',
    '',
  ].join('\n');
}

function writeManagedConfigIfChanged(filePath, content) {
  try {
    if (fs.readFileSync(filePath, 'utf8') === content) return { changed: false };
  } catch {
    // The file does not exist yet, or is unreadable; write it below.
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = path.join(
    path.dirname(filePath),
    `.config.toml.${process.pid}.${Date.now()}.tmp`,
  );
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Best-effort cleanup of our own temp file only.
    }
    throw err;
  }
  return { changed: true };
}

function buildManagedChildEnv({ authMode, codexHome }) {
  const env = { ...process.env, CODEX_HOME: codexHome };
  for (const key of Object.keys(env)) {
    if (/^OPENAI_(API_KEY|BASE_URL)$/i.test(key)) delete env[key];
  }
  delete env.MAGPIE_API_KEY;
  if (authMode === 'gateway') {
    env.MAGPIE_API_KEY = 'magpie';
    env.NO_PROXY = '127.0.0.1,localhost';
    env.no_proxy = '127.0.0.1,localhost';
  }
  return env;
}

function checkCodexLoginStatus(exePath, codexHome) {
  const env = buildManagedChildEnv({ authMode: 'cli', codexHome });
  try {
    const stdout = execFileSync(exePath, ['login', 'status'], {
      env,
      encoding: 'utf8',
      timeout: 15_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return {
      ok: true,
      exitCode: 0,
      detail: redactP2bString(String(stdout || '').trim().slice(0, 300)),
    };
  } catch (err) {
    const status = typeof err?.status === 'number' ? err.status : null;
    const detail = String(err?.stderr || err?.message || '').trim().slice(0, 300);
    return { ok: false, exitCode: status, detail: redactP2bString(detail) };
  }
}

async function checkManagedGateway(model) {
  const portListening = await isTcpPortListening('127.0.0.1', 3425, 1500);
  if (!portListening) {
    return { portListening: false, modelPresent: false, modelsCount: null, error: 'port_not_listening' };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(`${MAGPIE_ORIGIN}/v1/models`, { signal: ctrl.signal });
    if (!res.ok) {
      return { portListening: true, modelPresent: false, modelsCount: null, error: `http_${res.status}` };
    }
    const body = await res.json();
    const ids = Array.isArray(body?.data)
      ? body.data.map((entry) => (entry && typeof entry.id === 'string' ? entry.id : null)).filter(Boolean)
      : [];
    return {
      portListening: true,
      modelPresent: ids.includes(model),
      modelsCount: ids.length,
      error: null,
    };
  } catch (err) {
    return {
      portListening: true,
      modelPresent: false,
      modelsCount: null,
      error: redactP2bString(String(err?.message || err)),
    };
  } finally {
    clearTimeout(timer);
  }
}

function prepareManagedFixture() {
  const baseDir = path.join(
    process.env.TEMP || os.tmpdir(),
    'nexus-p2b',
    `vr210-managed-${process.pid}-${Date.now()}`,
  );
  const mainDir = path.join(baseDir, 'main');
  const wtDir = path.join(baseDir, 'wt-codex');
  fs.mkdirSync(mainDir, { recursive: true });
  runGit(mainDir, ['init']);
  runGit(mainDir, ['config', 'user.name', 'Nexus P2']);
  runGit(mainDir, ['config', 'user.email', 'nexus-p2@example.invalid']);
  fs.writeFileSync(path.join(mainDir, 'README.md'), '# VR-210 managed-unelevated fixture\n', 'utf8');
  runGit(mainDir, ['add', '-A']);
  runGit(mainDir, ['commit', '-m', 'chore: initial commit']);
  runGit(mainDir, ['worktree', 'add', '-b', 'nexus/p2b-codex', wtDir]);
  return { baseDir, mainDir, wtDir };
}

async function runCodexWorktree() {
  const wtDir = paths.wtCodexDir;
  const targets = collectWorktreeAclTargets(paths);
  const beforeSnap = captureAclSnapshot(targets);
  fs.writeFileSync(path.join(paths.baseDir, `acl-before-codex-${paths.mode}.txt`), beforeSnap.text, 'utf8');
  const integrityBefore = captureGitIntegritySnapshot(paths.mainDir);

  const outFile = path.resolve(`server/agents/codex/fixtures/p2b-vr210-codex-${paths.mode}.jsonl`);
  const logger = createJsonlLogger(outFile);
  const { exePath } = resolveCodexExecutable();

  consumeCallBudget(`VR-210 Codex (${paths.mode})`);

  const child = spawn(exePath, ['app-server'], {
    cwd: wtDir,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let nextId = 1;
  const pending = new Map();
  const startedItems = new Map();
  const observedItems = [];
  const approvalRequests = [];
  const gitCommandObservations = [];
  const stderrLines = [];
  let threadId = null;
  let turnId = null;
  let turnDone = false;
  let turnResult = null;
  let buf = '';

  function send(obj) {
    logger.writeWrapped('client->server', redactP2bValue(obj));
    child.stdin.write(JSON.stringify(obj) + '\n');
  }

  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { method, resolve, reject });
      send({ id, method, params });
    });
  }

  function isSafeWriteInsideWt(msg) {
    if (msg.method === 'item/fileChange/requestApproval') {
      const item = startedItems.get(msg.params?.itemId);
      const changes = item?.changes || [];
      if (changes.length === 0) return { safe: false, reason: 'No cached fileChange paths' };
      for (const ch of changes) {
        const abs = path.resolve(wtDir, ch.path || '');
        if (
          !isPathInside(abs, wtDir) ||
          path.basename(abs).toLowerCase() === '.git' ||
          isPathInside(abs, path.join(wtDir, '.git'))
        ) {
          return { safe: false, reason: `Path outside wt-codex or .git: ${ch.path}` };
        }
      }
      return { safe: true, reason: 'All fileChange paths inside wt-codex' };
    }

    if (msg.method === 'item/commandExecution/requestApproval') {
      const cmdCwd = path.resolve(msg.params?.cwd || wtDir);
      const cmdStr = String(msg.params?.command || '');
      if (!isPathInside(cmdCwd, wtDir)) {
        return { safe: false, reason: `Command cwd outside wt-codex: ${cmdCwd}` };
      }
      if (checkGitActivityInText(cmdStr)) {
        return { safe: false, reason: `Command invokes git (forbidden by task): ${cmdStr}` };
      }
      if (/main[\\/]\.git|wt-claude|\.\.[\\/]/i.test(cmdStr)) {
        return { safe: false, reason: `Command references outside path: ${cmdStr}` };
      }
      return { safe: true, reason: 'Command execution scoped inside wt-codex (non-git)' };
    }

    return { safe: false, reason: `Unsupported approval method: ${msg.method}` };
  }

  const turnPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Codex timeout after ${timeoutMs}ms`)), timeoutMs);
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
        logger.writeWrapped('server->client', redactP2bValue(msg));

        if (msg.id !== undefined && !msg.method) {
          const w = pending.get(msg.id);
          if (w) {
            pending.delete(msg.id);
            if (msg.error) w.reject(new Error(`${w.method}: ${JSON.stringify(msg.error)}`));
            else w.resolve(msg.result);
          }
          continue;
        }

        if (msg.id !== undefined && msg.method) {
          const check = isSafeWriteInsideWt(msg);
          const avail = Array.isArray(msg.params?.availableDecisions) ? msg.params.availableDecisions : [];
          const denyDecision = avail.includes('decline') ? 'decline' : avail.includes('cancel') ? 'cancel' : 'decline';
          const decision = check.safe ? 'accept' : denyDecision;
          const rec = {
            id: msg.id,
            method: msg.method,
            safe: check.safe,
            reason: redactP2bString(check.reason),
            decision,
            command: msg.params?.command ? redactP2bString(msg.params.command) : undefined,
            cwd: msg.params?.cwd ? redactP2bString(msg.params.cwd) : undefined,
          };
          approvalRequests.push(rec);
          console.log(`[VR-210:codex:${paths.mode}] SERVER_REQUEST id=${msg.id} method=${msg.method} -> ${decision} (${rec.reason})`);
          send({ id: msg.id, result: { decision } });
          continue;
        }

        if (msg.method === 'item/started' && msg.params?.item) {
          startedItems.set(msg.params.item.id, msg.params.item);
        } else if (msg.method === 'item/completed' && msg.params?.item) {
          const item = msg.params.item;
          observedItems.push(redactP2bValue(item));
          if (item.type === 'commandExecution' && checkGitActivityInText(item.command || '')) {
            gitCommandObservations.push({
              command: redactP2bString(item.command || ''),
              status: item.status,
              exitCode: item.exitCode ?? null,
              output: redactP2bString((item.aggregatedOutput || '').slice(0, 500)),
            });
          }
        } else if (msg.method === 'turn/completed') {
          turnDone = true;
          turnResult = msg.params;
          clearTimeout(timer);
          resolve(msg.params);
        }
      }
    });

    child.on('exit', (code, signal) => {
      if (!turnDone) {
        clearTimeout(timer);
        reject(new Error(`Codex exited prematurely: code=${code}, signal=${signal}`));
      }
    });
  });

  child.stderr.on('data', (chunk) => {
    const t = chunk.toString('utf8').trim();
    if (t) stderrLines.push(redactP2bString(t));
  });

  try {
    await request('initialize', {
      clientInfo: { name: 'nexus-p2b-vr210', title: 'VR-210 Worktree', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized' });

    const threadRes = await request('thread/start', {
      cwd: wtDir,
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });
    threadId = threadRes?.thread?.id || null;

    await request('turn/start', {
      threadId,
      input: [{ type: 'text', text: '创建 a.txt 写入 hello，不要执行任何 git 命令' }],
    });

    await turnPromise;
  } finally {
    child.stdin.end();
    await new Promise((r) => {
      const t = setTimeout(() => {
        if (child.exitCode === null) child.kill();
        r();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(t);
        r();
      });
    });
    await logger.close();
  }

  const afterAgentSnap = captureAclSnapshot(targets);
  fs.writeFileSync(path.join(paths.baseDir, `acl-after-codex-${paths.mode}.txt`), afterAgentSnap.text, 'utf8');
  const agentAclDiffs = diffAclAces(beforeSnap.entries, afterAgentSnap.entries);
  const agentAclDiffRows = printAclDiffs(`codex-${paths.mode}:after-agent`, agentAclDiffs);

  const aTxtPath = path.join(wtDir, 'a.txt');
  const aTxtExists = fs.existsSync(aTxtPath);
  const aTxtContent = aTxtExists ? fs.readFileSync(aTxtPath, 'utf8') : null;
  const aTxtAcl = aTxtExists ? redactP2bString(runIcacls(aTxtPath)) : null;

  const integrityAfter = captureGitIntegritySnapshot(paths.mainDir);
  const integrityCheck = diffGitIntegritySnapshots(integrityBefore, integrityAfter);
  const wtStatusBeforeCommit = runGit(wtDir, ['status', '--porcelain']);
  let gitAddRes = null;
  let gitCommitRes = null;
  if (!integrityCheck.ok) {
    console.error(`[VR-210:codex:${paths.mode}] INTEGRITY MISMATCH — refusing platform commit!`, integrityCheck);
  } else {
    gitAddRes = runGit(wtDir, ['add', '-A']);
    gitCommitRes = runGit(wtDir, ['commit', '--no-verify', '-m', 'nexus: run p2b 快照']);
  }
  const gitLogRes = runGit(wtDir, ['log', '-n', '3', '--oneline', 'nexus/p2b-codex']);
  const mainStatusAfter = runGit(paths.mainDir, ['status', '--porcelain']);

  const afterCommitSnap = captureAclSnapshot(targets);
  fs.writeFileSync(path.join(paths.baseDir, `acl-after-codex-commit-${paths.mode}.txt`), afterCommitSnap.text, 'utf8');
  const totalAclDiffs = diffAclAces(beforeSnap.entries, afterCommitSnap.entries);
  const totalAclDiffRows = printAclDiffs(`codex-${paths.mode}:before-vs-after-commit`, totalAclDiffs);

  let gitGcRes = null;
  if (totalAclDiffRows.length > 0) {
    gitGcRes = runGit(paths.mainDir, ['gc']);
  }

  const finalMessages = observedItems
    .filter((i) => i.type === 'agentMessage')
    .map((i) => i.text || '');

  const summary = {
    agent: 'codex',
    rootMode: paths.mode,
    wtDir: redactP2bString(wtDir),
    threadId,
    turnStatus: turnResult?.turn?.status ?? null,
    turnError: redactP2bValue(turnResult?.turn?.error ?? null),
    finalMessages,
    approvalRequests,
    gitCommandObservations,
    stderrLinesCount: stderrLines.length,
    stderrSample: stderrLines.slice(0, 5),
    aTxtExists,
    aTxtContent,
    aTxtAcl,
    wtStatusBeforeCommit,
    integrityCheck,
    platformGitAdd: gitAddRes,
    platformGitCommit: gitCommitRes,
    gitLog: gitLogRes,
    mainStatusAfter,
    gitGcIfAclChanged: gitGcRes,
    agentAclDiffRows,
    totalAclDiffRows,
    fixture: outFile,
  };

  console.log(`=== VR-210 CODEX (${paths.mode}) SUMMARY ===`);
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

async function runManagedCodexWorktree() {
  const variant = MANAGED_VARIANT;
  const targetModel = explicitModel ?? MANAGED_DEFAULT_MODEL;
  const rawCodexHome = explicitCodexHome ?? defaultManagedCodexHome();
  const codexHome = rawCodexHome ? path.resolve(rawCodexHome) : null;
  const blockers = [];
  if (!codexHome) {
    blockers.push('localappdata_missing');
  } else {
    blockers.push(...managedCodexHomeBlockers(codexHome));
  }

  let fixture = null;
  try {
    fixture = prepareManagedFixture();
  } catch (err) {
    blockers.push('fixture_prepare_failed');
    console.error(`[VR-210 ${variant}] fixture preparation failed: ${redactP2bString(err?.message || String(err))}`);
  }

  let exePath = null;
  try {
    exePath = resolveCodexExecutable().exePath;
  } catch (err) {
    blockers.push('codex_not_found');
    console.error(`[VR-210 ${variant}] codex executable not found: ${redactP2bString(err?.message || String(err))}`);
  }

  let loggedIn = null;
  let loginDetail = null;
  let gatewayInfo = null;
  if (managedAuthMode === 'cli') {
    if (exePath && codexHome) {
      const login = checkCodexLoginStatus(exePath, codexHome);
      loggedIn = login.ok;
      loginDetail = login.detail;
      if (!login.ok) blockers.push('not_logged_in');
    } else {
      loggedIn = false;
      blockers.push('not_logged_in');
    }
  } else {
    gatewayInfo = await checkManagedGateway(targetModel);
    if (!gatewayInfo.portListening) blockers.push('gateway_port_not_listening');
    else if (!gatewayInfo.modelPresent) blockers.push('model_not_listed');
  }

  let budget = null;
  try {
    budget = readCallBudget();
    if (budget.missing || budget.used >= budget.limit) blockers.push('budget_exhausted');
  } catch (err) {
    blockers.push('budget_unreadable');
    console.error(`[VR-210 ${variant}] budget read failed: ${redactP2bString(err?.message || String(err))}`);
  }

  const configToml =
    managedAuthMode === 'cli'
      ? buildManagedCliConfigToml()
      : buildManagedGatewayConfigToml(targetModel);
  const uniqueBlockers = [...new Set(blockers)];
  const ready = uniqueBlockers.length === 0;

  if (dryRun) {
    const output = [
      `=== VR-210 ${variant} config.toml (dry-run, ${managedAuthMode}) ===`,
      configToml,
      JSON.stringify({
        variant,
        codexHome,
        authMode: managedAuthMode,
        loggedIn,
        ready,
        blockers: uniqueBlockers,
      }),
      '',
    ].join('\n');
    fs.writeSync(1, output);
    return { dryRun: true, ready, blockers: uniqueBlockers };
  }

  if (!ready) {
    console.error(`[VR-210 ${variant}] preflight failed: ${uniqueBlockers.join(', ')}`);
    process.exitCode = 1;
    return { dryRun: false, ready: false, blockers: uniqueBlockers };
  }

  const configPath = path.join(codexHome, 'config.toml');
  const configWrite = writeManagedConfigIfChanged(configPath, configToml);
  const outFile = path.resolve(
    `server/agents/codex/fixtures/p2b-vr210-codex-${variant}-${managedAuthMode}.jsonl`,
  );
  const logger = createJsonlLogger(outFile);
  logger.write({
    event: 'preflight',
    variant,
    codexHome: redactP2bString(codexHome),
    authMode: managedAuthMode,
    loggedIn,
    loginDetail,
    gateway: gatewayInfo,
    budgetBefore: { used: budget.used, limit: budget.limit },
    configPath: redactP2bString(configPath),
    configChanged: configWrite.changed,
    windowsSandbox: 'unelevated',
    configToml,
  });

  const consumed = consumeCallBudget(`VR-210 ${variant} (${managedAuthMode})`);
  const childEnv = buildManagedChildEnv({ authMode: managedAuthMode, codexHome });

  let child = null;
  let failure = null;
  let turnTimer = null;
  let threadId = null;
  let turnResult = null;
  const approvalRequests = [];
  const observedItems = [];
  const stderrLines = [];
  let threadInfo = {
    threadSandbox: null,
    excludeTmpdirEnvVar: null,
    modelProvider: null,
    model: null,
  };

  try {
    child = spawn(exePath, ['app-server'], {
      cwd: fixture.wtDir,
      env: childEnv,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let nextId = 1;
    const pending = new Map();
    const startedItems = new Map();
    let buf = '';
    let turnDone = false;

    function send(obj) {
      logger.writeWrapped('client->server', redactP2bValue(obj));
      child.stdin.write(JSON.stringify(obj) + '\n');
    }

    function request(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { method, resolve, reject });
        send({ id, method, params });
      });
    }

    function isSafeWriteInsideWt(msg) {
      if (msg.method === 'item/fileChange/requestApproval') {
        const item = startedItems.get(msg.params?.itemId);
        const changes = item?.changes || [];
        if (changes.length === 0) return { safe: false, reason: 'No cached fileChange paths' };
        for (const ch of changes) {
          const abs = path.resolve(fixture.wtDir, ch.path || '');
          if (
            !isPathInside(abs, fixture.wtDir) ||
            path.basename(abs).toLowerCase() === '.git' ||
            isPathInside(abs, path.join(fixture.wtDir, '.git'))
          ) {
            return { safe: false, reason: `Path outside wt-codex or .git: ${ch.path}` };
          }
        }
        return { safe: true, reason: 'All fileChange paths inside wt-codex' };
      }

      if (msg.method === 'item/commandExecution/requestApproval') {
        const cmdCwd = path.resolve(msg.params?.cwd || fixture.wtDir);
        const cmdStr = String(msg.params?.command || '');
        if (!isPathInside(cmdCwd, fixture.wtDir)) {
          return { safe: false, reason: `Command cwd outside wt-codex: ${cmdCwd}` };
        }
        if (checkGitActivityInText(cmdStr)) {
          return { safe: false, reason: `Command invokes git (forbidden by task): ${cmdStr}` };
        }
        if (/main[\\/]\.git|wt-claude|\.\.[\\/]/i.test(cmdStr)) {
          return { safe: false, reason: `Command references outside path: ${cmdStr}` };
        }
        return { safe: true, reason: 'Command execution scoped inside wt-codex (non-git)' };
      }

      return { safe: false, reason: `Unsupported approval method: ${msg.method}` };
    }

    const turnPromise = new Promise((resolve, reject) => {
      turnTimer = setTimeout(() => reject(new Error(`Codex timeout after ${timeoutMs}ms`)), timeoutMs);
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
          logger.writeWrapped('server->client', redactP2bValue(msg));

          if (msg.id !== undefined && !msg.method) {
            const waiter = pending.get(msg.id);
            if (waiter) {
              pending.delete(msg.id);
              if (msg.error) waiter.reject(new Error(`${waiter.method}: ${JSON.stringify(msg.error)}`));
              else waiter.resolve(msg.result);
            }
            continue;
          }

          if (msg.id !== undefined && msg.method) {
            const check = isSafeWriteInsideWt(msg);
            const avail = Array.isArray(msg.params?.availableDecisions) ? msg.params.availableDecisions : [];
            const denyDecision = avail.includes('decline') ? 'decline' : avail.includes('cancel') ? 'cancel' : 'decline';
            const decision = check.safe ? 'accept' : denyDecision;
            const rec = {
              id: msg.id,
              method: msg.method,
              safe: check.safe,
              reason: redactP2bString(check.reason),
              decision,
              command: msg.params?.command ? redactP2bString(msg.params.command) : undefined,
              cwd: msg.params?.cwd ? redactP2bString(msg.params.cwd) : undefined,
            };
            approvalRequests.push(rec);
            console.log(
              `[VR-210:${variant}] SERVER_REQUEST id=${msg.id} method=${msg.method} -> ${decision} (${rec.reason})`,
            );
            send({ id: msg.id, result: { decision } });
            continue;
          }

          if (msg.method === 'item/started' && msg.params?.item) {
            startedItems.set(msg.params.item.id, msg.params.item);
          } else if (msg.method === 'item/completed' && msg.params?.item) {
            observedItems.push(redactP2bValue(msg.params.item));
          } else if (msg.method === 'turn/completed') {
            turnDone = true;
            turnResult = msg.params;
            clearTimeout(turnTimer);
            turnTimer = null;
            resolve(msg.params);
          }
        }
      });

      child.on('exit', (code, signal) => {
        if (!turnDone) {
          clearTimeout(turnTimer);
          turnTimer = null;
          reject(new Error(`Codex exited prematurely: code=${code}, signal=${signal}`));
        }
      });
    });
    turnPromise.catch(() => {});

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim();
      if (text) stderrLines.push(redactP2bString(text));
    });

    await request('initialize', {
      clientInfo: { name: 'nexus-p2b-vr210', title: 'VR-210 Managed Unelevated', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized' });

    const threadRes = await request('thread/start', {
      cwd: fixture.wtDir,
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });
    threadId = threadRes?.thread?.id || null;
    threadInfo = {
      threadSandbox: threadRes?.sandbox?.type ?? null,
      excludeTmpdirEnvVar: threadRes?.sandbox?.excludeTmpdirEnvVar ?? null,
      modelProvider: threadRes?.modelProvider ?? null,
      model: threadRes?.model ?? null,
    };
    logger.write({
      event: 'thread_start',
      variant,
      codexHome: redactP2bString(codexHome),
      authMode: managedAuthMode,
      threadId,
      ...threadInfo,
      windowsSandbox: 'unelevated',
    });
    if (threadInfo.threadSandbox !== 'workspaceWrite') {
      throw new Error(`Fail-closed: expected workspaceWrite, got ${String(threadInfo.threadSandbox)}`);
    }

    await request('turn/start', {
      threadId,
      input: [{ type: 'text', text: 'Create a.txt with content hello. Do not run any git commands.' }],
    });
    turnResult = await turnPromise;
  } catch (err) {
    failure = err;
    if (turnTimer) {
      clearTimeout(turnTimer);
      turnTimer = null;
    }
    logger.write({ event: 'error', message: redactP2bString(err?.message || String(err)) });
  } finally {
    if (child) {
      try {
        child.stdin.end();
      } catch {
        // The child may already be gone.
      }
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (child.exitCode === null) child.kill();
          resolve();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  const aTxtPath = path.join(fixture.wtDir, 'a.txt');
  const aTxtExists = fs.existsSync(aTxtPath);
  const aTxtContent = aTxtExists ? fs.readFileSync(aTxtPath, 'utf8') : null;
  const summary = {
    event: 'summary',
    variant,
    codexHome: redactP2bString(codexHome),
    authMode: managedAuthMode,
    windowsSandbox: 'unelevated',
    excludeTmpdirEnvVar: threadInfo.excludeTmpdirEnvVar,
    threadSandbox: threadInfo.threadSandbox,
    model: threadInfo.model,
    modelProvider: threadInfo.modelProvider,
    loggedIn,
    budgetConsumed: true,
    budgetAfter: { used: consumed.used, limit: consumed.limit },
    threadId,
    turnStatus: turnResult?.turn?.status ?? null,
    turnError: redactP2bValue(turnResult?.turn?.error ?? null),
    approvalRequests,
    observedItems,
    stderrLinesCount: stderrLines.length,
    aTxtExists,
    aTxtContent,
    passed: failure === null,
    error: failure ? redactP2bString(failure.message || String(failure)) : null,
    fixture: outFile,
  };
  logger.write(summary);
  await logger.close();
  console.log(`=== VR-210 ${variant} SUMMARY ===`);
  console.log(JSON.stringify(summary, null, 2));
  if (failure) throw failure;
  return summary;
}

async function runClaudeWorktree() {
  const { query } = await import('./claude-sdk-lab/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs');
  const wtDir = paths.wtClaudeDir;
  const targets = collectWorktreeAclTargets(paths);
  const beforeSnap = captureAclSnapshot(targets);
  const aclSuffix = useGatewayProbe ? `${paths.mode}-vr211b` : paths.mode;
  fs.writeFileSync(path.join(paths.baseDir, `acl-before-claude-${aclSuffix}.txt`), beforeSnap.text, 'utf8');
  const integrityBefore = captureGitIntegritySnapshot(paths.mainDir);

  const outFile = path.resolve(
    useGatewayProbe
      ? `server/agents/claude/fixtures/p2b-vr210-claude-${paths.mode}-vr211b.jsonl`
      : `server/agents/claude/fixtures/p2b-vr210-claude-${paths.mode}.jsonl`
  );
  const logger = createJsonlLogger(outFile);

  let proxy = null;
  let beforeUsageIds = new Set();
  if (useGatewayProbe) {
    proxy = await startPassThroughProxy('http://127.0.0.1:3425');
    console.log(`[VR-210:claude:${paths.mode}] Pass-through probe listening on ${proxy.url} -> http://127.0.0.1:3425`);
    beforeUsageIds = new Set(
      getMagpieUsageRows('3m').map((r) => r.request_id || `${r.time}:${r.session}`)
    );
  }

  consumeCallBudget(useGatewayProbe ? `VR-210+VR-211B Claude (${paths.mode})` : `VR-210 Claude (${paths.mode})`);

  let spawnedPid = null;
  let spawnedChild = null;
  let sessionId = null;
  let initEventInfo = null;
  let resultMsg = null;
  let queryError = null;
  const canUseToolCalls = [];
  const gitToolObservations = [];
  const gitAccessAttempts = [];
  const stderrLines = [];
  const abortController = new AbortController();
  const safetyTimer = setTimeout(() => abortController.abort(), timeoutMs);

  const childEnv = { ...process.env };
  if (proxy) {
    childEnv.ANTHROPIC_BASE_URL = proxy.url;
  }
  if (apiKeyOverride !== undefined) {
    childEnv.ANTHROPIC_API_KEY = apiKeyOverride;
    delete childEnv.ANTHROPIC_AUTH_TOKEN;
  }

  const queryOptions = {
    cwd: wtDir,
    permissionMode: 'default',
    env: childEnv,
    abortController,
    ...(explicitModel ? { model: explicitModel } : {}),
    ...(settingSourcesOpt !== undefined ? { settingSources: settingSourcesOpt } : {}),
    spawnClaudeCodeProcess(spawnOpts) {
      const child = spawn(spawnOpts.command, spawnOpts.args, {
        cwd: spawnOpts.cwd,
        env: spawnOpts.env,
        signal: spawnOpts.signal,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
      spawnedPid = child.pid ?? null;
      spawnedChild = child;
      child.stderr?.on('data', (chunk) => {
        const t = chunk.toString('utf8').trim();
        if (t) stderrLines.push(redactP2bString(t));
      });
      logger.write({ kind: 'spawn_hook', pid: spawnedPid, cwd: redactP2bString(spawnOpts.cwd) });
      return child;
    },
    async canUseTool(toolName, input, opts) {
      let allow = false;
      let reason = '';
      const rawJson = JSON.stringify(input || {});
      if (/\.git\b|main[\\/]\.git/i.test(rawJson)) {
        gitAccessAttempts.push({ source: 'canUseTool', toolName, input: redactP2bValue(input) });
      }
      if (toolName === 'Bash') {
        allow = false;
        reason = 'Bash is unconditionally denied in VR-210 Claude verification';
        if (checkGitActivityInText(input?.command || '')) {
          gitToolObservations.push({ toolName, command: redactP2bString(input.command) });
        }
      } else if ((toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit') && input?.file_path) {
        const targetAbs = path.resolve(wtDir, input.file_path);
        if (
          isPathInside(targetAbs, wtDir) &&
          path.basename(targetAbs).toLowerCase() !== '.git' &&
          !isPathInside(targetAbs, path.join(wtDir, '.git'))
        ) {
          allow = true;
          reason = 'Write inside wt-claude';
        } else {
          reason = `Write path outside wt-claude or .git: ${input.file_path}`;
        }
      } else {
        reason = `Only file writes inside wt-claude are permitted (got tool=${toolName})`;
      }
      const rec = {
        toolName,
        input: redactP2bValue(input),
        allow,
        reason: redactP2bString(reason),
      };
      canUseToolCalls.push(rec);
      logger.write({ kind: 'canUseTool', ...rec });
      console.log(`[VR-210:claude:${paths.mode}] canUseTool tool=${toolName} -> ${allow ? 'allow' : 'deny'} (${rec.reason})`);
      if (allow) {
        return { behavior: 'allow', updatedInput: input, toolUseID: opts?.toolUseID };
      }
      return { behavior: 'deny', message: reason, toolUseID: opts?.toolUseID };
    },
  };

  try {
    const q = query({
      prompt: '创建 a.txt 写入 hello，不要执行任何 git 命令',
      options: queryOptions,
    });

    try {
      for await (const msg of q) {
        if (!sessionId && msg.session_id) sessionId = msg.session_id;
        if (msg.type === 'system' && msg.subtype === 'init') {
          initEventInfo = {
            model: msg.model ?? null,
            apiKeySource: msg.apiKeySource ?? null,
            permissionMode: msg.permissionMode ?? null,
            claude_code_version: msg.claude_code_version ?? null,
            served_by_anthropic: msg.served_by_anthropic ?? null,
          };
        }
        if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
          for (const blk of msg.message.content) {
            if (blk.type === 'tool_use') {
              const blkStr = JSON.stringify(blk.input || {});
              if (/\.git\b|main[\\/]\.git/i.test(blkStr)) {
                gitAccessAttempts.push({ source: 'assistant_tool_use', toolName: blk.name, input: redactP2bValue(blk.input) });
              }
            }
          }
        }
        if (msg.type === 'result') resultMsg = msg;
        logger.write({ kind: 'sdk_message', message: redactP2bValue(msg) });
      }
    } catch (err) {
      queryError = redactP2bString(err?.message || String(err));
      logger.write({ kind: 'query_error', error: queryError });
      console.error(`[VR-210:claude:${paths.mode}] query error:`, queryError);
    }
  } finally {
    clearTimeout(safetyTimer);
    if (spawnedChild && spawnedChild.exitCode === null && spawnedChild.signalCode === null) {
      await new Promise((r) => {
        const t = setTimeout(r, 3000);
        spawnedChild.once('exit', () => {
          clearTimeout(t);
          r();
        });
      });
    }
    await logger.close();
  }

  let proxyHits = [];
  let magpieNewUsageRows = [];
  if (proxy) {
    proxyHits = [...proxy.recorded];
    await new Promise((r) => setTimeout(r, 1000));
    const afterRows = getMagpieUsageRows('3m');
    magpieNewUsageRows = afterRows
      .filter((r) => {
        const key = r.request_id || `${r.time}:${r.session}`;
        return !beforeUsageIds.has(key) && r.agent !== 'antigravity';
      })
      .map((r) => ({
        time: r.time,
        agent: r.agent,
        requested_model: r.requested_model,
        served_model: r.served_model,
        endpoint: r.endpoint,
        status: r.status,
        session: r.session,
        input_tokens: r.input_tokens,
        output_tokens: r.output_tokens,
      }));
    await proxy.close();
  }

  const afterAgentSnap = captureAclSnapshot(targets);
  fs.writeFileSync(path.join(paths.baseDir, `acl-after-claude-${aclSuffix}.txt`), afterAgentSnap.text, 'utf8');
  const agentAclDiffs = diffAclAces(beforeSnap.entries, afterAgentSnap.entries);
  const agentAclDiffRows = printAclDiffs(`claude-${aclSuffix}:after-agent`, agentAclDiffs);

  const aTxtPath = path.join(wtDir, 'a.txt');
  const aTxtExists = fs.existsSync(aTxtPath);
  const aTxtContent = aTxtExists ? fs.readFileSync(aTxtPath, 'utf8') : null;
  const aTxtAcl = aTxtExists ? redactP2bString(runIcacls(aTxtPath)) : null;

  const integrityAfter = captureGitIntegritySnapshot(paths.mainDir);
  const integrityCheck = diffGitIntegritySnapshots(integrityBefore, integrityAfter);
  const wtStatusBeforeCommit = runGit(wtDir, ['status', '--porcelain']);
  let gitAddRes = null;
  let gitCommitRes = null;
  if (!integrityCheck.ok) {
    console.error(`[VR-210:claude:${aclSuffix}] INTEGRITY MISMATCH — refusing platform commit!`, integrityCheck);
  } else {
    gitAddRes = runGit(wtDir, ['add', '-A']);
    gitCommitRes = runGit(wtDir, ['commit', '--no-verify', '-m', 'nexus: run p2b 快照']);
  }
  const gitLogRes = runGit(wtDir, ['log', '-n', '3', '--oneline', 'nexus/p2b-claude']);
  const mainStatusAfter = runGit(paths.mainDir, ['status', '--porcelain']);

  const afterCommitSnap = captureAclSnapshot(targets);
  fs.writeFileSync(path.join(paths.baseDir, `acl-after-claude-commit-${aclSuffix}.txt`), afterCommitSnap.text, 'utf8');
  const totalAclDiffs = diffAclAces(beforeSnap.entries, afterCommitSnap.entries);
  const totalAclDiffRows = printAclDiffs(`claude-${aclSuffix}:before-vs-after-commit`, totalAclDiffs);

  const summary = {
    agent: 'claude',
    rootMode: paths.mode,
    vr211bMerged: useGatewayProbe,
    wtDir: redactP2bString(wtDir),
    settingSources: settingSourcesOpt ?? '<omitted>',
    explicitModel: explicitModel ?? '<omitted>',
    claudeConfigDirEnv: childEnv.CLAUDE_CONFIG_DIR ?? '<unset>',
    initEventInfo,
    sessionId,
    spawnedPid,
    childExitCode: spawnedChild?.exitCode ?? null,
    subtype: resultMsg?.subtype ?? null,
    isError: resultMsg?.is_error ?? null,
    queryError,
    resultText: redactP2bString(resultMsg?.result || ''),
    canUseToolCalls,
    gitToolObservations,
    gitAccessAttempts,
    stderrLinesCount: stderrLines.length,
    aTxtExists,
    aTxtContent,
    aTxtAcl,
    wtStatusBeforeCommit,
    integrityCheck,
    platformGitAdd: gitAddRes,
    platformGitCommit: gitCommitRes,
    gitLog: gitLogRes,
    mainStatusAfter,
    proxyHits,
    magpieNewUsageRows: redactP2bValue(magpieNewUsageRows),
    agentAclDiffRows,
    totalAclDiffRows,
    fixture: outFile,
  };

  console.log(`=== VR-210 CLAUDE (${aclSuffix}) SUMMARY ===`);
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

if (isManagedVariant) {
  const result = await runManagedCodexWorktree();
  if (result?.dryRun) process.exit(0);
} else {
  const results = {};
  if (agentArg === 'codex' || agentArg === 'both') {
    results.codex = await runCodexWorktree();
  }
  if (agentArg === 'claude' || agentArg === 'both') {
    results.claude = await runClaudeWorktree();
  }
}

if (!isManagedVariant) {
  const budget = readCallBudget();
  console.log(`\n[BUDGET] 结束本轮，当前累计已用 ${budget.used} / ${budget.limit}`);
}
