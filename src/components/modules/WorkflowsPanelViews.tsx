import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Box,
  Clock,
  Copy,
  FileText,
  Folder,
  GitFork,
  Info,
  MoreHorizontal,
  Play,
  Search,
  Terminal,
  User,
  Zap,
} from 'lucide-react';
import { WorkflowItem, WorkflowNode } from '../../types/platform';
import { safeCopyText } from '../../utils/clipboard';
import {
  WorkflowsPanelTabKind,
  filterWorkflowsByKind,
  searchWorkflowsItems,
} from '../../utils/workflowsPanelHelpers';

export function renderWorkflowNodeIcon(type: WorkflowNode['type']): React.ReactNode {
  switch (type) {
    case '触发器':
      return <Zap className="w-4 h-4 text-[var(--color-text)]" />;
    case '分支判断':
      return <GitFork className="w-4 h-4 text-[var(--color-text)]" />;
    case '脚本执行':
      return <Terminal className="w-4 h-4 text-[var(--color-text)]" />;
    case '人工审批':
      return <User className="w-4 h-4 text-[var(--color-text)]" />;
    default:
      return <Box className="w-4 h-4 text-[var(--color-text)]" />;
  }
}

export function renderWorkflowTabIcon(kind: WorkflowsPanelTabKind): React.ReactNode {
  if (kind === 'newtab') {
    return <Search className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-secondary)]" />;
  }
  if (kind === 'filter_preset') {
    return <FileText className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-secondary)]" />;
  }
  if (kind === 'filter_mine') {
    return <User className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-secondary)]" />;
  }
  if (kind === 'filter_running') {
    return <Clock className="w-3.5 h-3.5 shrink-0 text-[var(--color-success)]" />;
  }
  if (kind === 'filter_alert') {
    return <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[var(--color-danger)]" />;
  }
  return <GitFork className="w-3.5 h-3.5 shrink-0 text-[var(--color-success)]" />;
}

interface WorkflowDetailTabViewProps {
  workflow: WorkflowItem;
  onCreateFromTemplate: (wf: WorkflowItem) => void;
  onOpenCanvasEditor: (wf: WorkflowItem) => void;
  onNotify: (title: string, desc?: string, variant?: 'success' | 'warning' | 'danger') => void;
  moreMenuOpen: boolean;
  setMoreMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

export const WorkflowDetailTabView: React.FC<WorkflowDetailTabViewProps> = ({
  workflow,
  onCreateFromTemplate,
  onOpenCanvasEditor,
  onNotify,
  moreMenuOpen,
  setMoreMenuOpen,
}) => {
  const moreMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMoreMenuOpen(false);
  }, [workflow.id, setMoreMenuOpen]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [moreMenuOpen, setMoreMenuOpen]);

  return (
    <div
      className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--color-surface)] select-text"
      data-testid="workflows-panel-detail"
      data-workflow-id={workflow.id}
    >
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
        {/* Header: Icon + Name + 官方推荐 badge + Description */}
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-[8px] bg-[var(--color-success-bg)] text-[var(--color-success)] flex items-center justify-center shrink-0">
            <GitFork className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-semibold text-[14.5px] text-[var(--color-text)]">
                {workflow.name}
              </span>
              {workflow.isPreset ? (
                <span className="px-1.5 py-0.5 rounded bg-[var(--color-success-bg)] text-[11px] font-medium text-[var(--color-success)]">
                  官方推荐
                </span>
              ) : (
                <span className="px-1.5 py-0.5 rounded bg-[var(--color-surface-muted)] text-[11px] font-medium text-[var(--color-text-secondary)]">
                  {workflow.status}
                </span>
              )}
            </div>
            <p className="text-[12.5px] text-[var(--color-text-secondary)] mt-1 leading-relaxed">
              {workflow.description}
            </p>
          </div>
        </div>

        {/* Info Hint */}
        <div className="px-3 py-2 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] flex items-center gap-2 text-[12px] text-[var(--color-text-secondary)]">
          <Info className="w-4 h-4 shrink-0" />
          <span>支持根据工程环境自由替换测试命令或调整审批规则。</span>
        </div>

        {/* 流水线节点链路 */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-[12.5px] font-semibold text-[var(--color-text)]">
              流水线节点链路
            </span>
            <span className="text-[11.5px] font-mono text-[var(--color-text-muted)] tabular-nums">
              {workflow.nodes.length} 节点
            </span>
          </div>
          <div className="space-y-2">
            {workflow.nodes.map((n, i) => (
              <React.Fragment key={n.id}>
                <div className="p-2.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] flex items-center gap-3">
                  <div className="w-7 h-7 rounded-[6px] bg-[var(--color-bg)] border border-[var(--color-border)] flex items-center justify-center shrink-0">
                    {renderWorkflowNodeIcon(n.type)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-semibold text-[var(--color-text)]">
                      <span className="text-[var(--color-text-secondary)] font-normal mr-1.5">
                        [{n.type}]
                      </span>
                      {n.title}
                    </div>
                    <div className="text-[11.5px] text-[var(--color-text-secondary)] truncate">
                      {n.summary}
                    </div>
                  </div>
                </div>
                {i < workflow.nodes.length - 1 && (
                  <div className="pl-5 text-[var(--color-text-secondary)] text-[11px]">↓</div>
                )}
              </React.Fragment>
            ))}
          </div>
        </div>

        {/* 所需连接器状态 */}
        <div>
          <div className="text-[12.5px] font-semibold text-[var(--color-text)] mb-2">
            所需连接器状态
          </div>
          <div className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)]">
            {workflow.requiredConnectors.map((conn) => (
              <div
                key={conn.name}
                className="px-3 py-2 flex items-center justify-between text-[12.5px]"
              >
                <span className="font-medium text-[var(--color-text)]">{conn.name}</span>
                {conn.connected ? (
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--color-success)]">
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-success)]" />
                    已就绪
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--color-text-muted)]">
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-text-muted)]" />
                    未接入
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Version & Average Duration Summary */}
        <div className="px-3 py-2.5 rounded-[9px] border border-[var(--color-border)] bg-[var(--color-bg)]/55 flex items-center justify-between text-[12px] text-[var(--color-text-secondary)]">
          <span>版本：{workflow.version}</span>
          <span className="font-mono tabular-nums">平均耗时：{workflow.avgDuration}</span>
        </div>
      </div>

      {/* Fixed Bottom Bar: 以此模板创建 + ⋯ */}
      <div
        ref={moreMenuRef}
        className="px-4 py-3 border-t border-[var(--color-border)] bg-[var(--color-panel)]/85 space-y-1.5 shrink-0 relative select-none"
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="workflows-panel-create-from-btn"
            onClick={() => onCreateFromTemplate(workflow)}
            className="flex-1 h-8.5 px-3 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium hover:opacity-90 transition-opacity flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>以此模板创建</span>
          </button>

          <button
            type="button"
            aria-label="更多模板操作"
            aria-expanded={moreMenuOpen}
            data-testid="workflows-panel-more-btn"
            onClick={() => setMoreMenuOpen((o) => !o)}
            className="h-8.5 w-8.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer shrink-0"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
        </div>

        {moreMenuOpen && (
          <div
            role="menu"
            className="absolute right-4 bottom-15 z-30 w-44 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] shadow-lg py-1"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMoreMenuOpen(false);
                onOpenCanvasEditor(workflow);
              }}
              className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 cursor-pointer"
            >
              <Folder className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
              <span>查看画布</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={async () => {
                setMoreMenuOpen(false);
                await safeCopyText(workflow.id);
                onNotify('已复制模板 ID', workflow.id);
              }}
              className="w-full px-3 py-1.5 text-left text-[12.5px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] flex items-center gap-2 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
              <span>复制模板 ID</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

