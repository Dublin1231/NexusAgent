import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { redactString, redactValue } from './lib/common.mjs';

export const CLEAN_P2B_ROOT = 'H:\\nexus-p2b-clean';
export const STRICT_P2B_ROOT = 'H:\\nexus-p2b-strict';

export function getTempP2bBaseDir() {
  return path.join(process.env.TEMP || os.tmpdir(), 'nexus-p2b');
}

export function getP2bBaseDir() {
  return getTempP2bBaseDir();
}

/**
 * Redacts sensitive information including Windows domain SID segments
 * (`S-1-5-21-<domain>-<RID>` -> `S-1-5-21-<REDACTED>-<RID>`).
 */
export function redactP2bString(input) {
  if (typeof input !== 'string') return input;
  let s = redactString(input);
  s = s.replace(/\b(S-1-5-21)-\d+-\d+-\d+-(\d+)\b/g, '$1-<REDACTED>-$2');
  s = s.replace(/\b(S-1-11-96)-[\d-]+\b/g, '$1-<REDACTED>');
  // Session logs are not evidence paths: never keep them, even with the username redacted.
  s = s.replace(
    /[A-Za-z]:[\\/]Users[\\/][^\\/\s"']+[\\/](?:\.codex[\\/]sessions|\.claude[\\/]projects|\.gemini[\\/]antigravity)[\\/][^"'\r\n]*/gi,
    '<REDACTED_SESSION_LOG>',
  );
  s = s.replace(
    /~[\\/](?:\.codex[\\/]sessions|\.claude[\\/]projects|\.gemini[\\/]antigravity)[\\/][^"'\r\n]*/gi,
    '<REDACTED_SESSION_LOG>',
  );
  // Managed CODEX_HOME / CLAUDE_CONFIG_DIR session logs do not contain ".codex" in the path.
  s = s.replace(/[A-Za-z]:[\\/][^"'\r\n]*[\\/]sessions[\\/][^"'\r\n]*/gi, '<REDACTED_SESSION_LOG>');
  return s;
}

export function redactP2bValue(val) {
  const baseRedacted = redactValue(val);
  if (typeof baseRedacted === 'string') return redactP2bString(baseRedacted);
  if (Array.isArray(baseRedacted)) return baseRedacted.map(redactP2bValue);
  if (baseRedacted && typeof baseRedacted === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(baseRedacted)) {
      out[k] = redactP2bValue(v);
    }
    return out;
  }
  return baseRedacted;
}

export function getP2bPaths(mode = 'clean') {
  const tempBaseDir = getTempP2bBaseDir();
  const baseDir =
    mode === 'temp'
      ? tempBaseDir
      : mode === 'strict'
        ? STRICT_P2B_ROOT
        : path.resolve(mode === 'clean' ? CLEAN_P2B_ROOT : mode);
  const resolvedLower = path.resolve(baseDir).toLowerCase();
  const isClean = resolvedLower === path.resolve(CLEAN_P2B_ROOT).toLowerCase();
  const isStrict = resolvedLower === path.resolve(STRICT_P2B_ROOT).toLowerCase();

  const resolvedMode = isClean ? 'clean' : isStrict ? 'strict' : mode === 'temp' ? 'temp' : 'custom';
  const suffix = isClean ? '-clean' : isStrict ? '-strict' : '';

  return {
    mode: resolvedMode,
    baseDir,
    tempBaseDir,
    mainDir: path.join(baseDir, 'main'),
    wtCodexDir: path.join(baseDir, 'wt-codex'),
    wtClaudeDir: path.join(baseDir, 'wt-claude'),
    aclBeforeFile: path.join(baseDir, `acl-before${suffix}.txt`),
    aclAfterFile: path.join(baseDir, `acl-after${suffix}.txt`),
    codexHomeDir: path.join(tempBaseDir, 'codex-home'),
    claudeConfigDir: path.join(tempBaseDir, 'claude-config'),
  };
}

/**
 * Resolves the list of paths required for VR-210 ACL baseline / post-run snapshots:
 * - baseDir (group root folder itself)
 * - main\.git
 * - main\.git\objects
 * - main\.git\worktrees and all subdirectories under main\.git\worktrees\*
 * - wt-codex and wt-codex\.git
 * - wt-claude and wt-claude\.git
 * - H:\, %TEMP%, %LOCALAPPDATA%
 */
export function collectWorktreeAclTargets(paths = getP2bPaths('clean')) {
  const targets = [];
  const mainGit = path.join(paths.mainDir, '.git');
  const mainObjects = path.join(mainGit, 'objects');
  const mainWorktrees = path.join(mainGit, 'worktrees');

  targets.push(paths.baseDir);
  targets.push(mainGit);
  targets.push(mainObjects);
  targets.push(mainWorktrees);

  if (fs.existsSync(mainWorktrees)) {
    const entries = fs.readdirSync(mainWorktrees).sort();
    for (const entry of entries) {
      targets.push(path.join(mainWorktrees, entry));
    }
  }

  targets.push(paths.wtCodexDir);
  targets.push(path.join(paths.wtCodexDir, '.git'));
  targets.push(paths.wtClaudeDir);
  targets.push(path.join(paths.wtClaudeDir, '.git'));

  targets.push('H:\\');
  if (process.env.TEMP) targets.push(path.resolve(process.env.TEMP));
  if (process.env.LOCALAPPDATA) targets.push(path.resolve(process.env.LOCALAPPDATA));

  return [...new Set(targets)];
}

export function runIcacls(target) {
  try {
    return execFileSync('icacls', [target], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trimEnd();
  } catch (err) {
    return `ERROR (exit=${err.status ?? -1}): ${((err.stdout || '') + '\n' + (err.stderr || '')).trim()}`;
  }
}

/**
 * Runs `icacls` on each target and returns structured entries plus formatted text.
 */
export function captureAclSnapshot(targets) {
  const entries = [];
  const blocks = [];

  for (const target of targets) {
    if (!fs.existsSync(target)) {
      const text = `<MISSING: ${target}>`;
      entries.push({ target, exists: false, output: text });
      blocks.push(`=== TARGET: ${target} ===\n${text}\n`);
      continue;
    }

    const output = runIcacls(target);
    entries.push({ target, exists: true, output });
    blocks.push(`=== TARGET: ${target} ===\n${output}\n`);
  }

  return {
    entries,
    text: blocks.join('\n'),
  };
}

/**
 * Normalizes `icacls` output by removing the trailing "Successfully processed ..." summary line
 * so semantic ACL lines can be diffed cleanly per target.
 */
export function extractAclLines(icaclsOutput) {
  return icaclsOutput
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0 && !/^Successfully processed \d+ files; Failed processing \d+ files/i.test(line));
}

export function diffAclSnapshots(beforeEntries, afterEntries) {
  const beforeMap = new Map(beforeEntries.map((e) => [e.target, e]));
  const afterMap = new Map(afterEntries.map((e) => [e.target, e]));
  const allTargets = [...new Set([...beforeMap.keys(), ...afterMap.keys()])];

  const diffs = [];
  for (const target of allTargets) {
    const b = beforeMap.get(target);
    const a = afterMap.get(target);
    const bLines = b ? extractAclLines(b.output) : [];
    const aLines = a ? extractAclLines(a.output) : [];
    const added = aLines.filter((l) => !bLines.includes(l));
    const removed = bLines.filter((l) => !aLines.includes(l));
    if (added.length > 0 || removed.length > 0 || Boolean(b?.exists) !== Boolean(a?.exists)) {
      diffs.push({
        target,
        beforeExists: Boolean(b?.exists),
        afterExists: Boolean(a?.exists),
        added,
        removed,
        beforeLines: bLines,
        afterLines: aLines,
      });
    }
  }
  return diffs;
}

export function parseAclTextToEntries(text) {
  const entries = [];
  const sections = text.split(/^=== TARGET: /m).slice(1);
  for (const sec of sections) {
    const nlIdx = sec.search(/\r?\n/);
    if (nlIdx === -1) continue;
    const headerLine = sec.slice(0, nlIdx);
    const target = headerLine.replace(/\s*===\s*$/, '').trim();
    const output = sec.slice(nlIdx).replace(/^\r?\n/, '').trimEnd();
    entries.push({
      target,
      exists: !output.startsWith('<MISSING:'),
      output,
    });
  }
  return entries;
}

/**
 * Parses `icacls` output for a single target into structured ACE entries:
 * { target, principal, rights, inherited, raw }
 */
export function parseIcaclsAces(target, icaclsOutput) {
  const lines = extractAclLines(icaclsOutput);
  const aces = [];
  for (let i = 0; i < lines.length; i++) {
    let rest = lines[i];
    if (i === 0 && rest.toLowerCase().startsWith(target.toLowerCase() + ' ')) {
      rest = rest.slice(target.length + 1);
    }
    rest = rest.trim();
    if (!rest || rest.startsWith('<MISSING:') || rest.startsWith('ERROR ')) continue;
    const colonIdx = rest.indexOf(':');
    if (colonIdx === -1) {
      aces.push({ target, principal: rest, rights: '', inherited: false, raw: rest });
      continue;
    }
    const principal = rest.slice(0, colonIdx).trim();
    const rights = rest.slice(colonIdx + 1).trim();
    const inherited = /\(I\)/i.test(rights);
    aces.push({ target, principal, rights, inherited, raw: rest });
  }
  return aces;
}

/**
 * Compares two ACL snapshots (array of { target, exists, output }) at ACE granularity.
 * Returns { target, added: ACE[], removed: ACE[] } for targets with any difference.
 */
export function diffAclAces(beforeEntries, afterEntries) {
  const beforeMap = new Map(beforeEntries.map((e) => [e.target, e]));
  const afterMap = new Map(afterEntries.map((e) => [e.target, e]));
  const allTargets = [...new Set([...beforeMap.keys(), ...afterMap.keys()])];
  const diffs = [];

  for (const target of allTargets) {
    const b = beforeMap.get(target);
    const a = afterMap.get(target);
    const bAces = b ? parseIcaclsAces(target, b.output) : [];
    const aAces = a ? parseIcaclsAces(target, a.output) : [];
    const bSet = new Set(bAces.map((x) => x.raw));
    const aSet = new Set(aAces.map((x) => x.raw));
    const added = aAces.filter((x) => !bSet.has(x.raw));
    const removed = bAces.filter((x) => !aSet.has(x.raw));
    if (added.length > 0 || removed.length > 0 || Boolean(b?.exists) !== Boolean(a?.exists)) {
      diffs.push({
        target,
        beforeExists: Boolean(b?.exists),
        afterExists: Boolean(a?.exists),
        added,
        removed,
      });
    }
  }
  return diffs;
}

export const CALL_BUDGET_LIMIT = 8;
export const CALL_BUDGET_MISSING_MESSAGE =
  '预算文件缺失，视为已用完，需要产品负责人重新批预算';
export const CALL_BUDGET_NO_LOCALAPPDATA_MESSAGE =
  'LOCALAPPDATA 未设置，拒绝回退到 %TEMP%（fail-closed）';

export function requireLocalAppData() {
  const localAppData = process.env.LOCALAPPDATA?.trim();
  if (!localAppData || !path.isAbsolute(localAppData)) {
    throw new Error(
      `${CALL_BUDGET_NO_LOCALAPPDATA_MESSAGE}（当前值：${localAppData || '<unset>'}）`,
    );
  }
  return path.resolve(localAppData);
}

export function getBudgetFilePath() {
  return path.join(requireLocalAppData(), 'nexus-p2b', 'call-budget.json');
}

export function readCallBudget() {
  let fp;
  try {
    fp = getBudgetFilePath();
  } catch (err) {
    if (err instanceof Error && err.message.includes(CALL_BUDGET_NO_LOCALAPPDATA_MESSAGE)) {
      return {
        used: CALL_BUDGET_LIMIT,
        limit: CALL_BUDGET_LIMIT,
        history: [],
        missing: true,
        warning: CALL_BUDGET_NO_LOCALAPPDATA_MESSAGE,
      };
    }
    throw err;
  }
  if (!fs.existsSync(fp)) {
    return {
      used: CALL_BUDGET_LIMIT,
      limit: CALL_BUDGET_LIMIT,
      history: [],
      missing: true,
      warning: CALL_BUDGET_MISSING_MESSAGE,
    };
  }
  const raw = fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '');
  let state;
  try {
    state = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `预算文件损坏，拒绝调用（fail-closed）：${fp}（JSON 解析失败：${err instanceof Error ? err.message : String(err)}）`,
    );
  }
  if (
    !state ||
    typeof state !== 'object' ||
    !Number.isInteger(state.used) ||
    state.used < 0 ||
    !Number.isInteger(state.limit) ||
    state.limit < 0 ||
    !Array.isArray(state.history)
  ) {
    throw new Error(`预算文件损坏，拒绝调用（fail-closed）：${fp}（字段类型或取值非法）`);
  }
  return state;
}

export function consumeCallBudget(label) {
  const state = readCallBudget();
  if (state.missing || state.used >= state.limit) {
    const reason = state.missing
      ? state.warning ?? CALL_BUDGET_MISSING_MESSAGE
      : 'Call budget exhausted';
    throw new Error(`${reason} (${state.used} / ${state.limit}). Stop and ask user before making another call.`);
  }
  const fp = getBudgetFilePath();
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  console.log(`[BUDGET] 即将发起真实调用 (${label})：当前已用 ${state.used} / ${state.limit}`);
  state.used += 1;
  state.history.push({ seq: state.used, label, ts: new Date().toISOString() });
  fs.writeFileSync(fp, JSON.stringify(state, null, 2), 'utf8');
  return state;
}

export const HARDENED_GIT_CONFIG_ARGS = [
  '-c',
  'core.hooksPath=NUL',
  '-c',
  'core.fsmonitor=',
  '-c',
  'commit.gpgsign=false',
];

export function runHardenedGit(cwd, gitArgs) {
  const fullArgs = [...HARDENED_GIT_CONFIG_ARGS, ...gitArgs];
  try {
    const stdout = execFileSync('git', fullArgs, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    });
    return { exitCode: 0, args: fullArgs, stdout: stdout.trimEnd(), stderr: '' };
  } catch (err) {
    return {
      exitCode: err.status ?? -1,
      args: fullArgs,
      stdout: (err.stdout || '').toString().trimEnd(),
      stderr: (err.stderr || '').toString().trimEnd(),
    };
  }
}

