/**
 * VR-206: Zero-cost login state detection for Codex CLI and Claude Code.
 * Does NOT read ~/.codex/auth.json or ~/.claude/* credential files.
 * Tests both current user environment and isolated empty config home in child env.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactString, resolveClaudeEntrypoint, resolveCodexExecutable } from './lib/common.mjs';

function runCmd(cmd, args, env) {
  try {
    const out = execFileSync(cmd, args, {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10000,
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

const tempBase = path.join(process.env.TEMP || os.tmpdir(), 'nexus-p2', 'vr206-isolated');
const emptyCodexHome = path.join(tempBase, 'codex-empty');
const emptyClaudeDir = path.join(tempBase, 'claude-empty');
fs.rmSync(tempBase, { recursive: true, force: true });
fs.mkdirSync(emptyCodexHome, { recursive: true });
fs.mkdirSync(emptyClaudeDir, { recursive: true });

const { exePath: codexExe } = resolveCodexExecutable();
const claudeEntry = resolveClaudeEntrypoint();

// 1. Codex normal env
const codexLoggedIn = runCmd(codexExe, ['login', 'status'], process.env);
// 2. Codex isolated empty CODEX_HOME (simulated not-logged-in)
const codexIsolated = runCmd(codexExe, ['login', 'status'], {
  ...process.env,
  CODEX_HOME: emptyCodexHome,
});

// 3. Claude normal env
const claudeLoggedIn = runCmd(claudeEntry.command, [...claudeEntry.prefixArgs, 'auth', 'status'], process.env);
// 4. Claude isolated empty CLAUDE_CONFIG_DIR (simulated not-logged-in)
const claudeIsolated = runCmd(claudeEntry.command, [...claudeEntry.prefixArgs, 'auth', 'status'], {
  ...process.env,
  CLAUDE_CONFIG_DIR: emptyClaudeDir,
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_AUTH_TOKEN: '',
});
// 5. Claude isolated empty CLAUDE_CONFIG_DIR + ANTHROPIC_API_KEY injected
const claudeApiKeyEnv = runCmd(claudeEntry.command, [...claudeEntry.prefixArgs, 'auth', 'status'], {
  ...process.env,
  CLAUDE_CONFIG_DIR: emptyClaudeDir,
  ANTHROPIC_API_KEY: 'dummy-probe-not-sent',
});

function classifyCodex(res) {
  if (res.exitCode === 0) return 'logged_in';
  if (res.exitCode === 1 && /not logged in/i.test(res.stdout + '\n' + res.stderr)) return 'installed_not_logged_in';
  return 'unknown';
}

function classifyClaude(res) {
  try {
    const j = JSON.parse(res.stdout);
    if (j.loggedIn === true) return 'logged_in';
    if (j.loggedIn === false) return 'installed_not_logged_in';
  } catch {}
  return 'unknown';
}

const report = {
  codex: {
    normalEnv: {
      state: classifyCodex(codexLoggedIn),
      exitCode: codexLoggedIn.exitCode,
      stdout: redactString(codexLoggedIn.stdout),
      stderr: redactString(codexLoggedIn.stderr),
    },
    isolatedEmptyHome: {
      state: classifyCodex(codexIsolated),
      exitCode: codexIsolated.exitCode,
      stdout: redactString(codexIsolated.stdout),
      stderr: redactString(codexIsolated.stderr),
    },
  },
  claude: {
    normalEnv: {
      state: classifyClaude(claudeLoggedIn),
      exitCode: claudeLoggedIn.exitCode,
      stdout: redactString(claudeLoggedIn.stdout),
      stderr: redactString(claudeLoggedIn.stderr),
    },
    isolatedEmptyConfigDir: {
      state: classifyClaude(claudeIsolated),
      exitCode: claudeIsolated.exitCode,
      stdout: redactString(claudeIsolated.stdout),
      stderr: redactString(claudeIsolated.stderr),
    },
    isolatedEmptyConfigDirWithApiKeyEnv: {
      state: classifyClaude(claudeApiKeyEnv),
      exitCode: claudeApiKeyEnv.exitCode,
      stdout: redactString(claudeApiKeyEnv.stdout),
      stderr: redactString(claudeApiKeyEnv.stderr),
    },
  },
};

console.log(JSON.stringify(report, null, 2));
