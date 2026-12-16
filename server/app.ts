import express from 'express';
import path from 'path';
import { ApiStatusCode, okResponse, failResponse, API_CONTRACT_SPECIFICATIONS } from '../src/shared/apiContracts';
import { isAllowedDocumentHost } from '../src/shared/localFsService';
import type { ServerConfig } from './config';
import type { SqlDatabase } from './db/driver';
import { createLocalSecurityMiddleware } from './middleware/localSecurity';
import { createDemoStore } from './services/demoStore';
import {
  createDemoProjectService,
  createSqliteProjectService,
  type ProjectService,
} from './services/projectService';
import { createFsRouter } from './routes/fsRoutes';
import { createProjectRouter } from './routes/projectRoutes';
import { createChangeRouter } from './routes/changeRoutes';
import { createAppStateRouter } from './routes/appStateRoutes';
import { createWorktreeRouter } from './routes/worktreeRoutes';
import { createMergeRouter } from './routes/mergeRoutes';
import { createInboxRouter, type InboxRouter } from './routes/inboxRoutes';
import { createConversationRouter } from './routes/conversationRoutes';
import { createEvidenceExtraRouter } from './routes/evidenceExtraRoutes';
import { createGatewayRouter } from './routes/gatewayRoutes';
import { GatewayManager, type GatewayManagerOptions } from './gateway/magpieManager';
import { createLiveEnvInjector } from './gateway/envInjector';
import {
  configureMagpieAdminRuntime,
  getDefaultMagpieAdminClient,
} from './gateway/magpieAdmin';
import { createDomainRouter } from './routes/domainRoutes';
import { createDomainService, type DomainHooks } from './services/domainService';
import { createMergeService, type MergeService } from './services/mergeService';
import {
  createEvidenceAutoRegistrar,
  type EvidenceAutoRegistrar,
} from './services/evidenceAutoRegistrar';
import { createConversationCards, type ConversationCards } from './services/conversationCards';
import { createConversationService } from './services/conversationService';
import { createChatService, type ChatService } from './services/chatService';
import { createNotificationService } from './services/notificationService';
import { openDatabase, type SqliteDriverName } from './db/driver';
import { runMigrations } from './db/migrate';
import { seedDemoDatabase } from './db/demoSeed';
import { createM3Router } from './routes/m3Routes';
import { createSettingsService, type SettingsService } from './services/settingsService';
import { createBudgetService } from './services/budgetService';
import { createUsageService, seedBuiltinPricing } from './services/usageService';
import { SlotService } from './services/slotService';
import { createEvidenceService } from './services/evidenceService';
import { createCatalogService } from './services/catalogService';
import { createSecretStore } from './services/secretStore';
import { createRunService, type RunService } from './services/runService';
import { createDispatcher, type Dispatcher } from './orchestrator/dispatcher';
import { FakeAgentAdapter, type FakeScript } from './agents/fakeAgentAdapter';
import type { AgentCapabilities } from './agents/types';
import { createAdapterFactory } from './agents/adapterFactory';
import { createAdapterRegistry } from './agents/registry';
import { createAgentRouter } from './routes/agentRoutes';
import { EventHub, startPruneSchedule, type EventHubOptions } from './events/eventHub';
import { createOutbox, type Outbox } from './events/outbox';
import { createGitService, GitVersionError, type GitService, type GitServiceOptions } from './git';
import { createStreamRouter } from './routes/streamRoutes';
import type { WorktreeBootstrapFields } from './services/worktreeAdminService';
import {
  WorktreeRemovalScheduler,
  createWorktreeService,
  type WorktreeService,
  type WorktreeServiceOptions,
} from './worktree';
import { DomainError } from './errors';

