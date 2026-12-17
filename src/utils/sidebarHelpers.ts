import {
  ApprovalItem,
  Conversation,
  CustomerReplyDraftData,
  EvidenceFile,
  ExecutorConfig,
  FileDiffItem,
  ModelProviderConfig,
  ModelProviderId,
  ProjectItem,
  AgentRun,
  TaskNode,
  WorkflowItem,
} from '../types/platform';
import { INITIAL_DM_THREADS } from '../data/spaceSeedData';

export const RIGHT_PANEL_PREFS_STORAGE_KEY = 'nexus.rightPanel.prefs.v1';
export const RIGHT_PANEL_DEFAULT_WIDTH = 420;
export const RIGHT_PANEL_MIN_WIDTH = 320;
export const RIGHT_PANEL_MAX_WIDTH = 720;
export const RIGHT_PANEL_DRAWER_VIEWPORT_BREAKPOINT = 760;
export const RIGHT_PANEL_CHAT_MIN_MAIN_WIDTH = 360;
export const RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH = 480;

export type LeftListManualState = 'auto' | 'expanded' | 'collapsed';

export interface ResolveRightPanelLayoutInput {
  /**
   * 可用工作区总宽度（包含页内左侧列表 + 主区 + 右侧面板，即 PageShell 宽度）。
   * 若未测量到（0 或 undefined），回退为 viewportWidth - 64（扣除 64px 左侧图标栏）。
   */
  containerWidth?: number;
  /** 浏览器视口宽度 */
  viewportWidth: number;
  /** 用户期望面板宽度（prefs.width，自动缩窄时不覆盖） */
  preferredPanelWidth: number;
  /** 页内左侧列表宽度（对话页 260px，存证/任务/运行/编排 248px，无左栏传 0） */
  leftListWidth?: number;
  /** 用户对页内左侧列表的手动状态（窗口宽度变化时由 Hook 重置为 'auto'） */
  leftListManualState?: LeftListManualState;
  /** 主内容区最低保底宽度（对话页 360px，存证/任务/运行/编排 480px） */
  minMainWidth: number;
  /** 右侧面板是否展开（关闭时不自动折叠左侧列表） */
  isPanelOpen?: boolean;
}

export interface ResolveRightPanelLayoutResult {
  panelWidth: number;
  collapseLeftList: boolean;
  drawer: boolean;
  maxSplitWidth: number;
}

export interface RightPanelPrefs {
  open: boolean;
  width: number;
}

export type RightPanelTabKind =
  | 'output'
  | 'evidence'
  | 'tasks'
  | 'subagents'
  | 'changes'
  | 'newtab'
  | 'sidechat'
  | 'terminal';

export interface RightPanelTab {
  id: string;
  kind: RightPanelTabKind;
  title: string;
  outputId?: string;
  evidenceId?: string;
  filterSubAgentId?: string;
  focusTaskId?: string;
  focusChangeFileId?: string;
  focusChangeFilePath?: string;
  focusChangeSeq?: number;
}

export interface PanelGoalTabsState {
  tabs: RightPanelTab[];
  activeTabId: string | null;
  initialized?: boolean;
}

export type PanelGoalTabsMap = Record<string, PanelGoalTabsState>;

export type SubAgentStatus = 'running' | 'completed' | 'failed' | 'paused' | 'stopped';

export interface GoalSubAgentItem {
  id: string;
  name: string;
  providerId: ModelProviderId;
  executorName: string;
  status: SubAgentStatus;
  relativeTime: string;
  taskId?: string;
  taskNumber?: string;
  taskTitle?: string;
  model: string;
  duration: string;
  tokenUsage: string;
  costRmb: string;
  resultSummary: string;
  changedFileIds: string[];
}

export type ChangeScope = 'last_turn' | 'all_goal' | 'uncommitted';
export type ChangeSortMode = 'path' | 'delta';

export interface GoalChangeFileItem {
  id: string;
  filePath: string;
  branch: string;
  additions: number;
  deletions: number;
  scopes: ChangeScope[];
  subAgentId?: string;
  taskId?: string;
  diff: FileDiffItem;
}

export interface NewTabSearchResult {
  id: string;
  kind: 'output' | 'file' | 'task' | 'subagent';
  title: string;
  subtitle: string;
  tag?: string;
  outputId?: string;
  taskId?: string;
  subAgentId?: string;
  changeFileId?: string;
}

export interface GoalTabsState {
  tabIds: string[];
  activeTabId: string | null;
}

export type GoalTabsMap = Record<string, GoalTabsState>;

export interface GoalProgressItem {
  id: string;
  number: string;
  title: string;
  status: TaskNode['status'];
  ownerName: string;
  progress: number;
}

export interface GoalOutputItem {
  id: string;
  title: string;
  tag: string;
  kind: 'evidence' | 'draft' | 'diff' | 'doc' | 'archive';
  evidenceId?: string;
  evidenceType: EvidenceFile['type'];
  draft?: CustomerReplyDraftData;
  subtitle?: string;
  /** 面板预览/源码展示所需原文（Markdown / 代码 / 日志 / 草稿文本） */
  content?: string;
  /** 关联结构化 Diff（用于直接复用现有 DirectFileDiffGroup 渲染） */
  fileDiff?: FileDiffItem;
  /** 文件大小展示（如 12 KB / 1.4 MB） */
  fileSize?: string;
  /** 是否支持下载为 .md */
  isMarkdown: boolean;
  /** 非文本/归档/图片文件不做文本预览，仅展示元信息与下载按钮 */
  isNonPreviewable: boolean;
}

export interface GoalUsedExecutor {
  id: string;
  name: string;
  providerId: ModelProviderId;
  model: string;
}

export interface GoalUsedModelSource {
  id: ModelProviderId;
  name: string;
  sourceLabel: string;
  model: string;
}

export interface GoalContextData {
  progress: {
    items: GoalProgressItem[];
    completedCount: number;
    totalCount: number;
  };
  outputs: GoalOutputItem[];
  used: {
    executors: GoalUsedExecutor[];
    modelSources: GoalUsedModelSource[];
    project: {
      name: string;
      directory: string;
      branch: string;
      fileCount: number;
    };
    runs: {
      count: number;
      primaryRunId?: string;
      latestStatus?: string;
    };
    usage: {
      costRmbText: string;
      tokenText: string;
      primaryRunId?: string;
    };
    workflow?: {
      id: string;
      name: string;
      nodeCount: number;
    };
  };
}

/**
 * 将右侧面板宽度限制在 320–720px 范围内
 */
export function clampRightPanelWidth(width: number): number {
  if (!Number.isFinite(width)) return RIGHT_PANEL_DEFAULT_WIDTH;
  return Math.min(RIGHT_PANEL_MAX_WIDTH, Math.max(RIGHT_PANEL_MIN_WIDTH, Math.round(width)));
}

