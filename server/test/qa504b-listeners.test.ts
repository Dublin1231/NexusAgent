import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { Server } from 'node:http';
import path from 'node:path';
import {
  attachErrorHandler,
  createApp,
  stopRuntimeServices,
  type CreatedApp,
} from '../app';
import { loadServerConfig, type DataMode, type ServerConfig } from '../config';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { makeTempDir, removeTempDirWithRetry, TEST_TOKEN } from './helpers';

const ENUMERATION_TIMEOUT_MS = 15_000;
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1']);

interface Listener {
  address: string;
  port: number;
}

type ListenerEnumeration =
  | { supported: true; listeners: Listener[] }
  | { supported: false; reason: string };

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function normalizeAddress(raw: string): string {
  const trimmed = raw.trim();
  const unbracketed = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  return unbracketed.toLowerCase();
}

function parseWindowsOutput(stdout: string): Listener[] {
  const listeners: Listener[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const value = line.trim();
    if (!value) continue;
    const separator = value.lastIndexOf('|');
    assert.notEqual(separator, -1, `无法解析 Get-NetTCPConnection 输出行：${value}`);
    const address = normalizeAddress(value.slice(0, separator));
    const port = Number(value.slice(separator + 1));
    assert.ok(Number.isInteger(port) && port > 0, `无法解析监听端口：${value}`);
    listeners.push({ address, port });
  }
  return listeners;
}

function parseLsofOutput(stdout: string): Listener[] {
  const listeners: Listener[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const value = line.trim();
    if (!value || value.startsWith('COMMAND')) continue;
    const name = value.split(/\s+/).pop();
    if (!name) continue;
    const separator = name.lastIndexOf(':');
    if (separator === -1) continue;
    const address = normalizeAddress(name.slice(0, separator));
    const port = Number(name.slice(separator + 1));
    if (!Number.isInteger(port) || port <= 0) continue;
    listeners.push({ address, port });
  }
  return listeners;
}

/** 枚举指定进程当前处于 LISTEN 的 TCP 套接字；命令不可用时返回 supported:false，超时直接失败。 */
function enumerateListeners(pid: number): ListenerEnumeration {
  // 零监听时 Get-NetTCPConnection 会以 CmdletizationQuery_NotFound 终止，按空结果处理；
  // 其他错误以退出码 2 传出，交由上层按「拿不到枚举结果」跳过。
  const windowsScript =
    "$ErrorActionPreference='Stop'; try { " +
    `Get-NetTCPConnection -State Listen -OwningProcess ${pid} | ForEach-Object { $_.LocalAddress + '|' + $_.LocalPort } ` +
    "} catch { if ($_.FullyQualifiedErrorId -like '*CmdletizationQuery_NotFound*') { exit 0 } " +
    "else { [Console]::Error.WriteLine($_.Exception.Message); exit 2 } }";
  const command =
    process.platform === 'win32'
      ? {
          file: 'powershell',
          args: ['-NoProfile', '-Command', windowsScript],
        }
      : {
          file: 'lsof',
          args: ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN'],
        };
  try {
    const stdout = execFileSync(command.file, command.args, {
      encoding: 'utf8',
      timeout: ENUMERATION_TIMEOUT_MS,
      windowsHide: true,
    });
    return {
      supported: true,
      listeners: process.platform === 'win32' ? parseWindowsOutput(stdout) : parseLsofOutput(stdout),
    };
  } catch (err) {
    const detail = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string };
    if (detail.killed || detail.signal) {
      throw new Error(`枚举监听超时（${ENUMERATION_TIMEOUT_MS}ms）：${errorMessage(err)}`);
    }
    if (detail.code === 'ENOENT') {
      return { supported: false, reason: `${command.file} 不可用` };
    }
    return { supported: false, reason: `${command.file} 调用失败：${errorMessage(err)}` };
  }
}

function assertLoopbackOnly(listeners: Listener[], label: string): void {
  assert.ok(listeners.length >= 1, `${label} 未枚举到任何 LISTEN 套接字（锚点失败，避免空过）`);
  for (const listener of listeners) {
    assert.ok(
      LOOPBACK_ADDRESSES.has(listener.address),
      `${label} 存在非回环监听：${listener.address}:${listener.port}`
    );
  }
}

interface ListenerServer {
  config: ServerConfig;
  port: number;
  close(): Promise<void>;
}