export interface AppContext {
  config: ServerConfig;
  /** real 模式必填，demo 模式为 undefined */
  db?: SqlDatabase;
  /** 测试注入：替换 FakeAgentAdapter 的事件脚本与步进延迟 */
  fakeAdapter?: {
    script?: FakeScript;
    stepDelayMs?: number;
    capabilities?: Partial<AgentCapabilities>;
    onSessionEnv?: (env: Record<string, string>) => void;
  };
  /** 测试注入：SSE 窗口与心跳间隔 */
  stream?: EventHubOptions & { heartbeatMs?: number };
  /** 可选自定义 worktree 根目录（测试必须隔离在临时目录） */
  worktreesRoot?: string;
  /** 可选注入 worktree 服务参数（测试用） */
  worktreeOptions?: Partial<WorktreeServiceOptions>;
  /** 由 server.ts 在真实启动时传入；测试默认不启动后台投影，避免改变既有夹具 */
  startBackgroundProjectors?: boolean;
  /** server.ts 完成启动清理后回填，供 bootstrap 读取 */
  worktreeBootstrap?: WorktreeBootstrapFields;
  /** 测试注入：替身网关的 GatewayManager 选项（command/args/verifyFn 等） */
  gatewayOptions?: Omit<GatewayManagerOptions, 'dataDir'>;
}

export interface CreatedApp {
  app: express.Express;
  runs: RunService;
  slots: SlotService;
  hub: EventHub;
  outbox: Outbox;
  worktrees: WorktreeService;
  dispatcher: Dispatcher;
  removalScheduler: WorktreeRemovalScheduler;
  settings: Pick<SettingsService, 'get'>;
  inboxRouter: InboxRouter | null;
  evidenceAutoRegistrar: EvidenceAutoRegistrar;
  conversationCards: ConversationCards;
  gateway: GatewayManager | null;
  sqliteDriver: SqliteDriverName;
  stopPruneSchedule: () => void;
  injectLocalTokenIntoHtml: (html: string, req: express.Request, res: express.Response) => string;
}

export interface RuntimeStopTargets {
  inboxRouter?: { stop(): void } | null;
  evidenceAutoRegistrar?: { stop(): void } | null;
  conversationCards?: { stop(): void } | null;
  gateway?: { dispose(): Promise<void> } | null;
  db?: Pick<SqlDatabase, 'close'> | null;
}

export function stopRuntimeServices(targets: RuntimeStopTargets): void {
  targets.inboxRouter?.stop();
  targets.evidenceAutoRegistrar?.stop();
  targets.conversationCards?.stop();
  void targets.gateway?.dispose().catch(() => undefined);
  targets.db?.close();
}

export interface RealDomainHookDeps {
  db: SqlDatabase;
  dispatcher: Pick<Dispatcher, 'dispatchGoal' | 'cancelQueued'>;
  runs: Pick<RunService, 'terminate'>;
}

/** real 模式下依赖 Dispatcher / RunService 的领域副作用；抽成纯组装函数供 wire 测试直接覆盖。 */
export function buildRealDomainHooks({ db, dispatcher, runs }: RealDomainHookDeps): DomainHooks {
  return {
    redispatchTask: async (taskId: string, actor: Parameters<Dispatcher['dispatchGoal']>[1]) => {
      const task = db
        .prepare('SELECT goal_id FROM tasks WHERE id = ?')
        .get<{ goal_id: string | null }>(taskId);
      if (!task?.goal_id) {
        throw new DomainError(ApiStatusCode.NOT_FOUND, `任务未绑定目标，无法重新派发：${taskId}`);
      }
      await dispatcher.dispatchGoal(task.goal_id, actor, { taskId, retry: true });
    },
    terminateActiveRun: (runId: string, actor: Parameters<RunService['terminate']>[1]) => {
      runs.terminate(runId, actor);
    },
    cancelQueuedRun: (runId: string, actor: Parameters<Dispatcher['cancelQueued']>[1]) =>
      dispatcher.cancelQueued(runId, actor),
  };
}

export interface StartupGitCheckResult {
  ok: boolean;
  version: string | null;
  warning: string | null;
  git: GitService | null;
}

/**
 * 架构 §6.2 / BE-304：在开始监听端口前检测 Git >= 2.38；
 * 版本不足或未安装时按「提示升级」处理（输出明确升级提示，不阻塞非 Git 页面启动，实际 Git/Worktree 操作仍 fail-closed）。
 */
export async function checkStartupGitVersion(
  options: GitServiceOptions & { log?: (msg: string) => void; warn?: (msg: string) => void } = {}
): Promise<StartupGitCheckResult> {
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  try {
    const git = await createGitService(options);
    const info = await git.assertVersion();
    log(`[NexusAgent] Git 版本就绪：${info.raw}`);
    return { ok: true, version: info.formatted, warning: null, git };
  } catch (err) {
    const version = err instanceof GitVersionError ? err.detectedVersion : null;
    const detail = err instanceof Error ? err.message : String(err);
    const warning = `Git 版本未满足最低要求（需 Git >= 2.38），worktree 与 merge-tree 功能受限，请升级 Git：${detail}`;
    warn(`[NexusAgent] ${warning}`);
    return { ok: false, version, warning, git: null };
  }
}

