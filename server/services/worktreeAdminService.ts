import { notFound } from '../errors';
import {
  WorktreeNotFoundError,
  type AutoCleanItem,
  type RemoveWorktreeOutcome,
  type WorktreeDto,
  type WorktreeService,
} from '../worktree';
import type { SettingsService } from './settingsService';

export interface WorktreeAdminServiceDeps {
  worktrees: WorktreeService;
  settings: SettingsService;
}

export interface WorktreeListResult {
  items: WorktreeDto[];
  total: number;
}

export interface WorktreeCleanupResult {
  retentionDays: number;
  items: AutoCleanItem[];
  total: number;
}

export interface WorktreeAdminService {
  list(): WorktreeListResult;
  remove(id: string): Promise<RemoveWorktreeOutcome>;
  cleanup(): Promise<WorktreeCleanupResult>;
}

export function createWorktreeAdminService(deps: WorktreeAdminServiceDeps): WorktreeAdminService {
  const { worktrees, settings } = deps;

  const repoPathFor = (projectId: string): string => {
    const row = worktrees.db
      .prepare('SELECT directory_path FROM projects WHERE id = ?')
      .get<{ directory_path: string }>(projectId);
    if (!row?.directory_path) throw notFound('项目', projectId);
    return row.directory_path;
  };

  return {
    list() {
      const items = worktrees.db
        .prepare('SELECT id FROM worktrees ORDER BY updated_at DESC, id DESC')
        .all<{ id: string }>()
        .map((row) => worktrees.getById(row.id))
        .filter((item): item is WorktreeDto => item !== null);
      return { items, total: items.length };
    },

    async remove(id) {
      const worktree = worktrees.getById(id);
      if (!worktree) throw new WorktreeNotFoundError(id);
      return worktrees.remove({
        id,
        repoPath: repoPathFor(worktree.projectId),
        discardUnmerged: false,
        actorType: 'USER',
        actorId: 'local-user',
      });
    },

    async cleanup() {
      const retentionDays = settings.get().worktreeRetentionDays;
      const items = await worktrees.autoCleanMerged({ retentionDays });
      return { retentionDays, items, total: items.length };
    },
  };
}
