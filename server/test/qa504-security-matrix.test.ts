import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Express } from 'express';
import {
  attachErrorHandler,
  createApp,
  stopRuntimeServices,
  type CreatedApp,
} from '../app';
import { ConfigError, loadServerConfig, type DataMode } from '../config';
import { openDatabase, type SqlDatabase } from '../db/driver';
import { runMigrations } from '../db/migrate';
import { appendStateEvent } from '../events/stateEvents';
import { createLogger } from '../logging';
import {
  makeTempDir,
  openStream,
  removeTempDirWithRetry,
  TEST_TOKEN,
} from './helpers';

const WRITE_METHODS = new Set(['post', 'put', 'patch', 'delete']);
const FAKE_KEY = ['sk', 'qa504', 'fake', 'not', 'real', 'credential'].join('-');

interface ExpressRoute {
  path: string | string[];
  methods: Record<string, boolean>;
}

interface ExpressLayer {
  route?: ExpressRoute;
  handle?: {
    stack?: ExpressLayer[];
  };
}

interface WriteRoute {
  method: string;
  path: string;
}

interface WriteRouteGroup {
  key: string;
  routes: WriteRoute[];
}

interface QaServer {
  baseUrl: string;
  app: Express;
  db?: SqlDatabase;
  close(): Promise<void>;
  api(pathname: string, init?: RequestInit & { json?: unknown }): Promise<{ status: number; body: any }>;
}

function collectWriteRoutes(app: Express): WriteRouteGroup[] {
  const root = (app as unknown as { _router?: { stack?: ExpressLayer[] } })._router;
  if (!root?.stack) throw new Error('无法读取 Express 路由栈');

  const groups: WriteRouteGroup[] = [];
  const collect = (routes: WriteRoute[], seen: Set<string>, route: ExpressRoute) => {
    const paths = Array.isArray(route.path) ? route.path : [route.path];
    for (const routePath of paths) {
      for (const method of Object.keys(route.methods)) {
        if (!WRITE_METHODS.has(method)) continue;
        const key = `${method} ${routePath}`;
        if (seen.has(key)) continue;
        seen.add(key);
        routes.push({ method, path: routePath });
      }
    }
  };
  const walk = (stack: ExpressLayer[], routes: WriteRoute[], seen: Set<string>) => {
    for (const candidate of stack) {
      if (candidate.route) {
        collect(routes, seen, candidate.route);
        continue;
      }
      if (candidate.handle?.stack) walk(candidate.handle.stack, routes, seen);
    }
  };

  const directRoutes: WriteRoute[] = [];
  const directSeen = new Set<string>();
  root.stack.forEach((layer, routerIndex) => {
    if (layer.route) {
      collect(directRoutes, directSeen, layer.route);
      return;
    }
    if (!layer.handle?.stack) return;
    const routes: WriteRoute[] = [];
    walk(layer.handle.stack, routes, new Set<string>());
    if (routes.length > 0) groups.push({ key: `router#${routerIndex}`, routes });
  });
  if (directRoutes.length > 0) groups.push({ key: 'app-direct', routes: directRoutes });
  return groups;
}

function materializePath(routePath: string): string {
  return routePath.replace(/:([A-Za-z0-9_]+)/g, (_match, name: string) => `qa504-${name}`);
}

async function startQaServer(dataMode: DataMode): Promise<QaServer> {
  const dataDir = makeTempDir(`nexus-qa504-${dataMode}-`);
  const env: Record<string, string> = {
    NEXUS_LOCAL_TOKEN: TEST_TOKEN,
    NEXUS_DATA_DIR: dataDir,
    NEXUS_ADAPTER: 'fake',
    ...(process.env.NEXUS_SQLITE_DRIVER
      ? { NEXUS_SQLITE_DRIVER: process.env.NEXUS_SQLITE_DRIVER }
      : {}),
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
    const instance = created.app.listen(0, '127.0.0.1', () => resolve(instance));
    instance.once('error', reject);
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    app: created.app,
    db,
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
      await removeTempDirWithRetry(dataDir, `qa504-${dataMode}`);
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
      const response = await fetch(baseUrl + pathname, { ...init, headers, body });
      const text = await response.text();
      let parsed: any = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // 非 JSON 响应保留原文，便于断言失败时定位。
      }
      return { status: response.status, body: parsed };
    },
  };
}

