import { Conversation, EvidenceChainStep, EvidenceFile, FileDiffItem } from '../types/platform';

export type EvidencePanelTabKind =
  | 'evidence'
  | 'newtab'
  | 'filter_pending'
  | 'filter_missing'
  | 'chain_overview';

export interface EvidencePanelTab {
  id: string;
  kind: EvidencePanelTabKind;
  title: string;
  evidenceId?: string;
}

export interface EvidencePanelState {
  tabs: EvidencePanelTab[];
  activeTabId: string | null;
}

export type EvidenceDetailSegment = 'content' | 'metadata' | 'chain';

const SINGLETON_EVIDENCE_TAB_KINDS = new Set<EvidencePanelTabKind>([
  'filter_pending',
  'filter_missing',
  'chain_overview',
]);

// 进程内内存缓存：切换页面再回到存证页时保留已打开标签（页面刷新后清空）
let memoryEvidencePanelState: EvidencePanelState = {
  tabs: [],
  activeTabId: null,
};

export function getMemoryEvidencePanelState(): EvidencePanelState {
  return memoryEvidencePanelState;
}

export function setMemoryEvidencePanelState(next: EvidencePanelState): void {
  memoryEvidencePanelState = next;
}

/**
 * 在存证面板上下文中打开或激活标签：
 * - 同一个 evidenceId 重复打开仅激活，不重复新增标签
 * - 单例列表/总览视图（待归档 / 存证缺失 / 证据链总览）不重复新建
 * - 支持 replaceTabId 将当前「新标签页」原地替换为目标标签
 */
export function openEvidenceTab(
  state: EvidencePanelState,
  tab: EvidencePanelTab,
  options?: { replaceTabId?: string }
): EvidencePanelState {
  const replaceTabId = options?.replaceTabId;

  const existingIdx = SINGLETON_EVIDENCE_TAB_KINDS.has(tab.kind)
    ? state.tabs.findIndex((t) => t.kind === tab.kind)
    : tab.kind === 'evidence'
    ? state.tabs.findIndex(
        (t) =>
          t.kind === 'evidence' &&
          (t.id === tab.id || (Boolean(tab.evidenceId) && t.evidenceId === tab.evidenceId))
      )
    : -1;

  if (existingIdx !== -1) {
    const existing = state.tabs[existingIdx];
    const merged: EvidencePanelTab = {
      ...existing,
      title: tab.title || existing.title,
    };
    const nextTabs = state.tabs
      .map((t, idx) => (idx === existingIdx ? merged : t))
      .filter((t) => !(replaceTabId && replaceTabId !== merged.id && t.id === replaceTabId));

    return {
      tabs: nextTabs,
      activeTabId: merged.id,
    };
  }

  if (replaceTabId) {
    const replaceIdx = state.tabs.findIndex((t) => t.id === replaceTabId);
    if (replaceIdx !== -1) {
      const nextTabs = state.tabs.map((t, idx) => (idx === replaceIdx ? tab : t));
      return {
        tabs: nextTabs,
        activeTabId: tab.id,
      };
    }
  }

  return {
    tabs: [...state.tabs, tab],
    activeTabId: tab.id,
  };
}

/**
 * 关闭存证面板中的标签：
 * - 若关闭当前激活标签，优先切到左侧相邻标签，否则右侧相邻标签
 * - 全部关闭后 activeTabId 为 null（直接渲染新标签页）
 */
export function closeEvidenceTab(state: EvidencePanelState, tabId: string): EvidencePanelState {
  const idx = state.tabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return state;

  const nextTabs = state.tabs.filter((t) => t.id !== tabId);
  let nextActive = state.activeTabId;
  if (state.activeTabId === tabId) {
    if (nextTabs.length === 0) {
      nextActive = null;
    } else {
      const adjacentIndex = idx > 0 ? idx - 1 : 0;
      nextActive = nextTabs[adjacentIndex]?.id || null;
    }
  }

  return {
    tabs: nextTabs,
    activeTabId: nextActive,
  };
}

/**
 * 当存证文件被删除时，清理其对应已打开的标签并安全回退激活项
 */
export function pruneDeletedEvidenceTab(
  state: EvidencePanelState,
  deletedEvidenceId: string
): EvidencePanelState {
  const target = state.tabs.find(
    (t) => t.kind === 'evidence' && t.evidenceId === deletedEvidenceId
  );
  if (!target) return state;
  return closeEvidenceTab(state, target.id);
}

