import { ProjectItem } from '../types/platform';

export interface FsDirectoryEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  isGit?: boolean;
  branch?: string | null;
  restricted?: boolean;
  hasChildren?: boolean;
}

export interface FsListResult {
  path: string;
  parent: string | null;
  currentPath: string;
  parentPath: string | null;
  entries: FsDirectoryEntry[];
  truncated?: boolean;
  isDemoData: boolean;
}

export interface OpenProjectResult {
  id?: string;
  name?: string;
  path?: string;
  branch?: string;
  project: ProjectItem;
  isGit: boolean;
  warning?: string;
  isDemoData: boolean;
}

export interface LocalProjectApiError {
  code?: number;
  message: string;
  status: number;
}

/**
 * 本地目录浏览与项目打开接口契约
 *
 * 本地访问令牌仅由同源 HTML 文档的 <meta name="nexus-local-token"> 或 HttpOnly SameSite=Strict Cookie 下发，
 * 不再暴露无鉴权的令牌领取接口。
 */
export interface LocalProjectApi {
  listDirectory(path?: string, platformHint?: 'win32' | 'posix'): Promise<FsListResult>;
  openProject(path: string): Promise<OpenProjectResult>;
}

function readDocumentLocalToken(): string {
  if (typeof document === 'undefined') return '';
  const meta = document.querySelector('meta[name="nexus-local-token"]');
  return meta?.getAttribute('content')?.trim() || '';
}

async function parseJsonEnvelope<T>(res: Response): Promise<T> {
  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    throw {
      status: res.status,
      message: `服务响应格式异常 (HTTP ${res.status})`,
    } as LocalProjectApiError;
  }

  const isEnvelopeOk = payload?.code === 0 || payload?.ok === true;
  if (!res.ok || !isEnvelopeOk) {
    const firstErr = payload?.errors?.[0]?.message;
    throw {
      status: res.status,
      code: payload?.code,
      message: payload?.message || firstErr || `请求失败 (${res.status})`,
    } as LocalProjectApiError;
  }

  return payload.data as T;
}

export const localProjectApi: LocalProjectApi = {
  async listDirectory(
    targetPath?: string,
    platformHint?: 'win32' | 'posix'
  ): Promise<FsListResult> {
    const token = readDocumentLocalToken();
    const params = new URLSearchParams();
    if (targetPath) params.set('path', targetPath);
    if (platformHint) params.set('platform', platformHint);
    const q = params.toString() ? `?${params.toString()}` : '';
    const headers: Record<string, string> = {};
    if (token) headers['X-Nexus-Local-Token'] = token;

    const res = await fetch(`/api/v1/fs/list${q}`, {
      credentials: 'same-origin',
      headers,
    });
    return parseJsonEnvelope<FsListResult>(res);
  },

  async openProject(targetPath: string): Promise<OpenProjectResult> {
    const token = readDocumentLocalToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) headers['X-Nexus-Local-Token'] = token;

    const res = await fetch('/api/v1/projects/open', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({ path: targetPath }),
    });
    return parseJsonEnvelope<OpenProjectResult>(res);
  },
};
