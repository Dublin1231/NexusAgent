/**
 * VR-210: Worktree compatibility verification for Codex app-server and Claude Agent SDK.
 * Usage:
 *   node scripts/p2/p2b-vr210-worktree.mjs --root clean --agent both
 *   node scripts/p2/p2b-vr210-worktree.mjs --root strict --agent codex
 *   node scripts/p2/p2b-vr210-worktree.mjs --root clean --agent claude --gateway-probe --model aws-quick/smart --setting-sources project,local --api-key magpie
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { query } from './claude-sdk-lab/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs';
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
  readCallBudget,
  redactP2bString,
  redactP2bValue,
  runHardenedGit,
  runIcacls,
  startPassThroughProxy,
} from './p2b-lib.mjs';

const args = parseCliArgs(process.argv.slice(2));
const rootMode = args.root || 'clean'; // clean | strict
const agentArg = args.agent || (rootMode === 'strict' ? 'codex' : 'both'); // codex | claude | both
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

async function runClaudeWorktree() {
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

const results = {};
if (agentArg === 'codex' || agentArg === 'both') {
  results.codex = await runCodexWorktree();
}
if (agentArg === 'claude' || agentArg === 'both') {
  results.claude = await runClaudeWorktree();
}

const budget = readCallBudget();
console.log(`\n[BUDGET] 结束本轮，当前累计已用 ${budget.used} / ${budget.limit}`);
