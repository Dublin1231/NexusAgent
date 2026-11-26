import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2, Plus, X } from 'lucide-react';
import {
  LeftListManualState,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH,
  clampRightPanelWidth,
  resolveRightPanelLayout,
} from '../../utils/sidebarHelpers';
import { MiddleEllipsisText } from './MiddleEllipsisText';

export interface UseRightPanelSplitLayoutOptions {
  /** 主区最低保底宽度（对话页 360px，存证/任务/运行/编排 480px） */
  minMainWidth?: number;
  /** 页内左侧列表宽度（对话页 260px，存证/任务/运行/编排 248px） */
  leftListWidth?: number;
  /** 右侧面板当前是否展开 */
  isPanelOpen?: boolean;
}

/**
 * 共用的并排优先右侧面板布局 Hook（对话 / 存证 / 任务 / 运行 / 编排共用）：
 * - 监测包含「左栏 + 主区 + 右侧面板」的 PageShell 根容器宽度与视口宽度
 * - >= 760px 永远保持并排：先缩窄面板宽度（至 320px），仍不够时自动折叠页内左侧列表
 * - 若用户手动展开过左栏，则保持展开直到窗口宽度再次变化
 * - 仅 < 760px 时切换为不挡外部点击的抽屉模式
 */
export function useRightPanelSplitLayout(
  containerRef: React.RefObject<HTMLDivElement | null>,
  preferredPanelWidth: number,
  options?: UseRightPanelSplitLayoutOptions
): {
  panelWidth: number;
  collapseLeftList: boolean;
  leftSidebarOpen: boolean;
  onLeftSidebarOpenChange: (nextOpen: boolean) => void;
  isDrawerMode: boolean;
  containerWidth: number;
  viewportWidth: number;
  maxSplitWidth: number;
} {
  const minMainWidth = options?.minMainWidth ?? RIGHT_PANEL_TABLE_MIN_MAIN_WIDTH;
  const leftListWidth = options?.leftListWidth ?? 248;
  const isPanelOpen = options?.isPanelOpen ?? true;

  const [workspaceWidth, setWorkspaceWidth] = useState<number>(0);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );
  const [leftListManualState, setLeftListManualState] = useState<LeftListManualState>('auto');
  const prevViewportWidthRef = useRef<number>(viewportWidth);

  useEffect(() => {
    const updateViewport = () => {
      if (typeof window === 'undefined') return;
      const nextW = window.innerWidth;
      if (nextW !== prevViewportWidthRef.current) {
        prevViewportWidthRef.current = nextW;
        setViewportWidth(nextW);
        // 窗口宽度变化时解除用户手动展开/折叠锁定，恢复自动协商
        setLeftListManualState('auto');
      }
    };
    window.addEventListener('resize', updateViewport);
    return () => window.removeEventListener('resize', updateViewport);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const shellRoot =
      (el.closest('[data-page-shell-root="true"]') as HTMLElement | null) || el;

    const measure = () => {
      const rect = shellRoot.getBoundingClientRect();
      if (rect.width > 0) {
        setWorkspaceWidth(Math.round(rect.width));
      }
    };
    measure();

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setWorkspaceWidth(Math.round(entry.contentRect.width));
        }
      }
    });
    ro.observe(shellRoot);
    return () => ro.disconnect();
  }, [containerRef, isPanelOpen]);

  const layout = useMemo(
    () =>
      resolveRightPanelLayout({
        containerWidth: workspaceWidth,
        viewportWidth,
        preferredPanelWidth,
        leftListWidth,
        leftListManualState,
        minMainWidth,
        isPanelOpen,
      }),
    [
      workspaceWidth,
      viewportWidth,
      preferredPanelWidth,
      leftListWidth,
      leftListManualState,
      minMainWidth,
      isPanelOpen,
    ]
  );

  const onLeftSidebarOpenChange = useCallback((nextOpen: boolean) => {
    setLeftListManualState(nextOpen ? 'expanded' : 'collapsed');
  }, []);

  return {
    panelWidth: layout.panelWidth,
    collapseLeftList: layout.collapseLeftList,
    leftSidebarOpen: !layout.collapseLeftList,
    onLeftSidebarOpenChange,
    isDrawerMode: layout.drawer,
    containerWidth: workspaceWidth,
    viewportWidth,
    maxSplitWidth: layout.maxSplitWidth,
  };
}

