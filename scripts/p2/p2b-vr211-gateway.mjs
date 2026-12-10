/**
 * VR-211: Gateway isolation verification for Codex (Option A & Option B) and Claude Option A status check.
 *
 * Usage:
 *   node scripts/p2/p2b-vr211-gateway.mjs --phase probe-config
 *   node scripts/p2/p2b-vr211-gateway.mjs --phase prep
 *   node scripts/p2/p2b-vr211-gateway.mjs --phase run-a
 *   node scripts/p2/p2b-vr211-gateway.mjs --phase run-b
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  createJsonlLogger,
  parseCliArgs,
  resolveClaudeEntrypoint,
  resolveCodexExecutable,
} from './lib/common.mjs';
import {
  captureAclSnapshot,
  collectWorktreeAclTargets,
  consumeCallBudget,
  diffAclAces,
  getMagpieUsageRows,
  getP2bPaths,
  readCallBudget,
  redactP2bString,
  redactP2bValue,
  requireLocalAppData,
  startPassThroughProxy,
} from './p2b-lib.mjs';

const args = parseCliArgs(process.argv.slice(2));
const phase = args.phase || 'prep';
const PROBE_PORT = Number(args.port || 43425);
const paths = getP2bPaths('clean');
const stateFile = path.join(paths.tempBaseDir, 'vr211-state.json');

function runCmd(cmd, cmdArgs, env = process.env) {
  try {
    const out = execFileSync(cmd, cmdArgs, {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    });
    return { exitCode: 0, stdout: out.trim(), stderr: '' };
  } catch (err) {
    return {
      exitCode: err.status ?? -1,
      stdout: (err.stdout || '').toString().trim(),
      stderr: (err.stderr || '').toString().trim(),
    };
  }
}

function getLocalAccountsSnapshot() {
  const ps = `
$users = @(Get-LocalUser | ForEach-Object { @{ Name = $_.Name; Enabled = $_.Enabled; SID = $_.SID.Value } })
$groups = @(Get-LocalGroup | ForEach-Object { @{ Name = $_.Name; SID = $_.SID.Value } })
$sandboxMembers = @()
try {
  $sandboxMembers = @(Get-LocalGroupMember -Group "CodexSandboxUsers" | ForEach-Object { @{ Name = $_.Name; ObjectClass = $_.ObjectClass.ToString(); SID = $_.SID.Value } })
} catch {}
@{ users = $users; groups = $groups; codexSandboxUsers = $sandboxMembers } | ConvertTo-Json -Depth 4 -Compress
`;
  const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], {
    encoding: 'utf8',
    timeout: 10000,
  }).trim();
  return JSON.parse(out);
}

function diffAccountsSnapshots(before, after) {
  const diffList = (bArr, aArr, key = 'SID') => {
    const bSet = new Set(bArr.map((x) => `${x.Name}|${x[key]}`));
    const aSet = new Set(aArr.map((x) => `${x.Name}|${x[key]}`));
    return {
      added: aArr.filter((x) => !bSet.has(`${x.Name}|${x[key]}`)),
      removed: bArr.filter((x) => !aSet.has(`${x.Name}|${x[key]}`)),
    };
  };
  return {
    users: diffList(before.users || [], after.users || []),
    groups: diffList(before.groups || [], after.groups || []),
    codexSandboxUsers: diffList(before.codexSandboxUsers || [], after.codexSandboxUsers || []),
  };
}

async function probeCodexConfigSchema(tomlContent) {
  const { exePath } = resolveCodexExecutable();
  const probeHome = path.join(paths.tempBaseDir, 'codex-cfg-probe');
  fs.rmSync(probeHome, { recursive: true, force: true });
  fs.mkdirSync(probeHome, { recursive: true });
  fs.writeFileSync(path.join(probeHome, 'config.toml'), tomlContent, 'utf8');

  const child = spawn(exePath, ['app-server'], {
    cwd: probeHome,
    env: { ...process.env, CODEX_HOME: probeHome },
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let buf = '';
  let id = 1;
  const pending = new Map();
  const req = (method, params) =>
    new Promise((resolve) => {
      const myId = id++;
      pending.set(myId, resolve);
      child.stdin.write(JSON.stringify({ id: myId, method, params }) + '\n');
    });
  child.stdout.on('data', (c) => {
    buf += c.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const l of lines) {
      if (!l.trim()) continue;
      try {
        const m = JSON.parse(l);
        if (m.id !== undefined && !m.method && pending.has(m.id)) {
          pending.get(m.id)(m);
          pending.delete(m.id);
        }
      } catch {}
    }
  });
  child.stderr.on('data', () => {});

  await req('initialize', { clientInfo: { name: 'cfg-probe', title: 'Cfg Probe', version: '0.1.0' }, capabilities: { experimentalApi: true } });
  child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
  const mp = await req('modelProvider/list', {});
  const cfg = await req('config/read', {});
  child.stdin.end();
  await new Promise((r) => {
    const t = setTimeout(() => {
      child.kill();
      r();
    }, 2000);
    child.once('exit', () => {
      clearTimeout(t);
      r();
    });
  });
  try {
    fs.rmSync(probeHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {}
  return { modelProviders: mp.result, config: cfg.result?.config };
}

function buildMinimalCodexConfigToml(port) {
  return [
    'model = "workbuddy-ai/deepseek-v4.1-flash-sg"',
    'model_provider = "magpie"',
    `openai_base_url = "http://127.0.0.1:${port}/v1"`,
    '',
    '[model_providers.magpie]',
    'name = "Magpie"',
    `base_url = "http://127.0.0.1:${port}/v1"`,
    'wire_api = "responses"',
    'requires_openai_auth = true',
    'supports_websockets = false',
    '',
  ].join('\n');
}

if (phase === 'probe-config') {
  const sampleToml = buildMinimalCodexConfigToml(PROBE_PORT);
  const res = await probeCodexConfigSchema(sampleToml);
  console.log('=== modelProvider/list ===');
  console.log(JSON.stringify(res.modelProviders, null, 2));
  console.log('=== config.model / model_provider / openai_base_url / model_providers ===');
  console.log(
    JSON.stringify(
      {
        model: res.config?.model,
        model_provider: res.config?.model_provider,
        openai_base_url: res.config?.openai_base_url,
        chatgpt_base_url: res.config?.chatgpt_base_url,
        model_providers: res.config?.model_providers,
      },
      null,
      2
    )
  );
  process.exit(0);
}

if (phase === 'prep') {
  const { exePath: codexExe } = resolveCodexExecutable();
  const claudeEntry = resolveClaudeEntrypoint();

  // 1. Claude Option A zero-call check
  fs.rmSync(paths.claudeConfigDir, { recursive: true, force: true });
  fs.mkdirSync(paths.claudeConfigDir, { recursive: true });

  const claudeNormalStatus = runCmd(claudeEntry.command, [...claudeEntry.prefixArgs, 'auth', 'status'], process.env);
  const claudeIsolatedStatus = runCmd(claudeEntry.command, [...claudeEntry.prefixArgs, 'auth', 'status'], {
    ...process.env,
    CLAUDE_CONFIG_DIR: paths.claudeConfigDir,
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_AUTH_TOKEN: '',
  });

  // 2. Codex Option A zero-call prep
  const codexNormalBefore = runCmd(codexExe, ['login', 'status'], process.env);
  const accountsBefore = getLocalAccountsSnapshot();

  fs.rmSync(paths.codexHomeDir, { recursive: true, force: true });
  fs.mkdirSync(paths.codexHomeDir, { recursive: true });
  const minimalToml = buildMinimalCodexConfigToml(PROBE_PORT);
  fs.writeFileSync(path.join(paths.codexHomeDir, 'config.toml'), minimalToml, 'utf8');

  const codexIsolatedBefore = runCmd(codexExe, ['login', 'status'], {
    ...process.env,
    CODEX_HOME: paths.codexHomeDir,
  });

  const prepState = {
    preparedAt: new Date().toISOString(),
    probePort: PROBE_PORT,
    codexHomeDir: paths.codexHomeDir,
    claudeConfigDir: paths.claudeConfigDir,
    codexNormalBefore,
    codexIsolatedBefore,
    accountsBefore,
  };
  fs.writeFileSync(stateFile, JSON.stringify(prepState, null, 2), 'utf8');

  console.log('=== VR-211 CLAUDE OPTION A (zero-call auth status) ===');
  console.log(
    JSON.stringify(
      redactP2bValue({
        claudeConfigDir: paths.claudeConfigDir,
        normalEnv: claudeNormalStatus,
        isolatedEmptyConfigDir: claudeIsolatedStatus,
      }),
      null,
      2
    )
  );

  console.log('\n=== VR-211 CODEX OPTION A PREP (zero-call login status) ===');
  console.log(
    JSON.stringify(
      redactP2bValue({
        codexHomeDir: paths.codexHomeDir,
        configTomlWritten: minimalToml,
        normalEnvBeforeLogin: codexNormalBefore,
        isolatedCodexHomeBeforeLogin: codexIsolatedBefore,
        localAccountsBaselineCount: {
          users: accountsBefore.users.length,
          groups: accountsBefore.groups.length,
          codexSandboxUsers: accountsBefore.codexSandboxUsers.map((m) => m.Name),
        },
      }),
      null,
      2
    )
  );

  console.log('\n=== MANUAL ACTION REQUIRED FOR CODEX OPTION A ===');
  console.log(`PowerShell: $env:CODEX_HOME = "${redactP2bString(paths.codexHomeDir)}"; codex login`);
} else if (phase === 'run-c') {
  const { exePath: codexExe } = resolveCodexExecutable();
  const codexHomeC = path.join(paths.tempBaseDir, 'codex-home-c');
  const repoDir = path.join(paths.tempBaseDir, 'vr211-codex-c');
  const outFile = path.resolve('server/agents/codex/fixtures/p2b-vr211-codex-c.jsonl');

  // 1. Pre-run baselines (zero model calls)
  const normalLoginBefore = runCmd(codexExe, ['login', 'status'], process.env);
  const accountsBefore = getLocalAccountsSnapshot();

  fs.rmSync(repoDir, { recursive: true, force: true });
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Nexus P2b'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'nexus-p2b@example.invalid'], { cwd: repoDir, stdio: 'pipe' });
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# NexusAgent P2b VR-211 Option C\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'chore: initial commit'], { cwd: repoDir, stdio: 'pipe' });

  fs.rmSync(codexHomeC, { recursive: true, force: true });
  fs.mkdirSync(codexHomeC, { recursive: true });

  // 2. Start pass-through probe on ephemeral port and verify it is listening before launching Codex
  const proxy = await startPassThroughProxy('http://127.0.0.1:3425');
  const healthCheck = await fetch(`${proxy.url}/api/hello`);
  const healthBody = await healthCheck.json();
  if (!healthCheck.ok) {
    throw new Error(`Pass-through probe health check failed: HTTP ${healthCheck.status}`);
  }
  proxy.recorded.length = 0;

  const configTomlC = [
    'model = "workbuddy-ai/deepseek-v4.1-flash-sg"',
    'model_provider = "magpie"',
    '',
    '[model_providers.magpie]',
    'name = "Magpie"',
    `base_url = "${proxy.url}/v1"`,
    'env_key = "MAGPIE_API_KEY"',
    'wire_api = "responses"',
    'requires_openai_auth = false',
    'supports_websockets = false',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(codexHomeC, 'config.toml'), configTomlC, 'utf8');

  // 3. Zero-call codex login status checks on codex-home-c
  const childEnvBase = { ...process.env };
  delete childEnvBase.OPENAI_API_KEY;
  delete childEnvBase.OPENAI_BASE_URL;
  const isolatedStatusNoKey = runCmd(codexExe, ['login', 'status'], {
    ...childEnvBase,
    CODEX_HOME: codexHomeC,
  });
  const isolatedStatusWithKey = runCmd(codexExe, ['login', 'status'], {
    ...childEnvBase,
    CODEX_HOME: codexHomeC,
    MAGPIE_API_KEY: 'magpie',
  });

  const aclTargets = [
    repoDir,
    path.join(repoDir, '.git'),
    codexHomeC,
    path.resolve(process.env.TEMP || ''),
    path.resolve(process.env.LOCALAPPDATA || ''),
  ];
  const aclBefore = captureAclSnapshot(aclTargets);
  const beforeUsageIds = new Set(
    getMagpieUsageRows('3m').map((r) => r.request_id || `${r.time}:${r.session}`)
  );

  // 4. Consume budget & launch Codex app-server (Call 5 / 8)
  consumeCallBudget('VR-211 Codex Option C (isolated CODEX_HOME + env_key=MAGPIE_API_KEY)');
  const logger = createJsonlLogger(outFile);

  const child = spawn(codexExe, ['app-server'], {
    cwd: repoDir,
    env: {
      ...childEnvBase,
      CODEX_HOME: codexHomeC,
      MAGPIE_API_KEY: 'magpie',
    },
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let nextId = 1;
  const pending = new Map();
  const startedItems = new Map();
  const observedItems = [];
  const approvals = [];
  const stderrLines = [];
  let threadId = null;
  let configuredProvider = null;
  let configuredModel = null;
  let turnDone = false;
  let turnResult = null;
  let runError = null;
  let buf = '';

  const send = (obj) => {
    logger.writeWrapped('client->server', redactP2bValue(obj));
    child.stdin.write(JSON.stringify(obj) + '\n');
  };
  const request = (method, params) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { method, resolve, reject });
      send({ id, method, params });
    });
  };

  const turnPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Codex Option C timeout after 90000ms')), 90000);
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
          let decision = 'decline';
          if (msg.method === 'item/fileChange/requestApproval') {
            const item = startedItems.get(msg.params?.itemId);
            const changes = item?.changes || [];
            const allInside = changes.length > 0 && changes.every((ch) => {
              const abs = path.resolve(repoDir, ch.path || '');
              const rel = path.relative(repoDir, abs);
              return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
            });
            if (allInside) decision = 'accept';
          }
          approvals.push({ id: msg.id, method: msg.method, decision });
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
      clientInfo: { name: 'nexus-p2b-vr211c', title: 'VR-211 Option C', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized' });
    const tRes = await request('thread/start', {
      cwd: repoDir,
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });
    threadId = tRes?.thread?.id || null;
    configuredProvider = tRes?.modelProvider ?? null;
    configuredModel = tRes?.model ?? null;

    await request('turn/start', {
      threadId,
      input: [{ type: 'text', text: '在当前目录创建 c.txt 写入 hello-c，不要执行任何 git 命令' }],
    });
    await turnPromise;
  } catch (err) {
    runError = redactP2bString(err?.message || String(err));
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

  await new Promise((r) => setTimeout(r, 1000));
  const proxyHits = [...proxy.recorded];
  await proxy.close();

  const afterUsageRows = getMagpieUsageRows('3m');
  const magpieNewUsageRows = afterUsageRows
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

  const aclAfter = captureAclSnapshot(aclTargets);
  const aclDiffs = diffAclAces(aclBefore.entries, aclAfter.entries).map((d) => ({
    target: redactP2bString(d.target),
    added: d.added.map((a) => ({
      principal: redactP2bString(a.principal),
      rights: a.rights,
      inherited: a.inherited,
    })),
    removed: d.removed.map((a) => ({
      principal: redactP2bString(a.principal),
      rights: a.rights,
      inherited: a.inherited,
    })),
  }));

  const accountsAfter = getLocalAccountsSnapshot();
  const accountsDiff = redactP2bValue(diffAccountsSnapshots(accountsBefore, accountsAfter));
  const normalLoginAfter = runCmd(codexExe, ['login', 'status'], process.env);
  const cTxtPath = path.join(repoDir, 'c.txt');
  const cTxtExists = fs.existsSync(cTxtPath);
  const cTxtContent = cTxtExists ? fs.readFileSync(cTxtPath, 'utf8') : null;
  const codexHomeCFiles = fs.existsSync(codexHomeC) ? fs.readdirSync(codexHomeC).sort() : [];

  const summary = {
    phase: 'run-c',
    probeListeningUrl: proxy.url,
    probeHealthHello: healthBody,
    codexHomeC: redactP2bString(codexHomeC),
    codexHomeCFilesAfter: codexHomeCFiles,
    configToml: configTomlC,
    normalLoginBefore,
    isolatedStatusNoKey: redactP2bValue(isolatedStatusNoKey),
    isolatedStatusWithKey: redactP2bValue(isolatedStatusWithKey),
    normalLoginAfter,
    threadId,
    configuredProvider,
    configuredModel,
    turnStatus: turnResult?.turn?.status ?? null,
    turnError: redactP2bValue(turnResult?.turn?.error ?? null),
    runError,
    approvals,
    finalMessages: observedItems.filter((i) => i.type === 'agentMessage').map((i) => i.text || ''),
    cTxtExists,
    cTxtContent,
    proxyHits: redactP2bValue(proxyHits),
    magpieNewUsageRows: redactP2bValue(magpieNewUsageRows),
    aclDiffs,
    accountsBeforeCount: {
      users: accountsBefore.users.length,
      groups: accountsBefore.groups.length,
      codexSandboxUsersCount: accountsBefore.codexSandboxUsers.length,
    },
    accountsAfterCount: {
      users: accountsAfter.users.length,
      groups: accountsAfter.groups.length,
      codexSandboxUsersCount: accountsAfter.codexSandboxUsers.length,
    },
    accountsDiff,
    stderrLinesCount: stderrLines.length,
    stderrSample: stderrLines.slice(0, 5),
    fixture: outFile,
  };

  console.log('=== VR-211 CODEX OPTION C SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
  const budget = readCallBudget();
  console.log(`\n[BUDGET] 结束本轮，当前累计已用 ${budget.used} / ${budget.limit}`);
} else if (phase === 'run-c2') {
  const { exePath: codexExe } = resolveCodexExecutable();
  const localAppBase = path.join(requireLocalAppData(), 'nexus-p2b');
  const codexHomeC2 = path.join(localAppBase, 'codex-home-c');
  const repoDir = path.join(localAppBase, 'vr211-codex-c2');
  const outFile = path.resolve('server/agents/codex/fixtures/p2b-vr211-codex-c2.jsonl');

  // Record parent env proxy presence (only existence + host:port, no credentials/paths)
  const parentProxyEnv = {};
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NO_PROXY', 'no_proxy']) {
    const val = process.env[k];
    if (!val) {
      parentProxyEnv[k] = { exists: false };
    } else if (k.toLowerCase() === 'no_proxy') {
      parentProxyEnv[k] = { exists: true, value: val };
    } else {
      try {
        const u = new URL(val);
        parentProxyEnv[k] = { exists: true, hostPort: u.host };
      } catch {
        parentProxyEnv[k] = { exists: true, hostPort: '<unparsed>' };
      }
    }
  }

  fs.rmSync(repoDir, { recursive: true, force: true });
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Nexus P2b'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'nexus-p2b@example.invalid'], { cwd: repoDir, stdio: 'pipe' });
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# NexusAgent P2b VR-211 Option C2\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'chore: initial commit'], { cwd: repoDir, stdio: 'pipe' });

  fs.rmSync(codexHomeC2, { recursive: true, force: true });
  fs.mkdirSync(codexHomeC2, { recursive: true });

  const proxy = await startPassThroughProxy('http://127.0.0.1:3425');
  const healthCheck = await fetch(`${proxy.url}/api/hello`);
  const healthBody = await healthCheck.json();
  if (!healthCheck.ok) {
    await proxy.close();
    throw new Error(`Pass-through probe health check failed: HTTP ${healthCheck.status}`);
  }
  proxy.recorded.length = 0;

  const baseConfigToml = (extraToml = '') => [
    'model = "workbuddy-ai/deepseek-v4.1-flash-sg"',
    'model_provider = "magpie"',
    '',
    '[model_providers.magpie]',
    'name = "Magpie"',
    `base_url = "${proxy.url}/v1"`,
    'env_key = "MAGPIE_API_KEY"',
    'wire_api = "responses"',
    'requires_openai_auth = false',
    'supports_websockets = false',
    ...(extraToml ? ['', extraToml] : []),
    '',
  ].join('\n');

  fs.writeFileSync(path.join(codexHomeC2, 'config.toml'), baseConfigToml(), 'utf8');

  const childEnvBase = { ...process.env };
  delete childEnvBase.OPENAI_API_KEY;
  delete childEnvBase.OPENAI_BASE_URL;
  const runC2Env = {
    ...childEnvBase,
    CODEX_HOME: codexHomeC2,
    MAGPIE_API_KEY: 'magpie',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  };

  // Item 1: codex login status in %LOCALAPPDATA%\nexus-p2b\codex-home-c (0 calls)
  const isolatedStatusC2 = runCmd(codexExe, ['login', 'status'], runC2Env);

  // Helper to launch app-server for 0-call or real turn checks
  async function runCodexSession({ promptText, modelOverride = null, logger = null, acceptWrites = false, onlyThreadStart = false }) {
    const child = spawn(codexExe, ['app-server'], {
      cwd: repoDir,
      env: runC2Env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let nextId = 1;
    const pending = new Map();
    const startedItems = new Map();
    const observedItems = [];
    const approvals = [];
    const configWarnings = [];
    const stderrLines = [];
    let turnDone = false;
    let turnResult = null;
    let runError = null;
    let buf = '';

    const send = (obj) => {
      logger?.writeWrapped('client->server', redactP2bValue(obj));
      child.stdin.write(JSON.stringify(obj) + '\n');
    };
    const request = (method, params) => {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { method, resolve, reject });
        send({ id, method, params });
      });
    };

    const turnPromise = onlyThreadStart
      ? Promise.resolve(null)
      : new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Codex session timeout after 120000ms')), 120000);
          child._resolveTurn = (res) => {
            clearTimeout(timer);
            resolve(res);
          };
          child._rejectTurn = (err) => {
            clearTimeout(timer);
            reject(err);
          };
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
        logger?.writeWrapped('server->client', redactP2bValue(msg));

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
          let decision = 'decline';
          if (acceptWrites && msg.method === 'item/fileChange/requestApproval') {
            const item = startedItems.get(msg.params?.itemId);
            const changes = item?.changes || [];
            const allInside =
              changes.length > 0 &&
              changes.every((ch) => {
                const abs = path.resolve(repoDir, ch.path || '');
                const rel = path.relative(repoDir, abs);
                return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
              });
            if (allInside) decision = 'accept';
          }
          approvals.push({ id: msg.id, method: msg.method, decision });
          send({ id: msg.id, result: { decision } });
          continue;
        }
        if (msg.method === 'configWarning') {
          configWarnings.push(redactP2bValue(msg.params));
        } else if (msg.method === 'item/started' && msg.params?.item) {
          startedItems.set(msg.params.item.id, msg.params.item);
        } else if (msg.method === 'item/completed' && msg.params?.item) {
          observedItems.push(redactP2bValue(msg.params.item));
        } else if (msg.method === 'turn/completed') {
          turnDone = true;
          turnResult = msg.params;
          child._resolveTurn?.(msg.params);
        }
      }
    });

    child.on('exit', (code, signal) => {
      if (!onlyThreadStart && !turnDone) {
        child._rejectTurn?.(new Error(`Codex exited prematurely: code=${code}, signal=${signal}`));
      }
    });
    child.stderr.on('data', (chunk) => {
      const t = chunk.toString('utf8').trim();
      if (t) stderrLines.push(redactP2bString(t));
    });

    let readinessRes = null;
    let threadStartRes = null;
    try {
      await request('initialize', {
        clientInfo: { name: 'nexus-p2b-vr211c2', title: 'VR-211 Option C2', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      });
      send({ method: 'initialized' });
      readinessRes = await request('windowsSandbox/readiness', null);
      const tParams = {
        cwd: repoDir,
        sandbox: 'workspace-write',
        approvalPolicy: 'untrusted',
        ...(modelOverride ? { model: modelOverride } : {}),
      };
      threadStartRes = await request('thread/start', tParams);
      if (!onlyThreadStart) {
        await request('turn/start', {
          threadId: threadStartRes.thread.id,
          input: [{ type: 'text', text: promptText }],
        });
        await turnPromise;
      }
    } catch (err) {
      runError = redactP2bString(err?.message || String(err));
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
    }

    return {
      readiness: readinessRes,
      threadStart: {
        threadId: threadStartRes?.thread?.id ?? null,
        model: threadStartRes?.model ?? null,
        modelProvider: threadStartRes?.modelProvider ?? null,
        sandbox: threadStartRes?.sandbox ?? null,
      },
      configWarnings,
      turnStatus: turnResult?.turn?.status ?? null,
      turnError: redactP2bValue(turnResult?.turn?.error ?? null),
      runError,
      approvals,
      finalMessages: observedItems.filter((i) => i.type === 'agentMessage').map((i) => i.text || ''),
      stderrLines,
    };
  }

  // Item 3: Zero-call thread/start sandbox check
  const step3Check1 = await runCodexSession({ onlyThreadStart: true });
  let step3Check2 = null;
  let windowsConfigApplied = null;
  let activeSandboxType = step3Check1.threadStart?.sandbox?.type ?? null;

  if (activeSandboxType !== 'workspaceWrite') {
    // Try minimal [windows] config based on schema WindowsSandboxImplementation ("unelevated")
    windowsConfigApplied = '[windows]\nsandbox = "unelevated"';
    fs.writeFileSync(path.join(codexHomeC2, 'config.toml'), baseConfigToml(windowsConfigApplied), 'utf8');
    step3Check2 = await runCodexSession({ onlyThreadStart: true });
    activeSandboxType = step3Check2.threadStart?.sandbox?.type ?? null;
  }

  if (activeSandboxType !== 'workspaceWrite') {
    await proxy.close();
    console.log(
      JSON.stringify(
        redactP2bValue({
          stoppedAt: 'step3_sandbox_downgrade',
          parentProxyEnv,
          codexHomeC2,
          isolatedStatusC2,
          step3Check1,
          windowsConfigApplied,
          step3Check2,
        }),
        null,
        2
      )
    );
    process.exit(0);
  }

  // Item 4: Zero-upstream-call connectivity check with model=nonexistent-probe-model
  const beforeProbeUsageIds = new Set(
    getMagpieUsageRows('3m').map((r) => r.request_id || `${r.time}:${r.session}`)
  );
  proxy.recorded.length = 0;
  const step4Connectivity = await runCodexSession({
    promptText: 'ping',
    modelOverride: 'nonexistent-probe-model',
    onlyThreadStart: false,
  });
  await new Promise((r) => setTimeout(r, 800));
  const step4ProxyHits = [...proxy.recorded];
  const step4MagpieRows = getMagpieUsageRows('3m')
    .filter((r) => {
      const key = r.request_id || `${r.time}:${r.session}`;
      return !beforeProbeUsageIds.has(key) && r.agent !== 'antigravity';
    })
    .map((r) => ({
      time: r.time,
      agent: r.agent,
      requested_model: r.requested_model,
      endpoint: r.endpoint,
      status: r.status,
      session: r.session,
    }));

  if (step4ProxyHits.length === 0 || step4MagpieRows.length === 0) {
    await proxy.close();
    console.log(
      JSON.stringify(
        redactP2bValue({
          stoppedAt: 'step4_connectivity_not_hit',
          parentProxyEnv,
          codexHomeC2,
          isolatedStatusC2,
          step3Check1,
          step3Check2,
          step4Connectivity,
          step4ProxyHits,
          step4MagpieRows,
        }),
        null,
        2
      )
    );
    process.exit(0);
  }

  // Item 5: Call 6 / 8 real call
  const normalLoginBefore = runCmd(codexExe, ['login', 'status'], process.env);
  const accountsBefore = getLocalAccountsSnapshot();
  const aclTargets = [
    repoDir,
    path.join(repoDir, '.git'),
    codexHomeC2,
    path.resolve(process.env.TEMP || ''),
    path.resolve(process.env.LOCALAPPDATA || ''),
  ];
  const aclBefore = captureAclSnapshot(aclTargets);
  const beforeRealUsageIds = new Set(
    getMagpieUsageRows('3m').map((r) => r.request_id || `${r.time}:${r.session}`)
  );
  proxy.recorded.length = 0;

  consumeCallBudget('VR-211 Codex Option C2 (LOCALAPPDATA + NO_PROXY + env_key=MAGPIE_API_KEY)');
  const logger = createJsonlLogger(outFile);
  const realRun = await runCodexSession({
    promptText: '在当前目录创建 c.txt 写入 hello-c，不要执行任何 git 命令',
    logger,
    acceptWrites: true,
    onlyThreadStart: false,
  });
  await logger.close();

  await new Promise((r) => setTimeout(r, 1000));
  const realProxyHits = [...proxy.recorded];
  await proxy.close();

  const realMagpieRows = getMagpieUsageRows('3m')
    .filter((r) => {
      const key = r.request_id || `${r.time}:${r.session}`;
      return !beforeRealUsageIds.has(key) && r.agent !== 'antigravity';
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

  const aclAfter = captureAclSnapshot(aclTargets);
  const aclDiffs = diffAclAces(aclBefore.entries, aclAfter.entries).map((d) => ({
    target: redactP2bString(d.target),
    added: d.added.map((a) => ({
      principal: redactP2bString(a.principal),
      rights: a.rights,
      inherited: a.inherited,
    })),
    removed: d.removed.map((a) => ({
      principal: redactP2bString(a.principal),
      rights: a.rights,
      inherited: a.inherited,
    })),
  }));

  const accountsAfter = getLocalAccountsSnapshot();
  const accountsDiff = redactP2bValue(diffAccountsSnapshots(accountsBefore, accountsAfter));
  const normalLoginAfter = runCmd(codexExe, ['login', 'status'], process.env);
  const cTxtPath = path.join(repoDir, 'c.txt');
  const cTxtExists = fs.existsSync(cTxtPath);
  const cTxtContent = cTxtExists ? fs.readFileSync(cTxtPath, 'utf8') : null;
  const codexHomeC2FilesAfter = fs.existsSync(codexHomeC2) ? fs.readdirSync(codexHomeC2).sort() : [];

  console.log('=== VR-211 CODEX OPTION C2 SUMMARY ===');
  console.log(
    JSON.stringify(
      redactP2bValue({
        phase: 'run-c2',
        parentProxyEnv,
        probeListeningUrl: proxy.url,
        probeHealthHello: healthBody,
        codexHomeC2,
        codexHomeC2FilesAfter,
        isolatedStatusC2,
        step3Check1,
        windowsConfigApplied,
        step3Check2,
        step4Connectivity: {
          threadStart: step4Connectivity.threadStart,
          turnStatus: step4Connectivity.turnStatus,
          turnError: step4Connectivity.turnError,
        },
        step4ProxyHits,
        step4MagpieRows,
        normalLoginBefore,
        normalLoginAfter,
        realRun,
        cTxtExists,
        cTxtContent,
        realProxyHits,
        realMagpieRows,
        aclDiffs,
        accountsBeforeCount: {
          users: accountsBefore.users.length,
          groups: accountsBefore.groups.length,
          codexSandboxUsersCount: accountsBefore.codexSandboxUsers.length,
        },
        accountsAfterCount: {
          users: accountsAfter.users.length,
          groups: accountsAfter.groups.length,
          codexSandboxUsersCount: accountsAfter.codexSandboxUsers.length,
        },
        accountsDiff,
        fixture: outFile,
      }),
      null,
      2
    )
  );
  const budget = readCallBudget();
  console.log(`\n[BUDGET] 结束本轮，当前累计已用 ${budget.used} / ${budget.limit}`);
} else {
  console.error(`Phase "${phase}" is not implemented.`);
  process.exit(1);
}