test('QA-504 写操作路由伪造 Origin 一律被拒', async (t) => {
  for (const dataMode of ['demo', 'real'] as const) {
    await t.test(`${dataMode} 动态路由矩阵`, async () => {
      const srv = await startQaServer(dataMode);
      try {
        const groups = collectWriteRoutes(srv.app);
        assert.ok(groups.length > 0, `${dataMode} 模式未枚举到写路由分组`);
        const routerGroups = groups.filter((group) => group.key.startsWith('router#'));
        const direct = groups.find((group) => group.key === 'app-direct');
        const total = groups.reduce((sum, group) => sum + group.routes.length, 0);
        console.log(
          `[QA-504] ${dataMode}: routers=${routerGroups.length} directWriteRoutes=${
            direct?.routes.length ?? 0
          } writeRoutes=${total}`
        );

        const positive = await fetch(srv.baseUrl + '/api/v1/tasks', {
          method: 'POST',
          headers: {
            'x-nexus-local-token': TEST_TOKEN,
            origin: srv.baseUrl,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ title: `QA-504 ${dataMode} 同源正向对照` }),
        });
        assert.equal(
          positive.status,
          200,
          `${dataMode} 同源 Origin 正向对照未放行：${await positive.text()}`
        );

        let tested = 0;
        for (const group of groups) {
          assert.ok(group.routes.length > 0, `${group.key} 没有可测写路由`);
          console.log(
            `[QA-504] ${dataMode} ${group.key}: writeRoutes=${group.routes.length} sampled=${group.routes.length}`
          );
          for (const route of group.routes) {
            assert.ok(
              route.path.startsWith('/api/v1/'),
              `写路由应位于 /api/v1 安全守卫下：${route.method} ${route.path}`
            );
            const url = materializePath(route.path);
            const response = await fetch(srv.baseUrl + url, {
              method: route.method.toUpperCase(),
              headers: {
                'x-nexus-local-token': TEST_TOKEN,
                origin: 'https://evil.qa504.invalid',
                'content-type': 'application/json',
              },
              body: route.method === 'delete' ? undefined : '{}',
            });
            const text = await response.text();
            assert.equal(
              response.status,
              403,
              `${dataMode} ${route.method} ${route.path} 未拒绝伪造 Origin：${text}`
            );
            const parsed = JSON.parse(text);
            assert.equal(parsed.code, 40300, `${dataMode} ${route.method} ${route.path}`);
            tested += 1;
          }
        }

        assert.equal(tested, total, '每个枚举出的写路由都必须实际请求一次');
      } finally {
        await srv.close();
      }
    });
  }
});

test('QA-504 伪造 Origin 变体：异端口、异回环主机名、null 与畸形值一律被拒', async () => {
  const srv = await startQaServer('real');
  try {
    const port = new URL(srv.baseUrl).port;
    const variants = [
      { label: '同回环主机不同端口', origin: 'http://127.0.0.1:1' },
      { label: 'localhost 与 127.0.0.1 非同源', origin: `http://localhost:${port}` },
      { label: 'null Origin', origin: 'null' },
      { label: '畸形 Origin', origin: 'not-a-url' },
    ];
    for (const variant of variants) {
      const response = await fetch(srv.baseUrl + '/api/v1/tasks', {
        method: 'POST',
        headers: {
          'x-nexus-local-token': TEST_TOKEN,
          origin: variant.origin,
          'content-type': 'application/json',
        },
        body: '{}',
      });
      const text = await response.text();
      assert.equal(response.status, 403, `${variant.label} 未拒绝：${text}`);
      assert.equal(JSON.parse(text).code, 40300, variant.label);
    }
  } finally {
    await srv.close();
  }
});