function sha256File(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function parseGitConfigIncludes(configText, gitDir) {
  const includes = [];
  let inIncludeSection = false;
  for (const rawLine of configText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const secMatch = line.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      const secName = secMatch[1].trim().toLowerCase();
      inIncludeSection = secName === 'include' || secName.startsWith('includeif ');
      continue;
    }
    if (inIncludeSection) {
      const kv = line.match(/^path\s*=\s*(.+)$/i);
      if (kv) {
        let p = kv[1].trim().replace(/^["']|["']$/g, '');
        if (!p.startsWith('~')) {
          const resolved = path.isAbsolute(p) ? path.resolve(p) : path.resolve(gitDir, p);
          includes.push(resolved);
        }
      }
    }
  }
  return [...new Set(includes)].sort();
}

/**
 * Captures SHA-256 hashes of main\.git\config (plus any [include]/[includeIf] files)
 * and all files under main\.git\hooks\ so platform commits can verify no tampering occurred.
 */
export function captureGitIntegritySnapshot(mainDir) {
  const gitDir = path.join(mainDir, '.git');
  const configPath = path.join(gitDir, 'config');
  const hooksDir = path.join(gitDir, 'hooks');
  const infoAttributesPath = path.join(gitDir, 'info', 'attributes');
  const worktreesDir = path.join(gitDir, 'worktrees');

  const files = {};
  if (fs.existsSync(configPath)) {
    files[configPath] = sha256File(configPath);
    const configText = fs.readFileSync(configPath, 'utf8');
    for (const incPath of parseGitConfigIncludes(configText, gitDir)) {
      files[incPath] = sha256File(incPath);
    }
  } else {
    files[configPath] = null;
  }

  files[infoAttributesPath] = sha256File(infoAttributesPath);

  if (fs.existsSync(worktreesDir)) {
    for (const entry of fs.readdirSync(worktreesDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const wtConfigPath = path.join(worktreesDir, entry.name, 'config.worktree');
        files[wtConfigPath] = sha256File(wtConfigPath);
      }
    }
  }

  if (fs.existsSync(hooksDir)) {
    const walkHooks = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkHooks(full);
        else files[full] = sha256File(full);
      }
    };
    walkHooks(hooksDir);
  }

  const sorted = {};
  for (const k of Object.keys(files).sort()) {
    sorted[k] = files[k];
  }
  return {
    capturedAt: new Date().toISOString(),
    gitDir,
    files: sorted,
  };
}

