import type { ProjectItem } from '../../src/types/platform';
import type { OpenLocalProjectResponseData } from '../../src/shared/localFsService';
import { openDemoLocalProject, openRealLocalProject } from '../../src/shared/localFsService';
import type { SqlDatabase } from '../db/driver';
import { appendStateEvent } from '../events/stateEvents';
import type { FsMode } from '../config';

export interface ProjectService {
  list(statusFilter?: string): ProjectItem[];
  open(rawPath: string): Promise<OpenLocalProjectResponseData>;
}

/** demo：内存数组，行为与迁移前完全一致（含 NEXUS_FS_MODE=real 时打开真实目录但只存内存） */
export function createMemoryProjectService(
  projects: ProjectItem[],
  fsMode: FsMode,
  allowedRoots?: string[]
): ProjectService {
  return {
    list(statusFilter) {
      return statusFilter ? projects.filter((p) => p.status === statusFilter) : projects;
    },
    open(rawPath) {
      return fsMode === 'real'
        ? openRealLocalProject({ rawPath, projectsStore: projects, allowedRoots })
        : Promise.resolve(openDemoLocalProject({ rawPath, projectsStore: projects }));
    },
  };
}

interface ProjectRow {
  id: string;
  name: string;
  directory_path: string;
  is_git: number;
  branch: string;
  commit_ref: string;
  candidate_branch: string;
  candidate_commit: string;
  status: ProjectItem['status'];
  updated_at: string;
}

function rowToProject(r: ProjectRow): ProjectItem {
  return {
    id: r.id,
    name: r.name,
    status: r.status,
    branch: r.branch,
    commit: r.commit_ref,
    candidateBranch: r.candidate_branch,
    candidateCommit: r.candidate_commit,
    updatedAt: r.updated_at,
    directory: r.directory_path,
    directory_path: r.directory_path,
    isGit: r.is_git === 1,
  };
}

/** real：SQLite 持久化；只读真实目录，不含任何演示种子数据 */
export function createSqliteProjectService(db: SqlDatabase, allowedRoots?: string[]): ProjectService {
  const listActive = () =>
    db
      .prepare('SELECT * FROM projects WHERE archived_at IS NULL ORDER BY created_at DESC, id DESC')
      .all<ProjectRow>()
      .map(rowToProject);

  return {
    list(statusFilter) {
      const all = listActive();
      return statusFilter ? all.filter((p) => p.status === statusFilter) : all;
    },
    async open(rawPath) {
      const snapshot = listActive();
      const knownIds = new Set(snapshot.map((p) => p.id));
      // 复用迁移前的校验与 Git 探测逻辑；它只会向数组 unshift 新项目
      const result = await openRealLocalProject({ rawPath, projectsStore: snapshot, allowedRoots });
      if (knownIds.has(result.id)) return result;

      const p = result.project;
      const now = new Date().toISOString();
      return db.transaction(() => {
        // 并发打开同一目录时以先写入者为准（部分唯一索引兜底）
        const raced = db
          .prepare('SELECT * FROM projects WHERE directory_path = ? AND archived_at IS NULL')
          .get<ProjectRow>(p.directory_path || p.directory);
        if (raced) {
          const existing = rowToProject(raced);
          return { ...result, id: existing.id, name: existing.name, project: existing };
        }
        db.prepare(
          `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch,
             candidate_commit, status, version, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
        ).run(
          p.id,
          p.name,
          p.directory_path || p.directory,
          p.isGit ? 1 : 0,
          p.branch,
          p.commit,
          p.candidateBranch,
          p.candidateCommit,
          p.status,
          now,
          now
        );
        appendStateEvent(db, 'project_state_events', {
          aggregateId: p.id,
          eventType: 'project.opened',
          actorType: 'USER',
          payload: { directoryPath: p.directory_path || p.directory, isGit: Boolean(p.isGit) },
        });
        const project = { ...p, updatedAt: now };
        return { ...result, project };
      });
    },
  };
}