test('QA-504 非回环监听：real 拒绝，demo 保留显式云预览例外', async () => {
  const dataDir = makeTempDir('nexus-qa504-bind-');
  const realEnv = {
    NEXUS_LOCAL_TOKEN: TEST_TOKEN,
    NEXUS_DATA_DIR: dataDir,
    NEXUS_DATA_MODE: 'real',
    NEXUS_FS_MODE: 'real',
    NEXUS_ADAPTER: 'fake',
    NEXUS_ALLOWED_ROOTS: dataDir,
  };
  const demoEnv = {
    NEXUS_LOCAL_TOKEN: TEST_TOKEN,
    NEXUS_DATA_DIR: dataDir,
    NEXUS_DATA_MODE: 'demo',
    NEXUS_FS_MODE: 'demo',
    NEXUS_ADAPTER: 'fake',
  };
  try {
    assert.equal(loadServerConfig({ ...realEnv }).bindHost, '127.0.0.1', 'real 默认只监听回环');
    assert.equal(loadServerConfig({ ...demoEnv }).bindHost, '127.0.0.1', 'demo 默认只监听回环');
    assert.equal(
      loadServerConfig({ ...realEnv, NEXUS_BIND_HOST: '127.0.0.1' }).bindHost,
      '127.0.0.1'
    );
    assert.equal(
      loadServerConfig({ ...realEnv, NEXUS_BIND_HOST: 'localhost' }).bindHost,
      'localhost'
    );
    assert.equal(loadServerConfig({ ...realEnv, NEXUS_BIND_HOST: '::1' }).bindHost, '::1');

    for (const host of ['0.0.0.0', '192.0.2.44', '::']) {
      assert.throws(
        () => loadServerConfig({ ...realEnv, NEXUS_BIND_HOST: host }),
        (error: unknown) =>
          error instanceof ConfigError && /回环地址|回环/.test((error as Error).message),
        `real 模式应拒绝非回环地址 ${host}`
      );
    }

    assert.throws(
      () => loadServerConfig({ ...realEnv, K_SERVICE: 'qa504-cloud' }),
      (error: unknown) => error instanceof ConfigError && /回环/.test((error as Error).message),
      'real 模式在 K_SERVICE 下仍应拒绝 0.0.0.0'
    );
    assert.throws(
      () => loadServerConfig({ ...realEnv, AISTUDIO_CLOUD_PREVIEW: '1' }),
      (error: unknown) => error instanceof ConfigError && /回环/.test((error as Error).message),
      'real 模式在 AISTUDIO_CLOUD_PREVIEW 下仍应拒绝 0.0.0.0'
    );

    const demoKService = loadServerConfig({ ...demoEnv, K_SERVICE: 'qa504-cloud' });
    assert.equal(demoKService.bindHost, '0.0.0.0', 'demo 的 K_SERVICE 保留 0.0.0.0');
    assert.equal(demoKService.allowCloudPreview, true, 'K_SERVICE 同时开启 demo 云预览');

    const demoAiStudio = loadServerConfig({ ...demoEnv, AISTUDIO_CLOUD_PREVIEW: '1' });
    assert.equal(demoAiStudio.bindHost, '0.0.0.0', 'AISTUDIO_CLOUD_PREVIEW 默认监听 0.0.0.0');
    assert.equal(
      demoAiStudio.allowCloudPreview,
      false,
      'AISTUDIO_CLOUD_PREVIEW 只影响监听地址，不开启同源云预览'
    );

    const demoExplicit = loadServerConfig({ ...demoEnv, NEXUS_BIND_HOST: '0.0.0.0' });
    assert.equal(demoExplicit.bindHost, '0.0.0.0', 'demo 显式绑定保持云预览既有行为');
  } finally {
    await removeTempDirWithRetry(dataDir, 'qa504-bind');
  }
});

test('QA-504 脱敏：logging 落盘不出现伪造 Key 原文', async () => {
  const dir = makeTempDir('nexus-qa504-log-');
  try {
    const logger = createLogger({
      logDir: path.join(dir, 'logs'),
      retentionDays: 1,
      now: () => new Date('2026-12-12T10:00:00.000Z'),
      filenameForDate: () => 'server-20261212.log',
    });
    logger.info(`Authorization: Bearer ${FAKE_KEY}`, {
      apiKey: FAKE_KEY,
      nested: { password: FAKE_KEY, token: FAKE_KEY },
    });
    logger.error('provider request failed', {
      error: new Error(`apiKey=${FAKE_KEY}`),
    });
    logger.warn(`provider callback https://api.qa504.invalid/v1?api_key=${FAKE_KEY}&token=${FAKE_KEY}`);
    logger.child({ Authorization: `Bearer ${FAKE_KEY}`, apiKey: FAKE_KEY }).info('child context');

    const text = fs.readFileSync(logger.getCurrentLogFile(), 'utf8');
    assert.ok(!text.includes(FAKE_KEY), '日志文件中出现伪造 Key 原文');
    assert.ok(text.includes('sk-****'), '日志应保留 API Key 前缀并打码');
    assert.ok(text.includes('Bearer ****'), '日志应打码 Bearer token');
  } finally {
    await removeTempDirWithRetry(dir, 'qa504-log');
  }
});