export function diffGitIntegritySnapshots(beforeSnap, afterSnap) {
  const allKeys = [...new Set([...Object.keys(beforeSnap.files), ...Object.keys(afterSnap.files)])].sort();
  const mismatches = [];
  for (const key of allKeys) {
    const b = beforeSnap.files[key] ?? null;
    const a = afterSnap.files[key] ?? null;
    if (b !== a) {
      mismatches.push({
        file: redactP2bString(key),
        beforeHash: b,
        afterHash: a,
      });
    }
  }
  return {
    ok: mismatches.length === 0,
    checkedCount: allKeys.length,
    mismatches,
  };
}

export function startPassThroughProxy(targetOrigin = 'http://127.0.0.1:3425') {
  const target = new URL(targetOrigin);
  const recorded = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyBuf = Buffer.concat(chunks);
      let model = null;
      try {
        const parsed = JSON.parse(bodyBuf.toString('utf8'));
        model = parsed?.model ?? null;
      } catch {}

      const headers = { ...req.headers, host: target.host };
      const proxyReq = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: req.url,
          method: req.method,
          headers,
        },
        (proxyRes) => {
          recorded.push({
            ts: new Date().toISOString(),
            method: req.method,
            path: req.url,
            model,
            statusCode: proxyRes.statusCode,
          });
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(res);
        }
      );
      proxyReq.on('error', (err) => {
        recorded.push({
          ts: new Date().toISOString(),
          method: req.method,
          path: req.url,
          model,
          error: err.message,
        });
        res.writeHead(502);
        res.end(err.message);
      });
      proxyReq.end(bodyBuf);
    });
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        recorded,
        close: () =>
          new Promise((r) => {
            server.closeAllConnections?.();
            server.close(r);
          }),
      });
    });
  });
}

