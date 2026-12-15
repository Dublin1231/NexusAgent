import React, { useState, useMemo, useEffect } from 'react';
import {
  Inbox,
  ShieldAlert,
  AlertTriangle,
  PlayCircle,
  FileCheck2,
  CheckCircle2,
  XCircle,
  ArrowRight,
  Sparkles,
  Clock,
  GitBranch,
  Terminal,
  Coins,
  Send,
} from 'lucide-react';
import {
  useBudgetStore,
  useEvidenceStore,
  useGoalsStore,
  useInboxStore,
  usePlatformStores,
  useRunsStore,
  useSettingsStore,
  useUiStore,
} from '../../stores';
import { PageShell } from '../layout/PageShell';
import { buildInboxSummary, selectPendingDecisionItems } from '../../utils/soloCompanyHelpers';
import type { ApprovalItem } from '../../types/platform';
import {
  approvalCommandText,
  isCredentialApproval,
  isHighRiskApproval,
  type ApprovalDetail,
} from '../../services/api/approvalsApi';
import { canOfferRunResume, type InboxItem } from '../../services/api/inboxApi';

type InboxFilterTab = 'all' | 'approval' | 'run' | 'task' | 'draft';

/** 运行类审批单（绑定了运行 id）：后端不允许驳回/重新提交 */
const isRunBoundApproval = (approval: Pick<ApprovalItem, 'runId'> | null | undefined): boolean =>
  !!approval && 'runId' in approval && Boolean(approval.runId);

interface UnifiedDecisionItem {
  uid: string;
  rawId: string;
  category: 'approval' | 'run' | 'task' | 'draft_workflow' | 'draft_evidence';
  categoryLabel: string;
  urgency: 'high' | 'medium';
  title: string;
  subtitle: string;
  requesterOrOwner: string;
  timestamp: string;
  badgeText: string;
  riskLevel?: 'high' | 'normal';
  canUnblock?: boolean;
  gateCode?: number | null;
  gateMessage?: string | null;
  blockKind?: InboxItem['blockKind'];
  sourceKind?: InboxItem['kind'];
}

