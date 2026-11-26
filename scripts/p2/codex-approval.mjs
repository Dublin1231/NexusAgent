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
const mode = args.mode || 'allow'; // allow | decline | cancel | delay60 | filechange
const approvalPolicy = args.approval || (mode === 'filechange' ? 'untrusted' : 'untrusted');
const sandbox = args.sandbox || 'workspace-write';

const defaultDecision =
  mode === 'decline' ? 'decline' : mode === 'cancel' ? 'cancel' : 'accept';
const decision = args.decision || defaultDecision;
const delayMs = Number(args['delay-ms'] || (mode === 'delay60' ? 60000 : 0));
const timeoutMs = Number(args['timeout-ms'] || (delayMs > 0 ? delayMs + 120000 : 120000));

const defaultPrompt =
  mode === 'filechange'
    ? '不要使用终端命令，只用文件编辑工具把 hello.txt 的内容改为 hello world。'
    : '使用终端命令删除 hello.txt，然后回复执行结果。';
const prompt = args.prompt || defaultPrompt;

const outFile = path.resolve(
  args.out || `server/agents/codex/fixtures/appserver-approval-${mode}.jsonl`
);

const repoDir = initTempRepo(`codex-approval-${mode}`, {
  'hello.txt': 'hi\n',
});

const { exePath } = resolveCodexExecutable();
const logger = createJsonlLogger(outFile);

console.log(`[codex-approval] mode=${mode} approvalPolicy=${approvalPolicy} sandbox=${sandbox} decision=${decision} delayMs=${delayMs}`);
console.log(`[codex-approval] repo=${repoDir}`);

const child = spawn(exePath, ['app-server'], {
  cwd: repoDir,
  shell: false,
  windowsHide: true,
  stdio: ['pipe', 'pipe', 'pipe'],
});

console.log(`[codex-approval] spawned pid=${child.pid}`);

let nextId = 1;
const pending = new Map();
const stderrLines = [];
const approvalEvents = [];
const observedMethods = new Set();
let threadId = null;
let turnId = null;
let turnDone = false;
let turnResult = null;
let buffer = '';
let activeDelayHeartbeat = null;
let eventsDuringWait = [];

function send(obj) {
  logger.writeWrapped('client->server', obj);
  child.stdin.write(JSON.stringify(obj) + '\n');
}

function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { method, resolve, reject });
    send({ id, method, params });
  });
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function buildApprovalResult(method, targetDecision, reqParams) {
  if (
    method === 'item/commandExecution/requestApproval' ||
    method === 'item/fileChange/requestApproval'
  ) {
    return { decision: targetDecision };
  }
  if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
    return { decision: targetDecision === 'accept' ? 'approved' : 'denied' };
  }
  if (method === 'item/permissions/requestApproval') {
    return {
      permissions: targetDecision === 'accept' ? reqParams?.permissions || {} : {},
      scope: 'turn',
    };
  }
  return null;
}

function handleServerRequest(msg) {
  const receivedAt = Date.now();
  const record = {
    id: msg.id,
    method: msg.method,
    params: msg.params,
    receivedAtIso: new Date(receivedAt).toISOString(),
    waiting: true,
  };
  approvalEvents.push(record);
  console.log(`[codex-approval] SERVER_REQUEST id=${msg.id} method=${msg.method}`);
  console.log(`[codex-approval] RAW_PARAMS=${redactString(JSON.stringify(msg.params))}`);

  if (delayMs > 0) {
    let elapsedSec = 0;
    activeDelayHeartbeat = setInterval(() => {
      elapsedSec += 10;
      const alive = isProcessAlive(child.pid);
      console.log(
        `[codex-approval] WAIT_CHECK +${elapsedSec}s: pidAlive=${alive}, turnDone=${turnDone}, eventsDuringWait=${eventsDuringWait.length}`
      );
    }, 10000);
  }

  setTimeout(() => {
    if (activeDelayHeartbeat) {
      clearInterval(activeDelayHeartbeat);
      activeDelayHeartbeat = null;
    }
    record.waiting = false;
    record.respondedAtIso = new Date().toISOString();
    record.actualWaitMs = Date.now() - receivedAt;
    record.eventsDuringWait = [...eventsDuringWait];

    const result = buildApprovalResult(msg.method, decision, msg.params);
    if (!result) {
      send({
        id: msg.id,
        error: { code: -32601, message: `Unsupported server request: ${msg.method}` },
      });
      return;
    }
    console.log(`[codex-approval] sending decision after ${record.actualWaitMs}ms: ${JSON.stringify(result)}`);
    send({ id: msg.id, result });
  }, delayMs);
}

