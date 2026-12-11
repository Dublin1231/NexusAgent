import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import { loadServerConfig } from './server/config';
import { openDatabase, type SqlDatabase } from './server/db/driver';
import { runMigrations } from './server/db/migrate';
import { createApp, attachErrorHandler, stopRuntimeServices, type AppContext } from './server/app';
import { prepareServerBeforeListen } from './server/startup';
import { buildWorktreeBootstrapFields } from './server/services/worktreeAdminService';
import { runWorktreeStartupCleanup } from './server/worktree/worktreeStartupCleanup';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseCliPort(argv: string[]): number | undefined {
  const idx = argv.indexOf('--port');
  if (idx !== -1 && argv[idx + 1]) {
    const parsed = Number(argv[idx + 1]);
    if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) {
      return parsed;
    }
  }
  return undefined;
}

const config = loadServerConfig(process.env);
const port = parseCliPort(process.argv) || Number(process.env.PORT) || 3000;

// real 模式：打开应用数据目录下的 SQLite 并执行迁移；demo 模式不触碰磁盘数据库
let db: SqlDatabase | undefined;
if (config.dataMode === 'real') {
  db = openDatabase(config.dbFile, config.sqliteDriver);
  const { applied } = runMigrations(db);
  console.log(`[NexusAgent] real 数据模式：SQLite 位于应用数据目录，本次执行迁移 ${applied.length} 个`);
}

// Initialize server-side Gemini client
let ai: GoogleGenAI | null = null;
if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY') {
  ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const appContext: AppContext = { config, db, ai, startBackgroundProjectors: true };
const {
  app,
  injectLocalTokenIntoHtml,
  runs,
  outbox,
  worktrees,
  removalScheduler,
  settings,
  inboxRouter,
  evidenceAutoRegistrar,
  conversationCards,
  sqliteDriver,
  stopPruneSchedule,
} = createApp(appContext);
console.log(`[NexusAgent] SQLite 驱动：${sqliteDriver}`);

// 动态提供用户放入 public/assets/agents/（及生产 dist/assets/agents/）的 Agent 图标：
// 已有文件使用 ETag + must-revalidate，使页面内打开菜单/设置页时直接命中浏览器已解码缓存（0 白屏闪烁），
// 同时替换或删除文件后刷新仍可立刻生效；文件不存在时返回 204 + no-store，触发回退占位且不产生 404 报错。
const agentIconsPublicDir = path.resolve(__dirname, 'public', 'assets', 'agents');
const agentIconsDistDir = path.resolve(__dirname, 'dist', 'assets', 'agents');
app.use(
  '/assets/agents',
  express.static(agentIconsPublicDir, {
    etag: true,
    maxAge: 0,
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    },
  })
);
if (process.env.NODE_ENV === 'production') {
  app.use(
    '/assets/agents',
    express.static(agentIconsDistDir, {
      etag: true,
      maxAge: 0,
      setHeaders: (res) => {
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      },
    })
  );
}
app.use('/assets/agents', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(204).end();
});

// 品牌与静态视觉资源开启长期浏览器缓存，避免开发/远程预览每次重复下载
for (const subDir of ['brand', 'aistudio']) {
  app.use(
    `/assets/${subDir}`,
    express.static(path.resolve(__dirname, 'public', 'assets', subDir), {
      etag: true,
      maxAge: '7d',
    })
  );
}

// Vite middleware for dev or static for prod
if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.resolve(__dirname, 'dist'), { index: false }));
  app.get('*', (req, res) => {
    const indexPath = path.resolve(__dirname, 'dist', 'index.html');
    const rawHtml = fs.readFileSync(indexPath, 'utf8');
    const html = injectLocalTokenIntoHtml(rawHtml, req, res);
    res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(html);
  });
} else {
  const { createServer: createViteServer } = await import('vite');
  const disableHmr = process.env.DISABLE_HMR === 'true' || Boolean(process.env.K_SERVICE);
  const vite = await createViteServer({
    server: {
      middlewareMode: true,
      allowedHosts: true,
      ...(disableHmr ? { hmr: false, watch: null } : {}),
    },
    appType: 'custom',
  });
  app.use(vite.middlewares);
  app.get('*', async (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    try {
      const indexPath = path.resolve(__dirname, 'index.html');
      const rawHtml = fs.readFileSync(indexPath, 'utf8');
      const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml);
      const html = injectLocalTokenIntoHtml(transformed, req, res);
      res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(html);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
}

attachErrorHandler(app);

process.on('unhandledRejection', (reason) => {
  console.error('[NexusAgent unhandledRejection]', reason);
});

try {
  await prepareServerBeforeListen({
    config,
    db,
    outbox,
    runs,
    worktrees,
    removalScheduler,
    reconcileExtra: {
      autoCleanOptions: { retentionDays: Number.POSITIVE_INFINITY },
    },
  });
  if (config.dataMode === 'real' && db) {
    const cleanup = await runWorktreeStartupCleanup({ db, worktrees, settings });
    console.log(
      `[NexusAgent] worktree 启动清理：scanned=${cleanup.scanned} removed=${cleanup.removed} removing=${cleanup.removing} skipped=${cleanup.skipped}`
    );
    appContext.worktreeBootstrap = await buildWorktreeBootstrapFields({ db, settings });
  }
} catch (err) {
  console.error('[NexusAgent] 启动前恢复失败，服务退出（不进入端口监听）：', err instanceof Error ? err.message : err);
  await removalScheduler
    .stop()
    .catch((stopError) => console.error('[NexusAgent] 启动失败后停止 worktree 删除调度器失败', stopError));
  stopPruneSchedule();
  stopRuntimeServices({ inboxRouter, evidenceAutoRegistrar, conversationCards, db });
  process.exit(1);
}

const httpServer = app.listen(port, config.bindHost, () => {
  console.log(
    `NexusAgent Workbench server listening on http://${config.bindHost}:${port}（数据模式：${config.dataMode}，文件系统模式：${config.fsMode}）`
  );
});

// 兼容 Cloud Run / Nginx 上游长连接复用，避免 Node 默认 5s keepAliveTimeout 提前断开触发 ERR_CONNECTION_CLOSED
httpServer.keepAliveTimeout = 65_000;
httpServer.headersTimeout = 66_000;

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  httpServer.close(() => {
    void removalScheduler
      .stop()
      .catch((err) => console.error('[NexusAgent] 停止 worktree 删除调度器失败', err))
      .finally(() => {
        stopPruneSchedule();
        stopRuntimeServices({ inboxRouter, evidenceAutoRegistrar, conversationCards, db });
        process.exit(0);
      });
  });
  httpServer.closeAllConnections?.();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