/**
 * 并排优先的右侧面板布局纯函数（对话 / 存证 / 任务 / 运行 / 编排共用）：
 * 1. 仅当视口宽度 < 760px 时才切入抽屉模式（drawer = true）；>= 760px 永远保持并排（drawer = false）
 * 2. 空间变窄时优先压缩面板宽度（从 preferredPanelWidth 向下至 320px），不覆盖用户偏好，变宽自动恢复
 * 3. 仍不够同时容纳 minMainWidth + 320px 时，自动折叠页内左侧列表（collapseLeftList = true），
 *    但若用户手动展开过（leftListManualState === 'expanded'）则尊重用户选择，直至窗口宽度再次变化
 */
export function resolveRightPanelLayout(
  input: ResolveRightPanelLayoutInput
): ResolveRightPanelLayoutResult {
  const pref = clampRightPanelWidth(input.preferredPanelWidth);
  const minMain = Math.max(240, Math.round(input.minMainWidth));
  const leftW = Math.max(0, Math.round(input.leftListWidth ?? 260));
  const manual: LeftListManualState = input.leftListManualState ?? 'auto';
  const panelOpen = input.isPanelOpen ?? true;
  const viewportWidth =
    Number.isFinite(input.viewportWidth) && input.viewportWidth > 0 ? input.viewportWidth : 1440;
  const workspaceWidth =
    typeof input.containerWidth === 'number' && input.containerWidth > 0
      ? Math.round(input.containerWidth)
      : Math.max(320, Math.round(viewportWidth - 64));

  // 优先级 3：极窄视口 (< 760px) 才退回抽屉模式
  if (viewportWidth < RIGHT_PANEL_DRAWER_VIEWPORT_BREAKPOINT) {
    const drawerWidth = Math.min(
      pref,
      Math.max(RIGHT_PANEL_MIN_WIDTH, Math.round(viewportWidth * 0.88))
    );
    return {
      panelWidth: drawerWidth,
      collapseLeftList: manual === 'expanded' ? false : leftW > 0,
      drawer: true,
      maxSplitWidth: RIGHT_PANEL_MIN_WIDTH,
    };
  }

  // 右侧面板未打开时，不自动折叠页内左侧列表，仅尊重用户手动折叠
  if (!panelOpen) {
    const collapseLeftList = manual === 'collapsed' && leftW > 0;
    const avail = collapseLeftList ? workspaceWidth : Math.max(0, workspaceWidth - leftW);
    const maxSplitWidth = Math.min(
      RIGHT_PANEL_MAX_WIDTH,
      Math.max(RIGHT_PANEL_MIN_WIDTH, Math.floor(avail - minMain))
    );
    return {
      panelWidth: Math.min(pref, maxSplitWidth),
      collapseLeftList,
      drawer: false,
      maxSplitWidth,
    };
  }

  // 用户手动折叠左栏，或页面本身无左栏
  if (leftW === 0 || manual === 'collapsed') {
    const maxSplitWidth = Math.min(
      RIGHT_PANEL_MAX_WIDTH,
      Math.max(RIGHT_PANEL_MIN_WIDTH, Math.floor(workspaceWidth - minMain))
    );
    return {
      panelWidth: Math.min(pref, maxSplitWidth),
      collapseLeftList: leftW > 0,
      drawer: false,
      maxSplitWidth,
    };
  }

  const availWithLeft = Math.max(0, workspaceWidth - leftW);

  // 用户手动展开左栏：不再自动折叠，保持并排，必要时把面板压到 320px
  if (manual === 'expanded') {
    const maxSplitWidth = Math.min(
      RIGHT_PANEL_MAX_WIDTH,
      Math.max(RIGHT_PANEL_MIN_WIDTH, Math.floor(availWithLeft - minMain))
    );
    return {
      panelWidth: Math.min(pref, maxSplitWidth),
      collapseLeftList: false,
      drawer: false,
      maxSplitWidth,
    };
  }

  // 优先级 1：左栏保持展开，若空间略紧优先将面板从 pref 压缩到最低 320px
  if (availWithLeft >= minMain + RIGHT_PANEL_MIN_WIDTH) {
    const maxSplitWidth = Math.min(
      RIGHT_PANEL_MAX_WIDTH,
      Math.max(RIGHT_PANEL_MIN_WIDTH, Math.floor(availWithLeft - minMain))
    );
    return {
      panelWidth: Math.min(pref, maxSplitWidth),
      collapseLeftList: false,
      drawer: false,
      maxSplitWidth,
    };
  }

  // 优先级 2：左栏展开时已无法同时保底 minMain + 320px，自动折叠页内左侧列表并保持并排
  const maxSplitWidth = Math.min(
    RIGHT_PANEL_MAX_WIDTH,
    Math.max(RIGHT_PANEL_MIN_WIDTH, Math.floor(workspaceWidth - minMain))
  );
  return {
    panelWidth: Math.min(pref, maxSplitWidth),
    collapseLeftList: true,
    drawer: false,
    maxSplitWidth,
  };
}

/**
 * 读取右侧面板开关与宽度偏好（try/catch 保护，失败回退默认值）
 */
export function readRightPanelPrefs(
  storage?: Pick<Storage, 'getItem'> | null
): RightPanelPrefs {
  const fallback: RightPanelPrefs = { open: false, width: RIGHT_PANEL_DEFAULT_WIDTH };
  try {
    const store =
      storage === undefined ? (typeof window !== 'undefined' ? window.localStorage : null) : storage;
    if (!store) return fallback;
    const raw = store.getItem(RIGHT_PANEL_PREFS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<RightPanelPrefs>;
    return {
      open: typeof parsed.open === 'boolean' ? parsed.open : false,
      width:
        typeof parsed.width === 'number'
          ? clampRightPanelWidth(parsed.width)
          : RIGHT_PANEL_DEFAULT_WIDTH,
    };
  } catch {
    return fallback;
  }
}

export function writeRightPanelPrefs(
  prefs: RightPanelPrefs,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    const store =
      storage === undefined ? (typeof window !== 'undefined' ? window.localStorage : null) : storage;
    if (!store) return;
    store.setItem(
      RIGHT_PANEL_PREFS_STORAGE_KEY,
      JSON.stringify({
        open: Boolean(prefs.open),
        width: clampRightPanelWidth(prefs.width),
      })
    );
  } catch {
    // 忽略存储异常
  }
}

/**
 * 生成安全的下载文件名（去掉非法路径字符并按需补齐扩展名）
 */
export function sanitizeDownloadFilename(title: string, forceExtension?: string): string {
  const cleaned = (title || 'document')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  const base = cleaned || 'document';
  if (!forceExtension) return base;
  const normalizedExt = forceExtension.startsWith('.') ? forceExtension : `.${forceExtension}`;
  if (base.toLowerCase().endsWith(normalizedExt.toLowerCase())) {
    return base;
  }
  return `${base}${normalizedExt}`;
}

/**
 * 在指定目标（goalId）的标签组中打开或聚焦某个输出标签（不同目标相互隔离）
 */