async function startListenerServer(dataMode: DataMode): Promise<ListenerServer> {
  const dataDir = makeTempDir(`nexus-qa504b-${dataMode}-`);
  const env: Record<string, string> = {
    NEXUS_LOCAL_TOKEN: TEST_TOKEN,
    NEXUS_DATA_DIR: dataDir,
    NEXUS_ADAPTER: 'fake',
    ...(process.env.NEXUS_SQLITE_DRIVER ? { NEXUS_SQLITE_DRIVER: process.env.NEXUS_SQLITE_DRIVER } : {}),
  };
  if (dataMode === 'real') {
    env.NEXUS_DATA_MODE = 'real';
    env.NEXUS_FS_MODE = 'real';
    env.NEXUS_ALLOWED_ROOTS = dataDir;
  }

  const config = loadServerConfig(env);
  let db: SqlDatabase | undefined;
  if (config.dataMode === 'real') {
    db = openDatabase(config.dbFile, config.sqliteDriver);
    runMigrations(db);
  }

  const created: CreatedApp = createApp({
    config,
    db,
    worktreesRoot: path.join(dataDir, 'worktrees'),
  });
  attachErrorHandler(created.app);

  const server: Server = await new Promise((resolve, reject) => {
    const instance = created.app.listen(0, config.bindHost, () => resolve(instance));
    instance.once('error', reject);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object', `${dataMode} 服务未取得监听端口`);

  return {
    config,
    port: address.port,
    async close() {
      await created.runs.drain();
      await created.removalScheduler.stop();
      created.stopPruneSchedule();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      stopRuntimeServices({
        inboxRouter: created.inboxRouter,
        evidenceAutoRegistrar: created.evidenceAutoRegistrar,
        conversationCards: created.conversationCards,
        db,
      });
      await removeTempDirWithRetry(dataDir, `qa504b-${dataMode}`);
    },
  };
}

async function verifyMode(t: TestContext, dataMode: DataMode): Promise<void> {
  const baseline = enumerateListeners(process.pid);
  if (!baseline.supported) {
    t.skip(`无法枚举本进程监听，跳过 ${dataMode} 校验：${baseline.reason}`);
    return;
  }

  const srv = await startListenerServer(dataMode);
  try {
    assert.ok(
      LOOPBACK_ADDRESSES.has(srv.config.bindHost),
      `${dataMode} 配置的 bindHost 非回环：${srv.config.bindHost}`
    );
    const running = enumerateListeners(process.pid);
    if (!running.supported) {
      t.skip(`无法枚举本进程监听，跳过 ${dataMode} 校验：${running.reason}`);
      return;
    }
    assertLoopbackOnly(running.listeners, `${dataMode} 运行中`);
    assert.ok(
      running.listeners.some((listener) => listener.port === srv.port),
      `${dataMode} 未枚举到本次服务端口 ${srv.port}，枚举结果：${JSON.stringify(running.listeners)}`
    );
  } finally {
    await srv.close();
  }

  const afterClose = enumerateListeners(process.pid);
  if (!afterClose.supported) {
    t.skip(`无法枚举本进程监听，跳过 ${dataMode} 关闭后校验：${afterClose.reason}`);
    return;
  }
  assert.equal(
    afterClose.listeners.length,
    baseline.listeners.length,
    `${dataMode} 关闭后 LISTEN 数未回到启动前：before=${JSON.stringify(
      baseline.listeners
    )} after=${JSON.stringify(afterClose.listeners)}`
  );
}

test('QA-504-b real 模式实际 listener 仅绑定回环', async (t) => {
  await verifyMode(t, 'real');
});

test('QA-504-b demo 模式实际 listener 仅绑定回环（对照）', async (t) => {
  await verifyMode(t, 'demo');
});

test('QA-504-b 回环断言本身能拒绝非回环与空结果（反证）', () => {
  assert.throws(
    () => assertLoopbackOnly([{ address: '0.0.0.0', port: 4317 }], '反证'),
    /存在非回环监听：0\.0\.0\.0:4317/
  );
  assert.throws(() => assertLoopbackOnly([], '反证'), /未枚举到任何 LISTEN 套接字/);
  assert.doesNotThrow(() => assertLoopbackOnly([{ address: '::1', port: 4318 }], '反证'));
});
