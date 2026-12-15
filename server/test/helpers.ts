import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { loadServerConfig, type ServerConfig } from '../config';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { createApp, attachErrorHandler, stopRuntimeServices, type AppContext } from '../app';
import { reconcile } from '../services/reconcileService';
import type { RunService } from '../services/runService';
import type { SlotService } from '../services/slotService';
import type { EventHub } from '../events/eventHub';
import type { WorktreeRemovalScheduler, WorktreeService } from '../worktree';

export const TEST_TOKEN = 'test-token-placeholder';

export interface TestServer {
  baseUrl: string;
  config: ServerConfig;
  db?: SqlDatabase;
  dataDir: string;
  runs: RunService;
  slots: SlotService;
  hub: EventHub;
  worktrees: WorktreeService;
  removalScheduler: WorktreeRemovalScheduler;
  close: (opts?: { keepData?: boolean }) => Promise<void>;
  /** 带本机 token 与回环 Host 的请求 */
  api: (pathname: string, init?: RequestInit & { json?: unknown }) => Promise<{ status: number; body: any }>;
}

const RETRYABLE_RM_CODES = new Set(['EPERM', 'EBUSY', 'ENOTEMPTY']);
const RM_MAX_RETRIES = 20;
const RM_RETRY_DELAY_MS = 100;

/**
 * 异步退避删除临时目录：仅对 Windows 常见的 EPERM/EBUSY/ENOTEMPTY 按 100ms 退避重试，最多 20 次。
 */
export async function removeTempDirWithRetry(dir: string, label = 'tempDir'): Promise<void> {
  let retries = 0;
  while (true) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code ?? 'UNKNOWN';
      if (!RETRYABLE_RM_CODES.has(code)) {
        throw err;
      }
      if (retries >= RM_MAX_RETRIES) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`清理临时目录失败（dir=${dir}, code=${code}, retries=${retries}）：${message}`, {
          cause: err,
        });
      }
      retries += 1;
      console.warn(`[${label}] 清理临时目录遇 ${code}，第 ${retries}/${RM_MAX_RETRIES} 次重试：${dir}`);
      await new Promise((resolve) => setTimeout(resolve, RM_RETRY_DELAY_MS));
    }
  }
}

export function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 仅用于 real 测试构造合法用户动作无法直接到达的前置状态。 */
export function setTaskStatusForTest(srv: TestServer, taskId: string, status: string, version: number): void {
  if (!srv.db) throw new Error('setTaskStatusForTest 仅适用于 real 模式');
  const changed = srv.db
    .prepare('UPDATE tasks SET status = ?, version = ?, updated_at = ? WHERE id = ?')
    .run(status, version, new Date().toISOString(), taskId);
  if (changed.changes !== 1) throw new Error(`测试任务不存在：${taskId}`);
}

/** 真实启动服务：随机端口 + 临时数据目录；结束后删除目录 */
export async function startTestServer(
  env: Record<string, string> = {},
  extra: Pick<AppContext, 'fakeAdapter' | 'stream' | 'gatewayOptions'> = {}
): Promise<TestServer> {
  const dataDir = env.NEXUS_DATA_DIR || makeTempDir('nexus-data-');
  const config = loadServerConfig({
    NEXUS_LOCAL_TOKEN: TEST_TOKEN,
    NEXUS_DATA_DIR: dataDir,
    ...(process.env.NEXUS_SQLITE_DRIVER ? { NEXUS_SQLITE_DRIVER: process.env.NEXUS_SQLITE_DRIVER } : {}),
    ...env,
  });
  let db: SqlDatabase | undefined;
  if (config.dataMode === 'real') {
    db = openDatabase(config.dbFile, config.sqliteDriver);
    runMigrations(db);
  }
  const {
    app,
    runs,
    slots,
    hub,
    outbox,
    worktrees,
    removalScheduler,
    inboxRouter,
    evidenceAutoRegistrar,
    conversationCards,
    stopPruneSchedule,
  } = createApp({
    config,
    db,
    worktreesRoot: path.join(dataDir, 'worktrees'),
    ...extra,
  });
  attachErrorHandler(app);
  if (config.dataMode === 'real' && db) {
    const report = await reconcile({ db, config, outbox, runs, worktrees });
    if (report.blocking) {
      throw new Error(`测试服务启动恢复阻塞失败：${JSON.stringify(report)}`);
    }
    if (report.hasFailure) {
      console.warn('[NexusAgent test helper] 非阻塞启动恢复步骤失败，降级继续：', JSON.stringify(report));
    }
    removalScheduler.start();
  }
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  // 测试流程常有 >5s 的空闲间隔；默认 keepAliveTimeout 会关闭连接池中的 socket，
  // 让后续 POST 在复用连接时收到 ECONNRESET。测试服延长空闲断连窗口。
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    config,
    db,
    dataDir,
    runs,
    slots,
    hub,
    worktrees,
    removalScheduler,
    async close(opts = {}) {
      await runs.drain();
      await removalScheduler.stop();
      stopPruneSchedule();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      stopRuntimeServices({ inboxRouter, evidenceAutoRegistrar, conversationCards, db });
      if (!opts.keepData) await removeTempDirWithRetry(dataDir, 'helpers');
    },
    async api(pathname, init = {}) {
      const headers: Record<string, string> = {
        'x-nexus-local-token': TEST_TOKEN,
        ...((init.headers as Record<string, string>) || {}),
      };
      let body = init.body;
      if (init.json !== undefined) {
        headers['content-type'] = 'application/json';
        body = JSON.stringify(init.json);
      }
      const res = await fetch(baseUrl + pathname, { ...init, headers, body });
      const text = await res.text();
      let parsed: any = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* 非 JSON 响应原样返回 */
      }
      return { status: res.status, body: parsed };
    },
  };
}

/** 打开 SSE 连接并逐条解析；返回读取器与关闭函数 */
export async function openStream(baseUrl: string, pathname: string, headers: Record<string, string> = {}) {
  const ctrl = new AbortController();
  const res = await fetch(baseUrl + pathname, {
    headers: { 'x-nexus-local-token': TEST_TOKEN, accept: 'text/event-stream', ...headers },
    signal: ctrl.signal,
  });
  const events: { id?: string; event: string; data: any }[] = [];
  let buf = '';
  const waiters: (() => void)[] = [];
  const pump = (async () => {
    if (!res.body || res.status !== 200) return;
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev: any = { event: 'message' };
          for (const line of block.split('\n')) {
            const m = /^(\w+): ?(.*)$/.exec(line);
            if (!m) continue;
            if (m[1] === 'id') ev.id = m[2];
            if (m[1] === 'event') ev.event = m[2];
            if (m[1] === 'data') ev.data = JSON.parse(m[2]);
          }
          if (ev.data !== undefined) events.push(ev);
          waiters.splice(0).forEach((w) => w());
        }
      }
    } catch {
      /* aborted */
    }
  })();
  return {
    res,
    events,
    async waitFor(pred: (evs: typeof events) => boolean, timeoutMs = 2000) {
      const start = Date.now();
      while (!pred(events)) {
        if (Date.now() - start > timeoutMs) throw new Error('等待 SSE 事件超时：' + JSON.stringify(events));
        await new Promise<void>((r) => {
          waiters.push(r);
          setTimeout(r, 50);
        });
      }
    },
    async close() {
      ctrl.abort();
      await pump;
    },
  };
}