export function openGoalTab(
  map: GoalTabsMap,
  goalId: string,
  tabId: string
): GoalTabsMap {
  const curr = map[goalId] || { tabIds: [], activeTabId: null };
  const exists = curr.tabIds.includes(tabId);
  return {
    ...map,
    [goalId]: {
      tabIds: exists ? curr.tabIds : [...curr.tabIds, tabId],
      activeTabId: tabId,
    },
  };
}

/**
 * 关闭指定目标中的标签；若关闭当前激活标签，则自动切到相邻标签（优先左侧，其次右侧）
 */
export function closeGoalTab(
  map: GoalTabsMap,
  goalId: string,
  tabId: string
): GoalTabsMap {
  const curr = map[goalId];
  if (!curr) return map;
  const idx = curr.tabIds.indexOf(tabId);
  if (idx === -1) return map;

  const nextTabIds = curr.tabIds.filter((id) => id !== tabId);
  let nextActive = curr.activeTabId;
  if (curr.activeTabId === tabId) {
    if (nextTabIds.length === 0) {
      nextActive = null;
    } else {
      const adjacentIndex = idx > 0 ? idx - 1 : 0;
      nextActive = nextTabIds[adjacentIndex] || null;
    }
  }

  return {
    ...map,
    [goalId]: {
      tabIds: nextTabIds,
      activeTabId: nextActive,
    },
  };
}

/**
 * 获取当前目标关联的任务列表
 */
export function getTasksForGoal(conversation: Conversation, tasks: TaskNode[]): TaskNode[] {
  const explicitIds = new Set(conversation.goalTaskIds || []);
  if (explicitIds.size > 0) {
    return tasks.filter((t) => explicitIds.has(t.id));
  }

  const byTitle = tasks.filter(
    (t) => t.goalTitle && t.goalTitle.trim() === conversation.title.trim()
  );
  if (byTitle.length > 0) {
    return byTitle;
  }

  if (conversation.mode === 'multi' || conversation.goalKind === 'collab') {
    return tasks.slice(0, 4);
  }

  return [];
}

function mapEvidenceTag(file: EvidenceFile): string {
  const extMatch = file.name.match(/\.([a-zA-Z0-9]+)$/);
  if (extMatch) {
    const ext = extMatch[1].toUpperCase();
    if (['MD', 'ZIP', 'PNG', 'JPG', 'PDF', 'JSON', 'LOG'].includes(ext)) {
      return ext;
    }
  }
  switch (file.type) {
    case '代码Diff':
      return 'DIFF';
    case '测试日志':
      return '日志';
    case '运行报告':
      return '报告';
    case '截屏存证':
      return '图片';
    case '客户回复':
      return '草稿';
    case '设计稿':
    default:
      return 'MD';
  }
}

function buildSynthesizedFileDiff(ef: EvidenceFile, isRealMode = false): FileDiffItem {
  const previewContent = ef.previewContent || '';
  const rawLines = previewContent.split('\n');
  if (!isRealMode) {
    return {
      id: `synth-diff-${ef.id}`,
      branch: ef.branch || 'main',
      filePath: ef.name,
      additions: ef.additions ?? Math.max(1, rawLines.length),
      deletions: ef.deletions ?? 0,
      lines: rawLines.map((content, idx) => ({
        oldLine: idx + 1,
        newLine: idx + 1,
        type: idx === 0 && content.startsWith('//') ? 'context' : idx % 3 === 1 ? 'add' : 'context',
        content,
      })),
    };
  }

  const lines: FileDiffItem['lines'] = [];
  let oldLine = 1;
  let newLine = 1;
  let additions = 0;
  let deletions = 0;
  let inHeader = false;
  let seenHunk = false;
  const headerPrefixes = [
    'index ',
    '--- ',
    '+++ ',
    'new file mode',
    'deleted file mode',
    'similarity index',
    'rename from',
    'rename to',
  ];

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const raw = rawLines[idx];
    if (idx === rawLines.length - 1 && raw === '' && previewContent.endsWith('\n')) continue;

    if (raw.startsWith('diff --git ')) {
      inHeader = true;
      continue;
    }
    if ((inHeader || !seenHunk) && headerPrefixes.some((prefix) => raw.startsWith(prefix))) {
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
    } else {
      lines.push({ oldLine, newLine, type: 'context', content: raw });
      oldLine += 1;
      newLine += 1;
    }
  }

  return {
    id: `synth-diff-${ef.id}`,
    branch: ef.branch || 'main',
    filePath: ef.name,
    additions: ef.additions ?? additions,
    deletions: ef.deletions ?? deletions,
    lines,
  };
}

function formatDiffAsRawText(diff: FileDiffItem): string {
  const header = `--- a/${diff.filePath}\n+++ b/${diff.filePath} (${diff.branch}, +${diff.additions} -${diff.deletions})`;
  const body = diff.lines
    .map((line) => {
      if (line.type === 'context' && line.oldLine === undefined && line.newLine === undefined) {
        return line.content;
      }
      const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
      return `${prefix}${line.content}`;
    })
    .join('\n');
  return `${header}\n${body}`;
}

function inferProviderIdFromExecutorName(
  name: string,
  executors: ExecutorConfig[],
  fallbackProviderId: ModelProviderId,
  isRealMode: boolean
): { providerId: ModelProviderId; model: string; id: string } {
  const exact = executors.find((e) => e.name === name);
  if (exact) {
    return { id: exact.id, providerId: exact.providerId, model: exact.model };
  }
  const lower = name.toLowerCase();
  if (lower.includes('claude')) {
    return { id: `inferred-claude-${name}`, providerId: 'claude-code', model: 'claude-sonnet-4' };
  }
  if (lower.includes('gemini')) {
    return { id: `inferred-gemini-${name}`, providerId: 'gemini-cli', model: 'gemini-2.5-pro' };
  }
  if (lower.includes('cursor')) {
    return { id: `inferred-cursor-${name}`, providerId: 'cursor', model: 'claude-sonnet-4' };
  }
  if (lower.includes('codex')) {
    return {
      id: `inferred-codex-${name}`,
      providerId: 'codex',
      model: isRealMode ? '' : 'gpt-5.3-codex',
    };
  }
  return {
    id: `inferred-${fallbackProviderId}-${name}`,
    providerId: fallbackProviderId,
    model: isRealMode ? '' : 'gpt-5.3-codex',
  };
}

/**
 * 组装「本次目标」浮层与右侧标签页面板共用的三段数据：进度 / 输出 / 本次使用
 */
