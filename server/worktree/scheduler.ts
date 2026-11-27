import {
  DEFAULT_REMOVE_RETRY_DELAYS_MS,
  computeNextRetryDelayMs,
  type RemoveWorktreeOutcome,
  type WorktreeAclInjectOptions,
} from './removal';
import type { WorktreeService } from './worktreeService';

export interface WorktreeRemovalSchedulerOptions {
  service: WorktreeService;
  retryDelaysMs?: readonly number[];
  now?: () => Date;
  sleepFn?: (ms: number) => Promise<void>;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  repoPathsByProjectId?: Record<string, string>;
  acl?: WorktreeAclInjectOptions;
  onError?: (worktreeId: string, err: unknown) => void;
}

interface RemovingRow {
  id: string;
  project_id: string;
  removal_attempts: number;
  updated_at: string;
}

/**
 * 后台 worktree 删除退避重试调度器（BE-304 / BE-307）：
 * - 按 `removal_attempts` 与 `DEFAULT_REMOVE_RETRY_DELAYS_MS` 计算下一次调度时间；
 * - 依赖 `WorktreeService` 进程内互斥，不并发删除同一 worktree；
 * - 支持 `start()` / `stop()` 与可注入时钟、`sleepFn`；不使用 `outbox_effects`。
 */
export class WorktreeRemovalScheduler {
  private readonly service: WorktreeService;
  private readonly delays: readonly number[];
  private readonly now: () => Date;
  private readonly customSleepFn?: (ms: number) => Promise<void>;
  private readonly setTimeoutFn: typeof setTimeout;
  private readonly clearTimeoutFn: typeof clearTimeout;
  private readonly repoPathsByProjectId?: Record<string, string>;
  private readonly acl?: WorktreeAclInjectOptions;
  private readonly onError?: (worktreeId: string, err: unknown) => void;

