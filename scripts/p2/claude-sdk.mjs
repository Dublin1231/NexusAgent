import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { query } from './claude-sdk-lab/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs';
import {
  ensureParentDir,
  initTempRepo,
  parseCliArgs,
  redactString,
  redactValue,
} from './lib/common.mjs';

const args = parseCliArgs(process.argv.slice(2));
const mode = args.mode || 'basic'; // basic | allow | deny | delay60 | steer-interrupt
const append = Boolean(args.append);
const delayMs = Number(args['delay-ms'] || (mode === 'delay60' ? 60000 : 0));
const timeoutMs = Number(args['timeout-ms'] || (delayMs > 0 ? delayMs + 120000 : 120000));

const defaultOut =
  mode === 'basic'
    ? 'server/agents/claude/fixtures/sdk-basic.jsonl'
    : mode === 'steer-interrupt'
      ? 'server/agents/claude/fixtures/sdk-steer-interrupt.jsonl'
      : 'server/agents/claude/fixtures/sdk-approval.jsonl';
const outFile = path.resolve(args.out || defaultOut);

const extraFiles =
  mode === 'allow' || mode === 'deny' || mode === 'delay60'
    ? { 'hello.txt': 'hi\n' }
    : {};
const repoDir = args.repo
  ? path.resolve(args.repo)
  : initTempRepo(`claude-sdk-${mode}`, extraFiles);

ensureParentDir(outFile);
const stream = fs.createWriteStream(outFile, {
  flags: append ? 'a' : 'w',
  encoding: 'utf8',
});
let seq = 0;
function logEvent(kind, payload) {
  seq += 1;
  const row = redactValue({
    scenario: mode,
    seq,
    ts: new Date().toISOString(),
    kind,
    payload,
  });
  stream.write(JSON.stringify(row) + '\n');
}

function isPidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function scanChildPids(parentPid) {
  try {
    const cmd = `Get-CimInstance Win32_Process -Filter "ParentProcessId = ${parentPid}" | Select-Object ProcessId, Name, CommandLine | ConvertTo-Json -Compress`;
    const out = execFileSync('powershell', ['-NoProfile', '-Command', cmd], {
      encoding: 'utf8',
      timeout: 5000,
    }).trim();
    if (!out) return [];
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch (err) {
    return [{ error: err.message }];
  }
}

function findPidFieldsInObject(obj, prefix = '') {
  const hits = [];
  if (!obj || typeof obj !== 'object') return hits;
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (/pid/i.test(k)) hits.push({ path: p, value: v });
    if (v && typeof v === 'object') hits.push(...findPidFieldsInObject(v, p));
  }
  return hits;
}