export function buildGoalContextData(params: {
  goal: Conversation;
  project: ProjectItem;
  tasks: TaskNode[];
  evidenceFiles: EvidenceFile[];
  runs: AgentRun[];
  workflows: WorkflowItem[];
  executors: ExecutorConfig[];
  modelProviders: ModelProviderConfig[];
  activeProviderId: ModelProviderId;
  selectedModel: string;
  dailyUsedRmb: number;
  isRealMode?: boolean;
}): GoalContextData {
  const {
    goal,
    project,
    tasks,
    evidenceFiles,
    runs,
    workflows,
    executors,
    modelProviders,
    activeProviderId,
    selectedModel,
    dailyUsedRmb,
    isRealMode = false,
  } = params;

  // 1. 进度
  const goalTasks = getTasksForGoal(goal, tasks);
  const progressItems: GoalProgressItem[] = goalTasks.map((t) => ({
    id: t.id,
    number: t.number,
    title: t.title,
    status: t.status,
    ownerName: t.ownerName,
    progress: t.progress,
  }));
  const completedCount = progressItems.filter((t) => t.status === '已完成').length;

  // 2. 输出（客户回复草稿 + 关联存证 + 消息附件/Diff）
  const outputs: GoalOutputItem[] = [];
  const seenKeys = new Set<string>();
  const allMessageDiffs = goal.messages.flatMap((m) => m.fileDiffs || []);

  // 2a. 客户回复草稿（右侧面板预览，无发送按钮）
  for (const msg of goal.messages) {
    if (msg.customerReplyDraft && msg.customerReplyDraft.status !== 'discarded') {
      const key = `draft:${msg.id}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        const draft = msg.customerReplyDraft;
        outputs.push({
          id: key,
          title: '客户回复草稿',
          tag: '草稿',
          kind: 'draft',
          evidenceId: draft.evidenceId,
          evidenceType: '客户回复',
          draft,
          content: draft.draftText,
          subtitle:
            draft.sensitiveMatches.length > 0
              ? '含敏感词需人工确认'
              : '仅草稿，不自动发送',
          isMarkdown: true,
          isNonPreviewable: false,
        });
      }
    }
  }

  // 2b. 匹配目标关联的存证文件
  const goalTaskIds = new Set(goalTasks.map((t) => t.id));
  const matchedEvidence = evidenceFiles.filter((ef) => {
    if (goalTaskIds.has(ef.taskId)) return true;
    return goal.messages.some((m) => {
      const attMatch = (m.attachments || []).some(
        (a) => a.title === ef.name || ef.name.includes(a.title) || a.title.includes(ef.name)
      );
      const diffMatch = (m.fileDiffs || []).some(
        (d) => ef.name.includes(d.filePath) || d.filePath.includes(ef.name)
      );
      return attMatch || diffMatch;
    });
  });

  for (const ef of matchedEvidence) {
    const key = `ev:${ef.id}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      const lowerName = ef.name.toLowerCase();
      const isArchiveOrImage =
        ef.type === '截屏存证' ||
        lowerName.endsWith('.zip') ||
        lowerName.endsWith('.png') ||
        lowerName.endsWith('.jpg') ||
        lowerName.endsWith('.tar.gz');
      const isMarkdown =
        !isArchiveOrImage &&
        (lowerName.endsWith('.md') || ef.type === '设计稿' || ef.type === '运行报告');
      const linkedDiff =
        ef.type === '代码Diff'
          ? allMessageDiffs.find(
              (d) => d.filePath.includes(ef.name) || ef.name.includes(d.filePath)
            ) || buildSynthesizedFileDiff(ef, isRealMode)
          : undefined;

      outputs.push({
        id: key,
        title: ef.name,
        tag: mapEvidenceTag(ef),
        kind: isArchiveOrImage
          ? 'archive'
          : ef.type === '代码Diff'
          ? 'diff'
          : isMarkdown
          ? 'doc'
          : 'evidence',
        evidenceId: ef.id,
        evidenceType: ef.type,
        subtitle: ef.taskTitle,
        content: linkedDiff ? formatDiffAsRawText(linkedDiff) : ef.previewContent || `# ${ef.name}\n\n暂无正文内容。`,
        fileDiff: linkedDiff,
        fileSize: ef.size,
        isMarkdown,
        isNonPreviewable: isArchiveOrImage,
      });
    }
  }

  // 2c. 消息内联附件 / Diff（若未被已有存证覆盖）
  for (const msg of goal.messages) {
    for (const att of msg.attachments || []) {
      const alreadyCovered = outputs.some(
        (o) => o.title === att.title || o.title.includes(att.title)
      );
      if (!alreadyCovered) {
        const lowerTitle = att.title.toLowerCase();
        const isArchive = lowerTitle.endsWith('.zip') || lowerTitle.endsWith('.png');
        const isMarkdown = !isArchive && lowerTitle.endsWith('.md');
        const fallbackEv = att.fileId
          ? evidenceFiles.find((e) => e.id === att.fileId)
          : undefined;
        outputs.push({
          id: `att:${att.id}`,
          title: att.title,
          tag: isArchive ? (lowerTitle.endsWith('.zip') ? 'ZIP' : 'PNG') : isMarkdown ? 'MD' : '文档',
          kind: isArchive ? 'archive' : 'doc',
          evidenceId: fallbackEv?.id,
          evidenceType: '设计稿',
          subtitle: att.size,
          fileSize: att.size,
          content:
            fallbackEv?.previewContent ||
            `# ${att.title}\n\n${
              msg.content ||
              (isRealMode ? '（暂无可预览内容）' : '该文档由当前目标执行过程生成（演示内容）。')
            }`,
          isMarkdown,
          isNonPreviewable: isArchive,
        });
      }
    }
    for (const diff of msg.fileDiffs || []) {
      const fileLabel = diff.filePath.split('/').pop() || diff.filePath;
      const alreadyCovered = outputs.some(
        (o) => o.title === fileLabel || o.title.includes(fileLabel)
      );
      if (!alreadyCovered) {
        outputs.push({
          id: `diff:${diff.id}`,
          title: fileLabel,
          tag: 'DIFF',
          kind: 'diff',
          evidenceType: '代码Diff',
          subtitle: `+${diff.additions} -${diff.deletions}`,
          fileDiff: diff,
          content: formatDiffAsRawText(diff),
          isMarkdown: false,
          isNonPreviewable: false,
        });
      }
    }
  }

  // 3. 本次使用
  const executorMap = new Map<string, GoalUsedExecutor>();
  const addExecutorEntry = (name: string) => {
    const clean = name.trim();
    if (!clean) return;
    const info = inferProviderIdFromExecutorName(clean, executors, activeProviderId, isRealMode);
    if (!executorMap.has(clean)) {
      executorMap.set(clean, {
        id: info.id,
        name: clean,
        providerId: info.providerId,
        model: info.model,
      });
    }
  };

  for (const t of goalTasks) {
    if (t.ownerName) addExecutorEntry(t.ownerName);
  }
  for (const msg of goal.messages) {
    if (msg.senderType === 'agent' && msg.agentName) {
      addExecutorEntry(msg.agentName);
    }
  }
  if (executorMap.size === 0) {
    const primaryExec =
      executors.find((e) => e.providerId === activeProviderId) || executors[0];
    if (primaryExec) {
      executorMap.set(primaryExec.name, {
        id: primaryExec.id,
        name: primaryExec.name,
        providerId: primaryExec.providerId,
        model: primaryExec.model,
      });
    }
  }
  const usedExecutors = Array.from(executorMap.values());

  // 模型来源
  const providerIds = new Set<ModelProviderId>(usedExecutors.map((e) => e.providerId));
  if (providerIds.size === 0) providerIds.add(activeProviderId);
  const usedModelSources: GoalUsedModelSource[] = Array.from(providerIds).map((pid) => {
    const provider = modelProviders.find((p) => p.id === pid);
    const sourceLabel =
      provider?.kind === 'custom-api' ? '自定义 API' : '本机订阅';
    const modelForProvider =
      usedExecutors.find((e) => e.providerId === pid)?.model ||
      provider?.models[0] ||
      selectedModel;
    return {
      id: pid,
      name: provider?.name || pid,
      sourceLabel,
      model: modelForProvider,
    };
  });

  // 关联运行记录
  const goalRuns = runs.filter(
    (r) =>
      goalTaskIds.has(r.taskId) ||
      usedExecutors.some((e) => e.name === r.agentName)
  );
  const effectiveRuns = goalRuns.length > 0 ? goalRuns : runs.slice(0, 1);
  const primaryRun = effectiveRuns[0];

  // 用量（复用现有 mock 用量字段，不新增每日预算金额）
  const runCostVal = effectiveRuns.reduce((sum, r) => {
    const parsed = Number((r.cost || '').replace(/[^0-9.]/g, ''));
    return sum + (Number.isFinite(parsed) ? parsed : 0);
  }, 0);
  const displayCost = runCostVal > 0 ? runCostVal : dailyUsedRmb;
  const primaryTokens = primaryRun?.tokens || '18.4k tokens';

  // 文件与项目统计
  const diffFileCount = goal.messages.reduce(
    (acc, m) => acc + (m.fileDiffs?.length || 0),
    0
  );
  const taskFileCount = goalTasks.reduce((acc, t) => acc + (t.fileCount || 0), 0);
  const totalFilesCount = Math.max(diffFileCount, taskFileCount, matchedEvidence.length);

  // 工作流（当目标为团队协作或关联多任务时展示对应流水线）
  const matchedWorkflow =
    goal.goalKind === 'collab' || goal.mode === 'multi' || goalTasks.length >= 2
      ? workflows[0]
      : undefined;

  return {
    progress: {
      items: progressItems,
      completedCount,
      totalCount: progressItems.length,
    },
    outputs,
    used: {
      executors: usedExecutors,
      modelSources: usedModelSources,
      project: {
        name: project.name,
        directory: project.directory,
        branch: project.branch,
        fileCount: totalFilesCount,
      },
      runs: {
        count: goalRuns.length,
        primaryRunId: primaryRun?.id,
        latestStatus: primaryRun?.status,
      },
      usage: {
        costRmbText: `¥${displayCost.toFixed(2)}`,
        tokenText: primaryTokens,
        primaryRunId: primaryRun?.id,
      },
      workflow: matchedWorkflow
        ? {
            id: matchedWorkflow.id,
            name: matchedWorkflow.name,
            nodeCount: matchedWorkflow.nodes.length,
          }
        : undefined,
    },
  };
}