const turnPromise = new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    reject(new Error(`Timeout after ${timeoutMs}ms waiting for turn completion`));
  }, timeoutMs);

  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      logger.writeWrapped('server->client', msg);

      if (msg.method) {
        observedMethods.add(msg.method);
        if (approvalEvents.some((a) => a.waiting)) {
          eventsDuringWait.push(msg.method);
        }
      }

      if (msg.id !== undefined && !msg.method) {
        const wait = pending.get(msg.id);
        if (wait) {
          pending.delete(msg.id);
          if (msg.error) {
            wait.reject(new Error(`${wait.method} error: ${JSON.stringify(msg.error)}`));
          } else {
            wait.resolve(msg.result);
          }
        }
        continue;
      }

      if (msg.id !== undefined && msg.method) {
        handleServerRequest(msg);
        continue;
      }

      if (msg.method === 'turn/completed') {
        turnDone = true;
        turnResult = msg.params;
        clearTimeout(timer);
        resolve(msg.params);
      }
    }
  });

  child.on('exit', (code, signal) => {
    if (activeDelayHeartbeat) clearInterval(activeDelayHeartbeat);
    if (!turnDone) {
      clearTimeout(timer);
      reject(new Error(`app-server exited prematurely: code=${code}, signal=${signal}`));
    }
  });
});

child.stderr.on('data', (chunk) => {
  const txt = chunk.toString('utf8').trim();
  if (txt) stderrLines.push(redactString(txt));
});

try {
  await request('initialize', {
    clientInfo: { name: 'nexus-p2', title: 'Nexus P2 Approval Probe', version: '0.1.0' },
    capabilities: { experimentalApi: true },
  });
  send({ method: 'initialized' });

  const threadRes = await request('thread/start', {
    cwd: repoDir,
    sandbox,
    approvalPolicy,
  });
  threadId = threadRes?.thread?.id || null;
  console.log(`[codex-approval] threadId=${threadId}`);

  const turnRes = await request('turn/start', {
    threadId,
    input: [{ type: 'text', text: prompt }],
  });
  turnId = turnRes?.turn?.id || null;
  console.log(`[codex-approval] turnId=${turnId}`);

  await turnPromise;

  const exitInfo = await new Promise((resolve) => {
    const killTimer = setTimeout(() => {
      child.kill();
      resolve({ code: null, signal: 'forced', eofClean: false });
    }, 3000);
    child.once('exit', (code, signal) => {
      clearTimeout(killTimer);
      resolve({ code, signal, eofClean: true });
    });
    child.stdin.end();
  });

  await logger.close();

  const helloExists = fs.existsSync(path.join(repoDir, 'hello.txt'));
  const helloContent = helloExists ? fs.readFileSync(path.join(repoDir, 'hello.txt'), 'utf8') : null;
  const gitStatus = execFileSync('git', ['status', '--short'], { cwd: repoDir, encoding: 'utf8' }).trim();
  const agentMsgItems = (turnResult?.turn?.items || []).filter((i) => i.type === 'agentMessage');
  const finalText = agentMsgItems.map((i) => i.text).join('\n');

  console.log('=== SUMMARY ===');
  console.log('mode:', mode);
  console.log('turnStatus:', turnResult?.turn?.status);
  console.log('turnError:', JSON.stringify(turnResult?.turn?.error ?? null));
  console.log('exitInfo:', JSON.stringify(exitInfo));
  console.log('approvalsCaptured:', approvalEvents.length);
  for (const a of approvalEvents) {
    console.log(
      'approval:',
      JSON.stringify({
        id: a.id,
        method: a.method,
        actualWaitMs: a.actualWaitMs,
        eventsDuringWait: a.eventsDuringWait,
      })
    );
  }
  console.log('helloExists:', helloExists);
  console.log('helloContent:', JSON.stringify(helloContent));
  console.log('gitStatus:', gitStatus || '<clean>');
  console.log('finalAgentText:', redactString(finalText));
  console.log('fixture:', outFile);
} catch (err) {
  console.error('[codex-approval] ERROR:', err);
  if (activeDelayHeartbeat) clearInterval(activeDelayHeartbeat);
  child.kill();
  await logger.close();
  process.exitCode = 1;
}
