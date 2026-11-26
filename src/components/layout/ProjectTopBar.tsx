import React, { useState, useEffect, useRef } from 'react';
import {
  Bell,
  ShieldAlert,
  AlertCircle,
  ChevronRight,
  WifiOff,
  Lock,
  FileText,
  Loader2,
  PanelLeft,
  PanelRight,
  Check,
  X,
  ArrowUpRight,
} from 'lucide-react';
import {
  useBudgetStore,
  useEvidenceStore,
  useGoalsStore,
  useInboxStore,
  useRunsStore,
  useSettingsStore,
  useUiStore,
} from '../../stores';
import { ModuleId, SystemStateMode } from '../../types/platform';
import { CustomSelect } from '../common/CustomSelect';
import { buildInboxSummary, selectPendingDecisionItems } from '../../utils/soloCompanyHelpers';
import { getBudgetState } from '../../utils/workbenchHelpers';

const MODULE_TITLES: Record<ModuleId, string> = {
  chat: '对话',
  tasks: '任务',
  runs: '运行',
  files: '存证',
  workflows: '编排',
  settings: '设置',
  inbox: '待我决策',
  agents: 'Agent 接入',
};

export interface ProjectTopBarProps {
  title?: string;
  leftSlot?: React.ReactNode;
  rightSlot?: React.ReactNode;
  onToggleLeftSidebar?: () => void;
  leftSidebarOpen?: boolean;
  showRightToggle?: boolean;
  rightPanelOpen?: boolean;
  onToggleRightPanel?: () => void;
}

