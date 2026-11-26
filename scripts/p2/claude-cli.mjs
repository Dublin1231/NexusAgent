import { spawn } from 'node:child_process';
import path from 'node:path';
import {
  createJsonlLogger,
  initTempRepo,
  parseCliArgs,
  redactString,
  resolveClaudeEntrypoint,
} from './lib/common.mjs';

const args = parseCliArgs(process.argv.slice(2));
const repoDir = args.repo
  ? path.resolve(args.repo)
  : initTempRepo('claude-cli-stream');
const outFile = path.resolve(
  args.out || 'server/agents/claude/fixtures/cli-stream.jsonl'
);
const useStreamInput = args['stream-input'] !== 'false';
const promptText =
  args.prompt || '列出当前目录的文件名，只输出简短列表。';
const timeoutMs = Number(args['timeout-ms'] || 90000);

const entry = resolveClaudeEntrypoint();
const cliArgs = [
  ...entry.prefixArgs,
  '-p',
  '--output-format',
  'stream-json',
  '--verbose',
  '--permission-mode',
  'default',
];
if (useStreamInput) {
  cliArgs.push('--input-format', 'stream-json');
} else {
  cliArgs.push(promptText);
}

const logger = createJsonlLogger(outFile);
console.log(`[claude-cli] kind=${entry.kind} cmd=${entry.command}`);
console.log(`[claude-cli] args=${JSON.stringify(cliArgs)}`);

const child = spawn(entry.command, cliArgs, {
  cwd: repoDir,
  shell: false,
  windowsHide: true,
  stdio: [useStreamInput ? 'pipe' : 'ignore', 'pipe', 'pipe'],
});

console.log(`[claude-cli] spawned pid=${child.pid}`);

const seenTypes = new Set();
const stderrLines = [];
let buffer = '';
let gotResult = false;

const timer = setTimeout(() => {
  console.error(`[claude-cli] Timeout ${timeoutMs}ms, killing pid=${child.pid}`);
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
      const t = evt.subtype ? `${evt.type}:${evt.subtype}` : evt.type;
      seenTypes.add(t);
      logger.write(evt);
      if (evt.type === 'result') {
        gotResult = true;
        if (useStreamInput && !child.stdin.writableEnded) {
          child.stdin.end();
        }
      }
    } catch {
      console.error('[claude-cli] non-JSON stdout:', redactString(line));
    }
  }
});

child.stderr.on('data', (chunk) => {
  const txt = chunk.toString('utf8').trim();
  if (txt) stderrLines.push(redactString(txt));
});

if (useStreamInput) {
  const userMsg = {
    type: 'user',
    message: { role: 'user', content: promptText },
  };
  child.stdin.write(JSON.stringify(userMsg) + '\n');
}

const exitInfo = await new Promise((resolve) => {
  child.on('exit', (code, signal) => {
    clearTimeout(timer);
    resolve({ code, signal });
  });
});

if (buffer.trim()) {
  try {
    const evt = JSON.parse(buffer.trim());
    const t = evt.subtype ? `${evt.type}:${evt.subtype}` : evt.type;
    seenTypes.add(t);
    logger.write(evt);
  } catch {
    console.error('[claude-cli] trailing non-JSON:', redactString(buffer));
  }
}

await logger.close();

console.log('=== SUMMARY ===');
console.log('exitInfo:', JSON.stringify(exitInfo));
console.log('gotResult:', gotResult);
console.log('seenTypes:', [...seenTypes]);
console.log('stderrCount:', stderrLines.length);
if (stderrLines.length > 0) console.log('stderrSample:', stderrLines.slice(0, 3).join('\n'));
console.log('fixture:', outFile);
