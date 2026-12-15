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
  Wallet,
} from 'lucide-react';
import {
  useBudgetStore,
  useEvidenceStore,
  useGoalsStore,
  useInboxStore,
  useRunsStore,
  useSettingsStore,
  useUiStore,
  usePlatformStores,
} from '../../stores';
import { ModuleId, SystemStateMode } from '../../types/platform';
import { CustomSelect } from '../common/CustomSelect';
import { buildInboxSummary, selectPendingDecisionItems } from '../../utils/soloCompanyHelpers';
import { getBudgetState } from '../../utils/workbenchHelpers';
import { budgetApi, type BudgetStatusDto } from '../../services/api/budgetApi';
import type { RealApiError } from '../../services/api/http';
import {
  isHighRiskApproval,
  type ApprovalDetail,
} from '../../services/api/approvalsApi';
import { sseClient } from '../../services/sseClient';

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

interface TopDecisionRow {
  key: string;
  categoryKey: string;
  categoryLabel: string;
  title: string;
  subtitle: string;
  requesterOrOwner: string;
  badgeText: string;
  approval?: ApprovalDetail;
  canQuickDecide: boolean;
  highRisk: boolean;
  targetModule: ModuleId;
  targetId: string;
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
    setActiveApprovalId,
    handleApprovalAction,
    notifications,
    markAllNotificationsRead,
    handleNotificationClick,
    inboxItems,
    refreshInbox,
    refreshNotifications,
  } = useInboxStore((s) => ({
    approvals: s.approvals,
    setActiveApprovalId: s.setActiveApprovalId,
    handleApprovalAction: s.handleApprovalAction,
    notifications: s.notifications,
    markAllNotificationsRead: s.markAllNotificationsRead,
    handleNotificationClick: s.handleNotificationClick,
    inboxItems: s.inboxItems,
    refreshInbox: s.refreshInbox,
    refreshNotifications: s.refreshNotifications,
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
  const {
    budgetStore: budgetApiBacked,
    inboxStore: inboxApiBacked,
  } = usePlatformStores().apiBackedStores;
  const { dailyUsedRmb, dailyBudgetRmb, budgetLevel, applyBudgetSnapshot } = useBudgetStore((s) => ({
    dailyUsedRmb: s.dailyUsedRmb,
    dailyBudgetRmb: s.dailyBudgetRmb,
    budgetLevel: s.budgetLevel,
    applyBudgetSnapshot: s.applyBudgetSnapshot,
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
  const [budgetPopoverOpen, setBudgetPopoverOpen] = useState(false);
  const [budgetDetails, setBudgetDetails] = useState<BudgetStatusDto | null>(null);
  const [budgetDetailsLoading, setBudgetDetailsLoading] = useState(false);
  const [reconnectAttempt, setReconnectAttempt] = useState(() => sseClient.getReconnectAttempt());
  const decisionRef = useRef<HTMLDivElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);
  const budgetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (decisionRef.current && !decisionRef.current.contains(e.target as Node)) {
        setDecisionPopoverOpen(false);
      }
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifPopoverOpen(false);
      }
      if (budgetRef.current && !budgetRef.current.contains(e.target as Node)) {
        setBudgetPopoverOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDecisionPopoverOpen(false);
        setNotifPopoverOpen(false);
        setBudgetPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onEsc);
    };
  }, []);

  useEffect(() => {
    if (!isRealDataMode) return;
    const updateReconnectAttempt = () => setReconnectAttempt(sseClient.getReconnectAttempt());
    updateReconnectAttempt();
    const timer = window.setInterval(updateReconnectAttempt, 1000);
    return () => window.clearInterval(timer);
  }, [isRealDataMode]);

  useEffect(() => {
    if (!inboxApiBacked) return;
    void refreshInbox();
    void refreshNotifications();
  }, [inboxApiBacked, refreshInbox, refreshNotifications]);

  useEffect(() => {
    if (!inboxApiBacked) return;
    void refreshInbox();
  }, [inboxApiBacked, refreshInbox, approvals, runs, tasks, workflows, evidenceFiles]);

  const inboxSummary = buildInboxSummary({
    approvals,
    runs,
    tasks,
    workflows,
    evidenceFiles,
  });
  const pendingDecisions = inboxApiBacked ? inboxItems.length : inboxSummary.totalActionableCount;
  const decisionRows: TopDecisionRow[] = inboxApiBacked
    ? inboxItems.map((item) => {
        const approval = item.approvalId
          ? (approvals.find((a) => a.id === item.approvalId) as ApprovalDetail | undefined)
          : undefined;
        const highRisk =
          item.riskLevel === 'high' || (approval ? isHighRiskApproval(approval) : false);
        return {
          key: item.key,
          categoryKey: item.category,
          categoryLabel:
            item.kind === 'approval'
              ? highRisk
                ? '高风险审批'
                : '待审批'
              : item.kind === 'run_intervention'
              ? '待人工干预'
              : item.kind === 'run_resume'
              ? '被中断的运行'
              : item.kind === 'blocked_task'
              ? item.blockKind === 'dependency'
                ? '依赖阻塞'
                : '阻塞需审批'
              : '存证待归档',
          title: item.title,
          subtitle: item.gateMessage || item.subtitle,
          requesterOrOwner: item.requester,
          badgeText:
            item.kind === 'approval' ? (highRisk ? '高风险' : '普通') : item.blockKind ?? item.status,
          approval,
          canQuickDecide:
            item.kind === 'approval' &&
            item.canQuickDecide &&
            !highRisk &&
            Boolean(approval),
          highRisk,
          targetModule: item.targetModule,
          targetId: item.targetId,
        };
      })
    : selectPendingDecisionItems(inboxSummary).map((item) => ({
        key: item.key,
        categoryKey: item.category,
        categoryLabel: item.categoryLabel,
        title: item.title,
        subtitle: item.subtitle,
        requesterOrOwner: item.requesterOrOwner,
        badgeText: item.badgeText,
        approval: item.approval as ApprovalDetail | undefined,
        canQuickDecide: Boolean(item.approval),
        highRisk: false,
        targetModule: item.targetModule,
        targetId: item.targetId,
      }));
  const unreadNotifs = notifications.filter((n) => n.unread).length;
  const budgetState = getBudgetState(dailyUsedRmb, dailyBudgetRmb);
  const effectiveBudgetLevel = budgetDetails?.level ?? budgetLevel;
  const effectiveBudgetLimit = budgetDetails ? budgetDetails.dailyBudgetRmb : dailyBudgetRmb;
  const effectiveBudgetUsed = budgetDetails?.usedRmb ?? dailyUsedRmb;
  const effectiveBudgetRatio =
    budgetDetails
      ? budgetDetails.ratio
      : effectiveBudgetLimit != null && effectiveBudgetLimit > 0
      ? effectiveBudgetUsed / effectiveBudgetLimit
      : null;
  const effectiveBudgetPct =
    effectiveBudgetRatio == null ? 0 : Math.min(999, Math.round(effectiveBudgetRatio * 100));

  const openBudgetDetails = async () => {
    const nextOpen = !budgetPopoverOpen;
    setBudgetPopoverOpen(nextOpen);
    if (!nextOpen) return;
    if (!budgetApiBacked) {
      setBudgetDetails(null);
      return;
    }
    setBudgetDetailsLoading(true);
    try {
      const status = await budgetApi.getBudget();
      setBudgetDetails(status);
      applyBudgetSnapshot(status.usedRmb, status.dailyBudgetRmb);
    } catch (err) {
      const e = err as RealApiError;
      addToast('读取预算明细失败', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
    } finally {
      setBudgetDetailsLoading(false);
    }
  };

  const budgetPillClass =
    effectiveBudgetLevel === 'paused'
      ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger)] border border-[var(--color-danger)]/25'
      : effectiveBudgetLevel === 'warning'
      ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning)] border border-[var(--color-warning)]/25'
      : 'border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)]';

  const budgetPillLabel =
    effectiveBudgetLevel === 'unset'
      ? '未设置预算'
      : effectiveBudgetLevel === 'paused'
      ? `已暂停 · ¥${effectiveBudgetUsed.toFixed(2)} / ¥${effectiveBudgetLimit?.toFixed(2)}`
      : effectiveBudgetLevel === 'warning'
      ? `预警 · ¥${effectiveBudgetUsed.toFixed(2)} / ¥${effectiveBudgetLimit?.toFixed(2)}`
      : `今日 ¥${effectiveBudgetUsed.toFixed(2)} / ¥${effectiveBudgetLimit?.toFixed(2)}`;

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

          {(isRealDataMode || budgetState.showPill) && (
            <div className="relative" ref={budgetRef}>
              <button
                type="button"
                onClick={() => void openBudgetDetails()}
                data-testid={isRealDataMode ? 'topbar-budget-status' : 'topbar-budget-pill'}
                data-budget-level={effectiveBudgetLevel}
                aria-haspopup="dialog"
                aria-expanded={budgetPopoverOpen}
                title="查看今日预算明细"
                className={`h-7 px-2.5 rounded-[7px] text-[12px] font-medium flex items-center gap-1.5 cursor-pointer tabular-nums whitespace-nowrap ${
                  isRealDataMode ? budgetPillClass : budgetState.isPaused ? budgetPillClass : 'bg-[var(--color-warning-bg)] text-[var(--color-warning)] border border-[var(--color-warning)]/25'
                }`}
              >
                {effectiveBudgetLevel === 'warning' || effectiveBudgetLevel === 'paused' ? (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Wallet className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>
                  {isRealDataMode
                    ? budgetPillLabel
                    : budgetState.isPaused
                    ? '已暂停'
                    : `预算 ${budgetState.pct}%`}
                </span>
              </button>

              {budgetPopoverOpen && (
                <div
                  role="dialog"
                  aria-label="今日预算明细"
                  data-testid="topbar-budget-details"
                  className="absolute right-0 top-full mt-1.5 w-[300px] max-w-[90vw] rounded-[12px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-xl z-50 overflow-hidden whitespace-normal"
                >
                  <div className="px-3.5 py-2.5 border-b border-[var(--color-border)] flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-[var(--color-text)]">
                      今日预算明细
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded-[5px] text-[10.5px] font-medium ${
                        effectiveBudgetLevel === 'paused'
                          ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
                          : effectiveBudgetLevel === 'warning'
                          ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning)]'
                          : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]'
                      }`}
                    >
                      {effectiveBudgetLevel === 'unset'
                        ? '不限额'
                        : effectiveBudgetLevel === 'ok'
                        ? '正常'
                        : effectiveBudgetLevel === 'warning'
                        ? '预警'
                        : '已暂停'}
                    </span>
                  </div>

                  <div className="px-3.5 py-3 space-y-3">
                    {budgetDetailsLoading && (
                      <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--color-text-secondary)]">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>正在读取最新预算状态…</span>
                      </div>
                    )}

                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[11.5px] text-[var(--color-text-secondary)]">
                        今日已用
                      </span>
                      <span
                        data-testid="topbar-budget-used"
                        className="text-[16px] font-semibold font-mono tabular-nums text-[var(--color-text)]"
                      >
                        ¥{effectiveBudgetUsed.toFixed(2)}
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="text-[var(--color-text-secondary)]">每日上限</span>
                        <span
                          data-testid="topbar-budget-limit"
                          className="font-mono tabular-nums text-[var(--color-text)]"
                        >
                          {effectiveBudgetLimit == null
                            ? '不设上限'
                            : `¥${effectiveBudgetLimit.toFixed(2)}`}
                        </span>
                      </div>
                      {effectiveBudgetLimit != null && (
                        <div className="h-1.5 rounded-full bg-[var(--color-surface-muted)] overflow-hidden">
                          <div
                            data-testid="topbar-budget-progress"
                            className={`h-full rounded-full ${
                              effectiveBudgetLevel === 'paused'
                                ? 'bg-[var(--color-danger)]'
                                : effectiveBudgetLevel === 'warning'
                                ? 'bg-[var(--color-warning)]'
                                : 'bg-[var(--color-text-secondary)]'
                            }`}
                            style={{ width: `${Math.min(100, effectiveBudgetPct)}%` }}
                          />
                        </div>
                      )}
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="text-[var(--color-text-secondary)]">
                          {effectiveBudgetLimit == null
                            ? '拦截状态'
                            : effectiveBudgetUsed > effectiveBudgetLimit
                            ? '已超出'
                            : '剩余'}
                        </span>
                        <span
                          data-testid="topbar-budget-remaining"
                          className={`font-mono tabular-nums ${
                            effectiveBudgetLevel === 'paused'
                              ? 'text-[var(--color-danger)]'
                              : 'text-[var(--color-text)]'
                          }`}
                        >
                          {effectiveBudgetLimit == null
                            ? '不拦截'
                            : `¥${Math.abs(effectiveBudgetLimit - effectiveBudgetUsed).toFixed(2)}`}
                        </span>
                      </div>
                    </div>

                    {budgetDetails?.unpricedRecords ? (
                      <div className="px-2.5 py-2 rounded-[7px] bg-[var(--color-warning-bg)] text-[11px] text-[var(--color-warning)] leading-snug">
                        {budgetDetails.unpricedRecords} 条用量未匹配价格，暂按 ¥0 计入
                      </div>
                    ) : null}

                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-[10.5px] font-mono text-[var(--color-text-muted)]">
                        {budgetDetails?.localDate ?? '按本机时区每日重置'}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setBudgetPopoverOpen(false);
                          navigateToEntity('settings', 'preferences');
                        }}
                        className="h-7 px-2.5 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[11.5px] font-medium text-[var(--color-text)] flex items-center gap-1 cursor-pointer"
                      >
                        <span>调整预算</span>
                        <ArrowUpRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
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
              onClick={() => {
                const next = !decisionPopoverOpen;
                setDecisionPopoverOpen(next);
                if (next && inboxApiBacked) void refreshInbox();
              }}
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

            {decisionPopoverOpen && (
              <div
                data-testid="decisions-popover"
                className="absolute right-0 top-full mt-1.5 w-[356px] max-w-[90vw] rounded-[12px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-xl z-50 overflow-hidden whitespace-normal"
              >
                <div className="px-3.5 py-2.5 border-b border-[var(--color-border)] flex items-center justify-between">
                  <span
                    data-testid="decisions-popover-title"
                    className="text-[12.5px] font-semibold text-[var(--color-text)]"
                  >
                    待我决策事项 ({decisionRows.length})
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
                  {decisionRows.map((row) => {
                    if (row.approval) {
                      return (
                        <div
                          key={row.key}
                          data-testid="decisions-popover-item"
                          data-decision-category={row.categoryKey}
                          className="p-3 space-y-2 hover:bg-[var(--color-surface-hover)]/60"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-[12.5px] font-medium text-[var(--color-text)] truncate">
                                {row.title}
                              </div>
                              <div className="text-[11.5px] text-[var(--color-text-secondary)] line-clamp-1 mt-0.5">
                                {row.subtitle}
                              </div>
                            </div>
                            <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--color-warning-bg)] text-[var(--color-warning)] shrink-0 whitespace-nowrap">
                              {row.badgeText}
                            </span>
                          </div>
                          <div className="flex items-center justify-end gap-1.5">
                            {row.canQuickDecide ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleApprovalAction(row.approval!.id, '已拒绝')}
                                  className="h-6 px-2 rounded-[5px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[11px] text-[var(--color-danger)] flex items-center gap-1 cursor-pointer"
                                >
                                  <X className="w-3 h-3" />
                                  <span>拒绝</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleApprovalAction(row.approval!.id, '已批准')}
                                  className="h-6 px-2.5 rounded-[5px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                                >
                                  <Check className="w-3 h-3" />
                                  <span>批准</span>
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveApprovalId(row.approval!.id);
                                  setDecisionPopoverOpen(false);
                                  setActiveModule('inbox');
                                }}
                                className="h-6 px-2.5 rounded-[5px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[11px] font-medium text-[var(--color-text)] flex items-center gap-1 cursor-pointer"
                              >
                                <span>查看详情</span>
                                <ChevronRight className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <button
                        key={row.key}
                        type="button"
                        data-testid="decisions-popover-item"
                        data-decision-category={row.categoryKey}
                        onClick={() => {
                          setDecisionPopoverOpen(false);
                          if (row.targetModule === 'inbox') {
                            setActiveApprovalId(row.targetId);
                          }
                          navigateToEntity(row.targetModule, row.targetId);
                        }}
                        className="w-full p-3 text-left hover:bg-[var(--color-surface-hover)] flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] shrink-0 whitespace-nowrap">
                              {row.categoryLabel}
                            </span>
                            <span className="text-[12.5px] font-medium text-[var(--color-text)] truncate">
                              {row.title}
                            </span>
                          </div>
                          <div className="text-[11px] text-[var(--color-text-secondary)] truncate mt-0.5">
                            {row.requesterOrOwner} · {row.subtitle}
                          </div>
                        </div>
                        <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)] shrink-0" />
                      </button>
                    );
                  })}

                  {decisionRows.length === 0 && (
                    <div className="p-6 text-center text-[12px] text-[var(--color-text-secondary)]">
                      当前没有待处理审批或阻塞项
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Notification Bell Popover */}
          <div className="relative" ref={notifRef}>
            <button
              type="button"
              onClick={() => {
                const next = !notifPopoverOpen;
                setNotifPopoverOpen(next);
                if (next && inboxApiBacked) void refreshNotifications();
              }}
              title="通知"
              aria-label="通知"
              data-testid="topbar-notifications-btn"
              className="relative h-8 w-8 rounded-[8px] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
            >
              <Bell className="w-4 h-4" />
              {unreadNotifs > 0 && (
                <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--color-danger)]" />
              )}
            </button>

            {notifPopoverOpen && (
              <div
                data-testid="notifications-popover"
                className="absolute right-0 top-full mt-1.5 w-[310px] max-w-[90vw] rounded-[12px] bg-[var(--color-surface-elevated)] border border-[var(--color-border)] shadow-xl z-50 overflow-hidden whitespace-normal"
              >
                <div className="px-3.5 py-2.5 border-b border-[var(--color-border)] flex items-center justify-between">
                  <span className="text-[12.5px] font-semibold text-[var(--color-text)]">通知中心</span>
                  <button
                    type="button"
                    data-testid="notifications-read-all"
                    onClick={() => markAllNotificationsRead()}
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
                      data-testid="notification-item"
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
                  {notifications.length === 0 && (
                    <div className="p-6 text-center text-[12px] text-[var(--color-text-secondary)]">
                      暂无通知
                    </div>
                  )}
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

      {isRealDataMode && reconnectAttempt > 0 && (
        <div
          role="status"
          data-testid="sse-reconnect-banner"
          className="px-5 py-2 bg-[var(--color-warning-bg)] border-b border-[var(--color-border)] flex items-center gap-2 text-[12px] text-[var(--color-warning)]"
        >
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>
            本地事件流连接已断开，正在第 {reconnectAttempt} 次重连；期间界面数据可能不是最新。
          </span>
        </div>
      )}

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
