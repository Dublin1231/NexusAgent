import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const CURRENT_USER = os.userInfo().username;
const CURRENT_HOST = os.hostname();

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Redacts sensitive information (API keys, tokens, emails, OS username in paths, hostname)
 * without corrupting integers, timestamps, or UUIDs.
 */
export function redactString(input) {
  if (typeof input !== 'string') return input;
  let s = input;

  // API keys / tokens / bearer / JWT
  s = s.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <REDACTED>');
  s = s.replace(/\bsk-[A-Za-z0-9_*-]{6,}/g, '<REDACTED>');
  s = s.replace(/\bgh[pousr]_[A-Za-z0-9_]{10,}/g, '<REDACTED>');
  s = s.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '<REDACTED>');

  // Email addresses
  s = s.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '<REDACTED>');

  // Username in paths, DOMAIN\user, or standalone mentions (safe even when username is numeric)
  if (CURRENT_USER) {
    const uEsc = escapeRegex(CURRENT_USER);
    s = s.replace(new RegExp(`([/\\\\]Users[/\\\\])${uEsc}(?=[/\\\\]|$|"|')`, 'gi'), '$1<REDACTED>');
    s = s.replace(new RegExp(`([A-Za-z0-9_.-]+\\\\)${uEsc}(?=\\b|$|"|')`, 'gi'), '$1<REDACTED>');
    s = s.replace(new RegExp(`\\b${uEsc}\\b`, 'g'), '<REDACTED>');
    if (s === CURRENT_USER) {
      s = '<REDACTED>';
    }
  }

  // Hostname (exact token/word boundary)
  if (CURRENT_HOST && CURRENT_HOST.length >= 3) {
    const hEsc = escapeRegex(CURRENT_HOST);
    s = s.replace(new RegExp(`\\b${hEsc}\\b`, 'gi'), '<REDACTED>');
  }

  return s;
}

export function redactValue(val) {
  if (typeof val === 'string') return redactString(val);
  if (Array.isArray(val)) return val.map(redactValue);
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (/^(api[_-]?key|token|access[_-]?token|refresh[_-]?token|secret|password|authorization)$/i.test(k) && typeof v === 'string') {
        out[k] = '<REDACTED>';
      } else {
        out[k] = redactValue(v);
      }
    }
    return out;
  }
  return val;
}

/**
 * Resolves the native Windows `codex.exe` binary without using `shell: true` on `.cmd`.
 */
export function resolveCodexExecutable() {
  const whereOut = execFileSync('where.exe', ['codex'], { encoding: 'utf8' });
  const candidates = whereOut.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const npmBinDir = path.dirname(candidates[0]);
  const codexJs = path.join(npmBinDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  if (!fs.existsSync(codexJs)) {
    throw new Error(`Cannot locate codex.js near ${candidates[0]} (checked ${codexJs})`);
  }
  const req = createRequire(codexJs);
  const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const pkgName = process.arch === 'arm64' ? '@openai/codex-win32-arm64' : '@openai/codex-win32-x64';
  const pkgJson = req.resolve(`${pkgName}/package.json`);
  const exePath = path.join(path.dirname(pkgJson), 'vendor', triple, 'bin', 'codex.exe');
  if (!fs.existsSync(exePath)) {
    throw new Error(`Native codex.exe not found at ${exePath}`);
  }
  return {
    exePath,
    codexJs,
    codexPackageRoot: path.dirname(path.dirname(codexJs)),
  };
}

/**
 * Resolves the npm-installed Claude Code CLI JS entrypoint (`cli.js`) or native executable
 * so `child_process.spawn` can run with `shell: false`.
 */
export function resolveClaudeEntrypoint() {
  const whereOut = execFileSync('where.exe', ['claude'], { encoding: 'utf8' });
  const candidates = whereOut.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const exeCandidate = candidates.find(c => /\.exe$/i.test(c));
  if (exeCandidate && fs.existsSync(exeCandidate)) {
    return { command: exeCandidate, prefixArgs: [], kind: 'exe' };
  }
  const npmBinDir = path.dirname(candidates[0]);
  const binExe = path.join(npmBinDir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  if (fs.existsSync(binExe)) {
    return { command: binExe, prefixArgs: [], kind: 'npm-bin-exe' };
  }
  const cliJs = path.join(npmBinDir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
  if (fs.existsSync(cliJs)) {
    return { command: process.execPath, prefixArgs: [cliJs], kind: 'node-cli-js', cliJs };
  }
  throw new Error(`Cannot locate claude.exe or cli.js near ${candidates.join(', ')}`);
}

/**
 * Creates a clean git repository under `%TEMP%\nexus-p2\<name>` with an initial commit.
 */
export function initTempRepo(name, extraFiles = {}) {
  const baseDir = path.join(process.env.TEMP || os.tmpdir(), 'nexus-p2');
  const repoDir = path.join(baseDir, name);
  fs.rmSync(repoDir, { recursive: true, force: true });
  fs.mkdirSync(repoDir, { recursive: true });

  execFileSync('git', ['init'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Nexus P2'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'nexus-p2@example.invalid'], { cwd: repoDir, stdio: 'pipe' });

  fs.writeFileSync(path.join(repoDir, 'README.md'), '# NexusAgent P2 Temp Repo\n', 'utf8');
  for (const [relPath, content] of Object.entries(extraFiles)) {
    const abs = path.join(repoDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }

  execFileSync('git', ['add', '-A'], { cwd: repoDir, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'chore: initial commit'], { cwd: repoDir, stdio: 'pipe' });
  return repoDir;
}

export function ensureParentDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

export function createJsonlLogger(filePath) {
  ensureParentDir(filePath);
  const stream = fs.createWriteStream(filePath, { flags: 'w', encoding: 'utf8' });
  let seq = 0;
  return {
    write(obj) {
      seq += 1;
      const sanitized = redactValue(obj);
      stream.write(JSON.stringify(sanitized) + '\n');
      return seq;
    },
    writeWrapped(dir, message) {
      seq += 1;
      const record = redactValue({
        seq,
        ts: new Date().toISOString(),
        dir,
        message,
      });
      stream.write(JSON.stringify(record) + '\n');
      return seq;
    },
    close() {
      return new Promise((resolve) => stream.end(resolve));
    },
  };
}

export function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      args[key] = next;
      i++;
    } else {
      args[key] = true;
    }
  }
  return args;
}