interface WorkflowsNewTabViewProps {
  workflows: WorkflowItem[];
  onOpenWorkflow: (wf: WorkflowItem) => void;
  onOpenQuickKind: (
    kind: 'filter_preset' | 'filter_mine' | 'filter_running' | 'filter_alert'
  ) => void;
}

export const WorkflowsNewTabView: React.FC<WorkflowsNewTabViewProps> = ({
  workflows,
  onOpenWorkflow,
  onOpenQuickKind,
}) => {
  const [query, setQuery] = useState('');
  const matched = useMemo(() => searchWorkflowsItems(workflows, query), [workflows, query]);

  const presetCount = filterWorkflowsByKind(workflows, 'filter_preset').length;
  const mineCount = filterWorkflowsByKind(workflows, 'filter_mine').length;
  const runningCount = filterWorkflowsByKind(workflows, 'filter_running').length;
  const alertCount = filterWorkflowsByKind(workflows, 'filter_alert').length;

  return (
    <div
      data-testid="workflows-panel-newtab"
      className="flex-1 min-h-0 overflow-y-auto px-5 pt-12 pb-8 flex flex-col items-center bg-[var(--color-surface)]"
    >
      <div className="w-full max-w-[440px] space-y-6">
        <div className="relative">
          <Search className="w-4 h-4 text-[var(--color-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索模板名称、分类或节点..."
            aria-label="搜索模板"
            data-testid="workflows-panel-newtab-search"
            className="w-full h-10 pl-10 pr-4 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-[13px] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-focus-border)] transition-colors"
          />
        </div>

        {query.trim() ? (
          <div className="space-y-1.5">
            <div className="text-[11.5px] font-medium text-[var(--color-text-muted)] px-1">
              匹配模板 ({matched.length})
            </div>
            {matched.length === 0 ? (
              <div className="p-5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)]/50 text-center text-[12.5px] text-[var(--color-text-muted)]">
                未找到包含「{query.trim()}」的工作流模板
              </div>
            ) : (
              <div className="rounded-[10px] border border-[var(--color-border)] divide-y divide-[var(--color-border)] overflow-hidden">
                {matched.map((wf) => (
                  <button
                    key={wf.id}
                    type="button"
                    onClick={() => onOpenWorkflow(wf)}
                    className="w-full px-3.5 py-2.5 bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-[var(--color-text)] truncate">
                        {wf.name}
                      </div>
                      <div className="text-[11px] text-[var(--color-text-muted)] font-mono truncate mt-0.5">
                        {wf.category} · {wf.nodes.length} 节点 · {wf.version}
                      </div>
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-[var(--color-surface-muted)] text-[11px] text-[var(--color-text-secondary)] shrink-0">
                      {wf.status}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="text-[12px] font-medium text-[var(--color-text-muted)] px-0.5">打开</div>
            <div className="grid grid-cols-2 gap-2.5">
              {(
                [
                  {
                    kind: 'filter_preset' as const,
                    testId: 'workflows-newtab-card-preset',
                    title: '预置流水线',
                    subtitle: `${presetCount} 套官方标准模板`,
                    icon: FileText,
                    tone: 'text-[var(--color-text-secondary)]',
                  },
                  {
                    kind: 'filter_mine' as const,
                    testId: 'workflows-newtab-card-mine',
                    title: '我创建的',
                    subtitle: `${mineCount} 个草稿与自定义`,
                    icon: User,
                    tone: 'text-[var(--color-text-secondary)]',
                  },
                  {
                    kind: 'filter_running' as const,
                    testId: 'workflows-newtab-card-running',
                    title: '运行中',
                    subtitle: `${runningCount} 条正在执行`,
                    icon: Clock,
                    tone: 'text-[var(--color-success)]',
                  },
                  {
                    kind: 'filter_alert' as const,
                    testId: 'workflows-newtab-card-alert',
                    title: '异常告警',
                    subtitle: alertCount > 0 ? `${alertCount} 条最近执行失败` : '当前无异常告警',
                    icon: AlertTriangle,
                    tone:
                      alertCount > 0
                        ? 'text-[var(--color-danger)]'
                        : 'text-[var(--color-text-secondary)]',
                  },
                ] as const
              ).map((card) => {
                const Icon = card.icon;
                return (
                  <button
                    key={card.kind}
                    type="button"
                    data-testid={card.testId}
                    onClick={() => onOpenQuickKind(card.kind)}
                    className="p-3.5 rounded-[11px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] hover:border-[var(--color-border-strong)]/40 text-left transition-all cursor-pointer flex flex-col gap-2"
                  >
                    <Icon className={`w-4 h-4 ${card.tone}`} />
                    <div>
                      <div className="text-[13px] font-medium text-[var(--color-text)]">
                        {card.title}
                      </div>
                      <div className="text-[11.5px] text-[var(--color-text-muted)] mt-0.5">
                        {card.subtitle}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

interface WorkflowsFilteredListTabViewProps {
  kind: 'filter_preset' | 'filter_mine' | 'filter_running' | 'filter_alert';
  workflows: WorkflowItem[];
  onOpenWorkflow: (wf: WorkflowItem) => void;
  onCreateFromTemplate: (wf: WorkflowItem) => void;
}

export const WorkflowsFilteredListTabView: React.FC<WorkflowsFilteredListTabViewProps> = ({
  kind,
  workflows,
  onOpenWorkflow,
  onCreateFromTemplate,
}) => {
  const titleMap: Record<typeof kind, string> = {
    filter_preset: '预置流水线',
    filter_mine: '我创建的',
    filter_running: '运行中',
    filter_alert: '异常告警',
  };

  const filtered = useMemo(() => filterWorkflowsByKind(workflows, kind), [workflows, kind]);

  return (
    <div
      data-testid="workflows-panel-filtered-list"
      className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--color-surface)]"
    >
      <div className="px-4 py-3 border-b border-[var(--color-border)] flex items-center justify-between shrink-0">
        <span className="text-[13px] font-semibold text-[var(--color-text)]">{titleMap[kind]}</span>
        <span className="text-[11.5px] font-mono text-[var(--color-text-muted)] tabular-nums">
          {filtered.length} 项
        </span>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-[12.5px] text-[var(--color-text-muted)] rounded-[10px] border border-[var(--color-border)]">
            当前分类下暂无工作流模板
          </div>
        ) : (
          filtered.map((wf) => (
            <div
              key={wf.id}
              className="p-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)]/60 transition-colors"
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onOpenWorkflow(wf)}
                  className="text-left min-w-0 flex-1 cursor-pointer"
                >
                  <div className="text-[13px] font-medium text-[var(--color-text)] truncate">
                    {wf.name}
                  </div>
                  <div className="text-[11.5px] text-[var(--color-text-secondary)] mt-1 line-clamp-2">
                    {wf.description}
                  </div>
                </button>
                <span className="px-1.5 py-0.5 rounded bg-[var(--color-surface-muted)] text-[11px] text-[var(--color-text-secondary)] shrink-0">
                  {wf.version}
                </span>
              </div>
              <div className="mt-2.5 pt-2 border-t border-[var(--color-border)]/70 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onOpenWorkflow(wf)}
                  className="text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>查看详情</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onCreateFromTemplate(wf)}
                  className="h-6.5 px-2.5 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-bg)] hover:bg-[var(--color-surface-hover)] text-[11.5px] font-medium text-[var(--color-text)] cursor-pointer"
                >
                  以此模板创建
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