  private readonly nextRetryAtMs = new Map<string, number>();
  private unsubscribeRemoving: (() => void) | null = null;
  private isRunning = false;
  private loopPromise: Promise<void> | null = null;
  private runDuePromise: Promise<RemoveWorktreeOutcome[]> | null = null;
  private wakeWaiter: (() => void) | null = null;
  private activeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: WorktreeRemovalSchedulerOptions) {
    this.service = options.service;
    this.delays = options.retryDelaysMs ?? options.service.configuredRetryDelaysMs ?? DEFAULT_REMOVE_RETRY_DELAYS_MS;
    this.now = options.now ?? (() => new Date());
    this.customSleepFn = options.sleepFn;
    this.setTimeoutFn = options.setTimeoutFn ?? setTimeout;
    this.clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout;
    this.repoPathsByProjectId = options.repoPathsByProjectId;
    this.acl = options.acl;
    this.onError = options.onError;
  }

  get running(): boolean {
    return this.isRunning;
  }

  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.unsubscribeRemoving = this.service.onRemoving((worktreeId, nextAtMs) => {
      this.notify(worktreeId, nextAtMs);
    });
    this.loopPromise = this.runLoop().finally(() => {
      this.loopPromise = null;
    });
  }

  async stop(): Promise<void> {
    if (!this.isRunning && !this.loopPromise) return;
    this.isRunning = false;
    if (this.unsubscribeRemoving) {
      this.unsubscribeRemoving();
      this.unsubscribeRemoving = null;
    }
    this.wake();
    if (this.loopPromise) {
      await this.loopPromise;
    }
    if (this.runDuePromise) {
      await this.runDuePromise;
    }
  }

  notify(worktreeId: string, nextAtMs: number): void {
    this.nextRetryAtMs.set(worktreeId, nextAtMs);
    this.wake();
  }

  /** 执行所有已到期的 `removing` 任务（单飞，不重入） */
  runDue(): Promise<RemoveWorktreeOutcome[]> {
    if (this.runDuePromise) return this.runDuePromise;
    this.runDuePromise = this.executeDue().finally(() => {
      this.runDuePromise = null;
    });
    return this.runDuePromise;
  }

  private async executeDue(): Promise<RemoveWorktreeOutcome[]> {
    const rows = this.loadRemovingRows();
    const outcomes: RemoveWorktreeOutcome[] = [];
    const nowMs = this.now().getTime();

    for (const row of rows) {
      const dueMs = this.resolveDueMs(row, nowMs);
      if (dueMs > nowMs) continue;

      const repoPath = this.resolveRepoPath(row.project_id);
      if (!repoPath) {
        const fallbackDelay = this.delays.length > 0 ? this.delays[this.delays.length - 1] : 30_000;
        this.nextRetryAtMs.set(row.id, nowMs + fallbackDelay);
        continue;
      }

      try {
        const outcome = await this.service.processScheduledRemoval(row.id, {
          repoPath,
          acl: this.acl,
        });
        if (!outcome) {
          this.nextRetryAtMs.delete(row.id);
          continue;
        }
        outcomes.push(outcome);
        if (outcome.status === 'removed') {
          this.nextRetryAtMs.delete(row.id);
        } else if (outcome.nextRetryAt) {
          const parsed = Date.parse(outcome.nextRetryAt);
          this.nextRetryAtMs.set(row.id, Number.isFinite(parsed) ? parsed : this.now().getTime());
        }
      } catch (err) {
        const fallbackDelay = this.delays.length > 0 ? this.delays[this.delays.length - 1] : 30_000;
        this.nextRetryAtMs.set(row.id, this.now().getTime() + fallbackDelay);
        this.onError?.(row.id, err);
      }
    }

    return outcomes;
  }

  private async runLoop(): Promise<void> {
    while (this.isRunning) {
      await this.runDue();
      if (!this.isRunning) break;

      const waitMs = this.computeNextDelayMs();
      if (waitMs === null) {
        await this.waitForWakeup();
        continue;
      }
      if (waitMs > 0) {
        await this.sleepOrWake(waitMs);
      }
    }
  }

  private loadRemovingRows(): RemovingRow[] {
    return this.service.db
      .prepare("SELECT id, project_id, removal_attempts, updated_at FROM worktrees WHERE status = 'removing' ORDER BY updated_at ASC, id ASC")
      .all<RemovingRow>();
  }

  private resolveRepoPath(projectId: string): string | null {
    if (this.repoPathsByProjectId?.[projectId]) {
      return this.repoPathsByProjectId[projectId];
    }
    const row = this.service.db
      .prepare('SELECT directory_path FROM projects WHERE id = ?')
      .get<{ directory_path: string }>(projectId);
    return row?.directory_path ?? null;
  }

  private resolveDueMs(row: RemovingRow, nowMs: number): number {
    const cached = this.nextRetryAtMs.get(row.id);
    if (cached !== undefined) return cached;

    const attempts = Number(row.removal_attempts ?? 0);
    if (attempts <= 0 || attempts > this.delays.length) {
      this.nextRetryAtMs.set(row.id, nowMs);
      return nowMs;
    }

    const delay = computeNextRetryDelayMs(attempts, this.delays);
    const updatedMs = Date.parse(row.updated_at);
    const due = Number.isFinite(updatedMs) ? updatedMs + delay : nowMs;
    this.nextRetryAtMs.set(row.id, due);
    return due;
  }

  private computeNextDelayMs(): number | null {
    const rows = this.loadRemovingRows();
    if (rows.length === 0) return null;
    const nowMs = this.now().getTime();
    let earliest = Infinity;
    for (const row of rows) {
      const due = this.resolveDueMs(row, nowMs);
      if (due < earliest) earliest = due;
    }
    if (!Number.isFinite(earliest)) return null;
    return Math.max(0, earliest - nowMs);
  }

  private wake(): void {
    if (this.activeTimer) {
      this.clearTimeoutFn(this.activeTimer);
      this.activeTimer = null;
    }
    const w = this.wakeWaiter;
    this.wakeWaiter = null;
    w?.();
  }

  private waitForWakeup(): Promise<void> {
    if (!this.isRunning) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (this.wakeWaiter === finish) this.wakeWaiter = null;
        resolve();
      };
      this.wakeWaiter = finish;
    });
  }

  private async sleepOrWake(ms: number): Promise<void> {
    if (!this.isRunning) return;
    if (this.customSleepFn) {
      await this.customSleepFn(ms);
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (this.activeTimer) {
          this.clearTimeoutFn(this.activeTimer);
          this.activeTimer = null;
        }
        if (this.wakeWaiter === finish) this.wakeWaiter = null;
        resolve();
      };
      this.wakeWaiter = finish;
      this.activeTimer = this.setTimeoutFn(finish, ms);
      (this.activeTimer as unknown as { unref?: () => void }).unref?.();
    });
  }
}
