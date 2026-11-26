import React, { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { ProjectTopBar, SystemStateViewport } from './ProjectTopBar';
import { useUiStore } from '../../stores';

export interface PageShellProps {
  title?: string;
  topBarLeft?: React.ReactNode;
  topBarRight?: React.ReactNode;
  leftSidebar?: React.ReactNode;
  leftWidthClass?: string;
  /** 可选受控桌面左栏开关（用于右侧面板并排优先自动折叠左栏） */
  leftSidebarOpen?: boolean;
  /** 用户手动点击顶栏折叠/展开按钮时触发 */
  onLeftSidebarOpenChange?: (nextOpen: boolean) => void;
  rightPanel?: React.ReactNode;
  rightPanelOpen?: boolean;
  onToggleRightPanel?: () => void;
  rightPanelTitle?: string;
  children: React.ReactNode;
}

/**
 * 统一三栏页面骨架（AppShell / PageShell）：
 * - 左侧可折叠列表栏（240–280px，移动端自动收进抽屉）
 * - 顶部 48px 单行顶栏（ProjectTopBar）
 * - 中央主内容区（min-w-0 防溢出）
 * - 右侧可选详情抽屉（默认收起，点击行或切换按钮再展开）
 */
export const PageShell: React.FC<PageShellProps> = ({
  title,
  topBarLeft,
  topBarRight,
  leftSidebar,
  leftWidthClass = 'w-[260px]',
  leftSidebarOpen,
  onLeftSidebarOpenChange,
  rightPanel,
  rightPanelOpen = false,
  onToggleRightPanel,
  rightPanelTitle = '详情',
  children,
}) => {
  const systemStateMode = useUiStore((s) => s.systemStateMode);
  const [internalDesktopSidebarOpen, setInternalDesktopSidebarOpen] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const effectiveDesktopSidebarOpen =
    typeof leftSidebarOpen === 'boolean' ? leftSidebarOpen : internalDesktopSidebarOpen;

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileSidebarOpen(false);
        if (rightPanelOpen && onToggleRightPanel) {
          onToggleRightPanel();
        }
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [rightPanelOpen, onToggleRightPanel]);

  const handleToggleSidebar = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setMobileSidebarOpen((o) => !o);
    } else {
      const next = !effectiveDesktopSidebarOpen;
      if (onLeftSidebarOpenChange) {
        onLeftSidebarOpenChange(next);
      } else {
        setInternalDesktopSidebarOpen(next);
      }
    }
  };

  return (
    <div
      data-page-shell-root="true"
      data-left-sidebar-open={effectiveDesktopSidebarOpen ? 'true' : 'false'}
      className="flex-1 flex h-screen min-w-0 overflow-hidden bg-[var(--color-surface)] relative"
    >
      {/* Desktop Collapsible Left Sidebar */}
      {leftSidebar && effectiveDesktopSidebarOpen && (
        <aside
          data-testid="page-left-sidebar"
          className={`hidden md:flex ${leftWidthClass} shrink-0 h-full border-r border-[var(--color-border)] bg-[var(--color-panel)] flex-col overflow-hidden`}
        >
          {leftSidebar}
        </aside>
      )}

      {/* Mobile Slide-Over Left Sidebar Drawer */}
      {leftSidebar && mobileSidebarOpen && (
        <div
          className="fixed inset-0 z-40 md:hidden flex"
          onClick={() => setMobileSidebarOpen(false)}
        >
          <div className="fixed inset-0 bg-black/35" />
          <aside
            onClick={(e) => e.stopPropagation()}
            className="relative w-[272px] max-w-[82vw] h-full bg-[var(--color-panel)] border-r border-[var(--color-border)] flex flex-col shadow-xl z-10"
          >
            <div className="h-12 px-3 border-b border-[var(--color-border)] flex items-center justify-between shrink-0">
              <span className="text-[13px] font-semibold text-[var(--color-text)]">
                {title || '导航列表'}
              </span>
              <button
                type="button"
                onClick={() => setMobileSidebarOpen(false)}
                aria-label="关闭侧栏"
                className="w-7 h-7 rounded-[6px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              {leftSidebar}
            </div>
          </aside>
        </div>
      )}

      {/* Center Column: TopBar + Scrollable Main Content */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden bg-[var(--color-surface)]">
        <ProjectTopBar
          title={title}
          leftSlot={topBarLeft}
          rightSlot={topBarRight}
          onToggleLeftSidebar={leftSidebar ? handleToggleSidebar : undefined}
          leftSidebarOpen={effectiveDesktopSidebarOpen}
          showRightToggle={Boolean(rightPanel)}
          rightPanelOpen={rightPanelOpen}
          onToggleRightPanel={onToggleRightPanel}
        />

        {systemStateMode !== 'normal' && systemStateMode !== 'service_unavailable' ? (
          <SystemStateViewport />
        ) : (
          <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden">
            <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
              {children}
            </main>

            {/* Optional Right Inspector Panel (collapsed by default) */}
            {rightPanel && rightPanelOpen && (
              <>
                <aside className="hidden lg:flex w-[320px] xl:w-[348px] shrink-0 h-full border-l border-[var(--color-border)] bg-[var(--color-panel)] flex-col overflow-hidden">
                  {rightPanel}
                </aside>

                {/* Mobile/Tablet overlay drawer for right inspector */}
                <div
                  className="fixed inset-0 z-40 lg:hidden flex justify-end"
                  onClick={onToggleRightPanel}
                >
                  <div className="fixed inset-0 bg-black/30" />
                  <aside
                    onClick={(e) => e.stopPropagation()}
                    className="relative w-[320px] max-w-[90vw] h-full bg-[var(--color-panel)] border-l border-[var(--color-border)] flex flex-col shadow-xl z-10"
                  >
                    <div className="h-12 px-4 border-b border-[var(--color-border)] flex items-center justify-between shrink-0">
                      <span className="text-[13px] font-semibold text-[var(--color-text)]">
                        {rightPanelTitle}
                      </span>
                      {onToggleRightPanel && (
                        <button
                          type="button"
                          onClick={onToggleRightPanel}
                          aria-label="关闭详情面板"
                          className="w-7 h-7 rounded-[6px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    <div className="flex-1 min-h-0 overflow-y-auto">{rightPanel}</div>
                  </aside>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
