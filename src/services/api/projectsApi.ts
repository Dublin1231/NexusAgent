import type { ProjectItem } from '../../types/platform';
import { apiCall, enc } from './http';

export interface ProjectsOpenResult {
  id: string;
  name: string;
  path: string;
  branch: string;
  isGit: boolean;
  directory_path: string;
  project: ProjectItem;
  warning?: string;
  isDemoData: boolean;
}

export interface ProjectArchiveResult {
  id: string;
  archivedAt: string;
}

export const projectsApi = {
  listProjects(): Promise<ProjectItem[]> {
    return apiCall<ProjectItem[]>('GET', '/api/v1/projects');
  },

  openProject(path: string): Promise<ProjectsOpenResult> {
    return apiCall<ProjectsOpenResult>('POST', '/api/v1/projects/open', { path });
  },

  refreshProject(id: string): Promise<ProjectItem> {
    return apiCall<ProjectItem>('POST', `/api/v1/projects/${enc(id)}/refresh`);
  },

  archiveProject(id: string): Promise<ProjectArchiveResult> {
    return apiCall<ProjectArchiveResult>('POST', `/api/v1/projects/${enc(id)}/archive`);
  },
};