export interface TabbedRightPanelTabItem {
  id: string;
  kind: string;
  title: string;
  testId?: string;
  icon?: React.ReactNode;
  badge?: React.ReactNode;
  /** 文件名较长时使用中间省略，保留扩展名可见 */
  middleEllipsisTitle?: boolean;
}

export interface TabbedRightPanelProps<TTab extends TabbedRightPanelTabItem> {
  /** 面板上下文标识（如 `goal:<id>`、`evidence` 或 `tasks`） */
  contextKey: string;
  ariaLabel?: string;
  panelTestId?: string;
  tabs: TTab[];
  activeTabId: string | null;
  width: number;
  maxSplitWidth?: number;
  isDrawerMode: boolean;
  isFullWidth: boolean;
  onWidthChange: (nextWidth: number) => void;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onAddNewTab: () => void;
  onToggleFullWidth: () => void;
  onClosePanel: () => void;
  /** Esc 拦截钩子：若子内容存在已打开的弹层则返回 true 表示已消费 */
  onEscape?: () => boolean;
  renderContent: (activeTab: TTab | null) => React.ReactNode;
}

/**
 * 对话页、存证页与任务页共用的右侧多标签面板壳层：
 * 统一封装左侧拖宽、滚动标签栏（键盘导航 + 中间省略 + 关闭）、新建「+」按钮、
 * 展开/恢复全宽按钮，以及主区可用宽度 < 520px 时的自动抽屉遮罩与 Esc 关闭。
 */