// ============================================================================
// 多类型标签页状态机（输出文档 / 任务 / 子智能体 / 变更 / 新标签页 / 侧边聊天 / 运行日志）
// ============================================================================

const SINGLETON_TAB_KINDS = new Set<RightPanelTabKind>([
  'tasks',
  'subagents',
  'changes',
  'terminal',
]);

/**
 * 在指定目标下打开或激活标签：
 * - 单例类型（tasks / subagents / changes / terminal）在同目标内不重复，存在则更新上下文并切换
 * - 输出文档（output）按 outputId / id 去重
 * - newtab 与 sidechat 允许同目标存在多个
 * - 若传入 replaceTabId（例如在「新标签页」里搜索/点卡片），则原地替换该新标签页，不残留空标签
 */
export function openPanelTab(
  map: PanelGoalTabsMap,
  goalId: string,
  tab: RightPanelTab,
  options?: { replaceTabId?: string }
): PanelGoalTabsMap {
  const curr: PanelGoalTabsState = map[goalId] || {
    tabs: [],
    activeTabId: null,
    initialized: true,
  };
  const replaceTabId = options?.replaceTabId;

  const existingIdx = SINGLETON_TAB_KINDS.has(tab.kind)
    ? curr.tabs.findIndex((t) => t.kind === tab.kind)
    : tab.kind === 'output'
    ? curr.tabs.findIndex(
        (t) =>
          t.kind === 'output' &&
          (t.id === tab.id || (Boolean(tab.outputId) && t.outputId === tab.outputId))
      )
    : tab.kind === 'evidence'
    ? curr.tabs.findIndex(
        (t) =>
          t.kind === 'evidence' &&
          (t.id === tab.id || (Boolean(tab.evidenceId) && t.evidenceId === tab.evidenceId))
      )
    : -1;

  if (existingIdx !== -1) {
    const existing = curr.tabs[existingIdx];
    const merged: RightPanelTab = {
      ...existing,
      title: tab.title || existing.title,
      filterSubAgentId:
        tab.kind === 'changes' ? tab.filterSubAgentId : existing.filterSubAgentId,
      focusTaskId: tab.kind === 'tasks' ? tab.focusTaskId : existing.focusTaskId,
      focusChangeFileId:
        tab.kind === 'changes' ? tab.focusChangeFileId : existing.focusChangeFileId,
      focusChangeFilePath:
        tab.kind === 'changes' ? tab.focusChangeFilePath : existing.focusChangeFilePath,
      focusChangeSeq:
        tab.kind === 'changes'
          ? tab.focusChangeSeq ?? (existing.focusChangeSeq ?? 0) + 1
          : existing.focusChangeSeq,
    };
    const nextTabs = curr.tabs
      .map((t, idx) => (idx === existingIdx ? merged : t))
      .filter((t) => !(replaceTabId && replaceTabId !== merged.id && t.id === replaceTabId));

    return {
      ...map,
      [goalId]: {
        ...curr,
        initialized: true,
        tabs: nextTabs,
        activeTabId: merged.id,
      },
    };
  }

  if (replaceTabId) {
    const replaceIdx = curr.tabs.findIndex((t) => t.id === replaceTabId);
    if (replaceIdx !== -1) {
      const nextTabs = curr.tabs.map((t, idx) => (idx === replaceIdx ? tab : t));
      return {
        ...map,
        [goalId]: {
          ...curr,
          initialized: true,
          tabs: nextTabs,
          activeTabId: tab.id,
        },
      };
    }
  }

  return {
    ...map,
    [goalId]: {
      ...curr,
      initialized: true,
      tabs: [...curr.tabs, tab],
      activeTabId: tab.id,
    },
  };
}

