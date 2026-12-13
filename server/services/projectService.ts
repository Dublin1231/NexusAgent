import type { ProjectItem } from '../../src/types/platform';
import type { OpenLocalProjectResponseData } from '../../src/shared/localFsService';
import { openDemoLocalProject, openRealLocalProject } from '../../src/shared/localFsService';
import type { SqlDatabase } from '../db/driver';
import { upsertDemoProject } from '../db/demoSeed';
import { appendStateEvent } from '../events/stateEvents';
import type { FsMode } from '../config';
import { notFound } from '../errors';
import { createGitService, type GitService } from '../git';
import { nowIso } from '../ids';

export interface ProjectDto extends ProjectItem {
  lastOpenedAt: string | null;
  dirty: boolean;
}

export interface ProjectArchiveResult {
  id: string;
  archivedAt: string;
}

export interface ProjectService {
  list(statusFilter?: string): ProjectDto[];
  open(rawPath: string): Promise<OpenLocalProjectResponseData>;
  refresh?(id: string): Promise<ProjectDto>;
  archive?(id: string): ProjectArchiveResult;
}

export type ProjectServiceWithLifecycle = ProjectService &
  Required<Pick<ProjectService, 'refresh' | 'archive'>>;

/** demo：内存数组，行为与迁移前完全一致（含 NEXUS_FS_MODE=real 时打开真实目录但只存内存） */
export function createMemoryProjectService(
  projects: ProjectItem[],
  fsMode: FsMode,
  allowedRoots?: string[]
): ProjectServiceWithLifecycle {
  const toDto = (project: ProjectItem): ProjectDto => ({
    ...project,
    lastOpenedAt: null,
    dirty: false,
  });

  return {
    list(statusFilter) {
      const matched = statusFilter ? projects.filter((p) => p.status === statusFilter) : projects;
      return matched.map(toDto);
    },
    async open(rawPath) {
      const result = await (fsMode === 'real'
        ? openRealLocalProject({ rawPath, projectsStore: projects, allowedRoots })
        : Promise.resolve(openDemoLocalProject({ rawPath, projectsStore: projects })));
      return { ...result, project: toDto(result.project) };
    },
    async refresh(id) {
      const project = projects.find((item) => item.id === id);
      if (!project) throw notFound('项目', id);
      return toDto(project);
    },
    archive(id) {
      const index = projects.findIndex((item) => item.id === id);
      if (index < 0) throw notFound('项目', id);
      projects.splice(index, 1);
      return { id, archivedAt: nowIso() };
    },
  };
}