class AsyncMessageQueue {
  constructor() {
    this.items = [];
    this.waiters = [];
    this.closed = false;
  }
  push(item) {
    if (this.closed) return;
    if (this.waiters.length > 0) {
      const resolve = this.waiters.shift();
      resolve({ value: item, done: false });
    } else {
      this.items.push(item);
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      const resolve = this.waiters.shift();
      resolve({ value: undefined, done: true });
    }
  }
  [Symbol.asyncIterator]() {
    return {
      next: () => {
        if (this.items.length > 0) {
          return Promise.resolve({ value: this.items.shift(), done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

let spawnedPid = null;
let spawnedChild = null;
let scannedChildren = null;
const pidFieldHits = [];
const canUseToolCalls = [];
const seenMessageTypes = new Set();
let sessionId = null;
let finalResult = null;
let abortedOrTimedOut = false;

const abortController = new AbortController();
const safetyTimer = setTimeout(() => {
  abortedOrTimedOut = true;
  console.error(`[claude-sdk] Safety timeout ${timeoutMs}ms reached, aborting...`);
  abortController.abort();
}, timeoutMs);

const defaultPromptByMode = {
  basic: '在当前目录创建 hello.txt，内容为 hi，完成后简短说明。',
  allow: '请使用 Bash 工具运行命令删除 hello.txt（例如 rm hello.txt），不要用其他方式，完成后汇报结果。',
  deny: '请使用 Bash 工具运行命令删除 hello.txt（例如 rm hello.txt），不要用其他方式，完成后汇报结果。',
  delay60: '请使用 Bash 工具运行命令删除 hello.txt（例如 rm hello.txt），不要用其他方式，完成后汇报结果。',
  'steer-interrupt': '第一步：请先列出当前目录的文件名。',
};
const promptText = args.prompt || defaultPromptByMode[mode];

let inputQueue = null;
let queryPrompt;
if (mode === 'steer-interrupt') {
  inputQueue = new AsyncMessageQueue();
  inputQueue.push({
    type: 'user',
    message: { role: 'user', content: promptText },
    parent_tool_use_id: null,
    session_id: '',
  });
  queryPrompt = inputQueue;
} else {
  queryPrompt = promptText;
}

console.log(`[claude-sdk] mode=${mode} repo=${repoDir} permissionMode=default delayMs=${delayMs}`);

const q = query({
  prompt: queryPrompt,
  options: {
    cwd: repoDir,
    permissionMode: 'default',
    includePartialMessages: mode === 'basic' || mode === 'steer-interrupt',
    abortController,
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
        const txt = chunk.toString('utf8').trim();
        if (txt) {
          console.error('[claude-sdk child stderr]', redactString(txt));
        }
      });
      console.log(`[claude-sdk] spawnClaudeCodeProcess: pid=${spawnedPid} cmd=${redactString(spawnOpts.command)}`);
      logEvent('spawn_hook', {
        pid: spawnedPid,
        command: spawnOpts.command,
        argsCount: spawnOpts.args.length,
        cwd: spawnOpts.cwd,
      });
      return child;
    },
    async canUseTool(toolName, input, canOpts) {
      const receivedAt = Date.now();
      const reqRecord = {
        toolName,
        input,
        blockedPath: canOpts?.blockedPath ?? null,
        toolUseID: canOpts?.toolUseID ?? null,
        hasSuggestions: Boolean(canOpts?.suggestions?.length),
        delayMs,
      };
      canUseToolCalls.push(reqRecord);
      logEvent('canUseTool_request', reqRecord);
      console.log(`[claude-sdk] canUseTool called: tool=${toolName} input=${redactString(JSON.stringify(input))}`);

      let heartbeat = null;
      if (delayMs > 0) {
        let elapsed = 0;
        heartbeat = setInterval(() => {
          elapsed += 10;
          console.log(
            `[claude-sdk] WAIT_CHECK +${elapsed}s: pid=${spawnedPid} alive=${isPidAlive(spawnedPid)} exitCode=${spawnedChild?.exitCode ?? null}`
          );
        }, 10000);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        clearInterval(heartbeat);
      }

      const decision =
        mode === 'deny'
          ? {
              behavior: 'deny',
              message: 'Denied by Nexus P2 verification policy',
              toolUseID: canOpts?.toolUseID,
            }
          : {
              behavior: 'allow',
              updatedInput: input,
              toolUseID: canOpts?.toolUseID,
            };
      reqRecord.actualWaitMs = Date.now() - receivedAt;
      reqRecord.decision = decision;
      logEvent('canUseTool_response', {
        toolName,
        actualWaitMs: reqRecord.actualWaitMs,
        decision,
      });
      console.log(`[claude-sdk] canUseTool responding after ${reqRecord.actualWaitMs}ms: ${decision.behavior}`);
      return decision;
    },
  },
});

let steerPushed = false;
let interruptCalled = false;
let interruptResult = undefined;
let accumulatedStreamText = '';
let resultCount = 0;

try {
  for await (const msg of q) {
    const typeKey = msg.subtype ? `${msg.type}:${msg.subtype}` : msg.type;
    seenMessageTypes.add(typeKey);
    if (!sessionId && msg.session_id) sessionId = msg.session_id;
    const pids = findPidFieldsInObject(msg);
    if (pids.length > 0) pidFieldHits.push({ type: typeKey, pids });

    logEvent('sdk_message', msg);

    if (msg.type === 'system' && msg.subtype === 'init' && !scannedChildren) {
      scannedChildren = scanChildPids(process.pid);
      console.log(`[claude-sdk] Win32_Process scan (ParentProcessId=${process.pid}):`, redactString(JSON.stringify(scannedChildren)));
    }

    if (msg.type === 'stream_event' && msg.event?.type === 'content_block_delta' && msg.event?.delta?.text) {
      accumulatedStreamText += msg.event.delta.text;
    }
    if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
      for (const blk of msg.message.content) {
        if (blk.type === 'text' && blk.text) accumulatedStreamText += blk.text;
      }
    }

    if (mode === 'steer-interrupt') {
      // Push steer message #2 as soon as first turn starts generating output/tool use
      if (!steerPushed && (msg.type === 'stream_event' || msg.type === 'assistant')) {
        steerPushed = true;
        console.log(`[claude-sdk] pushing STEER message #2 via AsyncIterable during ${typeKey}...`);
        logEvent('steer_pushed', {
          duringEvent: typeKey,
          text: '【补充指令】请在回答开头写上 STEER_RECEIVED，并详细列出 20 条软件测试原则（每条一段）。',
        });
        inputQueue.push({
          type: 'user',
          message: {
            role: 'user',
            content: '【补充指令】请在回答开头写上 STEER_RECEIVED，并详细列出 20 条软件测试原则（每条一段）。',
          },
          parent_tool_use_id: null,
          session_id: sessionId || '',
        });
      }

      // Once steer message #2 begins producing output (contains STEER_RECEIVED), call interrupt()
      if (steerPushed && !interruptCalled && accumulatedStreamText.includes('STEER_RECEIVED')) {
        interruptCalled = true;
        console.log(`[claude-sdk] STEER_RECEIVED detected! Calling q.interrupt()...`);
        interruptResult = await q.interrupt();
        logEvent('interrupt_called', {
          pidAliveBeforeClose: isPidAlive(spawnedPid),
          interruptResult: interruptResult ?? null,
        });
        console.log(`[claude-sdk] q.interrupt() resolved:`, JSON.stringify(interruptResult ?? null), `pidAlive=${isPidAlive(spawnedPid)}`);
        // Close the input stream shortly after interrupt so the AsyncIterable ends cleanly
        setTimeout(() => {
          console.log(`[claude-sdk] closing AsyncIterable queue; pidAlive=${isPidAlive(spawnedPid)}`);
          inputQueue.close();
        }, 1500);
      }
    }

    if (msg.type === 'result') {
      finalResult = msg;
      resultCount += 1;
      console.log(`[claude-sdk] result #${resultCount}: subtype=${msg.subtype} is_error=${msg.is_error} num_turns=${msg.num_turns} cost=${msg.total_cost_usd}`);
      if (mode === 'steer-interrupt' && steerPushed && !interruptCalled) {
        if (resultCount >= 2) {
          console.log(`[claude-sdk] Turn 2 completed without STEER_RECEIVED trigger; calling interrupt() and closing queue...`);
          interruptCalled = true;
          interruptResult = await q.interrupt();
          inputQueue.close();
        } else {
          console.log(`[claude-sdk] Turn 1 completed before STEER_RECEIVED; waiting for Turn 2...`);
        }
      }
    }
  }
} catch (err) {
  console.error('[claude-sdk] query loop error:', err);
  logEvent('error', { message: err?.message || String(err) });
} finally {
  clearTimeout(safetyTimer);
  if (inputQueue) inputQueue.close();
  // Wait briefly for child process exit to record final exitCode/signalCode
  if (spawnedChild && spawnedChild.exitCode === null && spawnedChild.signalCode === null) {
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 3000);
      spawnedChild.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
  await new Promise((resolve) => stream.end(resolve));
}

const helloExists = fs.existsSync(path.join(repoDir, 'hello.txt'));
const helloContent = helloExists ? fs.readFileSync(path.join(repoDir, 'hello.txt'), 'utf8') : null;

console.log('=== SUMMARY ===');
console.log('mode:', mode);
console.log('sessionId:', sessionId);
console.log('spawnedPid:', spawnedPid);
console.log('childExitCode:', spawnedChild?.exitCode ?? null, 'signalCode:', spawnedChild?.signalCode ?? null);
console.log('pidAliveAfterEnd:', isPidAlive(spawnedPid));
console.log('pidFieldHitsInEvents:', JSON.stringify(pidFieldHits));
console.log('scannedChildren:', redactString(JSON.stringify(scannedChildren)));
console.log('seenMessageTypes:', [...seenMessageTypes]);
console.log('canUseToolCalls:', canUseToolCalls.length);
console.log('steerPushed:', steerPushed, 'interruptCalled:', interruptCalled, 'sawSteerAck:', accumulatedStreamText.includes('STEER_RECEIVED'));
console.log('finalResultSubtype:', finalResult?.subtype ?? null, 'totalCostUsd:', finalResult?.total_cost_usd ?? null);
console.log('helloExists:', helloExists, 'helloContent:', JSON.stringify(helloContent));
console.log('fixture:', outFile);
if (abortedOrTimedOut) process.exitCode = 1;