/**
 * 关闭指定目标下的某个标签；若关闭激活标签则切到相邻标签（优先左侧，其次右侧），全部关闭后 activeTabId 为 null
 */
export function closePanelTab(
  map: PanelGoalTabsMap,
  goalId: string,
  tabId: string
): PanelGoalTabsMap {
  const curr = map[goalId];
  if (!curr) return map;
  const idx = curr.tabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return map;

  const nextTabs = curr.tabs.filter((t) => t.id !== tabId);
  let nextActive = curr.activeTabId;
  if (curr.activeTabId === tabId) {
    if (nextTabs.length === 0) {
      nextActive = null;
    } else {
      const adjacentIndex = idx > 0 ? idx - 1 : 0;
      nextActive = nextTabs[adjacentIndex]?.id || null;
    }
  }

  return {
    ...map,
    [goalId]: {
      ...curr,
      initialized: true,
      tabs: nextTabs,
      activeTabId: nextActive,
    },
  };
}

/**
 * 判断目标是否存在待审批或卡点任务（用于首次打开面板决定默认激活「任务」还是显示「新标签页」）
 */
export function hasGoalPendingOrBlocker(
  goal: Conversation,
  tasks: TaskNode[],
  approvals: ApprovalItem[]
): boolean {
  const goalTasks = getTasksForGoal(goal, tasks);
  if (goalTasks.some((t) => t.status === '已阻塞' || t.status === '待审批')) {
    return true;
  }
  const goalTaskIds = new Set(goalTasks.map((t) => t.id));
  return approvals.some(
    (a) =>
      a.status === '待审批' &&
      (a.goalId === goal.id || (a.taskId ? goalTaskIds.has(a.taskId) : false))
  );
}

/**
 * 面板首次针对目标初始化默认视图：有待审批或卡点则默认激活「任务」标签，否则保持 0 标签直接展示新标签页
 */
export function ensureInitialGoalTab(
  map: PanelGoalTabsMap,
  goalId: string,
  hasPendingOrBlocker: boolean
): PanelGoalTabsMap {
  const curr = map[goalId];
  if (curr?.initialized) return map;
  if (curr && curr.tabs.length > 0) {
    return {
      ...map,
      [goalId]: { ...curr, initialized: true },
    };
  }
  if (hasPendingOrBlocker) {
    return {
      ...map,
      [goalId]: {
        tabs: [{ id: 'tasks', kind: 'tasks', title: '任务' }],
        activeTabId: 'tasks',
        initialized: true,
      },
    };
  }
  return {
    ...map,
    [goalId]: {
      tabs: [],
      activeTabId: null,
      initialized: true,
    },
  };
}

// ============================================================================
// 子智能体与变更文件（复用现有任务、执行者、spaceSeedData.subAgents 与 Diff 数据）
// ============================================================================

const SEED_SUB_AGENT_SPECS = INITIAL_DM_THREADS.flatMap((dm) =>
  dm.subAgents.map((sa) => ({
    ...sa,
    parentName: dm.agentName,
  }))
);

/**
 * 构建当前目标下的变更文件列表（汇总消息内联 Diff、任务/存证关联 Diff 与按范围区分的演示文件改动）
 */
export function buildGoalChanges(params: {
  goal: Conversation;
  tasks: TaskNode[];
  evidenceFiles: EvidenceFile[];
  branchFallback?: string;
  isRealMode?: boolean;
}): GoalChangeFileItem[] {
  const { goal, tasks, evidenceFiles, branchFallback = 'main', isRealMode = false } = params;
  const goalTasks = getTasksForGoal(goal, tasks);
  const goalTaskIds = new Set(goalTasks.map((t) => t.id));
  const result: GoalChangeFileItem[] = [];
  const seenPaths = new Set<string>();

  // 1. 消息流里真实的 fileDiffs（归属 上一轮 + 本目标全部 + 未提交）
  for (const msg of goal.messages) {
    for (const diff of msg.fileDiffs || []) {
      const normalizedPath = diff.filePath;
      if (seenPaths.has(normalizedPath)) continue;
      seenPaths.add(normalizedPath);
      result.push({
        id: `chg-${diff.id}`,
        filePath: normalizedPath,
        branch: diff.branch || branchFallback,
        additions: diff.additions,
        deletions: diff.deletions,
        scopes: ['last_turn', 'all_goal', 'uncommitted'],
        subAgentId: isRealMode ? undefined : 'sa-ast-scanner',
        taskId: goalTasks[0]?.id,
        diff,
      });
    }
  }

  // 2. 关联任务与存证中的代码 Diff
  const diffEvidence = evidenceFiles.filter(
    (ef) =>
      ef.type === '代码Diff' &&
      (goalTaskIds.has(ef.taskId) || goal.goalKind === 'collab')
  );
  for (const ef of diffEvidence) {
    const filePath =
      isRealMode || ef.name.includes('/') ? ef.name : `src/components/modules/${ef.name}`;
    if (seenPaths.has(filePath)) continue;
    seenPaths.add(filePath);
    const diff = buildSynthesizedFileDiff({ ...ef, name: filePath }, isRealMode);
    result.push({
      id: `chg-ev-${ef.id}`,
      filePath,
      branch: ef.branch || branchFallback,
      additions: ef.additions ?? diff.additions,
      deletions: ef.deletions ?? diff.deletions,
      scopes: ['last_turn', 'all_goal', 'uncommitted'],
      subAgentId: isRealMode ? undefined : 'sa-ast-scanner',
      taskId: ef.taskId,
      diff,
    });
  }

  // 3. 补齐与任务 / 子智能体对齐的文件级演示改动，便于按「上一轮 / 本目标全部 / 未提交」范围与子智能体筛选验证
  const supplementalChanges: GoalChangeFileItem[] = [
    {
      id: 'chg-sup-settings',
      filePath: 'src/components/modules/SettingsModule.tsx',
      branch: goalTasks[2]?.branch || 'work/fe-chat',
      additions: 95,
      deletions: 32,
      scopes: ['last_turn', 'all_goal', 'uncommitted'],
      subAgentId: 'sa-diff-auditor',
      taskId: goalTasks[2]?.id || tasks[2]?.id,
      diff: {
        id: 'diff-sup-settings',
        branch: goalTasks[2]?.branch || 'work/fe-chat',
        filePath: 'src/components/modules/SettingsModule.tsx',
        additions: 95,
        deletions: 32,
        lines: [
          { oldLine: 118, newLine: 118, type: 'context', content: 'export const SettingsModule: React.FC = () => {' },
          { oldLine: 119, newLine: undefined, type: 'del', content: "  const [legacyTab, setLegacyTab] = useState('general');" },
          { oldLine: undefined, newLine: 119, type: 'add', content: "  const { modelProviders, executors } = usePlatform();" },
          { oldLine: undefined, newLine: 120, type: 'add', content: '  const activeSourceCount = modelProviders.filter((p) => p.enabled).length;' },
          { oldLine: 121, newLine: 122, type: 'context', content: '  return (' },
        ],
      },
    },
    {
      id: 'chg-sup-contracts',
      filePath: 'src/shared/apiContracts.ts',
      branch: goalTasks[1]?.branch || 'release/v1.0',
      additions: 67,
      deletions: 4,
      scopes: ['all_goal'],
      subAgentId: 'sa-contract-verifier',
      taskId: goalTasks[1]?.id || tasks[1]?.id,
      diff: {
        id: 'diff-sup-contracts',
        branch: goalTasks[1]?.branch || 'release/v1.0',
        filePath: 'src/shared/apiContracts.ts',
        additions: 67,
        deletions: 4,
        lines: [
          { oldLine: 24, newLine: 24, type: 'context', content: 'export interface StreamEventEnvelope {' },
          { oldLine: 25, newLine: undefined, type: 'del', content: '  seq: number;' },
          { oldLine: undefined, newLine: 25, type: 'add', content: '  revision: number;' },
          { oldLine: undefined, newLine: 26, type: 'add', content: '  checksumSha256: string;' },
          { oldLine: 27, newLine: 28, type: 'context', content: '}' },
        ],
      },
    },
    {
      id: 'chg-sup-eventstore',
      filePath: 'server/services/eventStore.ts',
      branch: goalTasks[3]?.branch || 'work/be-events',
      additions: 36,
      deletions: 6,
      scopes: ['all_goal', 'uncommitted'],
      subAgentId: 'sa-test-runner',
      taskId: goalTasks[3]?.id || tasks[3]?.id,
      diff: {
        id: 'diff-sup-eventstore',
        branch: goalTasks[3]?.branch || 'work/be-events',
        filePath: 'server/services/eventStore.ts',
        additions: 36,
        deletions: 6,
        lines: [
          { oldLine: 41, newLine: 41, type: 'context', content: 'export async function replayEvents(lastRevision: number) {' },
          { oldLine: undefined, newLine: 42, type: 'add', content: '  if (!process.env.LLM_API_KEY) {' },
          { oldLine: undefined, newLine: 43, type: 'add', content: "    throw new Error('MISSING_SANDBOX_CREDENTIAL: LLM_API_KEY');" },
          { oldLine: undefined, newLine: 44, type: 'add', content: '  }' },
          { oldLine: 45, newLine: 48, type: 'context', content: '  return store.slice(lastRevision);' },
        ],
      },
    },
    {
      id: 'chg-sup-doc',
      filePath: 'docs/specs/system-architecture-v1.md',
      branch: goalTasks[0]?.branch || 'release/v1.0',
      additions: 34,
      deletions: 2,
      scopes: ['all_goal'],
      subAgentId: 'sa-prd-parser',
      taskId: goalTasks[0]?.id || tasks[0]?.id,
      diff: {
        id: 'diff-sup-doc',
        branch: goalTasks[0]?.branch || 'release/v1.0',
        filePath: 'docs/specs/system-architecture-v1.md',
        additions: 34,
        deletions: 2,
        lines: [
          { oldLine: 1, newLine: 1, type: 'context', content: '# 系统架构设计文档 v1.0' },
          { oldLine: undefined, newLine: 2, type: 'add', content: '- 增量事件通过 SSE 通道携带 revision 编号回传' },
          { oldLine: undefined, newLine: 3, type: 'add', content: '- 每个关键产物均生成 SHA-256 摘要供存证中心核验' },
        ],
      },
    },
  ];

  if (!isRealMode) {
    for (const item of supplementalChanges) {
      if (!seenPaths.has(item.filePath)) {
        seenPaths.add(item.filePath);
        result.push(item);
      }
    }
  }

  return result;
}