export const ProjectTopBar: React.FC<ProjectTopBarProps> = ({
  title,
  leftSlot,
  rightSlot,
  onToggleLeftSidebar,
  showRightToggle = false,
  rightPanelOpen = false,
  onToggleRightPanel,
}) => {
  const {
    approvals,
    handleApprovalAction,
    notifications,
    markAllNotificationsRead,
    handleNotificationClick,
  } = useInboxStore((s) => ({
    approvals: s.approvals,
    handleApprovalAction: s.handleApprovalAction,
    notifications: s.notifications,
    markAllNotificationsRead: s.markAllNotificationsRead,
    handleNotificationClick: s.handleNotificationClick,
  }));
  const { runs, workflows } = useRunsStore((s) => ({
    runs: s.runs,
    workflows: s.workflows,
  }));
  const tasks = useGoalsStore((s) => s.tasks);
  const evidenceFiles = useEvidenceStore((s) => s.evidenceFiles);
  const { devSpecsVisible, isRealDataMode } = useSettingsStore((s) => ({
    devSpecsVisible: s.devSpecsVisible,
    isRealDataMode: s.isRealDataMode,
  }));
  const { dailyUsedRmb, dailyBudgetRmb } = useBudgetStore((s) => ({
    dailyUsedRmb: s.dailyUsedRmb,
    dailyBudgetRmb: s.dailyBudgetRmb,
  }));
  const {
    activeModule,
    navigateToEntity,
    setActiveModule,
    systemStateMode,
    setSystemStateMode,
    addToast,
  } = useUiStore((s) => ({
    activeModule: s.activeModule,
    navigateToEntity: s.navigateToEntity,
    setActiveModule: s.setActiveModule,
    systemStateMode: s.systemStateMode,
    setSystemStateMode: s.setSystemStateMode,
    addToast: s.addToast,
  }));

  const [decisionPopoverOpen, setDecisionPopoverOpen] = useState(false);
  const [notifPopoverOpen, setNotifPopoverOpen] = useState(false);
  const decisionRef = useRef<HTMLDivElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (decisionRef.current && !decisionRef.current.contains(e.target as Node)) {
        setDecisionPopoverOpen(false);
      }
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifPopoverOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDecisionPopoverOpen(false);
        setNotifPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onEsc);
    };
  }, []);

  const inboxSummary = buildInboxSummary({
    approvals,
    runs,
    tasks,
    workflows,
    evidenceFiles,
  });
  const pendingDecisions = inboxSummary.totalActionableCount;
  const unreadNotifs = notifications.filter((n) => n.unread).length;
  const budgetState = getBudgetState(dailyUsedRmb, dailyBudgetRmb);

  const resolvedTitle = title !== undefined ? title : MODULE_TITLES[activeModule] || '工作台';

  return (
    <div className="shrink-0">
      <header className="h-12 px-4 md:px-5 border-b border-[var(--color-border)] bg-[var(--color-surface)] flex items-center justify-between gap-2 text-[13px] select-none whitespace-nowrap">
        {/* Left: Sidebar Toggle + Module Title / Custom Slot */}
        <div className="flex items-center gap-2.5 min-w-0">
          {onToggleLeftSidebar && (
            <button
              type="button"
              onClick={onToggleLeftSidebar}
              title="展开或收起侧栏"
              aria-label="展开或收起侧栏"
              className="h-8 w-8 rounded-[8px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer shrink-0"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
          )}
          {leftSlot ? (
            <div className="flex items-center gap-2 min-w-0">{leftSlot}</div>
          ) : resolvedTitle ? (
            <h1 className="text-[14px] font-semibold text-[var(--color-text)] truncate">
              {resolvedTitle}
            </h1>
          ) : null}
        </div>

        {/* Right: Conditional Budget (>=80% only), Decision Popover, Notifs, Right Inspector Toggle */}
        <div className="flex items-center gap-2 shrink-0">
          {rightSlot}

          {isRealDataMode && (
            <button
              type="button"
              onClick={() => navigateToEntity('settings', 'preferences')}
              data-testid="topbar-budget-status"
              title="查看日预算设置"
              className={`h-7 px-2.5 rounded-[7px] text-[12px] font-medium flex items-center gap-1.5 cursor-pointer tabular-nums whitespace-nowrap ${
                budgetState.isPaused
                  ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger)] border border-[var(--color-danger)]/25'
                  : budgetState.pct >= 80
                  ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning)] border border-[var(--color-warning)]/25'
                  : 'border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)]'
              }`}
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>
                {dailyBudgetRmb == null
                  ? '未设置预算'
                  : `预算 ¥${dailyBudgetRmb.toFixed(0)} · 已用 ¥${dailyUsedRmb.toFixed(2)}`}
              </span>
            </button>
          )}

          {!isRealDataMode && budgetState.showPill && (
            <button
              type="button"
              onClick={() => navigateToEntity('settings', 'preferences')}
              data-testid="topbar-budget-pill"
              title="查看日预算设置与消耗明细"
              className={`h-7 px-2.5 rounded-[7px] text-[12px] font-medium flex items-center gap-1.5 cursor-pointer tabular-nums whitespace-nowrap ${
                budgetState.isPaused
                  ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger)] border border-[var(--color-danger)]/25'
                  : 'bg-[var(--color-warning-bg)] text-[var(--color-warning)] border border-[var(--color-warning)]/25'
              }`}
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{budgetState.isPaused ? '已暂停' : `预算 ${budgetState.pct}%`}</span>
            </button>
          )}

          {devSpecsVisible && (
            <div className="hidden lg:flex items-center gap-1.5">
              <CustomSelect
                ariaLabel="系统状态规范演示"
                size="xs"
                align="right"
                value={systemStateMode}
                options={[
                  { value: 'normal', label: '状态: 正常' },
                  { value: 'service_unavailable', label: '演示: 服务受限' },
                  { value: 'empty', label: '演示: 空状态' },
                  { value: 'loading', label: '演示: 加载骨架' },
                  { value: 'error', label: '演示: 错误重试' },
                  { value: 'offline', label: '演示: 离线模式' },
                  { value: 'forbidden', label: '演示: 权限受限' },
                ]}
                onChange={(val) => setSystemStateMode(val as SystemStateMode)}
              />
              <button
                type="button"
                onClick={() => navigateToEntity('settings', 'api-contracts')}
                className="h-7 px-2 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] text-[var(--color-text-secondary)] flex items-center gap-1 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>API 契约</span>
              </button>
            </div>
          )}

          {/* Decision Popover */}
          <div className="relative" ref={decisionRef}>
            <button
              type="button"
              onClick={() => setDecisionPopoverOpen((o) => !o)}
              data-testid="topbar-decisions-btn"
              className={`h-7 px-2.5 rounded-[7px] text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                pendingDecisions > 0
                  ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning)] hover:opacity-90'
                  : 'border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              <span>待我决策</span>
              <span className="font-mono font-semibold">{pendingDecisions}</span>
            </button>

            {decisionPopoverOpen && (() => {
              const decisionItems = selectPendingDecisionItems(inboxSummary);
              return (
                <div
                  data-testid="decisions-popover"
                  className="absolute right-0 top-full mt-1.5 w-[356px] max-w-[90vw] rounded-[12px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-xl z-50 overflow-hidden whitespace-normal"
                >
                  <div className="px-3.5 py-2.5 border-b border-[var(--color-border)] flex items-center justify-between">
                    <span
                      data-testid="decisions-popover-title"
                      className="text-[12.5px] font-semibold text-[var(--color-text)]"
                    >
                      待我决策事项 ({decisionItems.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setDecisionPopoverOpen(false);
                        setActiveModule('inbox');
                      }}
                      className="text-[11.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] flex items-center gap-0.5 cursor-pointer"
                    >
                      <span>打开全部收件箱</span>
                      <ArrowUpRight className="w-3 h-3" />
                    </button>
                  </div>

                  <div className="max-h-[480px] overflow-y-auto divide-y divide-[var(--color-border)]">
                    {decisionItems.map((item) => {
                      if (item.category === 'approval' && item.approval) {
                        const app = item.approval;
                        return (
                          <div
                            key={item.key}
                            data-testid="decisions-popover-item"
                            data-decision-category={item.category}
                            className="p-3 space-y-2 hover:bg-[var(--color-surface-hover)]/60"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-[12.5px] font-medium text-[var(--color-text)] truncate">
                                  {item.title}
                                </div>
                                <div className="text-[11.5px] text-[var(--color-text-secondary)] line-clamp-1 mt-0.5">
                                  {item.subtitle}
                                </div>
                              </div>
                              <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--color-warning-bg)] text-[var(--color-warning)] shrink-0 whitespace-nowrap">
                                {item.badgeText}
                              </span>
                            </div>
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleApprovalAction(app.id, '已拒绝')}
                                className="h-6 px-2 rounded-[5px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[11px] text-[var(--color-danger)] flex items-center gap-1 cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                                <span>拒绝</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleApprovalAction(app.id, '已批准')}
                                className="h-6 px-2.5 rounded-[5px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                <span>批准</span>
                              </button>
                            </div>
                          </div>
                        );
                      }

                      return (
                        <button
                          key={item.key}
                          type="button"
                          data-testid="decisions-popover-item"
                          data-decision-category={item.category}
                          onClick={() => {
                            setDecisionPopoverOpen(false);
                            navigateToEntity(item.targetModule, item.targetId);
                          }}
                          className="w-full p-3 text-left hover:bg-[var(--color-surface-hover)] flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] shrink-0 whitespace-nowrap">
                                {item.categoryLabel}
                              </span>
                              <span className="text-[12.5px] font-medium text-[var(--color-text)] truncate">
                                {item.title}
                              </span>
                            </div>
                            <div className="text-[11px] text-[var(--color-text-secondary)] truncate mt-0.5">
                              {item.requesterOrOwner} · {item.subtitle}
                            </div>
                          </div>
                          <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)] shrink-0" />
                        </button>
                      );
                    })}

                    {decisionItems.length === 0 && (
                      <div className="p-6 text-center text-[12px] text-[var(--color-text-secondary)]">
                        当前没有待处理审批或阻塞项
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Notification Bell Popover */}
          <div className="relative" ref={notifRef}>
            <button
              type="button"
              onClick={() => setNotifPopoverOpen((o) => !o)}
              title="通知"
              aria-label="通知"
              className="relative h-8 w-8 rounded-[8px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
            >
              <Bell className="w-4 h-4" />
              {unreadNotifs > 0 && (
                <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--color-danger)]" />
              )}
            </button>

            {notifPopoverOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-[310px] max-w-[90vw] rounded-[12px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-xl z-50 overflow-hidden whitespace-normal">
                <div className="px-3.5 py-2.5 border-b border-[var(--color-border)] flex items-center justify-between">
                  <span className="text-[12.5px] font-semibold text-[var(--color-text)]">通知中心</span>
                  <button
                    type="button"
                    onClick={markAllNotificationsRead}
                    className="text-[11px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
                  >
                    全部已读
                  </button>
                </div>
                <div className="max-h-[260px] overflow-y-auto divide-y divide-[var(--color-border)]">
                  {notifications.slice(0, 5).map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => {
                        setNotifPopoverOpen(false);
                        handleNotificationClick(n);
                      }}
                      className="w-full p-3 text-left hover:bg-[var(--color-surface-hover)] cursor-pointer flex items-start gap-2"
                    >
                      {n.unread && (
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-warning)] mt-1.5 shrink-0" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-[12px] font-medium text-[var(--color-text)] truncate">
                          {n.title}
                        </div>
                        <div className="text-[11px] text-[var(--color-text-secondary)] line-clamp-1 mt-0.5">
                          {n.description}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {showRightToggle && onToggleRightPanel && (
            <button
              type="button"
              onClick={onToggleRightPanel}
              title={rightPanelOpen ? '收起右侧详情' : '展开右侧详情'}
              aria-label="切换右侧详情面板"
              className={`h-8 w-8 rounded-[8px] flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                rightPanelOpen
                  ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
              }`}
            >
              <PanelRight className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Non-blocking System Notification Banner */}
      {systemStateMode === 'service_unavailable' && (
        <div className="px-5 py-2 bg-[var(--color-warning-bg)] border-b border-[var(--color-border)] flex items-center justify-between text-[12.5px]">
          <div className="flex items-center gap-2 text-[var(--color-text)]">
            <AlertCircle className="w-4 h-4 text-[var(--color-warning)] shrink-0" />
            <span>当前模型服务响应受限，已自动启用降级备份通道</span>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigateToEntity('settings', 'models')}
              className="text-[12px] font-medium text-[var(--color-warning)] hover:underline cursor-pointer"
            >
              模型配置
            </button>
            <button
              type="button"
              onClick={() => setSystemStateMode('normal')}
              className="text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
            >
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export const SystemStateViewport: React.FC<{ onReset?: () => void }> = () => {
  const { systemStateMode, setSystemStateMode, addToast } = useUiStore((s) => ({
    systemStateMode: s.systemStateMode,
    setSystemStateMode: s.setSystemStateMode,
    addToast: s.addToast,
  }));

  if (systemStateMode === 'normal' || systemStateMode === 'service_unavailable') {
    return null;
  }

  return (
    <div className="flex-1 flex items-center justify-center p-8 bg-[var(--color-bg)]">
      <div className="w-full max-w-[420px] bg-[var(--color-surface)] border border-[var(--color-border)] rounded-[12px] p-8 flex flex-col items-center text-center">
        {systemStateMode === 'empty' && (
          <>
            <div className="w-11 h-11 rounded-[10px] border border-[var(--color-border)] flex items-center justify-center text-[var(--color-text-secondary)] mb-4 bg-[var(--color-bg)]">
              <FileText className="w-5 h-5" />
            </div>
            <h3 className="text-[15px] font-semibold text-[var(--color-text)] mb-1">
              暂无匹配的数据记录
            </h3>
            <p className="text-[13px] text-[var(--color-text-secondary)] mb-5">
              您可以调整筛选条件，或创建新的项目与运行实例。
            </p>
            <button
              type="button"
              onClick={() => {
                setSystemStateMode('normal');
                addToast('已恢复正常视图');
              }}
              className="px-4 py-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[13px] font-medium text-[var(--color-text)] cursor-pointer"
            >
              恢复正常视图
            </button>
          </>
        )}

        {systemStateMode === 'loading' && (
          <div className="w-full flex flex-col items-center">
            <Loader2 className="w-6 h-6 text-[var(--color-text-secondary)] animate-spin mb-3" />
            <div className="text-[14px] font-medium text-[var(--color-text)] mb-4">
              正在同步沙箱环境与目录索引...
            </div>
            <div className="w-full space-y-2.5 mb-4">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-3.5 w-full rounded bg-[var(--color-surface-muted)] animate-pulse" />
              ))}
            </div>
            <button
              type="button"
              onClick={() => setSystemStateMode('normal')}
              className="text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] cursor-pointer"
            >
              取消并返回
            </button>
          </div>
        )}

        {systemStateMode === 'error' && (
          <>
            <h3 className="text-[15px] font-semibold text-[var(--color-text)] mb-1">
              服务请求异常 (504 Gateway Timeout)
            </h3>
            <p className="text-[13px] text-[var(--color-text-secondary)] mb-5">
              长连接通信超时，请检查本地网络或重新握手。
            </p>
            <button
              type="button"
              onClick={() => {
                setSystemStateMode('normal');
                addToast('已重新建立握手');
              }}
              className="px-5 py-2 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium hover:opacity-90 cursor-pointer"
            >
              立即重试
            </button>
          </>
        )}

        {systemStateMode === 'offline' && (
          <>
            <WifiOff className="w-7 h-7 text-[var(--color-warning)] mb-3" />
            <h3 className="text-[15px] font-semibold text-[var(--color-text)] mb-1">
              当前处于离线模式
            </h3>
            <p className="text-[13px] text-[var(--color-text-secondary)] mb-5">
              网络连接已中断，待恢复后将自动同步本地变更。
            </p>
            <button
              type="button"
              onClick={() => setSystemStateMode('normal')}
              className="px-5 py-2 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium cursor-pointer"
            >
              恢复联网
            </button>
          </>
        )}

        {systemStateMode === 'forbidden' && (
          <>
            <Lock className="w-7 h-7 text-[var(--color-text-secondary)] mb-3" />
            <h3 className="text-[15px] font-semibold text-[var(--color-text)] mb-1">
              暂无访问权限
            </h3>
            <p className="text-[13px] text-[var(--color-text-secondary)] mb-5">
              该资源受权限策略保护，请确认账号或本地目录授权。
            </p>
            <button
              type="button"
              onClick={() => setSystemStateMode('normal')}
              className="px-4 py-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] text-[13px] font-medium cursor-pointer"
            >
              返回工作台
            </button>
          </>
        )}
      </div>
    </div>
  );
};
