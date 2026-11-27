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
      .filter(([name, step]) => step.status === 'failed' && (name === 'process' || name === 'runs'))
      .map(([name, step]) => `${name}: ${step.error ?? 'unknown error'}`);
    super(`启动恢复阻塞步骤（process/runs）失败，拒绝监听端口（fail-closed）：${failed.join('；')}`);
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
  warn?: (msg: string) => void;
}

export interface PrepareServerStartupResult {
  gitCheck: StartupGitCheckResult;
  reconcileReport: ReconcileReport | null;
}

/**
 * 监听端口前必须同步完成的启动前序列（架构 §6.2 / §7.3）：
 * 1. Git 版本检测；
 * 2. real 模式下执行 6 步 Reconcile：
 *    - 仅第 1 步（process）或第 2 步（runs）失败时 blocking=true → fail-closed 抛错，禁止监听；
 *    - 第 4/5/6 步失败时降级为 console.warn（汇总日志 status=degraded），继续监听；
 * 3. 非阻塞情况下启动后台 worktree 删除调度器。
 */
export async function prepareServerBeforeListen(
  options: PrepareServerStartupOptions
): Promise<PrepareServerStartupResult> {
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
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

  if (report.blocking) {
    throw new ReconcileStartupError(report);
  }

  if (report.hasFailure) {
    const degraded = Object.entries(report.steps)
      .filter(([, step]) => step.status === 'failed')
      .map(([name, step]) => `${name}: ${step.error ?? 'unknown error'}`);
    warn(`[NexusAgent reconcile] 非阻塞启动恢复步骤失败，降级继续监听：${degraded.join('；')}`);
  }

  const wtErrors = report.steps.worktree.data?.recover.errors ?? [];
  if (wtErrors.length > 0) {
    const details = wtErrors.map((e) => `${e.stage}(${e.repoPath ?? e.projectId ?? e.worktreeId ?? ''}): ${e.error}`);
    warn(`[NexusAgent reconcile] worktree 恢复已隔离 ${wtErrors.length} 个项目/仓库错误：${details.join('；')}`);
  }

  options.removalScheduler.start();
  return { gitCheck, reconcileReport: report };
}