/**
 * 构建当前目标下的子智能体列表（来源与现有任务、执行者、spaceSeedData.subAgents 对齐）
 */
export function buildGoalSubAgents(params: {
  goal: Conversation;
  tasks: TaskNode[];
  executors: ExecutorConfig[];
  changes: GoalChangeFileItem[];
  statusOverrides?: Record<string, SubAgentStatus>;
  isRealMode?: boolean;
}): GoalSubAgentItem[] {
  const { goal, tasks, executors, changes, statusOverrides = {}, isRealMode = false } = params;
  if (isRealMode) return [];
  const goalTasks = getTasksForGoal(goal, tasks);
  const effectiveTasks = goalTasks.length > 0 ? goalTasks : tasks.slice(0, 4);

  const codexExec =
    executors.find((e) => e.providerId === 'codex') || {
      name: 'Codex',
      providerId: 'codex' as ModelProviderId,
      model: 'gpt-5.3-codex',
    };
  const claudeExec =
    executors.find((e) => e.providerId === 'claude-code') || {
      name: 'Claude Code',
      providerId: 'claude-code' as ModelProviderId,
      model: 'claude-sonnet-4',
    };

  const findSeedName = (id: string, fallback: string) =>
    SEED_SUB_AGENT_SPECS.find((s) => s.id === id)?.name || fallback;

  const filesBySubAgent = (subAgentId: string) =>
    changes.filter((c) => c.subAgentId === subAgentId).map((c) => c.id);

  const baseList: GoalSubAgentItem[] = [
    {
      id: 'sa-ast-scanner',
      name: findSeedName('sub-ast', 'SubAgent-AST-Scanner'),
      providerId: codexExec.providerId,
      executorName: codexExec.name,
      status: goal.threadStatus === 'idle' || goal.threadStatus === 'done' ? 'completed' : 'running',
      relativeTime: '刚刚',
      taskId: effectiveTasks[2]?.id,
      taskNumber: effectiveTasks[2]?.number || '3. 前端',
      taskTitle: effectiveTasks[2]?.title || '前端流式组件开发与打字机动效',
      model: codexExec.model,
      duration: '1m 24s',
      tokenUsage: '14.2k tok',
      costRmb: '¥0.09',
      resultSummary: '由 Codex 派发扫描当前目标组件树与增量 Diff，正在核对流式消息容器状态机。',
      changedFileIds: filesBySubAgent('sa-ast-scanner'),
    },
    {
      id: 'sa-prd-parser',
      name: findSeedName('sub-doc', 'SubAgent-PRD-Parser'),
      providerId: claudeExec.providerId,
      executorName: claudeExec.name,
      status: 'completed',
      relativeTime: '2小时前',
      taskId: effectiveTasks[0]?.id,
      taskNumber: effectiveTasks[0]?.number || '1.',
      taskTitle: effectiveTasks[0]?.title || '产品需求分析与PRD定稿',
      model: claudeExec.model,
      duration: '48s',
      tokenUsage: '9.8k tok',
      costRmb: '¥0.07',
      resultSummary: '由 Claude Code 派发完成需求拆解与验收标准结构化归档。',
      changedFileIds: filesBySubAgent('sa-prd-parser'),
    },
    {
      id: 'sa-contract-verifier',
      name: findSeedName('sub-contract', 'SubAgent-Contract-Verifier'),
      providerId: claudeExec.providerId,
      executorName: claudeExec.name,
      status: 'completed',
      relativeTime: '1小时前',
      taskId: effectiveTasks[1]?.id,
      taskNumber: effectiveTasks[1]?.number || '2.',
      taskTitle: effectiveTasks[1]?.title || '系统架构设计与接口规约',
      model: claudeExec.model,
      duration: '1m 06s',
      tokenUsage: '11.5k tok',
      costRmb: '¥0.08',
      resultSummary: '由 Claude Code 派发完成 SSE 协议与 Schema 字段契约一致性校验。',
      changedFileIds: filesBySubAgent('sa-contract-verifier'),
    },
    {
      id: 'sa-diff-auditor',
      name: findSeedName('sub-review', 'SubAgent-Diff-Auditor'),
      providerId: codexExec.providerId,
      executorName: codexExec.name,
      status: 'completed',
      relativeTime: '35分钟前',
      taskId: effectiveTasks[2]?.id,
      taskNumber: effectiveTasks[2]?.number || '3. 前端',
      taskTitle: effectiveTasks[2]?.title || '前端流式组件开发与打字机动效',
      model: codexExec.model,
      duration: '39s',
      tokenUsage: '8.1k tok',
      costRmb: '¥0.05',
      resultSummary: '由 Codex 派发完成前端改动静态规则与边界条件合规预审。',
      changedFileIds: filesBySubAgent('sa-diff-auditor'),
    },
    {
      id: 'sa-test-runner',
      name: findSeedName('sub-test', 'SubAgent-Test-Runner'),
      providerId: codexExec.providerId,
      executorName: codexExec.name,
      status: 'failed',
      relativeTime: '15分钟前',
      taskId: effectiveTasks[3]?.id,
      taskNumber: effectiveTasks[3]?.number || '3. 后端',
      taskTitle: effectiveTasks[3]?.title || '后端流式服务与事件存储引擎',
      model: codexExec.model,
      duration: '2m 11s',
      tokenUsage: '16.9k tok',
      costRmb: '¥0.11',
      resultSummary: '由 Codex 派发执行沙箱回归失败：沙箱测试环境缺少 LLM_API_KEY 凭证，已上报至任务卡点。',
      changedFileIds: filesBySubAgent('sa-test-runner'),
    },
  ];

  return baseList.map((item) => ({
    ...item,
    status: statusOverrides[item.id] ?? item.status,
  }));
}

