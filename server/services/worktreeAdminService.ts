import fs from 'node:fs';
import path from 'node:path';
import { notFound } from '../errors';
import { createGitService, type GitService } from '../git';
import type { SqlDatabase } from '../db/driver';
import {
  WorktreeNotFoundError,
  type AutoCleanItem,
  type OrphanedDiskWorktree,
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

export interface WorktreeBootstrapFields {
  orphanedDiskWorktrees: OrphanedDiskWorktree[];
  worktreeRetentionDays: number;
}

export interface WorktreeBootstrapFieldsOptions {
  db: SqlDatabase;
  settings: Pick<SettingsService, 'get'>;
  git?: Pick<GitService, 'isRepo' | 'worktreeList'>;
  platform?: NodeJS.Platform;
}

export interface WorktreeAdminService {
  list(): WorktreeListResult;
  remove(id: string): Promise<RemoveWorktreeOutcome>;
  cleanup(): Promise<WorktreeCleanupResult>;
}

function normalizeCompare(p: string, platform: NodeJS.Platform): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export async function buildWorktreeBootstrapFields(
  options: WorktreeBootstrapFieldsOptions
): Promise<WorktreeBootstrapFields> {
  const git = options.git ?? (await createGitService());
  const platform = options.platform ?? process.platform;
  const knownPaths = new Set(
    options.db
      .prepare(
        "SELECT path FROM worktrees WHERE status IN ('creating', 'ready', 'in_use', 'merged', 'removing')"
      )
      .all<{ path: string }>()
      .map((row) => normalizeCompare(row.path, platform))
  );
  const projects = options.db
    .prepare('SELECT id, directory_path FROM projects WHERE is_git = 1')
    .all<{ id: string; directory_path: string }>();
  const orphanedDiskWorktrees: OrphanedDiskWorktree[] = [];
  const seen = new Set<string>();

  for (const project of projects) {
    const repoPath = project.directory_path;
    if (!fs.existsSync(repoPath)) continue;
    try {
      if (!(await git.isRepo(repoPath))) continue;
      const entries = await git.worktreeList(repoPath);
      const normalizedRepo = normalizeCompare(repoPath, platform);
      for (const entry of entries) {
        const normalizedPath = normalizeCompare(entry.path, platform);
        if (normalizedPath === normalizedRepo) continue;
        if (knownPaths.has(normalizedPath) || seen.has(normalizedPath)) continue;
        seen.add(normalizedPath);
        orphanedDiskWorktrees.push({
          repoPath,
          path: entry.path,
          branch: entry.branch,
          head: entry.head,
        });
      }
    } catch {
      continue;
    }
  }

  return {
    orphanedDiskWorktrees,
    worktreeRetentionDays: options.settings.get().worktreeRetentionDays,
  };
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