/** demo：内存项目列表 + 落库 upsert；archive/refresh 同步 DB，保证 bootstrap 与 GET /projects 一致 */
export function createDemoProjectService(
  db: SqlDatabase,
  projects: ProjectItem[],
  fsMode: FsMode,
  allowedRoots?: string[]
): ProjectServiceWithLifecycle {
  const memory = createMemoryProjectService(projects, fsMode, allowedRoots);
  return {
    ...memory,
    async open(rawPath) {
      const result = await memory.open(rawPath);
      upsertDemoProject(db, result.project);
      return result;
    },
    async refresh(id) {
      const dto = await memory.refresh(id);
      const updatedAt = nowIso();
      db.prepare(
        'UPDATE projects SET version = version + 1, updated_at = ? WHERE id = ? AND archived_at IS NULL'
      ).run(updatedAt, id);
      const project = projects.find((item) => item.id === id);
      if (project) project.updatedAt = updatedAt;
      return { ...dto, updatedAt };
    },
    archive(id) {
      const result = memory.archive(id);
      db.prepare(
        'UPDATE projects SET archived_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND archived_at IS NULL'
      ).run(result.archivedAt, result.archivedAt, id);
      return result;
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
  archived_at: string | null;
  last_opened_at: string | null;
  dirty: number | null;
  updated_at: string;
}

function rowToProject(r: ProjectRow): ProjectDto {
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
    lastOpenedAt: r.last_opened_at,
    dirty: Number(r.dirty ?? 0) === 1,
  };
}

/** real：SQLite 持久化；只读真实目录，不含任何演示种子数据 */
export function createSqliteProjectService(db: SqlDatabase, allowedRoots?: string[]): ProjectServiceWithLifecycle {
  let gitPromise: Promise<GitService> | null = null;
  const getGit = () => (gitPromise ??= createGitService());
  const listActive = () =>
    db
      .prepare(
        `SELECT * FROM projects
         WHERE archived_at IS NULL
         ORDER BY COALESCE(last_opened_at, created_at) DESC, created_at DESC, id DESC`
      )
      .all<ProjectRow>()
      .map(rowToProject);
  const getActiveRow = (id: string): ProjectRow => {
    const row = db
      .prepare('SELECT * FROM projects WHERE id = ? AND archived_at IS NULL')
      .get<ProjectRow>(id);
    if (!row) throw notFound('项目', id);
    return row;
  };

  const markOpened = (
    result: OpenLocalProjectResponseData,
    id: string,
    openedAt: string
  ): OpenLocalProjectResponseData => {
    db.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ? AND archived_at IS NULL').run(openedAt, id);
    const project = rowToProject(getActiveRow(id));
    return {
      ...result,
      id: project.id,
      name: project.name,
      branch: project.branch,
      isGit: Boolean(project.isGit),
      directory_path: project.directory_path || project.directory,
      path: project.directory_path || project.directory,
      project,
    };
  };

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
      const now = nowIso();
      if (knownIds.has(result.id)) return markOpened(result, result.id, now);

      const p = result.project;
      return db.transaction(() => {
        // 并发打开同一目录时以先写入者为准（部分唯一索引兜底）
        const raced = db
          .prepare('SELECT * FROM projects WHERE directory_path = ? AND archived_at IS NULL')
          .get<ProjectRow>(p.directory_path || p.directory);
        if (raced) return markOpened(result, raced.id, now);
        db.prepare(
          `INSERT INTO projects (id, name, directory_path, is_git, branch, commit_ref, candidate_branch,
             candidate_commit, status, version, last_opened_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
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
          now,
          now
        );
        appendStateEvent(db, 'project_state_events', {
          aggregateId: p.id,
          eventType: 'project.opened',
          actorType: 'USER',
          payload: { directoryPath: p.directory_path || p.directory, isGit: Boolean(p.isGit) },
        });
        return { ...result, project: rowToProject(getActiveRow(p.id)) };
      });
    },
    async refresh(id) {
      const row = getActiveRow(id);
      const git = await getGit();
      const isGit = await git.isRepo(row.directory_path);
      const headCommit = isGit ? (await git.head(row.directory_path)) ?? 'HEAD' : 'local';
      const branch = isGit
        ? (await git.branch(row.directory_path)) ??
          (headCommit === 'HEAD' ? 'HEAD' : `detached@${headCommit.slice(0, 7)}`)
        : '无 Git';
      const dirty = isGit ? await git.dirty(row.directory_path) : false;
      const updatedAt = nowIso();

      db.transaction(() => {
        db.prepare(
          `UPDATE projects
           SET is_git = ?, branch = ?, commit_ref = ?, candidate_branch = ?, candidate_commit = ?,
               dirty = ?, version = version + 1, updated_at = ?
           WHERE id = ? AND archived_at IS NULL`
        ).run(
          isGit ? 1 : 0,
          branch,
          headCommit,
          branch,
          headCommit,
          dirty ? 1 : 0,
          updatedAt,
          id
        );
        appendStateEvent(db, 'project_state_events', {
          aggregateId: id,
          eventType: 'project.refreshed',
          actorType: 'USER',
          payload: { isGit, branch, commit: headCommit, dirty },
        });
      });

      return rowToProject(getActiveRow(id));
    },
    archive(id) {
      const row = db.prepare('SELECT * FROM projects WHERE id = ?').get<ProjectRow>(id);
      if (!row) throw notFound('项目', id);
      if (row.archived_at) return { id, archivedAt: row.archived_at };
      const archivedAt = nowIso();
      db.transaction(() => {
        db.prepare(
          'UPDATE projects SET archived_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND archived_at IS NULL'
        ).run(archivedAt, archivedAt, id);
        appendStateEvent(db, 'project_state_events', {
          aggregateId: id,
          eventType: 'project.archived',
          actorType: 'USER',
          payload: { archivedAt },
        });
      });
      return { id, archivedAt };
    },
  };
}
