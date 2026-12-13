import type { FileDiffItem } from '../../types/platform';
import type { SseEventMessage } from '../sseClient';
import { apiCall, enc, type RealApiError } from './http';

export type ChangeType = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied';

export interface ChangeFileSummary {
  path: string;
  oldPath?: string;
  changeType: ChangeType;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}

export interface TaskChanges {
  taskId: string;
  worktreeId: string | null;
  worktreePath: string | null;
  branch: string | null;
  baseRef: string | null;
  baseCommit: string | null;
  headCommit: string | null;
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  files: ChangeFileSummary[];
}

export interface ChangeFileDetail {
  taskId: string;
  worktreeId: string;
  baseCommit: string;
  path: string;
  oldPath?: string;
  changeType: ChangeType;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  truncated: boolean;
  patch: string;
}

export interface RevertChangeInput {
  filePath?: string;
  all?: boolean;
}

export interface RevertChangeResult {
  taskId: string;
  worktreeId: string;
  branch: string;
  baseCommit: string;
  reverted: ChangeFileSummary[];
  committed: boolean;
  commit: string | null;
  headCommit: string | null;
}

export const CHANGE_TYPE_LABELS: Record<ChangeType, string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  renamed: '重命名',
  copied: '复制',
};

export interface RealChangeRow {
  id: string;
  filePath: string;
  branch: string;
  additions: number;
  deletions: number;
  changeType: ChangeType;
  binary: boolean;
  oldPath?: string;
}

export type ChangesSource = { mode: 'demo' } | { mode: 'real'; taskId: string | null };

export interface RevertPlan {
  mode: 'demo' | 'real';
  requiresConfirmation: true;
  input: RevertChangeInput;
}

export interface ApiErrorInfo {
  status?: number;
  code?: number;
  message: string;
  extra?: Record<string, unknown>;
}

export const changesApi = {
  getTaskChanges(taskId: string) {
    return apiCall<TaskChanges>('GET', `/api/v1/tasks/${enc(taskId)}/changes`);
  },

  getChangeFile(taskId: string, filePath: string) {
    return apiCall<ChangeFileDetail>(
      'GET',
      `/api/v1/tasks/${enc(taskId)}/changes/file?path=${enc(filePath)}`
    );
  },

  revertChange(taskId: string, input: RevertChangeInput) {
    return apiCall<RevertChangeResult>(
      'POST',
      `/api/v1/tasks/${enc(taskId)}/changes/revert`,
      input
    );
  },
};

export function isChangeUpdatedForTask(message: SseEventMessage, taskId: string | null): boolean {
  if (!taskId || message.event !== 'change.updated') return false;
  const data = message.data;
  if (!data || typeof data !== 'object') return false;
  const eventTaskId =
    typeof data.aggregateId === 'string'
      ? data.aggregateId
      : typeof data.taskId === 'string'
        ? data.taskId
        : null;
  return eventTaskId === taskId;
}

export function resolveChangesSource(isRealMode: boolean, taskId?: string | null): ChangesSource {
  return isRealMode ? { mode: 'real', taskId: taskId || null } : { mode: 'demo' };
}

export function planRevert(isRealMode: boolean, filePath?: string): RevertPlan {
  return {
    mode: isRealMode ? 'real' : 'demo',
    requiresConfirmation: true,
    input: filePath === undefined ? { all: true } : { filePath },
  };
}

export function toApiErrorInfo(err: unknown): ApiErrorInfo {
  if (err && typeof err === 'object') {
    const value = err as Partial<RealApiError> & { extra?: unknown };
    return {
      ...(typeof value.status === 'number' ? { status: value.status } : {}),
      ...(typeof value.code === 'number' ? { code: value.code } : {}),
      message: typeof value.message === 'string' && value.message ? value.message : '请求失败',
      ...(value.extra && typeof value.extra === 'object'
        ? { extra: value.extra as Record<string, unknown> }
        : {}),
    };
  }
  return { message: typeof err === 'string' && err ? err : '请求失败' };
}

export function toRealChangeRows(dto: TaskChanges): RealChangeRow[] {
  return dto.files.map((file) => ({
    id: `real-${dto.taskId}-${file.path}`,
    filePath: file.path,
    branch: dto.branch ?? '',
    additions: file.additions ?? 0,
    deletions: file.deletions ?? 0,
    changeType: file.changeType,
    binary: file.binary,
    ...(file.oldPath ? { oldPath: file.oldPath } : {}),
  }));
}

const PATCH_HEADER_PREFIXES = [
  'index ',
  '--- ',
  '+++ ',
  'new file mode',
  'deleted file mode',
  'similarity index',
  'rename from',
  'rename to',
];

export function parseUnifiedDiff(
  filePath: string,
  patch: string,
  options: { branch?: string; additions?: number | null; deletions?: number | null; id?: string } = {}
): FileDiffItem {
  const lines: FileDiffItem['lines'] = [];
  const rawLines = patch.split('\n');
  let oldLine = 1;
  let newLine = 1;
  let additions = 0;
  let deletions = 0;
  let inHeader = false;
  let seenHunk = false;

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const raw = rawLines[idx];
    if (idx === rawLines.length - 1 && raw === '' && patch.endsWith('\n')) continue;

    if (raw.startsWith('diff --git ')) {
      inHeader = true;
      continue;
    }
    if ((inHeader || !seenHunk) && PATCH_HEADER_PREFIXES.some((prefix) => raw.startsWith(prefix))) {
      continue;
    }
    if (inHeader && !raw.startsWith('@@')) {
      continue;
    }
    if (raw.startsWith('@@')) {
      inHeader = false;
      seenHunk = true;
      const match = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (match) {
        oldLine = Number(match[1]);
        newLine = Number(match[2]);
      }
      lines.push({ oldLine: undefined, newLine: undefined, type: 'context', content: raw });
      continue;
    }
    if (raw.startsWith('\\')) {
      lines.push({ oldLine: undefined, newLine: undefined, type: 'context', content: raw });
      continue;
    }

    if (seenHunk) {
      if (raw.startsWith('+')) {
        lines.push({ oldLine: undefined, newLine, type: 'add', content: raw.slice(1) });
        newLine += 1;
        additions += 1;
      } else if (raw.startsWith('-')) {
        lines.push({ oldLine, newLine: undefined, type: 'del', content: raw.slice(1) });
        oldLine += 1;
        deletions += 1;
      } else if (raw.startsWith(' ')) {
        lines.push({ oldLine, newLine, type: 'context', content: raw.slice(1) });
        oldLine += 1;
        newLine += 1;
      } else {
        lines.push({ oldLine, newLine, type: 'context', content: raw });
        oldLine += 1;
        newLine += 1;
      }
    } else if (raw.startsWith('+') && !raw.startsWith('+++')) {
      lines.push({ oldLine: undefined, newLine, type: 'add', content: raw.slice(1) });
      newLine += 1;
      additions += 1;
    } else if (raw.startsWith('-') && !raw.startsWith('---')) {
      lines.push({ oldLine, newLine: undefined, type: 'del', content: raw.slice(1) });
      oldLine += 1;
      deletions += 1;
    } else if (raw !== '') {
      lines.push({ oldLine, newLine, type: 'context', content: raw });
      oldLine += 1;
      newLine += 1;
    }
  }

  return {
    id: options.id ?? `real-diff-${filePath}`,
    branch: options.branch ?? '',
    filePath,
    additions: options.additions ?? additions,
    deletions: options.deletions ?? deletions,
    lines,
  };
}
