import type { SqlDatabase } from '../db/driver';
import type { SettingsService } from '../services/settingsService';
import { WorktreePrecheckError, type WorktreePrecheckReason } from './errors';
import type { WorktreeService } from './worktreeService';

export type StartupCleanupAction = 'removed' | 'removing' | 'skipped';

export interface StartupCleanupItem {
  worktreeId: string;
  taskId: string;
  path: string;
  action: StartupCleanupAction;
  reason: string;
  code: number | null;
  reasonCode: WorktreePrecheckReason | null;
  mergeFinishedAt: string | null;
}

export interface StartupCleanupReport {
  retentionDays: number;
  cutoff: string;
  scanned: number;
  removed: number;
  removing: number;
  skipped: number;
  items: StartupCleanupItem[];
}

export interface StartupCleanupOptions {
  db: SqlDatabase;
  worktrees: WorktreeService;
  settings: Pick<SettingsService, 'get'>;
  retentionDays?: number;
  actorId?: string;
  now?: () => Date;
}

interface MergedWorktreeRow {
  id: string;
  task_id: string;
  project_id: string;
  path: string;
}

export async function runWorktreeStartupCleanup(
  options: StartupCleanupOptions
): Promise<StartupCleanupReport> {
  const retentionDays = options.retentionDays ?? options.settings.get().worktreeRetentionDays;
  const now = options.now ?? (() => new Date());
  const cutoffMs = now().getTime() - retentionDays * 86_400_000;
  const rows = options.db
    .prepare("SELECT id, task_id, project_id, path FROM worktrees WHERE status = 'merged' ORDER BY id")
    .all<MergedWorktreeRow>();
  const items: StartupCleanupItem[] = [];

  for (const row of rows) {
    if (options.worktrees.hasResumableInterruptedRun(row.id)) {
      items.push({
        worktreeId: row.id,
        taskId: row.task_id,
        path: row.path,
        action: 'skipped',
        reason: '存在可续接的中断运行（S-13），保留 worktree',
        code: null,
        reasonCode: null,
        mergeFinishedAt: null,
      });
      continue;
    }

    const mergeRow = options.db
      .prepare(
        `SELECT finished_at FROM merges
         WHERE task_id = ? AND status = 'succeeded' AND finished_at IS NOT NULL
         ORDER BY finished_at DESC LIMIT 1`
      )
      .get<{ finished_at: string }>(row.task_id);
    const mergeFinishedAt = mergeRow?.finished_at ?? null;

    if (!mergeFinishedAt) {
      items.push({
        worktreeId: row.id,
        taskId: row.task_id,
        path: row.path,
        action: 'skipped',
        reason: '缺少合并记录',
        code: null,
        reasonCode: null,
        mergeFinishedAt: null,
      });
      continue;
    }

    const finishedMs = Date.parse(mergeFinishedAt);
    if (!Number.isFinite(finishedMs)) {
      items.push({
        worktreeId: row.id,
        taskId: row.task_id,
        path: row.path,
        action: 'skipped',
        reason: '合并记录时间无效',
        code: null,
        reasonCode: null,
        mergeFinishedAt,
      });
      continue;
    }

    if (finishedMs > cutoffMs) {
      items.push({
        worktreeId: row.id,
        taskId: row.task_id,
        path: row.path,
        action: 'skipped',
        reason: `合并后未满 ${retentionDays} 天`,
        code: null,
        reasonCode: null,
        mergeFinishedAt,
      });
      continue;
    }

    const repoRow = options.db
      .prepare('SELECT directory_path FROM projects WHERE id = ?')
      .get<{ directory_path: string }>(row.project_id);
    if (!repoRow?.directory_path) {
      items.push({
        worktreeId: row.id,
        taskId: row.task_id,
        path: row.path,
        action: 'skipped',
        reason: '缺少关联项目仓库路径',
        code: null,
        reasonCode: null,
        mergeFinishedAt,
      });
      continue;
    }

    try {
      const outcome = await options.worktrees.remove({
        id: row.id,
        repoPath: repoRow.directory_path,
        discardUnmerged: false,
        actorType: 'SYSTEM',
        actorId: options.actorId ?? 'startup-worktree-cleanup',
      });
      items.push({
        worktreeId: row.id,
        taskId: row.task_id,
        path: row.path,
        action: outcome.status === 'removing' ? 'removing' : 'removed',
        reason:
          outcome.status === 'removing'
            ? `已合并超过 ${retentionDays} 天，已进入后台重试删除队列`
            : `已合并超过 ${retentionDays} 天，已删除目录并保留分支`,
        code: null,
        reasonCode: null,
        mergeFinishedAt,
      });
    } catch (err) {
      const precheck = err instanceof WorktreePrecheckError ? err : null;
      items.push({
        worktreeId: row.id,
        taskId: row.task_id,
        path: row.path,
        action: 'skipped',
        reason: precheck ? precheck.message : `自动清理失败已跳过：${err instanceof Error ? err.message : String(err)}`,
        code: precheck ? precheck.code : null,
        reasonCode: precheck ? precheck.reason : null,
        mergeFinishedAt,
      });
    }
  }

  return {
    retentionDays,
    cutoff: new Date(cutoffMs).toISOString(),
    scanned: rows.length,
    removed: items.filter((item) => item.action === 'removed').length,
    removing: items.filter((item) => item.action === 'removing').length,
    skipped: items.filter((item) => item.action === 'skipped').length,
    items,
  };
}