/**
 * 判断存证内容是否按 Markdown 渲染
 */
export function isMarkdownEvidence(file: EvidenceFile): boolean {
  const lower = file.name.toLowerCase();
  if (file.type === '截屏存证' || file.type === '代码Diff' || file.type === '测试日志') {
    return false;
  }
  return (
    lower.endsWith('.md') ||
    file.type === '设计稿' ||
    file.type === '运行报告' ||
    file.type === '客户回复'
  );
}

/**
 * 格式化 SHA-256 摘要前 12 位 + 省略号
 */
export function formatSha256Short(hash: string): string {
  const clean = (hash || '').trim();
  if (clean.length <= 12) return clean;
  return `${clean.slice(0, 12)}…`;
}

/**
 * 获取截屏存证的真实图片预览地址；占位字符串（如 SCREENSHOT_PREVIEW）返回 null
 */
export function getEvidenceScreenshotUrl(file: EvidenceFile): string | null {
  const raw = (file.previewContent || '').trim();
  if (!raw) return null;
  if (
    raw.startsWith('/') ||
    raw.startsWith('http://') ||
    raw.startsWith('https://') ||
    raw.startsWith('data:image/')
  ) {
    return raw;
  }
  return null;
}

/**
 * 针对有版本演进记录的演示存证提供各自独立的真实 diff，
 * 不再对所有文件硬编码同一份 "+24 -8" 假内容；无上一版本的存证返回 null。
 */
const EVIDENCE_PREVIOUS_DIFFS: Record<string, FileDiffItem> = {
  'ev-1': {
    id: 'ev-diff-1',
    branch: 'main',
    filePath: 'docs/系统架构设计文档 v1.0.md',
    additions: 4,
    deletions: 1,
    lines: [
      { oldLine: 1, newLine: 1, type: 'context', content: '# 系统架构设计文档 v1.0' },
      { oldLine: 3, newLine: 3, type: 'context', content: '## 1. 核心设计原则' },
      { oldLine: 4, newLine: undefined, type: 'del', content: '- 基础任务列表驱动协作' },
      { oldLine: undefined, newLine: 4, type: 'add', content: '- 严格基于 DAG 驱动的任务协作' },
      { oldLine: undefined, newLine: 5, type: 'add', content: '- 每一阶段产出物必做 SHA-256 存证签名' },
      { oldLine: undefined, newLine: 6, type: 'add', content: '- 支持独立完成与团队协作调度' },
      { oldLine: undefined, newLine: 9, type: 'add', content: '采用 EventStore 消息总线，通过 SSE 通道回传带 revision 的增量分块。' },
    ],
  },
  'ev-2': {
    id: 'ev-diff-2',
    branch: 'work/fe-chat',
    filePath: 'src/components/ChatPanel.tsx',
    additions: 18,
    deletions: 4,
    lines: [
      { oldLine: 1, newLine: 1, type: 'context', content: 'export function ChatPanel({ messages, isStreaming, handleSend }) {' },
      { oldLine: 2, newLine: undefined, type: 'del', content: '  return <div className="chat-panel">{messages.map(renderItem)}</div>;' },
      { oldLine: undefined, newLine: 2, type: 'add', content: '  return (' },
      { oldLine: undefined, newLine: 3, type: 'add', content: '    <div className="chat-panel">' },
      { oldLine: undefined, newLine: 4, type: 'add', content: '      <MessageList messages={messages} streaming={isStreaming} />' },
      { oldLine: undefined, newLine: 5, type: 'add', content: '      <ChatInput onSend={handleSend} disabled={isStreaming} />' },
      { oldLine: undefined, newLine: 6, type: 'add', content: '    </div>' },
      { oldLine: undefined, newLine: 7, type: 'add', content: '  );' },
      { oldLine: 3, newLine: 8, type: 'context', content: '}' },
    ],
  },
  'ev-3': {
    id: 'ev-diff-3',
    branch: 'work/be-events',
    filePath: 'src/routes/chat.ts',
    additions: 36,
    deletions: 2,
    lines: [
      { oldLine: 1, newLine: 1, type: 'context', content: "import { Router } from 'express';" },
      { oldLine: 2, newLine: undefined, type: 'del', content: "import { handleChat } from '../services/legacyChat';" },
      { oldLine: undefined, newLine: 2, type: 'add', content: "import { streamChat } from '../services/llm';" },
      { oldLine: 4, newLine: 4, type: 'context', content: 'const router = Router();' },
      { oldLine: 5, newLine: undefined, type: 'del', content: "router.post('/api/chat', handleChat);" },
      { oldLine: undefined, newLine: 5, type: 'add', content: "router.post('/api/chat/stream', streamChat);" },
      { oldLine: 6, newLine: 6, type: 'context', content: 'export default router;' },
    ],
  },
  'ev-8': {
    id: 'ev-diff-8',
    branch: 'main',
    filePath: 'reports/接口安全审计报告.md',
    additions: 3,
    deletions: 1,
    lines: [
      { oldLine: 1, newLine: 1, type: 'context', content: '# 接口安全审计报告' },
      { oldLine: 2, newLine: undefined, type: 'del', content: '初审状态：待复核 SSE 鉴权头与 Origin 校验。' },
      { oldLine: undefined, newLine: 2, type: 'add', content: '经审查，当前 SSE 路由无跨站脚本与注入隐患，鉴权头符合规范。' },
      { oldLine: undefined, newLine: 3, type: 'add', content: '- 静态安全扫描：0 高危 / 0 中危' },
      { oldLine: undefined, newLine: 4, type: 'add', content: '- 鉴权策略：HttpOnly + SameSite=Strict 校验通过' },
    ],
  },
};

