/**
 * VR-208: Verify session resume after process death for both Codex app-server
 * (`thread/resume`) and Claude Agent SDK (`options.resume`).
 *
 * Uses existing persisted sessions from VR-201 (Codex) and VR-203 (Claude) so
 * total real calls stay within budget (2 calls: 1 Codex + 1 Claude), and denies
 * tool calls so answers prove conversation history was truly restored.
 */
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { query } from './claude-sdk-lab/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs';
import {
  parseCliArgs,
  redactString,
  resolveCodexExecutable,
} from './lib/common.mjs';

const args = parseCliArgs(process.argv.slice(2));
const tempBase = path.join(process.env.TEMP || os.tmpdir(), 'nexus-p2');

const codexThreadId = args['codex-thread'] || '01a211b2-3b98-79a2-9437-1ba44db2e332';
const codexRepo = args['codex-repo'] || path.join(tempBase, 'codex-appserver-basic');

const claudeSessionId = args['claude-session'] || 'c4baf79d-3fa5-46ca-b400-93ceb7a41e1b';
const claudeRepo = args['claude-repo'] || path.join(tempBase, 'claude-sdk-basic');

async function testCodexResume() {
  const { exePath } = resolveCodexExecutable();
  const child = spawn(exePath, ['app-server'], {
    cwd: codexRepo,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let nextId = 1;
  const pending = new Map();
  let buf = '';
  let turnDoneResolver;
  const turnDonePromise = new Promise((r) => {
    turnDoneResolver = r;
  });
  let finalAnswer = '';
  let turnStatus = null;
  let turnError = null;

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
      if (msg.id !== undefined && !msg.method) {
        const w = pending.get(msg.id);
        if (w) {
          pending.delete(msg.id);
          if (msg.error) w.reject(new Error(`${w.method}: ${JSON.stringify(msg.error)}`));
          else w.resolve(msg.result);
        }
      } else if (msg.id !== undefined && msg.method) {
        child.stdin.write(JSON.stringify({ id: msg.id, result: { decision: 'decline' } }) + '\n');
      } else if (msg.method === 'item/completed' && msg.params?.item?.type === 'agentMessage') {
        finalAnswer = msg.params.item.text || '';
      } else if (msg.method === 'turn/completed') {
        turnStatus = msg.params?.turn?.status ?? null;
        turnError = msg.params?.turn?.error ?? null;
        turnDoneResolver();
      }
    }
  });
  child.stderr.on('data', () => {});

  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { method, resolve, reject });
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });

  await request('initialize', {
    clientInfo: { name: 'nexus-p2-resume', title: 'Resume Probe', version: '0.1.0' },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');

  const resumeRes = await request('thread/resume', {
    threadId: codexThreadId,
    cwd: codexRepo,
    sandbox: 'read-only',
    approvalPolicy: 'never',
  });
  const priorTurnsCount = Array.isArray(resumeRes?.thread?.turns)
    ? resumeRes.thread.turns.length
    : null;

  await request('turn/start', {
    threadId: codexThreadId,
    input: [
      {
        type: 'text',
        text: '不要调用任何工具，不要读取磁盘，只根据刚才的对话历史回答：刚才创建了什么文件？内容是什么？',
      },
    ],
  });

  let timeoutHandle;
  try {
    await Promise.race([
      turnDonePromise,
      new Promise((_, rej) => {
        timeoutHandle = setTimeout(() => rej(new Error('Codex resume timeout')), 60000);
      }),
    ]);
  } finally {
    clearTimeout(timeoutHandle);
  }

  child.stdin.end();
  await new Promise((r) => setTimeout(r, 500));
  if (!child.killed && child.exitCode === null) child.kill();

  return {
    resumedThreadId: resumeRes?.thread?.id ?? null,
    priorTurnsCount,
    turnStatus,
    turnError,
    finalAnswer: redactString(finalAnswer),
  };
}

async function testClaudeResume() {
  let resumedSessionId = null;
  let resultMsg = null;
  let spawnedPid = null;

  const q = query({
    prompt: '不要调用任何工具，不要读取磁盘，只根据刚才的对话历史回答：刚才创建了什么文件？内容是什么？',
    options: {
      cwd: claudeRepo,
      resume: claudeSessionId,
      permissionMode: 'default',
      spawnClaudeCodeProcess(spawnOpts) {
        const child = spawn(spawnOpts.command, spawnOpts.args, {
          cwd: spawnOpts.cwd,
          env: spawnOpts.env,
          signal: spawnOpts.signal,
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
        });
        spawnedPid = child.pid;
        child.stderr?.on('data', () => {});
        return child;
      },
      async canUseTool(toolName, input, opts) {
        return {
          behavior: 'deny',
          message: 'Tools disabled for resume history check',
          toolUseID: opts?.toolUseID,
        };
      },
    },
  });

  for await (const msg of q) {
    if (!resumedSessionId && msg.session_id) resumedSessionId = msg.session_id;
    if (msg.type === 'result') resultMsg = msg;
  }

  return {
    requestedSessionId: claudeSessionId,
    resumedSessionId,
    spawnedPid,
    subtype: resultMsg?.subtype ?? null,
    isError: resultMsg?.is_error ?? null,
    numTurns: resultMsg?.num_turns ?? null,
    resultText: redactString(resultMsg?.result || ''),
  };
}

console.log('[VR-208] Testing Codex thread/resume on threadId=' + codexThreadId);
const codexResume = await testCodexResume();
console.log('[VR-208] Codex resume result:', JSON.stringify(codexResume));

console.log('[VR-208] Testing Claude SDK resume on sessionId=' + claudeSessionId);
const claudeResume = await testClaudeResume();
console.log('[VR-208] Claude resume result:', JSON.stringify(claudeResume));