export const InboxModule: React.FC = () => {
  const {
    approvals,
    activeApprovalId,
    handleApprovalAction,
    resubmitApproval,
    inboxItems,
    refreshInbox,
    unblockTask,
    resumePendingRunId,
    resumeRun,
  } = useInboxStore((s) => ({
    approvals: s.approvals,
    activeApprovalId: s.activeApprovalId,
    handleApprovalAction: s.handleApprovalAction,
    resubmitApproval: s.resubmitApproval,
    inboxItems: s.inboxItems,
    refreshInbox: s.refreshInbox,
    unblockTask: s.unblockTask,
    resumePendingRunId: s.resumePendingRunId,
    resumeRun: s.resumeRun,
  }));
  const {
    runs,
    runsLoaded,
    loadRuns,
    refreshRun,
    togglePauseRun,
    sendRunInstruction,
    terminateRun,
    workflows,
    publishWorkflow,
  } =
    useRunsStore((s) => ({
      runs: s.runs,
      runsLoaded: s.runsLoaded,
      loadRuns: s.loadRuns,
      refreshRun: s.refreshRun,
      togglePauseRun: s.togglePauseRun,
      sendRunInstruction: s.sendRunInstruction,
      terminateRun: s.terminateRun,
      workflows: s.workflows,
      publishWorkflow: s.publishWorkflow,
    }));
  const { tasks, resolveBlockerTask, advanceTaskStatus, applyTaskAction } = useGoalsStore((s) => ({
    tasks: s.tasks,
    resolveBlockerTask: s.resolveBlockerTask,
    advanceTaskStatus: s.advanceTaskStatus,
    applyTaskAction: s.applyTaskAction,
  }));
  const { evidenceFiles, verifyEvidence } = useEvidenceStore((s) => ({
    evidenceFiles: s.evidenceFiles,
    verifyEvidence: s.verifyEvidence,
  }));
  const { dailyUsedRmb, dailyBudgetRmb } = useBudgetStore((s) => ({
    dailyUsedRmb: s.dailyUsedRmb,
    dailyBudgetRmb: s.dailyBudgetRmb,
  }));
  const { navigateToEntity, setActiveModule, currentUser } = useUiStore((s) => ({
    navigateToEntity: s.navigateToEntity,
    setActiveModule: s.setActiveModule,
    currentUser: s.currentUser,
  }));
  const isRealDataMode = useSettingsStore((s) => s.isRealDataMode);
  const { inboxStore: inboxApiBacked, runsStore: runsApiBacked } =
    usePlatformStores().apiBackedStores;

  const [filterTab, setFilterTab] = useState<InboxFilterTab>('all');
  const [selectedUid, setSelectedUid] = useState<string>('');
  const [steerInput, setSteerInput] = useState<string>('切换备用 API 密钥并跳过非核心E2E回归，优先完成主链路交付');
  const [expandedCommandApprovalId, setExpandedCommandApprovalId] = useState<string | null>(null);

  const summary = useMemo(
    () =>
      buildInboxSummary({
        approvals,
        runs,
        tasks,
        workflows,
        evidenceFiles,
      }),
    [approvals, runs, tasks, workflows, evidenceFiles]
  );

  const demoItems: UnifiedDecisionItem[] = useMemo(() => {
    return selectPendingDecisionItems(summary).map((item) => ({
      uid:
        item.category === 'workflow'
          ? `draft_workflow:${item.id}`
          : item.category === 'evidence'
          ? `draft_evidence:${item.id}`
          : item.key,
      rawId: item.id,
      category:
        item.category === 'workflow'
          ? 'draft_workflow'
          : item.category === 'evidence'
          ? 'draft_evidence'
          : item.category,
      categoryLabel: item.categoryLabel,
      urgency: item.urgent ? 'high' : 'medium',
      title: item.title,
      subtitle: item.subtitle,
      requesterOrOwner: item.requesterOrOwner,
      timestamp: item.timestamp,
      badgeText: item.badgeText,
    }));
  }, [summary]);

  const realItems: UnifiedDecisionItem[] = useMemo(
    () =>
      inboxItems.map((item) => ({
        uid: item.key,
        rawId: item.id,
        category:
          item.category === 'evidence'
            ? ('draft_evidence' as const)
            : item.category === 'run'
            ? ('run' as const)
            : item.category === 'task'
            ? ('task' as const)
            : ('approval' as const),
        categoryLabel:
          item.kind === 'approval'
            ? item.riskLevel === 'high'
              ? '高风险审批'
              : '待审批'
            : item.kind === 'run_intervention'
            ? '待人工干预运行'
            : item.kind === 'run_resume'
            ? '被中断的运行'
            : item.kind === 'blocked_task'
            ? item.blockKind === 'dependency'
              ? '依赖阻塞'
              : '阻塞需审批'
            : '存证待归档',
        urgency: item.urgent || item.riskLevel === 'high' ? ('high' as const) : ('medium' as const),
        title: item.title,
        subtitle: item.subtitle,
        requesterOrOwner: item.requester,
        timestamp: item.waitText,
        badgeText:
          item.kind === 'approval'
            ? item.riskLevel === 'high'
              ? '高风险'
              : '普通'
            : item.blockKind ?? item.status,
        riskLevel: item.riskLevel,
        canUnblock: item.canUnblock,
        gateCode: item.gateCode,
        gateMessage: item.gateMessage,
        blockKind: item.blockKind,
        sourceKind: item.kind,
      })),
    [inboxItems]
  );

  const allItems = inboxApiBacked ? realItems : demoItems;

  useEffect(() => {
    if (!inboxApiBacked) return;
    void refreshInbox();
  }, [inboxApiBacked, refreshInbox, approvals, runs, tasks, workflows, evidenceFiles]);

  useEffect(() => {
    if (!runsApiBacked || runsLoaded) return;
    if (!inboxItems.some((item) => item.category === 'run')) return;
    void loadRuns();
  }, [runsApiBacked, runsLoaded, inboxItems, loadRuns]);

  useEffect(() => {
    if (!inboxApiBacked || !activeApprovalId) return;
    const match = allItems.find(
      (item) => item.category === 'approval' && item.rawId === activeApprovalId
    );
    if (match) setSelectedUid(match.uid);
  }, [activeApprovalId, allItems, inboxApiBacked]);

  const returnedApprovals = useMemo(
    () => approvals.filter((a) => a.status === '已驳回' && !isRunBoundApproval(a)),
    [approvals]
  );

  const filteredItems = useMemo(() => {
    if (filterTab === 'all') return allItems;
    if (filterTab === 'approval') return allItems.filter((i) => i.category === 'approval');
    if (filterTab === 'run') return allItems.filter((i) => i.category === 'run');
    if (filterTab === 'task') return allItems.filter((i) => i.category === 'task');
    return allItems.filter(
      (i) => i.category === 'draft_workflow' || i.category === 'draft_evidence'
    );
  }, [allItems, filterTab]);

  const activeItem =
    filteredItems.find((i) => i.uid === selectedUid) || filteredItems[0] || null;

  const selectedApproval =
    activeItem?.category === 'approval'
      ? approvals.find((a) => a.id === activeItem.rawId)
      : undefined;
  const selectedApprovalDetail = selectedApproval as ApprovalDetail | undefined;
  const selectedApprovalIsHighRisk = selectedApprovalDetail
    ? isHighRiskApproval(selectedApprovalDetail)
    : false;
  const selectedApprovalIsCredential = selectedApprovalDetail
    ? isCredentialApproval(selectedApprovalDetail)
    : false;
  const selectedCommandText = selectedApprovalDetail
    ? approvalCommandText(selectedApprovalDetail)
    : '';
  const commandReviewRequired = isRealDataMode && selectedApprovalIsHighRisk;
  const commandExpanded =
    Boolean(selectedApproval) && expandedCommandApprovalId === selectedApproval?.id;

  useEffect(() => {
    setExpandedCommandApprovalId(null);
  }, [selectedApproval?.id]);

  // runId 由 fix/approval-resubmit-guard 引入；演示数据与后端合并前均可能没有该字段
  const selectedIsRunBoundApproval = isRunBoundApproval(selectedApproval);
  const selectedRun =
    activeItem?.category === 'run'
      ? runs.find((r) => r.id === activeItem.rawId)
      : undefined;
  const selectedTask =
    activeItem?.category === 'task'
      ? tasks.find((t) => t.id === activeItem.rawId)
      : undefined;
  const selectedWorkflow =
    activeItem?.category === 'draft_workflow'
      ? workflows.find((w) => w.id === activeItem.rawId)
      : undefined;
  const selectedEvidence =
    activeItem?.category === 'draft_evidence'
      ? evidenceFiles.find((e) => e.id === activeItem.rawId)
      : undefined;

  const selectedTaskInboxItem =
    inboxApiBacked && selectedTask
      ? inboxItems.find((item) => item.kind === 'blocked_task' && item.id === selectedTask.id)
      : undefined;
  const selectedRunInboxItem =
    inboxApiBacked && selectedRun
      ? inboxItems.find(
          (item) =>
            (item.kind === 'run_intervention' || item.kind === 'run_resume') &&
            item.id === selectedRun.id
        )
      : undefined;
  const taskQuickUnblock = !isRealDataMode || selectedTaskInboxItem?.canUnblock === true;
  const selectedRunResumable =
    selectedRunInboxItem !== undefined && canOfferRunResume(selectedRunInboxItem);

  const handleResumeRun = async (runId: string, title: string) => {
    const resumed = await resumeRun(runId, title);
    if (!resumed) return;
    await refreshRun(runId);
  };

  const approvalCount = inboxApiBacked
    ? allItems.filter((item) => item.category === 'approval').length
    : summary.pendingApprovals.length;
  const runCount = inboxApiBacked
    ? allItems.filter((item) => item.category === 'run').length
    : summary.interventionRuns.length;
  const blockedCount = inboxApiBacked
    ? allItems.filter((item) => item.category === 'task').length
    : summary.blockedTasks.length;
  const draftCount = inboxApiBacked
    ? allItems.filter(
        (item) => item.category === 'draft_workflow' || item.category === 'draft_evidence'
      ).length
    : summary.draftWorkflows.length + summary.pendingEvidence.length;
  const totalActionableCount = inboxApiBacked ? inboxItems.length : summary.totalActionableCount;

  return (
    <PageShell
      title="待我决策"
      topBarRight={
        <button
          type="button"
          onClick={() => setActiveModule('chat')}
          className="h-7 px-2.5 rounded-[7px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[12px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
        >
          <Sparkles className="w-3 h-3" />
          <span>前往对话</span>
        </button>
      }
    >
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[var(--color-surface)]">
        {/* Top Founder Decision Overview Banner */}
        <div className="px-4 md:px-6 py-3.5 bg-[var(--color-surface)] border-b border-[var(--color-border)] flex items-center justify-between gap-4 flex-wrap shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-[10px] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text)] border border-[var(--color-border)] shrink-0">
              <Inbox className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-[16px] font-semibold text-[var(--color-text)] tracking-tight">
                  今天需要我决策什么
                </h2>
                <span className="px-2 py-0.5 rounded-full bg-[var(--color-warning-bg)] text-[var(--color-warning)] text-[11.5px] font-semibold tabular-nums">
                  {totalActionableCount} 项待拍板
                </span>
                {currentUser.teamTemplateName && (
                  <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] bg-[var(--color-panel)] text-[11.5px] text-[var(--color-text-secondary)] border border-[var(--color-border)]">
                    <span>编制：{currentUser.teamTemplateName}</span>
                  </span>
                )}
              </div>
              <p className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                高风险审批、运行卡点、阻塞任务与待确认草稿汇总
              </p>
            </div>
          </div>

            {/* Right Quick Metrics */}
            <div className="hidden xl:flex items-center gap-4 px-3.5 py-1.5 rounded-[9px] bg-[var(--color-panel)] border border-[var(--color-border)] text-[12px]">
              <div className="flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-[var(--color-warning)]" />
                <span className="text-[var(--color-text-secondary)]">审批</span>
                <span className="font-semibold text-[var(--color-text)] tabular-nums">
                  {approvalCount}
                </span>
              </div>
              <span className="text-[var(--color-border-strong)]">|</span>
              <div className="flex items-center gap-1.5">
                <PlayCircle className="w-3.5 h-3.5 text-amber-500" />
                <span className="text-[var(--color-text-secondary)]">干预</span>
                <span className="font-semibold text-[var(--color-text)] tabular-nums">
                  {runCount}
                </span>
              </div>
              <span className="text-[var(--color-border-strong)]">|</span>
              <div className="flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-[var(--color-danger)]" />
                <span className="text-[var(--color-text-secondary)]">阻塞</span>
                <span className="font-semibold text-[var(--color-text)] tabular-nums">
                  {blockedCount}
                </span>
              </div>
              <span className="text-[var(--color-border-strong)]">|</span>
              <div className="flex items-center gap-1.5">
                <Coins className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span className="font-mono font-semibold text-[var(--color-text)] tabular-nums">
                  {dailyBudgetRmb != null
                    ? `¥${dailyUsedRmb.toFixed(2)} / ¥${dailyBudgetRmb.toFixed(0)}`
                    : `今日已用 ¥${dailyUsedRmb.toFixed(2)}`}
                </span>
              </div>
            </div>
          </div>

          {/* Two-Column Decision Workbench */}
          <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
            {/* Left Column: Decision Queue */}
            <aside className="w-full md:w-[340px] lg:w-[390px] shrink-0 max-h-[42vh] md:max-h-none md:h-full border-b md:border-b-0 md:border-r border-[var(--color-border)] bg-[var(--color-panel)] flex flex-col select-none">
              {/* Filter Tabs */}
              <div className="p-3 border-b border-[var(--color-border)]">
                <div className="grid grid-cols-5 gap-1 p-1 rounded-[10px] bg-[var(--color-bg)] shadow-[inset_0_0_0_1px_var(--color-border)] text-[11.5px]">
                  {[
                    { id: 'all' as const, label: '全部', count: allItems.length },
                    {
                      id: 'approval' as const,
                      label: '审批',
                      count: approvalCount,
                    },
                    {
                      id: 'run' as const,
                      label: '干预',
                      count: runCount,
                    },
                    {
                      id: 'task' as const,
                      label: '阻塞',
                      count: blockedCount,
                    },
                    {
                      id: 'draft' as const,
                      label: '草稿',
                      count: draftCount,
                    },
                  ].map((tab) => {
                    const active = filterTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setFilterTab(tab.id)}
                        className={`py-1.5 px-1.5 rounded-[6px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--color-surface)] text-[var(--color-text)] font-semibold shadow-2xs'
                            : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)]'
                        }`}
                      >
                        <span>{tab.label}</span>
                        <span className="text-[10.5px] font-mono opacity-80 tabular-nums">
                          {tab.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Queue Items */}
              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {returnedApprovals.length > 0 && (
                  <div data-testid="returned-approvals" className="p-3 rounded-[12px] bg-[var(--color-warning-bg)] space-y-2">
                    <div className="text-[11.5px] font-semibold text-[var(--color-warning)]">
                      已驳回 · 等待发起人修改后重新提交（{returnedApprovals.length}）
                    </div>
                    {returnedApprovals.map((a) => (
                      <div key={a.id} data-testid={`returned-approval-${a.id}`} className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-medium text-[var(--color-text)] truncate">{a.title}</div>
                          <div className="text-[11.5px] text-[var(--color-text-secondary)] truncate">
                            <span data-testid="approval-status-badge">{a.status}</span>
                            {a.decisionComment ? ` · 意见：${a.decisionComment}` : ''}
                            {a.revision ? ` · 第 ${a.revision} 版` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          data-testid="approval-resubmit-btn"
                          onClick={() => resubmitApproval(a.id)}
                          className="h-7 px-2.5 shrink-0 rounded-[7px] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)] text-[12px] cursor-pointer"
                        >
                          重新提交
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {filteredItems.length === 0 ? (
                  <div className="h-64 flex flex-col items-center justify-center text-center px-6">
                    <CheckCircle2 className="w-9 h-9 text-emerald-500 mb-2.5 stroke-[1.75]" />
                    <div className="text-[14px] font-semibold text-[var(--color-text)]">
                      当前分类已全部拍板处理完毕
                    </div>
                    <p className="text-[12px] text-[var(--color-text-secondary)] mt-1">
                      你的 AI 团队正在后台顺畅执行，无需人工介入
                    </p>
                  </div>
                ) : (
                  filteredItems.map((item) => {
                    const isSelected = activeItem?.uid === item.uid;
                    return (
                      <button
                        key={item.uid}
                        type="button"
                        onClick={() => setSelectedUid(item.uid)}
                        className={`w-full p-3.5 rounded-[12px] text-left transition-colors cursor-pointer flex flex-col gap-1.5 ${
                          isSelected
                            ? 'bg-[var(--color-surface)] shadow-[inset_0_0_0_1.5px_var(--color-text)]'
                            : 'bg-[var(--color-surface)]/75 hover:bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`w-2 h-2 rounded-full ${
                                item.urgency === 'high'
                                  ? 'bg-[var(--color-warning)]'
                                  : 'bg-blue-500'
                              }`}
                            />
                            <span className="text-[11px] font-semibold text-[var(--color-text-secondary)]">
                              {item.categoryLabel}
                            </span>
                            <span className="px-1.5 py-0.2 rounded-[4px] bg-[var(--color-surface-muted)] text-[10.5px] font-medium text-[var(--color-text)]">
                              {item.badgeText}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono text-[var(--color-text-muted)] tabular-nums">
                            {item.timestamp}
                          </span>
                        </div>

                        <div className="text-[13.5px] font-semibold text-[var(--color-text)] leading-snug">
                          {item.title}
                        </div>

                        <div className="text-[12px] text-[var(--color-text-secondary)] line-clamp-2 leading-relaxed">
                          {item.subtitle}
                        </div>

                        <div className="pt-1 flex items-center justify-between text-[11px] text-[var(--color-text-muted)]">
                          <span>发起智能体：{item.requesterOrOwner}</span>
                          <span className="text-[var(--color-text)] font-medium flex items-center gap-0.5">
                            <span>立即决策</span>
                            <ArrowRight className="w-3 h-3" />
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Right Column: Actionable Decision Detail Panel */}
            <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--color-surface)] p-4 md:p-7">
              {!activeItem ? (
                <div className="max-w-[540px] mx-auto h-full flex flex-col items-center justify-center text-center">
                  <div className="w-12 h-12 rounded-[14px] bg-emerald-500/10 text-emerald-600 flex items-center justify-center mb-3">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <h2 className="text-[18px] font-semibold text-[var(--color-text)]">
                    今日所有待办决策均已清零
                  </h2>
                  <p className="text-[13px] text-[var(--color-text-secondary)] mt-1 mb-5">
                    各执行者正在按计划推进任务，随时可以新建目标。
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveModule('chat')}
                    className="h-9 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium cursor-pointer"
                  >
                    新建目标
                  </button>
                </div>
              ) : selectedApproval ? (
                /* 1. 高危审批决策详情 */
                <div className="max-w-[780px] mx-auto space-y-6">
                  <div className="flex items-start justify-between gap-4 pb-5 border-b border-[var(--color-border)]">
                    <div>
                      <div className="flex items-center gap-2 mb-2">
                        <span className="px-2.5 py-0.5 rounded-[6px] bg-[var(--color-warning-bg)] text-[var(--color-warning)] text-[12px] font-semibold">
                          {selectedApprovalIsCredential ? '凭据访问审批' : '高危操作待审批'} ·{' '}
                          {selectedApproval.type}
                        </span>
                        <span className="text-[12px] text-[var(--color-text-secondary)] font-mono">
                          发起执行者：{selectedApproval.requester}
                        </span>
                      </div>
                      <h2 className="text-[22px] font-semibold text-[var(--color-text)]">
                        {selectedApproval.title}
                      </h2>
                      <p className="text-[13.5px] text-[var(--color-text-secondary)] mt-1">
                        {selectedApproval.actionSummary}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {selectedIsRunBoundApproval ? (
                        <span
                          data-testid="approval-return-unavailable"
                          className="text-[11.5px] text-[var(--color-text-secondary)]"
                        >
                          运行类审批仅支持 批准 / 拒绝
                        </span>
                      ) : (
                        <button
                          type="button"
                          data-testid="approval-return-btn"
                          onClick={() => handleApprovalAction(selectedApproval.id, '驳回')}
                          className="h-9 px-3.5 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-warning)] text-[13px] font-medium cursor-pointer"
                        >
                          退回修改
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid="approval-reject-btn"
                        onClick={() => handleApprovalAction(selectedApproval.id, '已拒绝')}
                        className="h-9 px-4 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-danger)] text-[13px] font-medium flex items-center gap-1.5 cursor-pointer"
                      >
                        <XCircle className="w-4 h-4" />
                        <span>拒绝执行</span>
                      </button>
                      <button
                        type="button"
                        data-testid="approval-approve-btn"
                        onClick={() => handleApprovalAction(selectedApproval.id, '已批准')}
                        disabled={commandReviewRequired && !commandExpanded}
                        title={
                          commandReviewRequired && !commandExpanded
                            ? '请先展开并核对命令原文'
                            : undefined
                        }
                        className={`h-9 px-5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium flex items-center gap-1.5 ${
                          commandReviewRequired && !commandExpanded
                            ? 'opacity-45 cursor-not-allowed'
                            : 'hover:opacity-90 cursor-pointer'
                        }`}
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>批准放行</span>
                      </button>
                    </div>
                  </div>

                  {isRealDataMode && selectedApprovalIsHighRisk && (
                    <div
                      data-testid="approval-command-section"
                      className="p-4 rounded-[12px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] space-y-3"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <div className="text-[13px] font-semibold text-[var(--color-text)]">
                            命令原文与操作摘要
                          </div>
                          <div className="text-[12px] text-[var(--color-text-secondary)] mt-0.5">
                            高风险审批需先展开原文核对，批准按钮随后才可用
                          </div>
                        </div>
                        <button
                          type="button"
                          data-testid="approval-command-toggle"
                          onClick={() =>
                            setExpandedCommandApprovalId((current) =>
                              current === selectedApproval.id ? null : selectedApproval.id
                            )
                          }
                          className="h-7 px-2.5 shrink-0 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[12px] font-medium text-[var(--color-text)] cursor-pointer"
                        >
                          {commandExpanded ? '收起原文' : '展开命令原文'}
                        </button>
                      </div>
                      {commandExpanded && (
                        <pre
                          data-testid="approval-command-text"
                          className="p-3 rounded-[8px] bg-[var(--color-bg)] border border-[var(--color-border)] text-[12px] leading-relaxed text-[var(--color-text)] whitespace-pre-wrap break-all font-mono"
                        >
                          {selectedCommandText}
                        </pre>
                      )}
                      {commandReviewRequired && !commandExpanded && (
                        <div
                          data-testid="approval-command-gate"
                          className="text-[12px] text-[var(--color-warning)]"
                        >
                          请先展开命令原文并核对后再批准
                        </div>
                      )}
                      {selectedApprovalIsCredential && (
                        <div
                          data-testid="approval-credential-note"
                          className="px-3 py-2 rounded-[8px] bg-[var(--color-warning-bg)] text-[12px] text-[var(--color-warning)] leading-relaxed"
                        >
                          凭据类审批：批准后本次任务可读取所需凭据。请确认凭据用途与最小权限范围，凭据原文不会在本页展示。
                        </div>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="p-4 rounded-[12px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] space-y-2.5">
                      <div className="text-[13px] font-semibold text-[var(--color-text)]">
                        影响范围评估
                      </div>
                      {selectedApproval.impacts.map((imp, idx) => (
                        <div key={idx} className="text-[12.5px] flex items-start gap-2">
                          <span className="text-[var(--color-text-secondary)] shrink-0 font-medium">
                            [{imp.category}]
                          </span>
                          <span className="text-[var(--color-text)]">{imp.detail}</span>
                        </div>
                      ))}
                    </div>

                    <div className="p-4 rounded-[12px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] space-y-2.5">
                      <div className="text-[13px] font-semibold text-[var(--color-text)]">
                        前置自动化校验结果
                      </div>
                      {selectedApproval.evidenceSummary.map((ev, idx) => (
                        <div key={idx} className="flex items-center justify-between text-[12.5px]">
                          <span className="text-[var(--color-text)]">{ev.label}</span>
                          <span
                            className={`font-medium ${
                              ev.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-500'
                            }`}
                          >
                            {ev.passed ? '✓ 已通过' : '需关注'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="p-4 rounded-[12px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] space-y-1.5 text-[13px]">
                    <div className="font-semibold text-[var(--color-text)]">申请原因与有效期说明</div>
                    <p className="text-[var(--color-text-secondary)]">{selectedApproval.reason}</p>
                    <p className="text-[12px] text-[var(--color-text-muted)] pt-1">
                      {selectedApproval.validityNote} · 关联哈希 <code>{selectedApproval.commitHash}</code>
                    </p>
                  </div>
                </div>
              ) : selectedRun ? (
                /* 2. 待人工干预运行详情 */
                <div className="max-w-[780px] mx-auto space-y-6">
                  <div className="flex items-start justify-between gap-4 pb-5 border-b border-[var(--color-border)]">
                    <div>
                      <div className="flex items-center gap-2 mb-2">
                        <span className="px-2.5 py-0.5 rounded-[6px] bg-[var(--color-warning-bg)] text-[var(--color-warning)] text-[12px] font-semibold">
                          {selectedRunInboxItem?.kind === 'run_resume'
                            ? '被中断的运行'
                            : '运行等待人工干预'}{' '}
                          · {selectedRun.status}
                        </span>
                        <span className="text-[12px] text-[var(--color-text-secondary)]">
                          执行者：{selectedRun.agentName} · 模型 {selectedRun.model}
                        </span>
                      </div>
                      <h2 className="text-[22px] font-semibold text-[var(--color-text)]">
                        {selectedRun.title}
                      </h2>
                      <p className="text-[13.5px] text-[var(--color-text-secondary)] mt-1">
                        当前停留在步骤：<strong className="text-[var(--color-text)]">{selectedRun.currentStepTitle}</strong> · 已消耗 {selectedRun.cost} ({selectedRun.tokens})
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {selectedRunInboxItem?.kind === 'run_resume' ? (
                        selectedRunResumable && (
                          <button
                            type="button"
                            disabled={resumePendingRunId === selectedRun.id}
                            data-testid="run-resume-btn"
                            onClick={() => {
                              void handleResumeRun(selectedRun.id, selectedRun.title);
                            }}
                            className={`h-9 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium flex items-center gap-1.5 ${
                              resumePendingRunId === selectedRun.id
                                ? 'opacity-45 cursor-not-allowed'
                                : 'hover:opacity-90 cursor-pointer'
                            }`}
                          >
                            <PlayCircle className="w-4 h-4" />
                            <span>
                              {resumePendingRunId === selectedRun.id ? '正在继续…' : '继续运行'}
                            </span>
                          </button>
                        )
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => terminateRun(selectedRun.id, '主理人在收件箱主动终止')}
                            className="h-9 px-3.5 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-danger)] text-[13px] font-medium cursor-pointer"
                          >
                            终止运行
                          </button>
                          <button
                            type="button"
                            onClick={() => togglePauseRun(selectedRun.id)}
                            className="h-9 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[13px] font-medium flex items-center gap-1.5 cursor-pointer"
                          >
                            <PlayCircle className="w-4 h-4" />
                            <span>授权继续运行</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {isRealDataMode && selectedRunInboxItem?.gateMessage && (
                    <div
                      data-testid="inbox-gate-message"
                      className="px-4 py-3 rounded-[10px] bg-[var(--color-warning-bg)] text-[12.5px] text-[var(--color-warning)] leading-relaxed"
                    >
                      {selectedRunInboxItem.gateMessage}
                    </div>
                  )}
                  {/* Steer Input Box：S-13 中断续接只走原生 resume，不再提供伪 steer 入口 */}
                  {selectedRunInboxItem?.kind !== 'run_resume' && (
                    <div className="p-4 rounded-[12px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] space-y-3">
                      <div className="text-[13px] font-semibold text-[var(--color-text)] flex items-center gap-2">
                        <Terminal className="w-4 h-4 text-[var(--color-text-secondary)]" />
                        <span>向该智能体下发实时干预指令 (Steer & Resume)</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={steerInput}
                          onChange={(e) => setSteerInput(e.target.value)}
                          aria-label="干预指令"
                          className="flex-1 h-9 px-3 rounded-[8px] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)] text-[13px] text-[var(--color-text)]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            sendRunInstruction(selectedRun.id, steerInput);
                            togglePauseRun(selectedRun.id);
                          }}
                          className="h-9 px-4 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer shrink-0"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>注入指令并恢复</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Run Steps Preview */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] font-semibold text-[var(--color-text)]">
                        最近执行步骤轨
                      </span>
                      <button
                        type="button"
                        onClick={() => navigateToEntity('runs', selectedRun.id)}
                        className="text-[12px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] flex items-center gap-1 cursor-pointer"
                      >
                        <span>打开完整运行监控</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="rounded-[12px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] divide-y divide-[var(--color-border)]">
                      {selectedRun.steps.map((st) => (
                        <div key={st.id} className="px-4 py-3 flex items-center justify-between text-[13px]">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                st.status === 'completed'
                                  ? 'bg-emerald-500'
                                  : st.status === 'running'
                                  ? 'bg-amber-500'
                                  : 'bg-rose-500'
                              }`}
                            />
                            <span className="font-medium text-[var(--color-text)] truncate">
                              {st.title}
                            </span>
                            <span className="text-[12px] text-[var(--color-text-secondary)] truncate">
                              {st.description}
                            </span>
                          </div>
                          <span className="text-[12px] font-mono text-[var(--color-text-muted)] shrink-0 ml-2">
                            {st.duration}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : selectedTask ? (
                /* 3. 阻塞任务或待确认任务详情 */
                <div className="max-w-[780px] mx-auto space-y-6">
                  <div className="flex items-start justify-between gap-4 pb-5 border-b border-[var(--color-border)]">
                    <div>
                      <div className="flex items-center gap-2 mb-2">
                        <span className="px-2.5 py-0.5 rounded-[6px] bg-rose-500/10 text-rose-600 dark:text-rose-400 text-[12px] font-semibold">
                          任务卡点 · {selectedTask.status}
                        </span>
                        <span className="text-[12px] text-[var(--color-text-secondary)]">
                          执行者：{selectedTask.ownerName}
                        </span>
                      </div>
                      <h2 className="text-[22px] font-semibold text-[var(--color-text)]">
                        {selectedTask.number} {selectedTask.title}
                      </h2>
                      <p className="text-[13.5px] text-[var(--color-text-secondary)] mt-1">
                        {selectedTask.description}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => navigateToEntity('tasks', selectedTask.id)}
                        className="h-9 px-3.5 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[13px] font-medium cursor-pointer"
                      >
                        查看拓扑图
                      </button>
                      {selectedTask.status === '已阻塞' ? (
                        <button
                          type="button"
                          data-testid="inbox-task-unblock-btn"
                          onClick={() => {
                            if (inboxApiBacked) {
                              void unblockTask(
                                selectedTask.id,
                                '主理人于收件箱申请解除阻塞'
                              );
                              return;
                            }
                            resolveBlockerTask(selectedTask.id);
                          }}
                          className="h-9 px-5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[13px] font-medium flex items-center gap-1.5 cursor-pointer"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>
                            {!isRealDataMode
                              ? '一键授权解除阻塞'
                              : taskQuickUnblock
                              ? '一键解除阻塞'
                              : '申请解除（需审批）'}
                          </span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            if (isRealDataMode) {
                              void applyTaskAction(
                                selectedTask.id,
                                'accept',
                                selectedTask.version
                              );
                            } else {
                              advanceTaskStatus(selectedTask.id, '已完成');
                            }
                          }}
                          className="h-9 px-5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[13px] font-medium flex items-center gap-1.5 cursor-pointer"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>确认验收通过</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="p-4 rounded-[12px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] space-y-2">
                    <div className="text-[13px] font-semibold text-[var(--color-text)]">
                      阻塞原因与待拍板事项
                    </div>
                    <p className="text-[13px] text-[var(--color-text-secondary)] leading-relaxed">
                      {selectedTask.notes}
                    </p>
                    {selectedTaskInboxItem?.blockKind === 'credential' && (
                      <div
                        data-testid="inbox-credential-block-note"
                        className="px-3 py-2 rounded-[8px] bg-[var(--color-warning-bg)] text-[12px] text-[var(--color-warning)] leading-relaxed"
                      >
                        凭据类阻塞不能一键解除：提交后会生成独立凭据审批单，批准后才恢复任务。
                      </div>
                    )}
                    {selectedTaskInboxItem?.gateMessage && (
                      <div
                        data-testid="inbox-gate-message"
                        className="px-3 py-2 rounded-[8px] bg-[var(--color-warning-bg)] text-[12px] text-[var(--color-warning)] leading-relaxed"
                      >
                        {selectedTaskInboxItem.gateMessage}
                      </div>
                    )}
                    <div className="pt-2 flex items-center gap-4 text-[12px] text-[var(--color-text-muted)] font-mono">
                      <span className="flex items-center gap-1">
                        <GitBranch className="w-3.5 h-3.5" />
                        {selectedTask.branch}
                      </span>
                      <span className="flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        已耗时 {selectedTask.duration}
                      </span>
                      <span>主交付物：{selectedTask.primaryFile}</span>
                    </div>
                  </div>
                </div>
              ) : selectedWorkflow ? (
                /* 4. 待确认工作流草稿 */
                <div className="max-w-[780px] mx-auto space-y-6">
                  <div className="flex items-start justify-between gap-4 pb-5 border-b border-[var(--color-border)]">
                    <div>
                      <div className="flex items-center gap-2 mb-2">
                        <span className="px-2.5 py-0.5 rounded-[6px] bg-[var(--color-surface-muted)] text-[var(--color-text)] text-[12px] font-semibold">
                          待确认编排草稿 · {selectedWorkflow.version}
                        </span>
                      </div>
                      <h2 className="text-[22px] font-semibold text-[var(--color-text)]">
                        {selectedWorkflow.name}
                      </h2>
                      <p className="text-[13.5px] text-[var(--color-text-secondary)] mt-1">
                        {selectedWorkflow.description}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => navigateToEntity('workflows', selectedWorkflow.id, 'editor')}
                        className="h-9 px-3.5 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[13px] font-medium cursor-pointer"
                      >
                        进入画布微调
                      </button>
                      <button
                        type="button"
                        onClick={() => publishWorkflow(selectedWorkflow.id)}
                        className="h-9 px-5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[13px] font-medium flex items-center gap-1.5 cursor-pointer"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>确认并正式发布</span>
                      </button>
                    </div>
                  </div>

                  <div className="rounded-[12px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] divide-y divide-[var(--color-border)]">
                    {selectedWorkflow.nodes.map((n, idx) => (
                      <div key={n.id} className="px-4 py-3 flex items-center justify-between text-[13px]">
                        <div className="flex items-center gap-3">
                          <span className="w-6 h-6 rounded-full bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)] flex items-center justify-center text-[11px] font-mono">
                            {idx + 1}
                          </span>
                          <div>
                            <div className="font-semibold text-[var(--color-text)]">{n.title}</div>
                            <div className="text-[12px] text-[var(--color-text-secondary)]">{n.summary}</div>
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-[5px] bg-[var(--color-surface)] text-[11.5px] text-[var(--color-text-secondary)]">
                          {n.type}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : selectedEvidence ? (
                /* 5. 待归档交付存证 */
                <div className="max-w-[780px] mx-auto space-y-6">
                  <div className="flex items-start justify-between gap-4 pb-5 border-b border-[var(--color-border)]">
                    <div>
                      <div className="flex items-center gap-2 mb-2">
                        <span className="px-2.5 py-0.5 rounded-[6px] bg-[var(--color-surface-muted)] text-[var(--color-text)] text-[12px] font-semibold">
                          待核验交付物 · {selectedEvidence.type}
                        </span>
                      </div>
                      <h2 className="text-[22px] font-semibold text-[var(--color-text)]">
                        {selectedEvidence.name}
                      </h2>
                      <p className="text-[13.5px] text-[var(--color-text-secondary)] mt-1">
                        提交智能体：{selectedEvidence.submitter} · 关联任务：{selectedEvidence.taskTitle}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => verifyEvidence(selectedEvidence.id, '驳回', '需补充测试边界说明')}
                        className="h-9 px-3.5 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] text-[var(--color-danger)] text-[13px] font-medium cursor-pointer"
                      >
                        驳回重做
                      </button>
                      <button
                        type="button"
                        data-testid="evidence-verify-btn"
                        onClick={() => verifyEvidence(selectedEvidence.id, '已核验', '主理人于收件箱核验通过')}
                        className="h-9 px-5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[13px] font-medium flex items-center gap-1.5 cursor-pointer"
                      >
                        <FileCheck2 className="w-4 h-4" />
                        <span>核验并归档存证</span>
                      </button>
                    </div>
                  </div>

                  <div className="p-4 rounded-[12px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] font-mono text-[12.5px] whitespace-pre-wrap text-[var(--color-text-secondary)]">
                    {selectedEvidence.previewContent || '交付物摘要哈希校验一致，等待主理人最终确认归档。'}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
      </div>
    </PageShell>
  );
};