/**
 * 解析某条存证的可对比上一版本 Diff：
 * 1. 先尝试从会话消息里的真实 fileDiffs 中按文件名匹配
 * 2. 再查找该存证自身预置的版本 Diff
 * 3. 若均无记录，返回 null（由 UI 显示“该存证没有可对比的上一版本”）
 */
export function resolveEvidencePreviousDiff(
  file: EvidenceFile,
  conversations: Conversation[] = []
): FileDiffItem | null {
  const normalizedName = file.name.toLowerCase();
  for (const conv of conversations) {
    for (const msg of conv.messages) {
      for (const diff of msg.fileDiffs || []) {
        const pathLower = diff.filePath.toLowerCase();
        if (pathLower.endsWith(`/${normalizedName}`) || pathLower === normalizedName) {
          return diff;
        }
      }
    }
  }

  return EVIDENCE_PREVIOUS_DIFFS[file.id] || null;
}

/**
 * 存证新标签页实时搜索：匹配文件名、哈希前缀、关联任务、提交者与类型
 */
export function searchEvidenceItems(
  evidenceFiles: EvidenceFile[],
  query: string
): EvidenceFile[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return evidenceFiles.filter(
    (ef) =>
      ef.name.toLowerCase().includes(q) ||
      ef.hash.toLowerCase().includes(q) ||
      ef.taskTitle.toLowerCase().includes(q) ||
      ef.submitter.toLowerCase().includes(q) ||
      ef.type.toLowerCase().includes(q)
  );
}

export interface GlobalEvidenceChainEntry {
  key: string;
  evidenceId: string;
  evidenceName: string;
  evidenceStatus: EvidenceFile['status'];
  step: EvidenceChainStep;
}

/**
 * 构建“证据链总览”标签使用的聚合时间线事件
 */
export function buildAllEvidenceChainEvents(
  evidenceFiles: EvidenceFile[]
): GlobalEvidenceChainEntry[] {
  const list: GlobalEvidenceChainEntry[] = [];
  for (const ef of evidenceFiles) {
    for (let i = 0; i < ef.chain.length; i += 1) {
      const step = ef.chain[i];
      list.push({
        key: `${ef.id}:${step.id || i}`,
        evidenceId: ef.id,
        evidenceName: ef.name,
        evidenceStatus: ef.status,
        step,
      });
    }
  }
  // 将最新时间戳或“刚刚”排在前面，未产生时间戳（'-'）排在后面
  return list.sort((a, b) => {
    const ta = a.step.timestamp;
    const tb = b.step.timestamp;
    if (ta === tb) return 0;
    if (ta === '刚刚') return -1;
    if (tb === '刚刚') return 1;
    if (ta === '-') return 1;
    if (tb === '-') return -1;
    return tb.localeCompare(ta);
  });
}