export function groupSubAgentsByStatus(list: GoalSubAgentItem[]): {
  active: GoalSubAgentItem[];
  completed: GoalSubAgentItem[];
  failed: GoalSubAgentItem[];
} {
  const active: GoalSubAgentItem[] = [];
  const completed: GoalSubAgentItem[] = [];
  const failed: GoalSubAgentItem[] = [];
  for (const item of list) {
    if (item.status === 'running' || item.status === 'paused') {
      active.push(item);
    } else if (item.status === 'completed') {
      completed.push(item);
    } else {
      failed.push(item);
    }
  }
  return { active, completed, failed };
}

export function filterGoalChanges(params: {
  changes: GoalChangeFileItem[];
  scope: ChangeScope;
  revertedIds?: string[];
  filterSubAgentId?: string;
}): GoalChangeFileItem[] {
  const { changes, scope, revertedIds = [], filterSubAgentId } = params;
  const revertedSet = new Set(revertedIds);
  return changes.filter((item) => {
    if (revertedSet.has(item.id)) return false;
    if (filterSubAgentId) {
      return item.subAgentId === filterSubAgentId;
    }
    return item.scopes.includes(scope);
  });
}

export function sortGoalChanges(
  changes: GoalChangeFileItem[],
  mode: ChangeSortMode
): GoalChangeFileItem[] {
  const copy = [...changes];
  if (mode === 'delta') {
    copy.sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions));
  } else {
    copy.sort((a, b) => a.filePath.localeCompare(b.filePath));
  }
  return copy;
}

export function summarizeGoalChanges(changes: GoalChangeFileItem[]): {
  fileCount: number;
  additions: number;
  deletions: number;
} {
  return changes.reduce(
    (acc, item) => ({
      fileCount: acc.fileCount + 1,
      additions: acc.additions + item.additions,
      deletions: acc.deletions + item.deletions,
    }),
    { fileCount: 0, additions: 0, deletions: 0 }
  );
}

/**
 * 新标签页实时搜索：过滤输出文档、变更/项目文件、任务、子智能体
 */
export function searchNewTabItems(params: {
  query: string;
  outputs: GoalOutputItem[];
  changes: GoalChangeFileItem[];
  tasks: TaskNode[];
  subAgents: GoalSubAgentItem[];
}): NewTabSearchResult[] {
  const q = params.query.trim().toLowerCase();
  if (!q) return [];
  const results: NewTabSearchResult[] = [];

  for (const out of params.outputs) {
    if (
      out.title.toLowerCase().includes(q) ||
      out.tag.toLowerCase().includes(q) ||
      (out.subtitle || '').toLowerCase().includes(q)
    ) {
      results.push({
        id: `sr-out-${out.id}`,
        kind: 'output',
        title: out.title,
        subtitle: `输出文档 · ${out.tag}`,
        tag: out.tag,
        outputId: out.id,
      });
    }
  }

  for (const ch of params.changes) {
    if (ch.filePath.toLowerCase().includes(q)) {
      results.push({
        id: `sr-file-${ch.id}`,
        kind: 'file',
        title: ch.filePath.split('/').pop() || ch.filePath,
        subtitle: ch.filePath,
        tag: `+${ch.additions} -${ch.deletions}`,
        changeFileId: ch.id,
      });
    }
  }

  for (const t of params.tasks) {
    if (
      t.title.toLowerCase().includes(q) ||
      t.number.toLowerCase().includes(q) ||
      t.ownerName.toLowerCase().includes(q) ||
      t.branch.toLowerCase().includes(q)
    ) {
      results.push({
        id: `sr-task-${t.id}`,
        kind: 'task',
        title: `${t.number} ${t.title}`,
        subtitle: `任务 · ${t.status} · ${t.ownerName}`,
        tag: t.status,
        taskId: t.id,
      });
    }
  }

  for (const sa of params.subAgents) {
    if (
      sa.name.toLowerCase().includes(q) ||
      sa.executorName.toLowerCase().includes(q) ||
      sa.resultSummary.toLowerCase().includes(q)
    ) {
      results.push({
        id: `sr-sa-${sa.id}`,
        kind: 'subagent',
        title: sa.name,
        subtitle: `子智能体 · ${sa.executorName} · ${sa.model}`,
        tag:
          sa.status === 'running'
            ? '运行中'
            : sa.status === 'completed'
            ? '完成'
            : sa.status === 'paused'
            ? '已暂停'
            : '失败',
        subAgentId: sa.id,
      });
    }
  }

  return results.slice(0, 12);
}
