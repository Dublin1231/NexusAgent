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
  : initTempRepo('codex-appserver-basic');
const prompt =
  args.prompt ||
  '创建 hello.txt，内容为 hi，然后 git add 并 commit';
const outFile = path.resolve(
  args.out || 'server/agents/codex/fixtures/appserver-basic.jsonl'
);
const approvalPolicy = args.approval || 'on-request';
const sandbox = args.sandbox || 'workspace-write';
const decision = args.decision || 'accept';
const delayMs = Number(args['delay-ms'] || 0);
const timeoutMs = Number(args['timeout-ms'] || (delayMs > 0 ? delayMs + 120000 : 120000));
const resumeThreadId = args['resume-thread'] || null;
const interruptAfterDelta = Boolean(args['interrupt-after-delta']);
let interruptSent = false;

const { exePath } = resolveCodexExecutable();
const logger = createJsonlLogger(outFile);

console.log(`[codex-appserver] exe=${exePath}`);
console.log(`[codex-appserver] repo=${repoDir}`);
console.log(`[codex-appserver] approvalPolicy=${approvalPolicy}, sandbox=${sandbox}, decision=${decision}, delayMs=${delayMs}`);

const child = spawn(exePath, ['app-server'], {
  cwd: repoDir,
  shell: false,
  windowsHide: true,
  stdio: ['pipe', 'pipe', 'pipe'],
});

console.log(`[codex-appserver] spawned pid=${child.pid}`);

let nextId = 1;
const pending = new Map();
const stderrLines = [];
const observedMethods = new Set();
const approvals = [];
let threadId = null;
let turnId = null;
let turnDone = false;
let turnResult = null;
let buffer = '';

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

function handleServerRequest(msg) {
  const receivedAt = Date.now();
  const entry = {
    id: msg.id,
    method: msg.method,
    params: msg.params,
    receivedAtIso: new Date(receivedAt).toISOString(),
    decision,
    delayMs,
  };
  approvals.push(entry);
  console.log(
    `[codex-appserver] SERVER_REQUEST id=${msg.id} method=${msg.method} command=${JSON.stringify(msg.params?.command)} cwd=${JSON.stringify(msg.params?.cwd)}`
  );

  setTimeout(() => {
    entry.respondedAtIso = new Date().toISOString();
    entry.actualWaitMs = Date.now() - receivedAt;
    let result;
    if (
      msg.method === 'item/commandExecution/requestApproval' ||
      msg.method === 'item/fileChange/requestApproval'
    ) {
      result = { decision };
    } else if (msg.method === 'execCommandApproval' || msg.method === 'applyPatchApproval') {
      result = { decision: decision === 'accept' ? 'approved' : 'denied' };
    } else if (msg.method === 'item/permissions/requestApproval') {
      result = {
        permissions: decision === 'accept' ? msg.params?.permissions || {} : {},
        scope: 'turn',
      };
    } else {
      send({
        id: msg.id,
        error: { code: -32601, message: `Unsupported server request in P2 test: ${msg.method}` },
      });
      return;
    }
    console.log(`[codex-appserver] responding to id=${msg.id} after ${entry.actualWaitMs}ms with ${JSON.stringify(result)}`);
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
      } catch (err) {
        console.error('[codex-appserver] non-JSON stdout line:', redactString(line));
        continue;
      }
      logger.writeWrapped('server->client', msg);

      if (msg.method) {
        observedMethods.add(msg.method);
      }

      // Response to our client request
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

      // Server -> Client request (e.g. approval)
      if (msg.id !== undefined && msg.method) {
        handleServerRequest(msg);
        continue;
      }

      // Notification
      if (
        interruptAfterDelta &&
        !interruptSent &&
        (msg.method === 'item/reasoning/summaryTextDelta' ||
          msg.method === 'item/agentMessage/delta')
      ) {
        const targetTurnId = msg.params?.turnId || turnId;
        const targetThreadId = msg.params?.threadId || threadId;
        if (targetTurnId && targetThreadId) {
          interruptSent = true;
          console.log(`[codex-appserver] sending turn/interrupt on ${msg.method}`);
          request('turn/interrupt', {
            threadId: targetThreadId,
            turnId: targetTurnId,
          }).catch((err) => {
            console.error('[codex-appserver] turn/interrupt error:', err.message);
          });
        }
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
  const initRes = await request('initialize', {
    clientInfo: { name: 'nexus-p2', title: 'Nexus P2 Verification', version: '0.1.0' },
    capabilities: { experimentalApi: true },
  });
  console.log('[codex-appserver] initialize ok:', JSON.stringify(redactString(JSON.stringify(initRes))));
  send({ method: 'initialized' });

  let threadRes;
  if (resumeThreadId) {
    threadRes = await request('thread/resume', {
      threadId: resumeThreadId,
      cwd: repoDir,
      sandbox,
      approvalPolicy,
    });
  } else {
    threadRes = await request('thread/start', {
      cwd: repoDir,
      sandbox,
      approvalPolicy,
    });
  }
  threadId = threadRes?.thread?.id || threadRes?.threadId || null;
  console.log(`[codex-appserver] threadId=${threadId}`);

  const turnStartRes = await request('turn/start', {
    threadId,
    input: [{ type: 'text', text: prompt }],
  });
  turnId = turnStartRes?.turn?.id || null;
  console.log(`[codex-appserver] turn started id=${turnId}`);

  await turnPromise;
  console.log(`[codex-appserver] turn completed status=${turnResult?.turn?.status}`);

  // Close stdin cleanly and see if process exits with code 0
  const exitPromise = new Promise((resolve) => {
    const killTimer = setTimeout(() => {
      console.log('[codex-appserver] did not exit within 3s of stdin.end(), killing...');
      child.kill();
      resolve({ code: null, signal: 'forced', eofClean: false });
    }, 3000);
    child.once('exit', (code, signal) => {
      clearTimeout(killTimer);
      resolve({ code, signal, eofClean: true });
    });
  });
  child.stdin.end();
  const exitInfo = await exitPromise;

  await logger.close();

  const gitLog = execFileSync('git', ['log', '--oneline', '-n', '5'], { cwd: repoDir, encoding: 'utf8' }).trim();
  const gitStatus = execFileSync('git', ['status', '--short'], { cwd: repoDir, encoding: 'utf8' }).trim();
  const files = fs.readdirSync(repoDir);

  console.log('=== SUMMARY ===');
  console.log('threadId:', threadId);
  console.log('turnId:', turnId);
  console.log('turnStatus:', turnResult?.turn?.status);
  console.log('turnError:', JSON.stringify(turnResult?.turn?.error ?? null));
  console.log('exitInfo:', JSON.stringify(exitInfo));
  console.log('observedMethods:', [...observedMethods]);
  console.log('approvalsCount:', approvals.length);
  console.log('repoFiles:', files);
  console.log('gitStatus:', gitStatus || '<clean>');
  console.log('gitLog:', gitLog);
  console.log('stderrLinesCount:', stderrLines.length);
  if (stderrLines.length > 0) {
    console.log('stderrSample:', stderrLines.slice(0, 3).join('\n'));
  }
  console.log('fixture:', outFile);
} catch (err) {
  console.error('[codex-appserver] ERROR:', err);
  child.kill();
  await logger.close();
  process.exitCode = 1;
}