/**
 * 创建只含 API 的 Express 应用（不含 Vite / 静态资源 / 兜底错误处理）。
 * server.ts 在其后挂静态资源并调用 attachErrorHandler；契约测试直接用它启动随机端口服务。
 */
export function createApp(ctx: AppContext): CreatedApp {
  const { config } = ctx;
  if (config.dataMode === 'real' && !ctx.db) {
    throw new Error('real 模式必须提供 SQLite 数据库连接');
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  const guard = createLocalSecurityMiddleware(config);

  app.get('/api/health', (_req, res) => {
    // 字段 mode 保持原含义（文件系统模式）；新增 dataMode
    res.status(200).json({ ok: true, mode: config.fsMode, dataMode: config.dataMode, sqliteDriver: db.driver });
  });

  // 所有 /api/v1 接口统一走本机鉴权中间件，不留旁路（M2 起 demo 与 real 一致）
  app.use('/api/v1', guard);

  app.get('/api/v1/contracts', (_req, res) => {
    res.json(okResponse(API_CONTRACT_SPECIFICATIONS));
  });

  let projects: ProjectService;
  // demo：内存 SQLite + 种子数据；real：磁盘 SQLite。两者共用同一套领域服务与状态机
  const db = config.dataMode === 'real' ? ctx.db! : openDatabase(':memory:', config.sqliteDriver);
  const hub = new EventHub(db, ctx.stream);
  const outbox = createOutbox(db, hub);
  const notifications = createNotificationService(db);
  const settings = createSettingsService(db);
  const budget = createBudgetService(db, settings);
  const usage = createUsageService(db);
  let merges!: MergeService;
  let inboxRouter: InboxRouter | null = null;
  let gateway: GatewayManager | null = null;
  const domainHooks: DomainHooks = {
    assertBudget: (a: Parameters<typeof budget.assertNotPaused>[0]) => budget.assertNotPaused(a),
    triggerMerge: (approvalId: string, actor: Parameters<typeof merges.executeApprovedMerge>[1]) =>
      merges.executeApprovedMerge(approvalId, actor),
  };
  const domain = createDomainService(db, domainHooks);
  const evidence = createEvidenceService(db);
  const evidenceAutoRegistrar = createEvidenceAutoRegistrar({ db, hub, evidence });
  const catalog = createCatalogService(db, createSecretStore(config.dataMode === 'real' ? config.dataDir : null));
  const slots = new SlotService(() => settings.get().worktreeMaxParallel);
  const worktrees = createWorktreeService({
    db,
    rootDir: ctx.worktreesRoot ?? path.join(config.dataDir, 'worktrees'),
    ...ctx.worktreeOptions,
  });
  merges = createMergeService({
    db,
    worktrees,
    domain,
    onMergeSucceeded: (result) => evidenceAutoRegistrar.onMergeSucceeded(result.mergeId),
  });
  if (config.dataMode === 'real') {
    gateway = new GatewayManager({
      dataDir: config.dataDir,
      ...(ctx.gatewayOptions ?? {}),
      onReady: () => {
        void getDefaultMagpieAdminClient().retryPending().catch(() => undefined);
      },
    });
  }
  const envInjector =
    gateway === null
      ? undefined
      : createLiveEnvInjector(() => {
          const endpoint = gateway?.getAdminEndpoint();
          return endpoint ? { gatewayBaseUrl: endpoint.baseUrl } : null;
        });
  const adapterFactory = createAdapterFactory({
    mode: config.adapterMode,
    fakeOptions: ctx.fakeAdapter ?? {},
    dataDir: config.dataDir,
    codexAuthMode: config.codexAuthMode,
    claudeAuthMode: config.claudeAuthMode,
    ...(config.codexHome ? { codexHome: config.codexHome } : {}),
    ...(envInjector ? { envInjector } : {}),
  });
  let chatService: ChatService | null = null;
  const runs = createRunService({
    db,
    slots,
    budget,
    evidence,
    usage,
    requestMerge: (taskId, actor) => merges.requestMerge(taskId, actor),
    onRunFinished: (input) => chatService?.onRunFinished(input),
    // demo 为内存种子数据（没有真实仓库），不启用 worktree 隔离
    worktrees: config.dataMode === 'real' ? worktrees : null,
    adapterFactory,
    queueTimeoutMs: () => settings.get().runQueueTimeoutMs,
    ...(config.dataMode === 'real'
      ? { assertRunResumeAllowed: (runId: string) => inboxRouter!.service.assertRunResumeAllowed(runId) }
      : {}),
    ...(gateway
      ? {
          gatewayEnv: () => {
            const endpoint = gateway?.getAdminEndpoint();
            return endpoint ? { baseUrl: endpoint.baseUrl } : null;
          },
        }
      : {}),
  });
  const conversations = createConversationService(db, {
    steerRun: (runId, text) => runs.steer(runId, text),
    assertNotPaused: (action) => budget.assertNotPaused(action),
    ...(config.dataMode === 'real'
      ? {
          canStartChat: (goalId: string) => chatService?.canStartChat(goalId) ?? false,
          hasChatSession: (goalId: string) => chatService?.hasSession(goalId) ?? false,
          sendFirstTurn: (goalId: string, rawContent: string, actor: Parameters<ChatService['sendFirstTurn']>[2]) =>
            chatService!.sendFirstTurn(goalId, rawContent, actor),
          appendMultiTurnUnavailable: (goalId: string) => chatService?.appendMultiTurnUnavailable(goalId),
        }
      : {}),
  });
  const conversationCards = createConversationCards({ db, hub });
  if (config.dataMode === 'real') {
    projects = createSqliteProjectService(db, config.allowedRoots);
  } else {
    const store = createDemoStore();
    runMigrations(db);
    seedDemoDatabase(db, store);
    projects = createDemoProjectService(db, store.projects, config.fsMode, config.allowedRoots);
  }
  // 两种模式共用同一个 bootstrap 构造：全部从 DB 与服务层读取；workflows/agents 与 real 合同一致固定 []
  app.get('/api/v1/bootstrap', (_req, res) => {
    const snap = domain.snapshot();
    res.json(
      okResponse({
        dataMode: config.dataMode,
        projects: projects.list(),
        conversations: snap.conversations,
        tasks: snap.tasks,
        evidenceFiles: evidence.all(),
        runs: runs.listActive(),
        workflows: [],
        agents: [],
        approvals: snap.approvals,
        notifications: notifications.list().items,
        worktreeRetentionDays:
          ctx.worktreeBootstrap?.worktreeRetentionDays ?? settings.get().worktreeRetentionDays,
        orphanedDiskWorktrees: ctx.worktreeBootstrap?.orphanedDiskWorktrees ?? [],
      })
    );
  });

  seedBuiltinPricing(db);

  const removalScheduler = new WorktreeRemovalScheduler({ service: worktrees });
  const stopPruneSchedule = startPruneSchedule(hub);

  const adapterRegistry = createAdapterRegistry();
  if (config.adapterMode === 'fake') {
    adapterRegistry.registerAdapter(new FakeAgentAdapter(ctx.fakeAdapter ?? {}));
  }
  const dispatcher = createDispatcher({
    db,
    runs,
    slots,
    budget,
    registry: adapterRegistry,
    adapterFactory,
    hub,
    ...(gateway
      ? {
          gatewayRuntime: () => {
            const endpoint = gateway?.getAdminEndpoint();
            return endpoint
              ? { running: true, baseUrl: endpoint.baseUrl }
              : { running: false, baseUrl: null };
          },
        }
      : {}),
  });
  if (config.dataMode === 'real') {
    chatService = createChatService({
      db,
      budget,
      domain,
      worktrees,
      runs,
      dispatcher,
    });
    Object.assign(domainHooks, buildRealDomainHooks({ db, dispatcher, runs }));
  }

  // 领域接口统一由真实状态机处理（demo 与 real 一致）
  app.use(createDomainRouter(db, domain, dispatcher));
  app.use(
    createM3Router({ db, evidence, catalog, budget, settings, usage, runs, dispatcher, dataMode: config.dataMode })
  );
  app.use(createStreamRouter(hub, { heartbeatMs: ctx.stream?.heartbeatMs }));
  app.use(createAgentRouter({ registry: adapterRegistry }));

  app.use(createFsRouter(config, guard));
  app.use(createProjectRouter(projects, guard));
  app.use(createChangeRouter({ db }));
  app.use(createAppStateRouter({ db }));
  app.use(createWorktreeRouter({ worktrees, settings }));
  app.use(createEvidenceExtraRouter({ db, evidence }));

  if (config.dataMode === 'real') {
    app.use(createMergeRouter({ merges }));
    const gatewayManager = gateway!;
    configureMagpieAdminRuntime(() => {
      const endpoint = gatewayManager.getAdminEndpoint();
      return endpoint ?? { baseUrl: null, adminKey: null };
    });
    void gatewayManager.inspectInstallation().then((inspection) => {
      const label =
        inspection.state === 'verified'
          ? 'verified'
          : `unavailable:${inspection.code ?? 'UNKNOWN'}`;
      console.log(`[NexusAgent] gateway=${label}`);
    });
    app.use(createGatewayRouter({ gateway: gatewayManager, catalog }));
  }

  // 会话与收件箱路由两种模式共用同一套依赖与挂载点
  app.use(createConversationRouter(conversations));
  inboxRouter = createInboxRouter({
    db,
    registry: adapterRegistry,
    domain,
    notifications,
    hub,
    outbox,
  });
  app.use(inboxRouter);

  // 运行期服务都挂在 db 上：把 db.close 收敛为唯一关闭入口，两种模式一致；
  // 任何调用方（server.ts、测试夹具）只关库时也先停发布再关库，
  // 避免 300ms 防抖定时器在库关闭后写 sse_log。
  const closeDb = db.close.bind(db);
  let dbClosing = false;
  db.close = () => {
    if (dbClosing) return;
    dbClosing = true;
    stopRuntimeServices({ inboxRouter, evidenceAutoRegistrar, conversationCards, gateway });
    closeDb();
  };

  // 两种模式下未实现的 /api/v1 接口统一返回 404 包络，避免落到前端 HTML 兜底
  app.use('/api/v1', (req, res) => {
    res
      .status(404)
      .json(
        failResponse(
          ApiStatusCode.NOT_FOUND,
          `${config.dataMode} 模式尚未实现该接口：${req.method} ${req.baseUrl}${req.path}`
        )
      );
  });

  if (config.dataMode === 'real' && ctx.startBackgroundProjectors) {
    evidenceAutoRegistrar.start();
    conversationCards.start();
  }

  function injectLocalTokenIntoHtml(html: string, req: express.Request, res: express.Response): string {
    const hostAllowed = isAllowedDocumentHost({
      host: req.get('host'),
      fsMode: config.fsMode,
      allowSameOriginPreview: config.allowCloudPreview,
    });
    if (!hostAllowed) return html;
    res.setHeader(
      'Set-Cookie',
      `nexus_local_token=${encodeURIComponent(config.localToken)}; HttpOnly; SameSite=Strict; Path=/api`
    );
    const metaTag = `<meta name="nexus-local-token" content="${config.localToken}" />`;
    const modeTag = `<meta name="nexus-data-mode" content="${config.dataMode}" />`;
    if (html.includes('</head>')) {
      return html.replace('</head>', `    ${metaTag}\n    ${modeTag}\n  </head>`);
    }
    return `${metaTag}\n${modeTag}\n${html}`;
  }

  return {
    app,
    injectLocalTokenIntoHtml,
    runs,
    slots,
    hub,
    outbox,
    worktrees,
    dispatcher,
    removalScheduler,
    settings,
    inboxRouter,
    evidenceAutoRegistrar,
    conversationCards,
    gateway,
    sqliteDriver: db.driver,
    stopPruneSchedule,
  };
}

/** 统一兜底错误处理，防止单次异常直接断开 TCP 连接或导致进程退出 */
export function attachErrorHandler(app: express.Express) {
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = (err as { status?: number; type?: string })?.status;
    if (status === 400 && (err as { type?: string }).type === 'entity.parse.failed') {
      if (!res.headersSent) res.status(400).json(failResponse(ApiStatusCode.BAD_REQUEST, '请求体不是合法 JSON'));
      return;
    }
    console.error('[NexusAgent server error]', err instanceof Error ? err.message : err);
    if (res.headersSent) return;
    res.status(500).json(failResponse(ApiStatusCode.INTERNAL_ERROR, '服务端处理请求时发生异常'));
  });
}
