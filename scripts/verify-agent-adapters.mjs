#!/usr/bin/env node
/**
 * Stage 8: Mainstream Coding Agent CLI Feasibility Probe (Reproducible)
 *
 * Checks whether mainstream coding Agent CLIs are installed on the current machine,
 * inspects `--version` and `--help` output without guessing undocumented flags,
 * and emits a Markdown summary table.
 *
 * Usage:
 *   node scripts/verify-agent-adapters.mjs
 */

import { execFileSync } from 'node:child_process';
import os from 'node:os';

const AGENTS = [
  { name: 'Codex', binaries: ['codex'] },
  { name: 'Claude Code', binaries: ['claude'] },
  { name: 'Gemini CLI', binaries: ['gemini'] },
  { name: 'Cursor', binaries: ['cursor-agent', 'cursor'] },
  { name: 'Antigravity', binaries: ['antigravity', 'agy'] },
  { name: 'Qoder', binaries: ['qoder', 'qoder-cli'] },
  { name: 'TRAE', binaries: ['trae', 'trae-cli'] },
  { name: 'Kiro', binaries: ['kiro-cli', 'kiro'] },
  { name: 'OpenCode', binaries: ['opencode'] },
];

const isWindows = process.platform === 'win32';
const lookupCmd = isWindows ? 'where' : 'which';

function safeExec(cmd, args, timeoutMs = 4000) {
  try {
    const out = execFileSync(cmd, args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, stdout: out.trim() };
  } catch (err) {
    return {
      ok: false,
      stdout: (err?.stdout || '').toString().trim(),
      stderr: (err?.stderr || '').toString().trim(),
      code: err?.status ?? -1,
    };
  }
}

function findBinary(candidates) {
  for (const bin of candidates) {
    const res = safeExec(lookupCmd, [bin]);
    if (res.ok && res.stdout) {
      const firstLine = res.stdout.split(/\r?\n/)[0].trim();
      return { binary: bin, path: firstLine };
    }
  }
  return null;
}

function summarizeHelpFlags(helpText) {
  const hints = [];
  if (/--json|output-format|stream-json/i.test(helpText)) hints.push('含结构化输出参数');
  if (/--print|-p\b|exec\b|non-interactive/i.test(helpText)) hints.push('含非交互模式线索');
  if (/--approval|--permission|--sandbox|--dangerously/i.test(helpText)) hints.push('含权限/审批参数');
  if (/--cwd|--dir|-C\b/i.test(helpText)) hints.push('含工作目录参数');
  return hints.length > 0 ? hints.join('、') : '需人工阅读 --help 明细';
}

console.log(`# Agent CLI 本机探测结果`);
console.log(`- 运行时间: ${new Date().toISOString()}`);
console.log(`- 操作系统: ${os.type()} ${os.release()} (${process.platform}/${process.arch})`);
console.log(`- Node.js: ${process.version}`);
console.log('');
console.log('| Agent | 可执行文件 | 安装状态 | 版本 | 帮助线索（--help） | 结论 |');
console.log('| :--- | :--- | :--- | :--- | :--- | :--- |');

for (const agent of AGENTS) {
  const found = findBinary(agent.binaries);
  if (!found) {
    console.log(
      `| ${agent.name} | \`${agent.binaries.join(' / ')}\` | 未安装 | - | 未在 PATH 中找到 | 未验证 |`
    );
    continue;
  }

  const ver = safeExec(found.binary, ['--version']);
  const help = safeExec(found.binary, ['--help']);
  const versionLine = (ver.stdout || ver.stderr || '未知').split(/\r?\n/)[0].slice(0, 60);
  const helpSummary = help.ok || help.stdout
    ? summarizeHelpFlags(`${help.stdout}\n${help.stderr || ''}`)
    : '无法获取 --help';

  console.log(
    `| ${agent.name} | \`${found.binary}\` (${found.path}) | 已安装 | ${versionLine} | ${helpSummary} | 待逐项跑通 |`
  );
}