export function getMagpieUsageRows(last = '3m') {
  const magpieCom = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'magpie', 'magpie.com');
  try {
    const out = execFileSync(magpieCom, ['usage', '--csv', '--last', last], {
      encoding: 'utf8',
      timeout: 5000,
    });
    const lines = out.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length <= 1) return [];
    const header = lines[0].split(',');
    return lines.slice(1).map((line) => {
      const cols = line.split(',');
      const obj = {};
      for (let i = 0; i < header.length; i++) obj[header[i]] = cols[i] ?? '';
      return obj;
    });
  } catch (err) {
    return [{ error: err.message }];
  }
}

/**
 * 从托管 config.toml 解析当前 model_provider 的 base_url。
 * 只支持 Codex 托管配置实际使用的简单 TOML 形态，解析失败返回 null。
 */
export function parseTomlModelProviderBaseUrl(configText) {
  if (typeof configText !== 'string') return null;
  const provider = configText.match(/^\s*model_provider\s*=\s*"([^"]+)"\s*$/m)?.[1] ?? null;
  let baseUrl = null;
  if (provider) {
    const escaped = provider.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const sectionRe = new RegExp(
      `^\\[model_providers\\.${escaped}\\]\\s*$([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`,
      'm',
    );
    baseUrl = configText.match(sectionRe)?.[1]?.match(/^\s*base_url\s*=\s*"([^"]+)"/m)?.[1] ?? null;
  }
  if (!baseUrl) {
    baseUrl = configText.match(/^\s*base_url\s*=\s*"([^"]+)"/m)?.[1] ?? null;
  }
  if (!baseUrl) return null;
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return null;
  }
  const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return {
    provider,
    baseUrl,
    protocol: parsed.protocol,
    host: parsed.hostname,
    port,
    origin: `${parsed.protocol}//${parsed.hostname}:${port}`,
  };
}

/** 零调用检测 TCP 端口是否正在监听。 */
export function isTcpPortListening(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** 读取 procguard job-info；文件缺失或正在原子改写时返回 null。 */
export function readJobInfoFile(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.rootPid !== 'number' || typeof parsed.seq !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

/** job-info 是否满足“出生即在 Job 内、KILL_ON_JOB_CLOSE、无 breakaway”。 */
export function verifyJobInfoFlags(info) {
  const KILL_ON_JOB_CLOSE = 0x2000;
  const limitFlagsInt = Number(info?.limitFlagsInt);
  const hasKill = info?.hasKillOnJobClose === true
    || (Number.isInteger(limitFlagsInt) && (limitFlagsInt & KILL_ON_JOB_CLOSE) !== 0);
  return {
    hasKillOnJobClose: hasKill,
    hasBreakawayOk: info?.hasBreakawayOk === true,
    hasSilentBreakawayOk: info?.hasSilentBreakawayOk === true,
    rootInJob: info?.rootInJob === true,
  };
}



