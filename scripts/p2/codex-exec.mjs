import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  createJsonlLogger,
  initTempRepo,
  parseCliArgs,
  redactString,
  resolveCodexExecutable,
} from './lib/common.mjs';

const args = parseCliArgs(process.argv.slice(2));
const repoDir = args.repo
  ? path.resolve(args.repo)
  : initTempRepo('codex-exec-basic');
const prompt =
  args.prompt ||
  '创建 hello.txt，内容为 hi，然后 git add 并 commit';
const outFile = path.resolve(
  args.out || 'server/agents/codex/fixtures/exec-basic.jsonl'
);
const sandbox = args.sandbox || 'workspace-write';
const timeoutMs = Number(args['timeout-ms'] || 120000);

const { exePath } = resolveCodexExecutable();
const logger = createJsonlLogger(outFile);

const cliArgs = ['exec', '--json', '--cd', repoDir, '--sandbox', sandbox, prompt];
console.log(`[codex-exec] exe=${exePath}`);
console.log(`[codex-exec] args=${JSON.stringify(cliArgs.slice(0, -1))} <prompt>`);

const child = spawn(exePath, cliArgs, {
  cwd: repoDir,
  shell: false,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
});

console.log(`[codex-exec] spawned pid=${child.pid}`);

const eventTypes = new Set();
const stderrLines = [];
let buffer = '';

const timer = setTimeout(() => {
  console.error(`[codex-exec] Timeout after ${timeoutMs}ms, killing pid=${child.pid}`);
  child.kill();
}, timeoutMs);

child.stdout.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  const lines = buffer.split(/\r?\n/);
  buffer = lines.pop() ?? '';
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const evt = JSON.parse(line);
      if (evt.type) eventTypes.add(evt.type);
      logger.write(evt);
    } catch {
      console.error('[codex-exec] non-JSON stdout:', redactString(line));
    }
  }
});

child.stderr.on('data', (chunk) => {
  const txt = chunk.toString('utf8').trim();
  if (txt) stderrLines.push(redactString(txt));
});

const exitRes = await new Promise((resolve) => {
  child.on('exit', (code, signal) => {
    clearTimeout(timer);
    resolve({ code, signal });
  });
});

if (buffer.trim()) {
  try {
    const evt = JSON.parse(buffer.trim());
    if (evt.type) eventTypes.add(evt.type);
    logger.write(evt);
  } catch {
    console.error('[codex-exec] trailing non-JSON stdout:', redactString(buffer));
  }
}

await logger.close();

const gitLog = execFileSync('git', ['log', '--oneline', '-n', '5'], { cwd: repoDir, encoding: 'utf8' }).trim();
const gitStatus = execFileSync('git', ['status', '--short'], { cwd: repoDir, encoding: 'utf8' }).trim();
const files = fs.readdirSync(repoDir);

console.log('=== SUMMARY ===');
console.log('exit:', JSON.stringify(exitRes));
console.log('eventTypes:', [...eventTypes]);
console.log('repoFiles:', files);
console.log('gitStatus:', gitStatus || '<clean>');
console.log('gitLog:', gitLog);
console.log('stderrLinesCount:', stderrLines.length);
if (stderrLines.length > 0) {
  console.log('stderrSample:', stderrLines.slice(0, 3).join('\n'));
}
console.log('fixture:', outFile);
