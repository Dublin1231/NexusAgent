/**
 * VR-207: Verify child-process env injection (OPENAI_BASE_URL / ANTHROPIC_BASE_URL)
 * routes Codex app-server and Claude Agent SDK through the running Magpie gateway
 * (http://127.0.0.1:3425) without modifying any global agent configs.
 *
 * Uses an ephemeral local pass-through proxy -> 127.0.0.1:3425 so we can observe
 * unambiguously whether child-process env vars override global config, AND compares
 * `magpie.com usage --csv --last 2m` before/after to confirm Magpie handled the calls.
 */
import { execFileSync, spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { query } from './claude-sdk-lab/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs';
import {
  initTempRepo,
  parseCliArgs,
  redactString,
  resolveCodexExecutable,
} from './lib/common.mjs';

const args = parseCliArgs(process.argv.slice(2));
const magpieOrigin = args.gateway || 'http://127.0.0.1:3425';
const magpieCom = path.join(
  process.env.LOCALAPPDATA || '',
  'Programs',
  'magpie',
  'magpie.com'
);

function startPassThroughProxy(targetOrigin) {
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

function getMagpieUsageRows(last = '2m') {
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

async function runCodexViaGateway(proxyUrl) {
  const repoDir = initTempRepo('vr207-codex-gw');
  const { exePath } = resolveCodexExecutable();
  const childEnv = {
    ...process.env,
    OPENAI_BASE_URL: `${proxyUrl}/v1`,
  };
  const child = spawn(exePath, ['app-server'], {
    cwd: repoDir,
    env: childEnv,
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
          w.resolve(msg.result);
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
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, { resolve });
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });

  await request('initialize', {
    clientInfo: { name: 'nexus-p2-gw', title: 'Gateway Probe', version: '0.1.0' },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
  const tRes = await request('thread/start', {
    cwd: repoDir,
    sandbox: 'read-only',
    approvalPolicy: 'never',
  });
  const threadId = tRes.thread.id;
  await request('turn/start', {
    threadId,
    input: [{ type: 'text', text: 'Reply with exactly GATEWAY_CODEX_OK and do not use any tools.' }],
  });

  let timeoutHandle;
  try {
    await Promise.race([
      turnDonePromise,
      new Promise((_, rej) => {
        timeoutHandle = setTimeout(() => rej(new Error('Codex gateway timeout')), 60000);
      }),
    ]);
  } finally {
    clearTimeout(timeoutHandle);
  }
  child.stdin.end();
  await new Promise((r) => setTimeout(r, 500));
  if (!child.killed && child.exitCode === null) child.kill();

  return {
    threadId,
    configuredProvider: tRes.modelProvider,
    configuredModel: tRes.model,
    turnStatus,
    turnError,
    finalAnswer: redactString(finalAnswer),
  };
}

async function runClaudeViaGateway(proxyUrl) {
  const repoDir = initTempRepo('vr207-claude-gw');
  const childEnv = {
    ...process.env,
    ANTHROPIC_BASE_URL: proxyUrl,
  };
  let sessionId = null;
  let resultMsg = null;

  const q = query({
    prompt: 'Reply with exactly GATEWAY_CLAUDE_OK and do not use any tools.',
    options: {
      cwd: repoDir,
      permissionMode: 'default',
      env: childEnv,
      spawnClaudeCodeProcess(spawnOpts) {
        const child = spawn(spawnOpts.command, spawnOpts.args, {
          cwd: spawnOpts.cwd,
          env: spawnOpts.env,
          signal: spawnOpts.signal,
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
        });
        child.stderr?.on('data', () => {});
        return child;
      },
      async canUseTool(toolName, input, opts) {
        return { behavior: 'deny', message: 'No tools needed', toolUseID: opts?.toolUseID };
      },
    },
  });

  for await (const msg of q) {
    if (!sessionId && msg.session_id) sessionId = msg.session_id;
    if (msg.type === 'result') resultMsg = msg;
  }

  return {
    sessionId,
    subtype: resultMsg?.subtype ?? null,
    isError: resultMsg?.is_error ?? null,
    resultText: redactString(resultMsg?.result || ''),
  };
}

const helloResp = await fetch(`${magpieOrigin}/api/hello`).then((r) => r.json());
console.log('[VR-207] Magpie /api/hello:', JSON.stringify(helloResp));

const proxy = await startPassThroughProxy(magpieOrigin);
console.log(`[VR-207] Pass-through probe listening on ${proxy.url} -> ${magpieOrigin}`);

const beforeIds = new Set(getMagpieUsageRows('3m').map((r) => r.request_id || `${r.time}:${r.session}`));

console.log('[VR-207] Running Codex app-server with OPENAI_BASE_URL=' + proxy.url + '/v1 ...');
const codexBeforeIdx = proxy.recorded.length;
const codexRes = await runCodexViaGateway(proxy.url);
const codexProxyHits = proxy.recorded.slice(codexBeforeIdx);

console.log('[VR-207] Running Claude SDK with ANTHROPIC_BASE_URL=' + proxy.url + ' ...');
const claudeBeforeIdx = proxy.recorded.length;
const claudeRes = await runClaudeViaGateway(proxy.url);
const claudeProxyHits = proxy.recorded.slice(claudeBeforeIdx);

await new Promise((r) => setTimeout(r, 800));
const afterRows = getMagpieUsageRows('3m');
const newRows = afterRows
  .filter((r) => {
    const key = r.request_id || `${r.time}:${r.session}`;
    return !beforeIds.has(key) && r.agent !== 'antigravity';
  })
  .map((r) => ({
    time: r.time,
    agent: r.agent,
    requested_model: r.requested_model,
    served_model: r.served_model,
    endpoint: r.endpoint,
    status: r.status,
    session: r.session,
    input_tokens: r.input_tokens,
    output_tokens: r.output_tokens,
  }));

await proxy.close();

console.log('=== VR-207 SUMMARY ===');
console.log('codexResult:', JSON.stringify(codexRes));
console.log('codexProxyHits:', JSON.stringify(codexProxyHits));
console.log('claudeResult:', JSON.stringify(claudeRes));
console.log('claudeProxyHits:', JSON.stringify(claudeProxyHits));
console.log('magpieNewUsageRows:', redactString(JSON.stringify(newRows, null, 2)));