export function TabbedRightPanel<TTab extends TabbedRightPanelTabItem>({
  contextKey,
  ariaLabel = '右侧标签面板',
  panelTestId = 'right-output-panel',
  tabs,
  activeTabId,
  width,
  maxSplitWidth,
  isDrawerMode,
  isFullWidth,
  onWidthChange,
  onSelectTab,
  onCloseTab,
  onAddNewTab,
  onToggleFullWidth,
  onClosePanel,
  onEscape,
  renderContent,
}: TabbedRightPanelProps<TTab>) {
  const [isResizing, setIsResizing] = useState<boolean>(false);
  const tabButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const activeTab = useMemo(
    () => (activeTabId ? tabs.find((t) => t.id === activeTabId) : undefined) || tabs[0] || null,
    [tabs, activeTabId]
  );

  // Keep newly activated tab fully scrolled into view
  useEffect(() => {
    if (!activeTab) return;
    const wrapper = tabButtonRefs.current[activeTab.id]?.parentElement;
    if (wrapper && typeof wrapper.scrollIntoView === 'function') {
      wrapper.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
  }, [activeTab?.id, contextKey]);

  // Close drawer on Escape (giving inner menus first chance to consume)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (onEscape && onEscape()) return;
      if (isDrawerMode) {
        onClosePanel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDrawerMode, onClosePanel, onEscape]);

  const handleResizeStart = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isDrawerMode || isFullWidth) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;
    setIsResizing(true);

    const onMouseMove = (moveEvt: MouseEvent) => {
      const delta = startX - moveEvt.clientX;
      const effectiveMax = maxSplitWidth ?? RIGHT_PANEL_MAX_WIDTH;
      onWidthChange(Math.min(effectiveMax, clampRightPanelWidth(startWidth + delta)));
    };
    const onMouseUp = () => {
      setIsResizing(false);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number, tabId: string) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = tabs[(idx + 1) % tabs.length];
      if (next) {
        onSelectTab(next.id);
        tabButtonRefs.current[next.id]?.focus();
      }
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
      if (prev) {
        onSelectTab(prev.id);
        tabButtonRefs.current[prev.id]?.focus();
      }
    } else if (e.key === 'Delete') {
      e.preventDefault();
      onCloseTab(tabId);
    }
  };

  const panelBody = (
    <section
      aria-label={ariaLabel}
      data-testid={panelTestId}
      data-panel-context={contextKey}
      data-drawer={isDrawerMode ? 'true' : 'false'}
      data-fullwidth={isFullWidth ? 'true' : 'false'}
      style={
        isFullWidth
          ? { width: '100%' }
          : isDrawerMode
          ? { width: `${Math.min(width, 520)}px`, maxWidth: '92vw' }
          : { width: `${width}px` }
      }
      className={`relative h-full flex flex-col bg-[var(--color-surface)] border-l border-[var(--color-border)] shrink-0 min-w-0 select-none ${
        isDrawerMode ? 'shadow-2xl z-10' : ''
      } ${isResizing ? 'select-none' : ''}`}
    >
      {/* Left-edge Resize Handle (Desktop split mode only) */}
      {!isDrawerMode && !isFullWidth && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整右侧面板宽度"
          aria-valuemin={RIGHT_PANEL_MIN_WIDTH}
          aria-valuemax={RIGHT_PANEL_MAX_WIDTH}
          aria-valuenow={width}
          data-testid="right-panel-resize-handle"
          onMouseDown={handleResizeStart}
          className={`absolute -left-[3px] top-0 bottom-0 w-[6px] cursor-col-resize z-20 transition-colors ${
            isResizing
              ? 'bg-[var(--color-focus-border)]'
              : 'hover:bg-[var(--color-focus-border)]/50'
          }`}
        />
      )}

      {/* Unified Tab Bar */}
      <div className="h-11 px-2.5 border-b border-[var(--color-border)] bg-[var(--color-panel)]/75 flex items-center justify-between gap-1.5 shrink-0">
        <div className="flex items-center min-w-0 flex-1 gap-1">
          <div
            role="tablist"
            aria-label="右侧面板标签栏"
            data-testid="right-panel-tablist"
            className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0 py-1"
          >
            {tabs.map((tab, idx) => {
              const isActive = activeTab?.id === tab.id;
              return (
                <div
                  key={tab.id}
                  data-tab-kind={tab.kind}
                  className={`relative group flex items-center rounded-[8px] shrink-0 max-w-[200px] transition-colors ${
                    isActive
                      ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-[inset_0_0_0_1px_var(--color-border)]'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]/80'
                  }`}
                >
                  <button
                    ref={(el) => {
                      tabButtonRefs.current[tab.id] = el;
                    }}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    tabIndex={isActive ? 0 : -1}
                    onClick={() => onSelectTab(tab.id)}
                    onKeyDown={(e) => handleTabKeyDown(e, idx, tab.id)}
                    title={tab.title}
                    data-testid={tab.testId || 'right-panel-tab'}
                    data-tab-id={tab.id}
                    data-tab-kind={tab.kind}
                    className="h-7 pl-2.5 pr-1 flex items-center gap-1.5 text-[12.5px] font-medium min-w-0 cursor-pointer rounded-l-[8px]"
                  >
                    {tab.icon}
                    {tab.middleEllipsisTitle ? (
                      <MiddleEllipsisText
                        text={tab.title}
                        maxChars={18}
                        className="max-w-[126px]"
                      />
                    ) : (
                      <span className="truncate max-w-[116px]">{tab.title}</span>
                    )}
                    {tab.badge}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    aria-label={`关闭标签 ${tab.title}`}
                    data-testid="right-panel-tab-close"
                    data-tab-id={tab.id}
                    className={`w-5 h-5 mr-1 rounded-[5px] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-opacity cursor-pointer shrink-0 ${
                      isActive
                        ? 'opacity-70 hover:opacity-100'
                        : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                    }`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute left-2.5 right-2.5 -bottom-[5px] h-[2px] rounded-full bg-[var(--color-text)]/70"
                    />
                  )}
                </div>
              );
            })}
          </div>

          {/* Fixed '+' Button */}
          <button
            type="button"
            onClick={onAddNewTab}
            title="新建标签页"
            aria-label="新建标签页"
            data-testid="right-panel-add-tab-btn"
            className="w-7 h-7 rounded-[7px] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>

        {/* Far Right: Expand/Restore Full-Width & Drawer Close */}
        <div className="flex items-center gap-0.5 shrink-0">
          {!isDrawerMode && (
            <button
              type="button"
              onClick={onToggleFullWidth}
              title={isFullWidth ? '恢复分栏' : '展开全宽'}
              aria-label={isFullWidth ? '恢复分栏' : '展开全宽'}
              data-testid="right-panel-fullwidth-btn"
              className="w-7 h-7 rounded-[7px] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
            >
              {isFullWidth ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
          )}
          {isDrawerMode && (
            <button
              type="button"
              onClick={onClosePanel}
              title="关闭面板 (Esc)"
              aria-label="关闭面板"
              data-testid="right-panel-drawer-close-btn"
              className="w-7 h-7 rounded-[7px] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Main Content Slot */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">{renderContent(activeTab)}</div>
    </section>
  );

  if (isDrawerMode) {
    // 极窄视口抽屉模式：不铺全屏阻断遮罩，避免吞掉外部点击；由面板自带 × 或 Esc 关闭
    return (
      <div
        data-testid="right-panel-drawer-shell"
        className="fixed top-0 right-0 bottom-0 z-40 flex"
      >
        {panelBody}
      </div>
    );
  }

  return panelBody;
}
