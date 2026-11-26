/**
 * P2b zero-call readiness probe.
 *
 * Reads `windowsSandbox/readiness` and the active `[windows] sandbox` setting
 * without starting a turn or consuming upstream tokens.
 *
 * Usage:
 *   node scripts/p2/p2b-readiness.mjs
 *   node scripts/p2/p2b-readiness.mjs --codex-home "%LOCALAPPDATA%\nexus-p2b\codex-home-c"
 *   node scripts/p2/p2b-readiness.mjs --gateway http://127.0.0.1:3425 --model workbuddy-ai/deepseek-v4.1-flash-sg
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCliArgs, resolveCodexExecutable } from './lib/common.mjs';
import { redactP2bValue } from './p2b-lib.mjs';

const args = parseCliArgs(process.argv.slice(2));
const codexHome = path.resolve(
  typeof args['codex-home'] === 'string' ? args['codex-home'] : path.join(os.homedir(), '.codex'),
);
const gateway = typeof args.gateway === 'string' ? args.gateway.replace(/\/$/, '') : null;
const model = typeof args.model === 'string' ? args.model : null;

function readWindowsSandbox() {
  const configPath = path.join(codexHome, 'config.toml');
  if (!fs.existsSync(configPath)) return { configPath, exists: false, sandbox: null };
  const text = fs.readFileSync(configPath, 'utf8');
  const section = text.match(/^\[windows\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m);
  const sandbox = section?.[1]?.match(/^\s*sandbox\s*=\s*"?(elevated|unelevated|mxc)"?\s*$/m)?.[1] ?? null;
  return { configPath, exists: true, sandbox };
}

async function checkGatewayModels() {
  if (!gateway || !model) return null;
  const res = await fetch(`${gateway}/v1/models`);
  if (!res.ok) return { ok: false, status: res.status, modelListed: false };
  const body = await res.json();
  const ids = Array.isArray(body?.data) ? body.data.map((m) => m.id) : [];
  return { ok: true, status: res.status, model, modelListed: ids.includes(model), count: ids.length };
}

async function probeSandbox() {
  const { exePath } = resolveCodexExecutable();
  const child = spawn(exePath, ['app-server'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, CODEX_HOME: codexHome },
  });

  let buf = '';
  const pending = new Map();
  let nextId = 0;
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
      if (msg.id !== undefined && !msg.method && pending.has(msg.id)) {
        const waiter = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(JSON.stringify(msg.error)));
        else waiter.resolve(msg.result);
      }
    }
  });

  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });

  try {
    const init = await request('initialize', {
      clientInfo: { name: 'nexus-p2b-readiness', title: 'P2b Readiness', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    const readiness = await request('windowsSandbox/readiness', null);
    const config = await request('config/read', { includeLayers: true, cwd: process.cwd() });
    return {
      codexHome,
      codexVersion: init?.userAgent ?? null,
      readiness,
      configWindows: config?.config?.windows ?? null,
      layers: (config?.layers ?? []).map((layer) => layer?.name ?? layer),
    };
  } finally {
    child.stdin.end();
    setTimeout(() => {
      if (child.exitCode === null) child.kill();
    }, 1500).unref();
  }
}

const sandboxConfig = readWindowsSandbox();
const sandboxProbe = await probeSandbox();
const gatewayCheck = await checkGatewayModels();
const result = redactP2bValue({
  sandboxConfig: {
    configPath: sandboxConfig.configPath,
    exists: sandboxConfig.exists,
    sandbox: sandboxConfig.sandbox,
  },
  sandboxProbe,
  gatewayCheck,
});

console.log(JSON.stringify(result, null, 2));
if (typeof args.out === 'string') {
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(path.resolve(args.out), JSON.stringify(result, null, 2) + '\n', 'utf8');
}
