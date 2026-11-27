import type { ServerConfig } from './config';
import type { SqlDatabase } from './db/driver';
import type { Outbox } from './events/outbox';
import type { RunService } from './services/runService';
import {
  formatReconcileSummary,
  reconcile,
  type ReconcileReport,
  type ReconcileServiceOptions,
} from './services/reconcileService';
import type { WorktreeRemovalScheduler, WorktreeService } from './worktree';
import { checkStartupGitVersion, type StartupGitCheckResult } from './app';

export class ReconcileStartupError extends Error {
  constructor(public readonly report: ReconcileReport) {
    const failed = Object.entries(report.steps)
      .filter(([, step]) => step.status === 'failed')
      .map(([name, step]) => `${name}: ${step.error ?? 'unknown error'}`);
    super(`启动恢复存在失败步骤，拒绝监听端口（fail-closed）：${failed.join('；')}`);
    this.name = 'ReconcileStartupError';
  }
}

export interface PrepareServerStartupOptions {
  config: ServerConfig;
  db?: SqlDatabase;
  outbox: Outbox;
  runs: Pick<RunService, 'requeue'>;
  worktrees: WorktreeService;
  removalScheduler: WorktreeRemovalScheduler;
  reconcileExtra?: Partial<ReconcileServiceOptions>;
  checkGitFn?: () => Promise<StartupGitCheckResult>;
  log?: (msg: string) => void;
}

export interface PrepareServerStartupResult {
  gitCheck: StartupGitCheckResult;
  reconcileReport: ReconcileReport | null;
}

/**
 * 监听端口前必须同步完成的启动前序列（架构 §6.2 / §7.3）：
 * 1. Git 版本检测；
 * 2. real 模式下执行 6 步 Reconcile，任一步失败则 fail-closed 抛错，禁止进入 listen；
 * 3. Reconcile 完成后再启动后台 worktree 删除调度器。
 */
export async function prepareServerBeforeListen(
  options: PrepareServerStartupOptions
): Promise<PrepareServerStartupResult> {
  const log = options.log ?? console.log;
  const checkGit = options.checkGitFn ?? (() => checkStartupGitVersion());
  const gitCheck = await checkGit();

  if (options.config.dataMode !== 'real' || !options.db) {
    return { gitCheck, reconcileReport: null };
  }

  const report = await reconcile({
    db: options.db,
    config: options.config,
    outbox: options.outbox,
    runs: options.runs,
    worktrees: options.worktrees,
    ...options.reconcileExtra,
  });
  log(formatReconcileSummary(report));

  if (report.hasFailure) {
    throw new ReconcileStartupError(report);
  }

  options.removalScheduler.start();
  return { gitCheck, reconcileReport: report };
}
