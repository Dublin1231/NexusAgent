import { Conversation, FileDiffItem, ProjectItem, ToolCallStep } from '../types/platform';

/**
 * 直连模式助手显示名（唯一真源，后续接入本机 Agent 实例时仅替换此处）
 */
export const DIRECT_ASSISTANT_NAME = 'Codex';

export type ToolActionCategory = 'command' | 'read' | 'edit';

export type ReasoningEffort = '低' | '中' | '高';

/**
 * 根据 toolName / command / title 推断工作日志动作类型（command | read | edit）
 */
export function inferToolActionType(
  toolName: string,
  command?: string,
  title?: string
): ToolActionCategory {
  const combined = `${toolName || ''} ${command || ''} ${title || ''}`.toLowerCase();

  if (
    combined.includes('编辑') ||
    combined.includes('修改') ||
    combined.includes('写入') ||
    combined.includes('patch') ||
    combined.includes('edit') ||
    combined.includes('write') ||
    combined.includes('diff')
  ) {
    return 'edit';
  }

  if (
    combined.includes('读取') ||
    combined.includes('查看') ||
    combined.includes('探测') ||
    combined.includes('检索') ||
    combined.includes('依赖解析') ||
    combined.includes('read') ||
    combined.includes('view') ||
    combined.includes('inspect') ||
    (command && /^\s*(cat|head|tail|sed\s+-n|ls|find|rg|grep)\b/i.test(command))
  ) {
    return 'read';
  }

  return 'command';
}

/**
 * 为一组 ToolCallStep 自动生成折叠行摘要文案，例如：
 * - "运行了命令"
 * - "已读取文件"
 * - "已读取文件运行了命令"
 */
export function summarizeToolGroup(tools: ToolCallStep[]): string {
  if (!tools || tools.length === 0) return '执行日志';
  const categories = new Set<ToolActionCategory>();
  for (const t of tools) {
    categories.add(inferToolActionType(t.toolName, t.command, t.title));
  }

  const parts: string[] = [];
  if (categories.has('read')) parts.push('已读取文件');
  if (categories.has('edit')) parts.push('已编辑文件');
  if (categories.has('command')) parts.push('运行了命令');

  return parts.join('');
}

/**
 * 从读取类步骤中提取文件名，供「已读取 文件名」下划线展示
 */
export function extractReadableFileName(step: ToolCallStep): string {
  const cmd = (step.command || '').trim();
  if (cmd) {
    const tokens = cmd.split(/\s+/).filter((t) => !t.startsWith('-'));
    const lastToken = tokens[tokens.length - 1];
    if (lastToken && lastToken.includes('/')) {
      const base = lastToken.split('/').filter(Boolean).pop();
      if (base) return base;
    }
    if (lastToken && lastToken.includes('.')) {
      return lastToken;
    }
  }

  const titleMatch = step.title.match(/([A-Za-z0-9._-]+\.[A-Za-z0-9]+)/);
  if (titleMatch) return titleMatch[1];

  return step.title.replace(/^(读取|查看|检查|扫描)\s*/, '').trim() || step.title;
}

/**
 * 格式化单条工作日志的展示语义
 */
export function formatToolListEntry(step: ToolCallStep): {
  kind: 'read' | 'failed' | 'command' | 'edit';
  fileName?: string;
  label: string;
} {
  if (step.status === 'failed') {
    const cmdText = (step.command || step.title || 'exit 1').trim();
    return {
      kind: 'failed',
      label: `Command failed (${cmdText})`,
    };
  }

  const category = inferToolActionType(step.toolName, step.command, step.title);
  if (category === 'read') {
    const fileName = extractReadableFileName(step);
    return {
      kind: 'read',
      fileName,
      label: `已读取 ${fileName}`,
    };
  }

  if (category === 'edit') {
    return {
      kind: 'edit',
      label: step.title || step.command || '编辑文件',
    };
  }

  return {
    kind: 'command',
    label: step.command || step.title,
  };
}

/**
 * 汇总 fileDiffs 为工作日志风格的折叠行标题
 */
export function summarizeFileDiffs(diffs: FileDiffItem[]): {
  fileCount: number;
  additions: number;
  deletions: number;
  label: string;
} {
  const fileCount = diffs.length;
  const additions = diffs.reduce((acc, d) => acc + (d.additions || 0), 0);
  const deletions = diffs.reduce((acc, d) => acc + (d.deletions || 0), 0);
  return {
    fileCount,
    additions,
    deletions,
    label: `已编辑 ${fileCount} 个文件`,
  };
}

export interface DirectProjectFolderGroup {
  project: ProjectItem;
  threads: Conversation[];
}

/**
 * 将直连会话按侧栏三分区（置顶 / 按项目分组 / 最近）组织
 */
export function groupDirectConversations(
  conversations: Conversation[],
  projects: ProjectItem[],
  search: string
): {
  pinned: Conversation[];
  projectGroups: DirectProjectFolderGroup[];
  recent: Conversation[];
} {
  const q = search.trim().toLowerCase();
  const directThreads = conversations.filter(
    (c) => c.mode === 'single' && (!q || c.title.toLowerCase().includes(q))
  );

  const pinned = directThreads.filter((c) => c.pinned);
  const recent = directThreads.filter((c) => !c.pinned);

  const projectGroups: DirectProjectFolderGroup[] = projects
    .map((project) => ({
      project,
      threads: directThreads.filter((c) => c.projectId === project.id),
    }))
    .filter((g) => g.threads.length > 0);

  return { pinned, projectGroups, recent };
}