test('QA-504 脱敏：API 响应、stateEvents 与 SSE 不出现伪造 Key 原文', async () => {
  const srv = await startQaServer('real');
  const stream = await openStream(srv.baseUrl, '/api/v1/stream');
  try {
    await stream.waitFor((events) => events.some((event) => event.event === 'ready'));

    const provider = await srv.api('/api/v1/model-providers', {
      method: 'POST',
      json: {
        name: 'QA-504 Fake Provider',
        protocol: 'openai',
        baseUrl: 'https://api.qa504.invalid/v1',
        apiKey: FAKE_KEY,
        models: ['qa504-fake-model'],
      },
    });
    assert.equal(provider.status, 200, JSON.stringify(provider.body));

    const invalidProvider = await srv.api('/api/v1/model-providers', {
      method: 'POST',
      json: {
        name: 'QA-504 Invalid Provider',
        protocol: 'openai',
        baseUrl: 'not-a-url',
        apiKey: FAKE_KEY,
        models: [],
      },
    });
    assert.equal(invalidProvider.status, 422, JSON.stringify(invalidProvider.body));

    const malformed = await fetch(srv.baseUrl + '/api/v1/model-providers', {
      method: 'POST',
      headers: {
        'x-nexus-local-token': TEST_TOKEN,
        'content-type': 'application/json',
      },
      body: `{apiKey:${FAKE_KEY}`,
    });
    const malformedText = await malformed.text();
    assert.equal(malformed.status, 400, malformedText);

    const providers = await srv.api('/api/v1/model-providers');
    assert.equal(providers.status, 200, JSON.stringify(providers.body));
    const bootstrap = await srv.api('/api/v1/bootstrap');
    assert.equal(bootstrap.status, 200, JSON.stringify(bootstrap.body));

    const apiTexts = [
      JSON.stringify(provider.body),
      JSON.stringify(invalidProvider.body),
      malformedText,
      JSON.stringify(providers.body),
      JSON.stringify(bootstrap.body),
    ];
    for (const text of apiTexts) {
      assert.ok(!text.includes(FAKE_KEY), 'API 响应中出现伪造 Key 原文');
    }

    const task = await srv.api('/api/v1/tasks', {
      method: 'POST',
      json: { title: 'QA-504 脱敏探针' },
    });
    assert.equal(task.status, 200, JSON.stringify(task.body));
    const taskId = task.body.data.id as string;
    assert.ok(taskId);

    appendStateEvent(srv.db!, 'task_state_events', {
      aggregateId: taskId,
      eventType: 'qa504.redaction_probe',
      actorType: 'SYSTEM',
      payload: {
        apiKey: FAKE_KEY,
        nested: { token: FAKE_KEY },
        note: `Authorization: Bearer ${FAKE_KEY}`,
      },
    });

    await stream.waitFor((events) =>
      events.some((event) => event.event === 'qa504.redaction_probe')
    );
    const probe = stream.events.find((event) => event.event === 'qa504.redaction_probe');
    assert.ok(probe, 'SSE 未收到 QA-504 探针事件');
    assert.equal(probe.data.eventType, 'qa504.redaction_probe');
    assert.equal(probe.data.aggregateId, taskId);
    assert.ok(!('payload' in probe.data), 'SSE 只应推送事件元数据，不得携带业务 payload');
    assert.ok(!JSON.stringify(probe.data).includes(FAKE_KEY), 'SSE 探针载荷中出现伪造 Key 原文');

    const sseText = JSON.stringify(stream.events);
    assert.ok(!sseText.includes(FAKE_KEY), 'SSE 事件载荷中出现伪造 Key 原文');

    const row = srv.db!
      .prepare(
        `SELECT payload_json FROM task_state_events
         WHERE aggregate_id = ? AND event_type = 'qa504.redaction_probe'
         ORDER BY sequence DESC LIMIT 1`
      )
      .get<{ payload_json: string }>(taskId);
    assert.ok(row, '未找到 QA-504 状态事件');
    assert.ok(!row.payload_json.includes(FAKE_KEY), 'stateEvents 入库载荷出现伪造 Key 原文');
    assert.ok(row.payload_json.includes('sk-****'), 'stateEvents 应保留前缀并打码');
  } finally {
    await stream.close();
    await srv.close();
  }
});
