import type { ApprovalMode, ChatMessage, Conversation } from '../../types/platform';
import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  FileText,
  Settings,
  MoreHorizontal,
  ChevronRight,
  CheckCircle2,
  GitBranch,
  Paperclip,
  AtSign,
  Send,
  Terminal,
  User,
  Code2,
  ShieldCheck,
  Layers,
  Bot,
  Loader2,
  Play,
  Copy,
  Check,
  ThumbsUp,
  ArrowDown,
  Hash,
  Lock,
  Bookmark,
  MessageCircle,
  Users,
  FolderGit2,
  ArrowRight,
  Cpu,
  AlertCircle,
  Plus,
  Search,
  MessageSquare,
  Folder,
  ChevronDown,
  X,
  PanelRight,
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
import {
  chatStreamStore,
  hasPersistedAgentAfterBaseline as hasPersistedAgentAfterStreamBaseline,
  useChatStreamStore,
} from '../../stores/chatStreamStore';
import { PageShell } from '../layout/PageShell';
import { MarkdownView } from '../common/MarkdownView';
import { MiddleEllipsisText } from '../common/MiddleEllipsisText';
import { CustomSelect } from '../common/CustomSelect';
import { safeCopyText } from '../../utils/clipboard';
import { approvalModeLabel } from '../../shared/domain';
import {
  shouldBlockEnterSend,
  evaluateScrollPosition,
} from '../../utils/chatHelpers';
import {
  SpaceChannel,
  DirectMessageThread,
  CreateChannelInput,
  buildMeetingHandoffMessage,
  buildDelegationReplyMessage,
} from '../../utils/spaceHelpers';
import { INITIAL_SPACE_CHANNELS, INITIAL_DM_THREADS } from '../../data/spaceSeedData';
import {
  CreateChannelModal,
  buildSelectableSpaceAgents,
} from '../modals/SpaceAndCodexModals';
import { GoalContextPopover } from './GoalContextPopover';
import { GoalOutputPanel } from './GoalOutputPanel';
import { RevertConfirmDialog } from './RightPanelTabViews';
import {
  GoalOutputItem,
  PanelGoalTabsMap,
  RIGHT_PANEL_CHAT_MIN_MAIN_WIDTH,
  SubAgentStatus,
  buildGoalChanges,
  buildGoalContextData,
  buildGoalSubAgents,
  closePanelTab,
  ensureInitialGoalTab,
  filterGoalChanges,
  hasGoalPendingOrBlocker,
  openPanelTab,
  readRightPanelPrefs,
  summarizeGoalChanges,
  writeRightPanelPrefs,
} from '../../utils/sidebarHelpers';
import { useRightPanelSplitLayout } from '../common/TabbedRightPanel';
import {
  getQuickPromptsForProjectType,
  estimatePromptCost,
} from '../../utils/soloCompanyHelpers';
import { TaskNode } from '../../types/platform';
import {
  CustomerReplyDraftCard,
  RouterDispatchCard,
  SplitSuggestionCard,
  buildRouterDispatchSummary,
} from './RouterDispatchCard';
import {
  ReasoningEffort,
  summarizeFileDiffs,
} from '../../utils/directThreadHelpers';
import {
  CodexComposer,
  CodexStartPage,
  DirectErrorCard,
  DirectFileDiffGroup,
  DirectStatusLine,
  DirectThreadSidebar,
  DirectWorkLogGroup,
  GoalOverviewPanel,
} from './DirectThreadComponents';
import {
  ChatInlineApprovalCard,
  selectChatInlineApprovals,
} from '../chat/ChatInlineApprovalCard';

export const ChatModule: React.FC = () => {
  const {
    projects,
    currentProject,
    updateProjectBranch,
    conversations,
    activeConversationId,
    setActiveConversationId,
    isStartPage,
    setIsStartPage,
    switchGoalToCollab,
    respondToSplitSuggestion,
    recordCustomerReplyEvidence,
    discardCustomerReplyDraft,
    sendMessage,
    confirmRouterDispatch,
    updateGoalApprovalMode,
    createNewConversation,
    tasks,
    createTaskFromInput,
  } = useGoalsStore((s) => ({
    projects: s.projects,
    currentProject: s.currentProject,
    updateProjectBranch: s.updateProjectBranch,
    conversations: s.conversations,
    activeConversationId: s.activeConversationId,
    setActiveConversationId: s.setActiveConversationId,
    isStartPage: s.isStartPage,
    setIsStartPage: s.setIsStartPage,
    switchGoalToCollab: s.switchGoalToCollab,
    respondToSplitSuggestion: s.respondToSplitSuggestion,
    recordCustomerReplyEvidence: s.recordCustomerReplyEvidence,
    discardCustomerReplyDraft: s.discardCustomerReplyDraft,
    sendMessage: s.sendMessage,
    confirmRouterDispatch: s.confirmRouterDispatch,
    updateGoalApprovalMode: s.updateGoalApprovalMode,
    createNewConversation: s.createNewConversation,
    tasks: s.tasks,
    createTaskFromInput: s.createTaskFromInput,
  }));
  const {
    selectedModel,
    setSelectedModel,
    devSpecsVisible,
    isRealDataMode,
    agents,
    executors,
    modelProviders,
    activeProviderId,
  } = useSettingsStore((s) => ({
    selectedModel: s.selectedModel,
    setSelectedModel: s.setSelectedModel,
    devSpecsVisible: s.devSpecsVisible,
    isRealDataMode: s.isRealDataMode,
    agents: s.agents,
    executors: s.executors,
    modelProviders: s.modelProviders,
    activeProviderId: s.activeProviderId,
  }));
  const demoControlsVisible = !isRealDataMode || devSpecsVisible;
  const goalsApiBacked = usePlatformStores().apiBackedStores.goalsStore;
  const { isBudgetPaused, dailyUsedRmb, dailyBudgetRmb } = useBudgetStore((s) => ({
    isBudgetPaused: s.isBudgetPaused,
    dailyUsedRmb: s.dailyUsedRmb,
    dailyBudgetRmb: s.dailyBudgetRmb,
  }));
  const { approvals, handleApprovalAction } = useInboxStore((s) => ({
    approvals: s.approvals,
    handleApprovalAction: s.handleApprovalAction,
  }));
  const evidenceFiles = useEvidenceStore((s) => s.evidenceFiles);
  const { runs, workflows } = useRunsStore((s) => ({
    runs: s.runs,
    workflows: s.workflows,
  }));
  const { startNewChat, navigateToEntity, addToast } = useUiStore((s) => ({
    startNewChat: s.startNewChat,
    navigateToEntity: s.navigateToEntity,
    addToast: s.addToast,
  }));

  // 默认进入统一目标/线程模式（未选目标时展示起始页）；历史总管与多智能体频道仅在 ?dev=1 调试模式开放
  const [spaceMode, setSpaceMode] = useState<'router' | 'single' | 'multi'>('single');
  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(null);
  const [channels, setChannels] = useState<SpaceChannel[]>(INITIAL_SPACE_CHANNELS);
  const [dmThreads, setDmThreads] = useState<DirectMessageThread[]>(INITIAL_DM_THREADS);
  const [activeMultiTarget, setActiveMultiTarget] = useState<{
    type: 'channel' | 'dm' | 'saved';
    id: string;
  }>({ type: 'channel', id: 'ch-all' });
  const [isCreateChannelOpen, setIsCreateChannelOpen] = useState(false);

  const [sidebarSearch, setSidebarSearch] = useState('');
  const [inputText, setInputText] = useState('');
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>(
    isRealDataMode ? 'on_request' : 'full_access'
  );
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [showMentionMenu, setShowMentionMenu] = useState<boolean>(false);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [generatingStep, setGeneratingStep] = useState<string>('正在分析需求意图与工程上下文...');
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [copyStatusText, setCopyStatusText] = useState<string>('');
  const [likedMessages, setLikedMessages] = useState<Record<string, boolean>>({});
  const [streamedMessageIds, setStreamedMessageIds] = useState<Record<string, boolean>>({
    'm-2': true,
    'mm-4': true,
  });

  // 1. 中文输入法选字状态与结束时间戳（isComposing / keyCode 229 / 结束 500ms 内拦掉回车）
  const isComposingRef = useRef<boolean>(false);
  const lastCompositionEndAtRef = useRef<number>(0);

  // 2. 智能滚动跟随（<=40px 自动跟随，用户滚动立停，>120px 显示「跳至最新」）
  const messageStreamRef = useRef<HTMLDivElement>(null);
  const [autoFollow, setAutoFollow] = useState<boolean>(true);
  const [showJumpToLatest, setShowJumpToLatest] = useState<boolean>(false);
  const isProgrammaticScrollRef = useRef<boolean>(false);

  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>('中');
  const [titleDropdownOpen, setTitleDropdownOpen] = useState<boolean>(false);

  // 右侧统一多类型标签页面板状态（展开与宽度持久化至 localStorage，标签页按目标 ID 存内存）
  const [rightPanelPrefs, setRightPanelPrefs] = useState(() => readRightPanelPrefs());
  const [rightPanelFullWidth, setRightPanelFullWidth] = useState<boolean>(false);
  const [tabsByGoal, setTabsByGoal] = useState<PanelGoalTabsMap>({});
  const [subAgentStatusByGoal, setSubAgentStatusByGoal] = useState<
    Record<string, Record<string, SubAgentStatus>>
  >({});
  const [revertedChangesByGoal, setRevertedChangesByGoal] = useState<Record<string, string[]>>({});
  const [revertDialogState, setRevertDialogState] = useState<{
    fileIds: string[];
    label: string;
  } | null>(null);
  const newTabCounterRef = useRef<number>(1);
  const sideChatCounterRef = useRef<number>(1);
  const changeFocusSeqRef = useRef<number>(1);

  const splitContainerRef = useRef<HTMLDivElement>(null);
  const {
    panelWidth: resolvedRightPanelWidth,
    leftSidebarOpen,
    onLeftSidebarOpenChange,
    isDrawerMode: isRightPanelDrawer,
    maxSplitWidth,
  } = useRightPanelSplitLayout(splitContainerRef, rightPanelPrefs.width, {
    minMainWidth: RIGHT_PANEL_CHAT_MIN_MAIN_WIDTH,
    leftListWidth: 260,
    isPanelOpen: rightPanelPrefs.open && !(spaceMode === 'single' && isStartPage),
  });

  useEffect(() => {
    writeRightPanelPrefs(rightPanelPrefs);
  }, [rightPanelPrefs]);

  useEffect(() => {
    if (isRightPanelDrawer) {
      setRightPanelFullWidth(false);
    }
  }, [isRightPanelDrawer]);

  // real 模式可能还没有任何目标：用空占位会话渲染起始页（不是演示数据，不会写入后端）
  const currentConv: Conversation =
    conversations.find((c) => c.id === activeConversationId) ||
    conversations[0] || {
      id: '',
      projectId: currentProject.id,
      title: '',
      pinned: false,
      updatedAt: '',
      mode: 'single',
      primaryAgentId: '',
      messages: [],
    };
  const primaryAgent =
    agents.find((a) => a.id === currentConv.primaryAgentId) || agents[0];
  const streamingEntry = useChatStreamStore((s) =>
    currentConv.id ? s.byGoalId[currentConv.id] ?? null : null
  );

  useEffect(() => {
    if (!currentConv.id) return;
    const enabled = isRealDataMode && spaceMode === 'single' && !isStartPage;
    chatStreamStore.getState().connectChatStream(currentConv.id, enabled);
    return () => chatStreamStore.getState().connectChatStream(currentConv.id, false);
  }, [isRealDataMode, spaceMode, currentConv.id, isStartPage, streamingEntry?.runId]);

  const currentGoalContextData = useMemo(
    () =>
      buildGoalContextData({
        goal: currentConv,
        project: currentProject,
        tasks,
        evidenceFiles,
        runs,
        workflows,
        executors,
        modelProviders,
        activeProviderId,
        selectedModel,
        dailyUsedRmb,
        isRealMode: goalsApiBacked,
      }),
    [
      currentConv,
      currentProject,
      tasks,
      evidenceFiles,
      runs,
      workflows,
      executors,
      modelProviders,
      activeProviderId,
      selectedModel,
      dailyUsedRmb,
      goalsApiBacked,
    ]
  );

  const currentGoalChanges = useMemo(
    () =>
      buildGoalChanges({
        goal: currentConv,
        tasks,
        evidenceFiles,
        branchFallback: currentProject.branch,
        isRealMode: goalsApiBacked,
      }),
    [currentConv, tasks, evidenceFiles, currentProject.branch, goalsApiBacked]
  );

  const currentRevertedChangeIds = useMemo(
    () => revertedChangesByGoal[currentConv.id] || [],
    [revertedChangesByGoal, currentConv.id]
  );

  const currentActiveChanges = useMemo(
    () =>
      filterGoalChanges({
        changes: currentGoalChanges,
        scope: 'all_goal',
        revertedIds: currentRevertedChangeIds,
      }),
    [currentGoalChanges, currentRevertedChangeIds]
  );

  const currentChangesSummary = useMemo(
    () => summarizeGoalChanges(currentActiveChanges),
    [currentActiveChanges]
  );

  const currentGoalSubAgents = useMemo(
    () =>
      buildGoalSubAgents({
        goal: currentConv,
        tasks,
        executors,
        changes: currentGoalChanges,
        statusOverrides: subAgentStatusByGoal[currentConv.id],
        isRealMode: goalsApiBacked,
      }),
    [currentConv, tasks, executors, currentGoalChanges, subAgentStatusByGoal, goalsApiBacked]
  );

  const currentGoalHasPendingOrBlocker = useMemo(
    () => hasGoalPendingOrBlocker(currentConv, tasks, approvals),
    [currentConv, tasks, approvals]
  );

  const currentGoalPanelState = tabsByGoal[currentConv.id] || {
    tabs: [],
    activeTabId: null,
    initialized: false,
  };

  // 目标首次展开右侧面板时：有待审批或卡点则默认激活「任务」标签，否则保持 0 标签直接展示新标签页
  useEffect(() => {
    if (spaceMode === 'single' && isStartPage) return;
    if (!rightPanelPrefs.open) return;
    setTabsByGoal((prev) =>
      ensureInitialGoalTab(prev, currentConv.id, currentGoalHasPendingOrBlocker)
    );
  }, [
    spaceMode,
    isStartPage,
    rightPanelPrefs.open,
    currentConv.id,
    currentGoalHasPendingOrBlocker,
  ]);

  const handleToggleRightPanel = useCallback(() => {
    setRightPanelPrefs((prev) => {
      const nextOpen = !prev.open;
      if (!nextOpen) {
        setRightPanelFullWidth(false);
      }
      return { ...prev, open: nextOpen };
    });
  }, []);

  const handleCloseRightPanel = useCallback(() => {
    setRightPanelFullWidth(false);
    setRightPanelPrefs((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);

  const handleRightPanelWidthChange = useCallback((nextWidth: number) => {
    setRightPanelPrefs((prev) =>
      prev.width === nextWidth ? prev : { ...prev, width: nextWidth }
    );
  }, []);

  const handleOpenOutputInRightPanel = useCallback(
    (item: GoalOutputItem, replaceTabId?: string) => {
      // 若该输出对应的存证已在 evidence 标签打开，则直接切换到同一个标签，不重复开两个
      const existingEvidenceTab = item.evidenceId
        ? currentGoalPanelState.tabs.find(
            (t) => t.kind === 'evidence' && t.evidenceId === item.evidenceId
          )
        : undefined;
      if (existingEvidenceTab) {
        setTabsByGoal((prev) =>
          openPanelTab(prev, currentConv.id, existingEvidenceTab, { replaceTabId })
        );
        setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
        return;
      }

      setTabsByGoal((prev) =>
        openPanelTab(
          prev,
          currentConv.id,
          {
            id: `output:${item.id}`,
            kind: 'output',
            title: item.title,
            outputId: item.id,
          },
          { replaceTabId }
        )
      );
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    },
    [currentConv.id, currentGoalPanelState.tabs]
  );

  const handleOpenEvidenceInRightPanel = useCallback(
    (evidenceId: string, replaceTabId?: string) => {
      const targetFile =
        evidenceFiles.find((ef) => ef.id === evidenceId) || evidenceFiles[0];
      if (!targetFile) return;

      // 若该文件已在当前目标的「输出」标签中打开，直接切换到同一个标签，不重复开两个
      const matchingOutput = currentGoalContextData.outputs.find(
        (o) => o.evidenceId === targetFile.id
      );
      const existingOutputTab = matchingOutput
        ? currentGoalPanelState.tabs.find(
            (t) => t.kind === 'output' && t.outputId === matchingOutput.id
          )
        : undefined;
      if (existingOutputTab && matchingOutput) {
        handleOpenOutputInRightPanel(matchingOutput, replaceTabId);
        return;
      }

      setTabsByGoal((prev) =>
        openPanelTab(
          prev,
          currentConv.id,
          {
            id: `evidence:${targetFile.id}`,
            kind: 'evidence',
            title: targetFile.name,
            evidenceId: targetFile.id,
          },
          { replaceTabId }
        )
      );
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    },
    [
      evidenceFiles,
      currentGoalContextData.outputs,
      currentGoalPanelState.tabs,
      currentConv.id,
      handleOpenOutputInRightPanel,
    ]
  );

  const resolveEvidenceIdForDiff = useCallback(
    (filePath?: string): string => {
      if (filePath) {
        const fileName = filePath.split('/').pop() || filePath;
        const matched = evidenceFiles.find(
          (ef) => ef.name === filePath || ef.name === fileName || filePath.endsWith(ef.name)
        );
        if (matched) return matched.id;
      }
      return 'ev-2';
    },
    [evidenceFiles]
  );

  const handleOpenTasksTab = useCallback(
    (focusTaskId?: string, replaceTabId?: string) => {
      setTabsByGoal((prev) =>
        openPanelTab(
          prev,
          currentConv.id,
          {
            id: 'tasks',
            kind: 'tasks',
            title: '任务',
            focusTaskId,
          },
          { replaceTabId }
        )
      );
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    },
    [currentConv.id]
  );

  const handleOpenSubAgentsTab = useCallback(
    (replaceTabId?: string) => {
      setTabsByGoal((prev) =>
        openPanelTab(
          prev,
          currentConv.id,
          {
            id: 'subagents',
            kind: 'subagents',
            title: '子智能体',
          },
          { replaceTabId }
        )
      );
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    },
    [currentConv.id]
  );

  const handleOpenChangesTab = useCallback(
    (
      filterSubAgentId?: string,
      replaceTabId?: string,
      focus?: { focusFileId?: string; focusFilePath?: string }
    ) => {
      const focusChangeSeq = focus ? changeFocusSeqRef.current++ : undefined;
      setTabsByGoal((prev) =>
        openPanelTab(
          prev,
          currentConv.id,
          {
            id: 'changes',
            kind: 'changes',
            title: '变更',
            filterSubAgentId,
            focusChangeFileId: focus?.focusFileId,
            focusChangeFilePath: focus?.focusFilePath,
            focusChangeSeq,
          },
          { replaceTabId }
        )
      );
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    },
    [currentConv.id]
  );

  const handleClearChangesSubAgentFilter = useCallback(() => {
    setTabsByGoal((prev) => {
      const curr = prev[currentConv.id];
      if (!curr) return prev;
      return {
        ...prev,
        [currentConv.id]: {
          ...curr,
          tabs: curr.tabs.map((t) =>
            t.kind === 'changes' ? { ...t, filterSubAgentId: undefined } : t
          ),
        },
      };
    });
  }, [currentConv.id]);

  const handleOpenSideChatTab = useCallback(
    (replaceTabId?: string) => {
      const seq = sideChatCounterRef.current++;
      setTabsByGoal((prev) =>
        openPanelTab(
          prev,
          currentConv.id,
          {
            id: `sidechat-${seq}`,
            kind: 'sidechat',
            title: seq === 1 ? '侧边聊天' : `侧边聊天 ${seq}`,
          },
          { replaceTabId }
        )
      );
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    },
    [currentConv.id]
  );

  const handleOpenTerminalTab = useCallback(
    (replaceTabId?: string) => {
      setTabsByGoal((prev) =>
        openPanelTab(
          prev,
          currentConv.id,
          {
            id: 'terminal',
            kind: 'terminal',
            title: '终端',
          },
          { replaceTabId }
        )
      );
      setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
    },
    [currentConv.id]
  );

  const handleAddNewTab = useCallback(() => {
    const seq = newTabCounterRef.current++;
    setTabsByGoal((prev) =>
      openPanelTab(prev, currentConv.id, {
        id: `newtab-${seq}`,
        kind: 'newtab',
        title: '新标签页',
      })
    );
    setRightPanelPrefs((prev) => (prev.open ? prev : { ...prev, open: true }));
  }, [currentConv.id]);

  const handleSelectRightPanelTab = useCallback(
    (tabId: string) => {
      setTabsByGoal((prev) => {
        const curr = prev[currentConv.id];
        if (!curr || !curr.tabs.some((t) => t.id === tabId)) return prev;
        return {
          ...prev,
          [currentConv.id]: {
            ...curr,
            activeTabId: tabId,
          },
        };
      });
    },
    [currentConv.id]
  );

  const handleCloseRightPanelTab = useCallback(
    (tabId: string) => {
      setTabsByGoal((prev) => closePanelTab(prev, currentConv.id, tabId));
    },
    [currentConv.id]
  );

  const handleUpdateSubAgentStatus = useCallback(
    (subAgentId: string, nextStatus: SubAgentStatus) => {
      setSubAgentStatusByGoal((prev) => ({
        ...prev,
        [currentConv.id]: {
          ...(prev[currentConv.id] || {}),
          [subAgentId]: nextStatus,
        },
      }));
      addToast(
        nextStatus === 'paused'
          ? '已暂停子智能体（演示数据）'
          : nextStatus === 'running'
          ? '已恢复子智能体（演示数据）'
          : '已停止子智能体（演示数据）'
      );
    },
    [currentConv.id, addToast]
  );

  const handleRequestRevertChanges = useCallback((fileIds: string[], label: string) => {
    if (fileIds.length === 0) return;
    setRevertDialogState({ fileIds, label });
  }, []);

  const handleConfirmRevert = useCallback(() => {
    if (!revertDialogState) return;
    const targetIds = revertDialogState.fileIds;
    setRevertedChangesByGoal((prev) => {
      const existing = prev[currentConv.id] || [];
      const merged = Array.from(new Set([...existing, ...targetIds]));
      return {
        ...prev,
        [currentConv.id]: merged,
      };
    });
    setRevertDialogState(null);
    addToast('已撤销（演示数据）', revertDialogState.label);
  }, [revertDialogState, currentConv.id, addToast]);

  const enterDirectMode = () => {
    setSpaceMode('single');
    setTitleDropdownOpen(false);
    if (currentConv.mode !== 'single') {
      const matched =
        conversations.find((c) => c.mode === 'single' && c.projectId === currentProject.id) ||
        conversations.find((c) => c.mode === 'single');
      if (matched) {
        setActiveConversationId(matched.id);
      }
    }
  };

  const handleCreateDirectThread = () => {
    setFocusedTaskId(null);
    startNewChat();
    setTitleDropdownOpen(false);
  };

  const handleOpenTaskThread = (task: TaskNode) => {
    // 若任务已关联到某目标会话，先切到该目标再聚焦任务线程
    const ownerGoal = conversations.find((c) => c.goalTaskIds?.includes(task.id));
    if (ownerGoal) {
      setActiveConversationId(ownerGoal.id);
    }
    setFocusedTaskId(task.id);
    setIsStartPage(false);
    setSpaceMode('single');
  };

  const scrollToBottom = useCallback((smooth = true) => {
    const el = messageStreamRef.current;
    if (!el) return;
    isProgrammaticScrollRef.current = true;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
    setAutoFollow(true);
    setShowJumpToLatest(false);
    window.setTimeout(() => {
      isProgrammaticScrollRef.current = false;
    }, 220);
  }, []);

  const handleStreamScroll = useCallback(() => {
    const el = messageStreamRef.current;
    if (!el) return;
    const metrics = evaluateScrollPosition(el.scrollTop, el.scrollHeight, el.clientHeight);
    setShowJumpToLatest(metrics.showJumpToLatest);
    if (!isProgrammaticScrollRef.current) {
      setAutoFollow(metrics.isNearBottom);
    }
  }, []);

  const handleUserScrollInterrupt = useCallback(() => {
    const el = messageStreamRef.current;
    if (!el) return;
    const metrics = evaluateScrollPosition(el.scrollTop, el.scrollHeight, el.clientHeight);
    if (!metrics.isNearBottom) {
      setAutoFollow(false);
    }
    setShowJumpToLatest(metrics.showJumpToLatest);
  }, []);

  const prevMsgCountRef = useRef<number>(currentConv.messages.length);

  // 当新消息到达或生成状态变化时，仅在离底部 40px 以内（autoFollow 为 true）才自动跟随
  useEffect(() => {
    const isNewMessage = currentConv.messages.length > prevMsgCountRef.current;
    prevMsgCountRef.current = currentConv.messages.length;
    if (!isNewMessage && !isGenerating) return;

    if (autoFollow) {
      scrollToBottom(true);
    } else {
      const el = messageStreamRef.current;
      if (el) {
        const metrics = evaluateScrollPosition(el.scrollTop, el.scrollHeight, el.clientHeight);
        setShowJumpToLatest(metrics.showJumpToLatest);
      }
    }
  }, [currentConv.messages.length, isGenerating, autoFollow, scrollToBottom]);

  // 切换会话或频道时定位到顶部，使会话/频道标题与上下文说明清晰可见
  useEffect(() => {
    const el = messageStreamRef.current;
    if (!el) return;
    isProgrammaticScrollRef.current = true;
    el.scrollTo({ top: 0, behavior: 'auto' });
    window.setTimeout(() => {
      isProgrammaticScrollRef.current = false;
      const metrics = evaluateScrollPosition(el.scrollTop, el.scrollHeight, el.clientHeight);
      setShowJumpToLatest(metrics.showJumpToLatest);
      setAutoFollow(metrics.isNearBottom);
    }, 100);
  }, [activeConversationId, spaceMode, activeMultiTarget.id, activeMultiTarget.type, isStartPage]);

  // 复制成功状态显示 2.5 秒后自动恢复，并提供无障碍状态提示
  const handleCopyMessage = async (msgId: string, content: string) => {
    const ok = await safeCopyText(content);
    if (ok) {
      setCopiedMessageId(msgId);
      setCopyStatusText('已成功复制消息内容到剪贴板');
      addToast('文案已复制到剪贴板', '状态将在 2.5 秒后自动恢复');
      window.setTimeout(() => {
        setCopiedMessageId((prev) => (prev === msgId ? null : prev));
        setCopyStatusText('');
      }, 2500);
    } else {
      addToast('复制失败', '未能访问系统剪贴板', 'warning');
    }
  };

  // 总管委派与单角色会话列表
  const singleRoleConvs = conversations.filter((c) =>
    spaceMode === 'router' ? c.mode === 'router' || c.mode === 'single' : c.mode === 'single'
  );
  const pinnedConvs = singleRoleConvs.filter(
    (c) => c.pinned && c.title.toLowerCase().includes(sidebarSearch.toLowerCase())
  );
  const recentConvs = singleRoleConvs.filter(
    (c) => !c.pinned && c.title.toLowerCase().includes(sidebarSearch.toLowerCase())
  );

  const isBusinessProject = currentProject.projectType === 'business';
  const dynamicQuickPrompts = getQuickPromptsForProjectType(currentProject.projectType);
  const liveCostEstimate = estimatePromptCost(inputText, selectedModel, spaceMode);

  const activeChannel =
    channels.find((ch) => ch.id === activeMultiTarget.id) || channels[0];
  const activeDmThread =
    dmThreads.find((dm) => dm.id === activeMultiTarget.id) || dmThreads[0];
  const allSpaceAgents = buildSelectableSpaceAgents(agents);

  const nowTimeStr = () => {
    const d = new Date();
    return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
  };

  const handleCreateChannel = (input: CreateChannelInput) => {
    const newCh: SpaceChannel = {
      id: `ch-${Date.now()}`,
      name: input.name,
      channelType: 'custom',
      description: input.description,
      visibility: input.visibility,
      agentIds: input.agentIds.length > 0 ? input.agentIds : ['agent-codex', 'agent-assistant'],
      goalAligned: true,
      messages: [
        {
          id: `ch-init-${Date.now()}`,
          senderType: 'agent',
          agentId: 'agent-codex',
          agentName: 'Codex',
          agentRoleIcon: 'architect',
          timestamp: nowTimeStr(),
          reasoningSummary: `已将频道用途描述注入为 Space AI 上下文：${input.description}`,
          content: `欢迎来到 **#${input.name}** (${input.visibility === 'public' ? '公开频道' : '私有频道'})！\n\n- **AI 上下文用途**：${input.description}\n- **已挂载智能体**：${
            input.agentIds
              .map((id) => allSpaceAgents.find((a) => a.id === id)?.name || id)
              .join('、') || 'Codex、助理'
          }`,
        },
      ],
    };
    setChannels((prev) => [...prev, newCh]);
    setSpaceMode('multi');
    setActiveMultiTarget({ type: 'channel', id: newCh.id });
    addToast('频道创建成功', `已进入 #${newCh.name} 并注入 AI 上下文`);
  };

  const handleAlignMeetingAndHandoff = () => {
    const summary =
      activeChannel.alignedSummary ||
      '明确单角色与多角色分离方案、#all 频道协作机制、私信助理下发子任务与子代理调用闭环';
    const handoffMsg = buildMeetingHandoffMessage(activeChannel.name, summary, nowTimeStr());

    setChannels((prev) =>
      prev.map((ch) => {
        if (ch.id === activeChannel.id) {
          return { ...ch, goalAligned: true };
        }
        if (ch.id === 'ch-collab') {
          return {
            ...ch,
            goalAligned: true,
            messages: [...ch.messages, handoffMsg],
          };
        }
        return ch;
      })
    );
    setStreamedMessageIds((prev) => ({ ...prev, [handoffMsg.id]: true }));
    setActiveMultiTarget({ type: 'channel', id: 'ch-collab' });
    addToast('会议目标已对齐', '已生成会议纪要并自动流转至 #协同研发 频道推进执行');
  };

  const handleDmDelegationAction = (mode: 'subordinate' | 'subagent', customTask?: string) => {
    const taskPrompt =
      customTask?.trim() ||
      inputText.trim() ||
      `针对项目库 ${currentProject.name} (${currentProject.branch}) 执行架构拆解、代码扫描与增量验证`;
    if (inputText.trim()) setInputText('');

    const targetNames =
      mode === 'subagent'
        ? activeDmThread.subAgents.map((s) => s.name)
        : activeDmThread.subordinateAgentIds;

    const userMsg = {
      id: `dm-u-${Date.now()}`,
      senderType: 'user' as const,
      timestamp: nowTimeStr(),
      content:
        mode === 'subagent'
          ? `【调用子代理】请针对「${taskPrompt}」拉起 Sub-Agent 并行处理。`
          : `【指派下级任务】请将「${taskPrompt}」拆解并指派给下级智能体执行。`,
    };

    const replyMsg = buildDelegationReplyMessage({
      leaderName: activeDmThread.agentName,
      leaderId: activeDmThread.agentId,
      mode,
      targetNames,
      taskPrompt,
      timestamp: nowTimeStr(),
    });

    setDmThreads((prev) =>
      prev.map((dm) =>
        dm.id === activeDmThread.id
          ? {
              ...dm,
              subAgents:
                mode === 'subagent'
                  ? dm.subAgents.map((sa) => ({ ...sa, status: '已完成' as const }))
                  : dm.subAgents,
              messages: [...dm.messages, userMsg, replyMsg],
            }
          : dm
      )
    );
    setStreamedMessageIds((prev) => ({ ...prev, [replyMsg.id]: true }));
    addToast(
      mode === 'subagent' ? '已启动子代理 (Sub-Agent)' : '已向下级指派任务',
      `${activeDmThread.agentName} 已调度 ${targetNames.join('、')}`
    );
  };

  const handleSend = async () => {
    if (!inputText.trim() || isGenerating) return;
    const text = inputText;
    setInputText('');

    // 多角色空间模式下的频道或私信发送逻辑
    if (spaceMode === 'multi') {
      const ts = nowTimeStr();
      if (activeMultiTarget.type === 'channel') {
        const userMsg = {
          id: `ch-u-${Date.now()}`,
          senderType: 'user' as const,
          timestamp: ts,
          content: text,
        };
        const responderId = activeChannel.agentIds[0] || 'agent-arch';
        const responder =
          allSpaceAgents.find((a) => a.id === responderId) || allSpaceAgents[0];
        const replyMsg = {
          id: `ch-a-${Date.now() + 1}`,
          senderType: 'agent' as const,
          agentId: responder.id,
          agentName: responder.name,
          agentRoleIcon: 'architect',
          timestamp: ts,
          reasoningSummary: `结合 #${activeChannel.name} 上下文（${activeChannel.description}）与代码库 ${currentProject.name}@${currentProject.branch} 协同响应`,
          content: `已在 **#${activeChannel.name}** 收到指令：「${text}」。\n\n- **同步代码库**：\`${currentProject.directory}\` (\`${currentProject.branch}\`)\n- **协同处理**：已通知频道内相关智能体共同跟进并更新任务拓扑。`,
        };
        setChannels((prev) =>
          prev.map((ch) =>
            ch.id === activeChannel.id
              ? { ...ch, messages: [...ch.messages, userMsg, replyMsg] }
              : ch
          )
        );
        setStreamedMessageIds((prev) => ({ ...prev, [replyMsg.id]: true }));
        return;
      }

      if (activeMultiTarget.type === 'dm') {
        const isDelegateIntent =
          text.includes('指派') || text.includes('下级') || text.includes('分发');
        const isSubAgentIntent =
          text.includes('子代理') || text.toLowerCase().includes('subagent');
        if (isSubAgentIntent) {
          handleDmDelegationAction('subagent', text);
          return;
        }
        if (isDelegateIntent) {
          handleDmDelegationAction('subordinate', text);
          return;
        }
        const userMsg = {
          id: `dm-u-${Date.now()}`,
          senderType: 'user' as const,
          timestamp: ts,
          content: text,
        };
        const replyMsg = {
          id: `dm-a-${Date.now() + 1}`,
          senderType: 'agent' as const,
          agentId: activeDmThread.agentId,
          agentName: activeDmThread.agentName,
          agentRoleIcon: 'architect',
          timestamp: ts,
          reasoningSummary: `私信一对一答疑模式 · 关联仓库 ${currentProject.name} (${currentProject.branch})`,
          content: `我是 **${activeDmThread.agentName}**，针对你的问题「${text}」：\n\n1. **直接解答**：已在 \`${currentProject.name}\` 的 \`${currentProject.branch}\` 分支中定位到相关上下文，逻辑符合预期。\n2. **下一步建议**：如果你希望我将此项工作落地，可以点击上方 **「向下级指派任务」** 分发给 \`${activeDmThread.subordinateAgentIds.join(' / ')}\`，或点击 **「调用子代理」** 自动完成扫描与修改。`,
        };
        setDmThreads((prev) =>
          prev.map((dm) =>
            dm.id === activeDmThread.id
              ? { ...dm, messages: [...dm.messages, userMsg, replyMsg] }
              : dm
          )
        );
        setStreamedMessageIds((prev) => ({ ...prev, [replyMsg.id]: true }));
        return;
      }
    }

    setIsGenerating(true);
    setGeneratingStep(
      spaceMode === 'router'
        ? 'AI 总管正在分析需求意图、预估 Token 成本并匹配最佳 Agent 团队...'
        : '正在检索工程依赖与代码知识库...'
    );
    window.setTimeout(
      () =>
        setGeneratingStep(
          spaceMode === 'router'
            ? '正在生成多角色任务拆解单并自动下发至对应 Agent...'
            : '智能体正在进行代码级语义分析与工具调用...'
        ),
      320
    );
    window.setTimeout(() => setGeneratingStep('格式化产出物与审计存证生成中...'), 640);
    try {
      await sendMessage(
        currentConv.id,
        text,
        selectedModel,
        spaceMode === 'router' ? 'router' : 'single'
      );
    } finally {
      window.setTimeout(() => setIsGenerating(false), 200);
    }
  };

  // 标记最新生成的 AI 消息启用流式渐显过渡
  useEffect(() => {
    const msgs = currentConv.messages;
    if (msgs.length > 0) {
      const lastMsg = msgs[msgs.length - 1];
      if (lastMsg.senderType === 'agent') {
        setStreamedMessageIds((prev) => ({ ...prev, [lastMsg.id]: true }));
      }
    }
  }, [currentConv.messages]);

  const handleQuickPrompt = (prompt: string) => {
    setInputText(prompt);
  };

  const handleSimulateSwarm = async () => {
    if (isGenerating) return;
    setIsGenerating(true);
    addToast('启动多智能体协作仿真', '产品、架构、前端、测试将依次协同响应');
    setGeneratingStep('已向智能体通信总线派发需求，架构师与产品经理正在审查...');
    try {
      const swarmPrompt = '请针对当前工程最新版本，发起端到端需求拆解、架构演进与接口联调的多角色评审。';
      await sendMessage(currentConv.id, swarmPrompt, selectedModel, 'multi');
      window.setTimeout(async () => {
        setGeneratingStep('架构共识已达成，正在通知前端与测试研发...');
        await sendMessage(currentConv.id, '@Codex 请确认交互动效规格与客户端状态缓存策略。', selectedModel, 'multi');
        setIsGenerating(false);
        addToast('协同仿真达成共识', '所有角色交付物已写入存证总线');
      }, 950);
    } catch {
      setIsGenerating(false);
    }
  };

  const renderRoleAvatar = (iconType?: string, agentName?: string) => {
    const matchedAgent = agents.find((a) => a.name === agentName || a.iconType === iconType);
    if (matchedAgent?.avatar) {
      return (
        <img
          src={matchedAgent.avatar}
          alt={matchedAgent.name}
          referrerPolicy="no-referrer"
          className="w-full h-full rounded-full object-cover bg-[#ededef]"
        />
      );
    }
    switch (iconType) {
      case 'fe':
        return <Code2 className="w-4 h-4 text-[var(--color-text)]" />;
      case 'be':
        return <Terminal className="w-4 h-4 text-[var(--color-text)]" />;
      case 'qa':
        return <ShieldCheck className="w-4 h-4 text-[var(--color-text)]" />;
      case 'pm':
        return <FileText className="w-4 h-4 text-[var(--color-text)]" />;
      case 'architect':
        return <Layers className="w-4 h-4 text-[var(--color-text)]" />;
      default:
        return <User className="w-4 h-4 text-[var(--color-text)]" />;
    }
  };

  const activeRawMessages =
    spaceMode !== 'multi'
      ? currentConv.messages
      : activeMultiTarget.type === 'channel'
      ? activeChannel.messages
      : activeMultiTarget.type === 'dm'
      ? activeDmThread.messages
      : channels.flatMap((c) => c.messages.slice(0, 1));

  const filteredMessages = activeRawMessages.filter((m) => {
    if (spaceMode !== 'multi' || activeMultiTarget.type !== 'channel') return true;
    if (roleFilter === 'all') return true;
    if (roleFilter === 'tool') return m.toolCalls && m.toolCalls.length > 0;
    return m.agentName === roleFilter;
  });
  const hasPersistedAgentAfterBaseline = Boolean(
    streamingEntry &&
      hasPersistedAgentAfterStreamBaseline(
        currentConv.messages,
        streamingEntry.baselineLastMessageId
      )
  );
  const streamingMessage: ChatMessage | null =
    isRealDataMode &&
    spaceMode === 'single' &&
    streamingEntry &&
    streamingEntry.text.length > 0 &&
    !hasPersistedAgentAfterBaseline
      ? {
          id: `chat-stream-${streamingEntry.runId}`,
          senderType: 'agent',
          agentId: currentConv.primaryAgentId,
          agentName: primaryAgent?.name,
          timestamp: new Date().toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
          }),
          content: streamingEntry.text,
        }
      : null;
  const visibleMessages = streamingMessage ? [...filteredMessages, streamingMessage] : filteredMessages;

  const showStartPage = spaceMode === 'single' && isStartPage;
  const chatInlineApprovals = useMemo(
    () =>
      selectChatInlineApprovals({
        isRealDataMode,
        spaceMode,
        isStartPage,
        goal: currentConv,
        approvals,
      }),
    [isRealDataMode, spaceMode, isStartPage, currentConv, approvals]
  );

  // 线程页的选择器展示目标真实权限模式；起始页保留用户当前选择，用于新建目标
  useEffect(() => {
    if (showStartPage || !currentConv.id) return;
    setApprovalMode(currentConv.approvalMode ?? 'on_request');
  }, [showStartPage, currentConv.id, currentConv.approvalMode]);

  const handleApprovalModeChange = useCallback(
    async (mode: ApprovalMode) => {
      const previous = approvalMode;
      setApprovalMode(mode);
      if (showStartPage || !currentConv.id) return;
      const ok = await updateGoalApprovalMode(currentConv.id, mode);
      if (!ok) setApprovalMode(previous);
    },
    [approvalMode, showStartPage, currentConv.id, updateGoalApprovalMode]
  );

  const sidebarContent = (
    <div className="flex-1 flex flex-col min-h-0 select-none">
      {/* Dev-only Mode Switcher Bar (?dev=1) */}
      {devSpecsVisible && (
        <div className="px-3 pt-2.5 pb-1">
          <div className="grid grid-cols-3 p-1 rounded-[10px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-bg)]">
            <button
              type="button"
              data-testid="mode-tab-router"
              onClick={() => {
                setSpaceMode('router');
                setActiveConversationId('conv-1');
              }}
              className={`py-1 rounded-[6px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                spaceMode === 'router'
                  ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs font-semibold'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
              }`}
            >
              总管
            </button>
            <button
              type="button"
              data-testid="mode-tab-single"
              onClick={enterDirectMode}
              className={`py-1 rounded-[6px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                spaceMode === 'single'
                  ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs font-semibold'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
              }`}
            >
              直连
            </button>
            <button
              type="button"
              data-testid="mode-tab-multi"
              onClick={() => {
                setSpaceMode('multi');
              }}
              className={`py-1 rounded-[6px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                spaceMode === 'multi'
                  ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs font-semibold'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
              }`}
            >
              多角色频道
            </button>
          </div>
        </div>
      )}

      {spaceMode === 'single' ? (
        <DirectThreadSidebar
          projects={projects}
          currentProject={currentProject}
          conversations={conversations}
          tasks={tasks}
          activeConversationId={currentConv.id}
          isStartPage={isStartPage}
          onSelectConversation={(cid) => {
            setFocusedTaskId(null);
            setActiveConversationId(cid);
            setIsStartPage(false);
          }}
          onSelectTask={(taskId) => {
            const matched = tasks.find((t) => t.id === taskId);
            if (matched) handleOpenTaskThread(matched);
          }}
          onCreateThread={handleCreateDirectThread}
        />
      ) : spaceMode !== 'multi' ? (
        <>
          <div className="p-3 flex items-center gap-2">
            <motion.button
              whileTap={{ scale: 0.98 }}
              onClick={() => {
                createNewConversation('router', primaryAgent.id);
                addToast(
                  '已新建 AI 总管委派会话',
                  '直接说出目标，AI 总管将自动拆解并派发给对应 Agent'
                );
              }}
              className="flex-1 h-9 px-3 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[13px] font-medium flex items-center justify-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-4 h-4 inline-icon" />
              <span>新建总管委派</span>
            </motion.button>
            <div className="relative">
              <input
                type="text"
                value={sidebarSearch}
                onChange={(e) => setSidebarSearch(e.target.value)}
                placeholder="搜索..."
                aria-label="搜索会话"
                className="w-20 h-9 pl-7 pr-2 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] text-[12px] text-[var(--color-text)] placeholder:text-[var(--color-text-secondary)] focus:w-28 transition-all"
              />
              <Search className="w-3.5 h-3.5 text-[var(--color-text-secondary)] absolute left-2.5 top-2.5 pointer-events-none" />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-2 pb-4 space-y-5">
            <div>
              <div className="px-2.5 py-1 flex items-center justify-between text-[12px] font-medium text-[var(--color-text-secondary)]">
                <span>置顶会话</span>
                <span className="text-[11px] text-[var(--color-text-muted)]">1v1 专注</span>
              </div>
              <div className="space-y-0.5 mt-0.5">
                {pinnedConvs.map((c) => {
                  const active = c.id === currentConv.id;
                  return (
                    <button
                      key={c.id}
                      onClick={() => setActiveConversationId(c.id)}
                      className={`w-full px-2.5 py-2 rounded-[8px] flex items-center justify-between text-left text-[13px] transition-colors cursor-pointer ${
                        active
                          ? 'bg-[var(--color-surface)] font-medium text-[var(--color-text)] shadow-[inset_0_0_0_1px_var(--color-border)]'
                          : 'text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                      }`}
                    >
                      <span className="truncate">{c.title}</span>
                      <span className="text-[11px] text-[var(--color-text-secondary)] font-mono tabular-nums ml-2 shrink-0">
                        {c.updatedAt}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="px-2.5 py-1 text-[12px] font-medium text-[var(--color-text-secondary)]">
                最近会话
              </div>
              <div className="space-y-0.5 mt-0.5">
                {recentConvs.map((c) => {
                  const active = c.id === currentConv.id;
                  return (
                    <button
                      key={c.id}
                      onClick={() => setActiveConversationId(c.id)}
                      className={`w-full px-2.5 py-2 rounded-[8px] flex items-center justify-between text-left text-[13px] transition-colors cursor-pointer ${
                        active
                          ? 'bg-[var(--color-surface)] font-medium text-[var(--color-text)] shadow-[inset_0_0_0_1px_var(--color-border)]'
                          : 'text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                      }`}
                    >
                      <span className="truncate">{c.title}</span>
                      <span className="text-[11px] text-[var(--color-text-secondary)] font-mono tabular-nums ml-2 shrink-0">
                        {c.updatedAt}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
          <div className="space-y-1.5">
            <div className="px-2 py-1 flex items-center gap-1.5 text-[14px] font-semibold text-[var(--color-text)]">
              <MessageCircle className="w-4 h-4 text-[var(--color-text-secondary)] inline-icon" />
              <span>消息</span>
            </div>
            <button
              type="button"
              onClick={() => setActiveMultiTarget({ type: 'saved', id: 'saved' })}
              className={`w-full px-2.5 py-2 rounded-[10px] flex items-center gap-2.5 text-left text-[13.5px] transition-colors cursor-pointer ${
                activeMultiTarget.type === 'saved'
                  ? 'bg-[var(--color-surface)] font-semibold text-[var(--color-text)] shadow-[inset_0_0_0_1px_var(--color-border)]'
                  : 'text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
              }`}
            >
              <Bookmark className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0" />
              <span>已保存</span>
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="px-2 flex items-center justify-between">
              <span className="text-[12.5px] font-medium text-[var(--color-text-secondary)]">
                频道
              </span>
              <button
                type="button"
                onClick={() => setIsCreateChannelOpen(true)}
                title="创建频道"
                aria-label="创建频道"
                className="w-6 h-6 rounded-[6px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="space-y-1">
              {channels.map((ch) => {
                const isActive =
                  activeMultiTarget.type === 'channel' && activeMultiTarget.id === ch.id;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => setActiveMultiTarget({ type: 'channel', id: ch.id })}
                    className={`w-full px-2 py-1.5 rounded-[10px] flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-[var(--color-surface)] font-semibold text-[var(--color-text)] shadow-[inset_0_0_0_1px_var(--color-border)]'
                        : 'text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-6 h-6 rounded-[6px] bg-[var(--color-surface-muted)] flex items-center justify-center text-[var(--color-text-secondary)] shrink-0">
                        {ch.visibility === 'private' ? (
                          <Lock className="w-3.5 h-3.5" />
                        ) : (
                          <Hash className="w-3.5 h-3.5" />
                        )}
                      </span>
                      <span className="text-[13.5px] truncate">{ch.name}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="px-2 flex items-center justify-between">
              <span className="text-[12.5px] font-medium text-[var(--color-text-secondary)]">
                私信
              </span>
            </div>
            <div className="space-y-1">
              {dmThreads.map((dm) => {
                const isActive =
                  activeMultiTarget.type === 'dm' && activeMultiTarget.id === dm.id;
                return (
                  <button
                    key={dm.id}
                    type="button"
                    onClick={() => setActiveMultiTarget({ type: 'dm', id: dm.id })}
                    className={`w-full px-2 py-1.5 rounded-[10px] flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-[var(--color-surface)] font-semibold text-[var(--color-text)] shadow-[inset_0_0_0_1px_var(--color-border)]'
                        : 'text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <img
                        src={dm.avatar}
                        alt={dm.agentName}
                        className="w-7 h-7 rounded-full object-cover bg-[#ededef] shrink-0"
                      />
                      <span className="text-[13.5px] truncate">{dm.agentName}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );

  const focusedTask = focusedTaskId ? tasks.find((t) => t.id === focusedTaskId) : undefined;
  const isCollabGoalView =
    !showStartPage &&
    spaceMode === 'single' &&
    !focusedTask &&
    (currentConv.goalKind === 'collab' || (currentConv.mode === 'router' && !devSpecsVisible));

  const topBarLeftContent =
    showStartPage ? null : spaceMode === 'single' ? (
      <div className="relative min-w-0 flex items-center gap-1.5">
        {focusedTask && (
          <button
            type="button"
            onClick={() => setFocusedTaskId(null)}
            className="px-2 py-1 rounded-[7px] hover:bg-[var(--color-surface-hover)] text-[12.5px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors cursor-pointer shrink-0"
          >
            ← 目标视图
          </button>
        )}
        <button
          type="button"
          data-testid="direct-title-dropdown-btn"
          onClick={() => setTitleDropdownOpen((o) => !o)}
          aria-expanded={titleDropdownOpen}
          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-[7px] hover:bg-[var(--color-surface-hover)] text-[14px] font-medium text-[var(--color-text)] transition-colors cursor-pointer min-w-0 max-w-full"
        >
          <Folder className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />
          <span className="truncate">
            {focusedTask ? `${focusedTask.number} ${focusedTask.title}` : currentConv.title}
          </span>
          <ChevronDown className="w-3.5 h-3.5 text-[var(--color-text-muted)] shrink-0" />
        </button>

        {titleDropdownOpen && (
          <div className="absolute left-0 top-full mt-1.5 w-72 max-w-[calc(100vw-96px)] p-2 rounded-[12px] bg-[var(--color-surface-elevated)] shadow-[inset_0_0_0_1px_var(--color-border),0_12px_32px_rgba(0,0,0,0.14)] z-50 space-y-2.5 whitespace-normal">
            <div className="px-2 py-1">
              <div className="text-[11px] text-[var(--color-text-muted)]">当前工作区</div>
              <div className="text-[13px] font-medium text-[var(--color-text)] truncate mt-0.5">
                {currentProject.name}
              </div>
              <div className="text-[11.5px] font-mono text-[var(--color-text-secondary)] truncate">
                {currentProject.directory}
              </div>
            </div>

            {currentProject.isGit !== false && currentProject.branch !== '无 Git' && (
              <div className="pt-2 border-t border-[var(--color-border)]">
                <div className="px-2 pb-1 text-[11px] text-[var(--color-text-muted)] flex items-center gap-1">
                  <GitBranch className="w-3 h-3" />
                  <span>切换分支</span>
                </div>
                <div className="space-y-0.5">
                  {Array.from(
                    new Set(
                      [
                        'main',
                        'work/integration',
                        'work/fe-chat',
                        'work/be-events',
                        currentProject.candidateBranch,
                      ].filter(Boolean)
                    )
                  ).map((branchName) => (
                    <button
                      key={branchName}
                      type="button"
                      onClick={() => {
                        updateProjectBranch(currentProject.id, branchName);
                        setTitleDropdownOpen(false);
                        addToast('已切换分支', `${currentProject.name} · ${branchName}`);
                      }}
                      className={`w-full px-2 py-1.5 rounded-[7px] flex items-center justify-between text-left text-[12.5px] font-mono transition-colors cursor-pointer ${
                        currentProject.branch === branchName
                          ? 'bg-[var(--color-surface-muted)] font-semibold text-[var(--color-text)]'
                          : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text)]'
                      }`}
                    >
                      <span className="truncate">{branchName}</span>
                      {currentProject.branch === branchName && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  ))}
                </div>
              </div>
            )}

          </div>
        )}
      </div>
    ) : spaceMode === 'router' ? (
      <div className="flex items-center gap-2 min-w-0">
        <span className="text-[14px] font-semibold text-[var(--color-text)] truncate">
          AI 总管 (Chief Router)
        </span>
      </div>
    ) : activeMultiTarget.type === 'channel' ? (
      <div className="flex items-center gap-1.5 text-[14px] font-semibold text-[var(--color-text)] min-w-0">
        <Hash className="w-3.5 h-3.5 text-[var(--color-text-secondary)] shrink-0" />
        <span className="truncate">{activeChannel.name}</span>
      </div>
    ) : (
      <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--color-text)] min-w-0">
        <span className="truncate">
          {activeMultiTarget.type === 'dm' ? activeDmThread.agentName : '已保存消息'}
        </span>
      </div>
    );

  const topBarRightContent = !showStartPage ? (
    <div className="flex items-center gap-1">
      <GoalContextPopover
        goal={currentConv}
        onSelectOutput={(item) => handleOpenOutputInRightPanel(item)}
        subAgents={currentGoalSubAgents}
        changesSummary={currentChangesSummary}
        onOpenSubAgents={() => handleOpenSubAgentsTab()}
        onOpenChanges={() => handleOpenChangesTab()}
      />
      <button
        type="button"
        data-testid="right-panel-toggle-btn"
        onClick={handleToggleRightPanel}
        aria-pressed={rightPanelPrefs.open}
        aria-label="显示/隐藏面板"
        title="显示/隐藏面板"
        className={`h-8 w-8 rounded-[8px] flex items-center justify-center transition-colors cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-[var(--color-text)] focus-visible:outline-offset-2 ${
          rightPanelPrefs.open
            ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
            : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
        }`}
      >
        <PanelRight className="w-[17px] h-[17px]" />
      </button>
    </div>
  ) : undefined;

  return (
    <PageShell
      title={showStartPage ? '' : '对话'}
      leftSidebar={sidebarContent}
      leftSidebarOpen={leftSidebarOpen}
      onLeftSidebarOpenChange={onLeftSidebarOpenChange}
      topBarLeft={topBarLeftContent}
      topBarRight={topBarRightContent}
    >
      {/* 无障碍状态播报区 */}
      <div className="sr-only" role="status" aria-live="polite">
        {copyStatusText}
      </div>

      {showStartPage ? (
        <CodexStartPage
          selectedModel={selectedModel}
          onModelChange={setSelectedModel}
          reasoningEffort={reasoningEffort}
          onReasoningEffortChange={setReasoningEffort}
          approvalMode={approvalMode}
          onApprovalModeChange={handleApprovalModeChange}
        />
      ) : (
        <div ref={splitContainerRef} className="flex-1 flex min-w-0 min-h-0 overflow-hidden">
          <div
            data-testid="chat-main-column"
            className={`flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden ${
              rightPanelPrefs.open && rightPanelFullWidth && !isRightPanelDrawer ? 'hidden' : ''
            }`}
          >
            {isCollabGoalView ? (
              <GoalOverviewPanel
                goal={currentConv}
                onOpenTaskThread={handleOpenTaskThread}
                changesSummary={{
                  ...currentChangesSummary,
                  files: currentActiveChanges.map((c) => ({
                    id: c.id,
                    filePath: c.filePath,
                    additions: c.additions,
                    deletions: c.deletions,
                  })),
                }}
                onViewChanges={() => handleOpenChangesTab()}
                onViewFileChange={(file) =>
                  handleOpenChangesTab(undefined, undefined, {
                    focusFileId: file.id,
                    focusFilePath: file.filePath,
                  })
                }
                onRevertChanges={
                  isRealDataMode
                    ? undefined
                    : () =>
                        handleRequestRevertChanges(
                          currentActiveChanges.map((c) => c.id),
                          `本目标全部 ${currentActiveChanges.length} 个文件的改动`
                        )
                }
              />
            ) : (
              <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[var(--color-surface)] overflow-hidden">
          {/* 独立完成提示行（可一键切换为团队协作） */}
          {spaceMode === 'single' && !focusedTask && currentConv.goalKind === 'single' && (
            <div
              data-testid="single-mode-banner"
              className="shrink-0 px-4 md:px-8 py-2 border-b border-[var(--color-border)] bg-[var(--color-panel)]/60 flex items-center justify-center gap-2 text-[12px] text-[var(--color-text-secondary)]"
            >
              <span>
                {currentConv.goalAutoClassified
                  ? isRealDataMode
                    ? '已按独立完成处理'
                    : '已按独立完成处理（演示规则）'
                  : '独立完成线程'}
              </span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                data-testid="switch-to-collab-btn"
                onClick={() => switchGoalToCollab(currentConv.id)}
                className="text-[var(--color-text)] font-medium hover:underline cursor-pointer"
              >
                改为团队协作
              </button>
            </div>
          )}

          {focusedTask && (
            <div className="shrink-0 px-4 md:px-6 py-2 border-b border-[var(--color-border)] bg-[var(--color-panel)]/60 flex items-center justify-between gap-x-3 gap-y-1 flex-wrap text-[12px] text-[var(--color-text-secondary)]">
              <div className="flex items-center gap-x-2 gap-y-0.5 min-w-0 flex-wrap">
                <span className="font-medium text-[var(--color-text)] truncate max-w-full">
                  任务：{focusedTask.number} {focusedTask.title}
                </span>
                <span className="shrink-0 text-[var(--color-text-muted)]">·</span>
                <span className="whitespace-nowrap shrink-0">执行者：{focusedTask.ownerName}</span>
                <span className="shrink-0 text-[var(--color-text-muted)]">·</span>
                <span className="font-mono whitespace-nowrap shrink-0">{focusedTask.branch}</span>
              </div>
              <button
                type="button"
                onClick={() => setFocusedTaskId(null)}
                className="text-[var(--color-text)] hover:underline cursor-pointer whitespace-nowrap shrink-0"
              >
                返回目标视图
              </button>
            </div>
          )}

          {/* Scrollable Message Stream */}
          <div
            ref={messageStreamRef}
            onScroll={handleStreamScroll}
            onWheel={handleUserScrollInterrupt}
            onTouchMove={handleUserScrollInterrupt}
            data-testid="chat-message-stream"
            className="flex-1 overflow-y-auto px-4 md:px-8 pt-6 pb-8"
          >
            <div className={spaceMode === 'single' ? 'max-w-[750px] mx-auto' : 'max-w-[780px] mx-auto'}>
              {/* Conversation / Channel / DM Header */}
              {spaceMode !== 'single' && (
                <div className="mb-6">
                  {spaceMode === 'router' ? (
                    <div className="p-4 rounded-[14px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] flex items-center justify-between gap-4 flex-wrap">
                      <div>
                        <div className="flex items-center gap-2">
                          <h1 className="text-[20px] leading-[28px] font-semibold text-[var(--color-text)]">
                            {currentConv.title}
                          </h1>
                          <span className="px-2 py-0.5 rounded-[6px] bg-[var(--color-surface)] text-[11px] font-medium text-[var(--color-text-secondary)] shadow-[inset_0_0_0_1px_var(--color-border)]">
                            默认总管自动路由
                          </span>
                        </div>
                        <p className="text-[12.5px] text-[var(--color-text-secondary)] mt-1">
                          直接向 <strong className="text-[var(--color-text)]">AI 总管 (Chief Router)</strong> 交代任务，总管会自动评估成本、选派团队内的 Agent 并实时展开派发卡片。
                        </p>
                      </div>
                    </div>
                  ) : activeMultiTarget.type === 'channel' ? (
                      <div className="p-4 rounded-[14px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] space-y-3">
                        <div className="flex items-start justify-between gap-4 flex-wrap">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-[20px] font-semibold text-[var(--color-text)] flex items-center gap-1">
                                <span>#</span>
                                <span>{activeChannel.name}</span>
                              </span>
                              <span className="px-2 py-0.5 rounded-[6px] bg-[var(--color-surface)] text-[11px] font-medium text-[var(--color-text-secondary)] shadow-[inset_0_0_0_1px_var(--color-border)]">
                                {activeChannel.visibility === 'public' ? '公开频道 · 全员可发现' : '私有频道 · 指定 Agent'}
                              </span>
                            </div>
                            <p className="text-[12.5px] text-[var(--color-text-secondary)] mt-1">
                              AI 上下文用途：{activeChannel.description}
                            </p>
                          </div>

                          {/* 会议频道专属：先对齐目标再流转至 #协同研发 */}
                          {activeChannel.channelType === 'meeting' ? (
                            <button
                              type="button"
                              onClick={handleAlignMeetingAndHandoff}
                              className="h-8 px-3.5 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] text-[12px] font-medium flex items-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer shrink-0"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>目标已对齐 · 流转至 #协同研发</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setActiveMultiTarget({ type: 'channel', id: 'ch-meeting' })}
                              className="h-8 px-3 rounded-[8px] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] shadow-[inset_0_0_0_1px_var(--color-border)] text-[12px] font-medium text-[var(--color-text)] flex items-center gap-1.5 cursor-pointer shrink-0"
                            >
                              <Users className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                              <span>去 #会议频道 对齐目标</span>
                            </button>
                          )}
                        </div>

                        {/* Participating Agents Strip */}
                        <div className="flex items-center justify-between pt-2 shadow-[inset_0_1px_0_0_var(--color-border)] text-[12px]">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[var(--color-text-secondary)]">频道协作智能体:</span>
                            {activeChannel.agentIds.map((aid) => {
                              const ag = allSpaceAgents.find((a) => a.id === aid);
                              if (!ag) return null;
                              return (
                                <span
                                  key={aid}
                                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[6px] bg-[var(--color-surface)] text-[var(--color-text)] shadow-[inset_0_0_0_1px_var(--color-border)]"
                                >
                                  <img
                                    src={ag.avatar}
                                    alt={ag.name}
                                    className="w-3.5 h-3.5 rounded-full object-cover"
                                  />
                                  <span>{ag.name}</span>
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    ) : activeMultiTarget.type === 'dm' ? (
                      /* 私信头部卡片：咨询问题、向下级指派任务、启动子代理 (Sub-Agent) */
                      <div className="p-4 rounded-[14px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] space-y-3">
                        <div className="flex items-start justify-between gap-4 flex-wrap">
                          <div className="flex items-center gap-3">
                            <img
                              src={activeDmThread.avatar}
                              alt={activeDmThread.agentName}
                              className="w-11 h-11 rounded-full object-cover bg-[#ededef] shadow-[inset_0_0_0_1px_var(--color-border)]"
                            />
                            <div>
                              <div className="flex items-center gap-2">
                                <h1 className="text-[18px] font-semibold text-[var(--color-text)]">
                                  {activeDmThread.agentName}
                                </h1>
                                <span className="px-2 py-0.5 rounded-[6px] bg-[var(--color-surface)] text-[11px] font-medium text-[var(--color-text-secondary)] shadow-[inset_0_0_0_1px_var(--color-border)]">
                                  私信直连 · 可调度子代理与下级
                                </span>
                              </div>
                              <p className="text-[12.5px] text-[var(--color-text-secondary)] mt-0.5">
                                {activeDmThread.agentTitle}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleDmDelegationAction('subordinate')}
                              className="h-8 px-3 rounded-[8px] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] shadow-[inset_0_0_0_1px_var(--color-border)] text-[12px] font-medium text-[var(--color-text)] flex items-center gap-1.5 cursor-pointer"
                            >
                              <Users className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                              <span>指派下级任务</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDmDelegationAction('subagent')}
                              className="h-8 px-3 rounded-[8px] bg-[var(--color-text)] text-[var(--color-surface)] hover:opacity-90 text-[12px] font-medium flex items-center gap-1.5 cursor-pointer"
                            >
                              <Cpu className="w-3.5 h-3.5" />
                              <span>调用子代理 (Sub-Agent)</span>
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-2 shadow-[inset_0_1px_0_0_var(--color-border)] text-[12px]">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[var(--color-text-secondary)]">可指派下级:</span>
                            {activeDmThread.subordinateAgentIds.map((subName) => (
                              <span
                                key={subName}
                                className="px-2 py-0.5 rounded-[5px] bg-[var(--color-surface)] text-[var(--color-text)] shadow-[inset_0_0_0_1px_var(--color-border)]"
                              >
                                @{subName}
                              </span>
                            ))}
                          </div>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[var(--color-text-secondary)]">专属子代理:</span>
                            {activeDmThread.subAgents.map((sa) => (
                              <span
                                key={sa.id}
                                className="px-2 py-0.5 rounded-[5px] bg-[var(--color-surface)] font-mono text-[11px] text-[var(--color-text)] shadow-[inset_0_0_0_1px_var(--color-border)]"
                              >
                                {sa.name} · {sa.status}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </div>
                  )}

                  {/* Messages List */}
                  <div className={spaceMode === 'single' ? 'space-y-5' : 'space-y-6'}>
                    <AnimatePresence initial={false}>
                      {visibleMessages.map((msg) => {
                        if (spaceMode === 'single') {
                          if (msg.senderType === 'user') {
                            return (
                              <motion.div
                                key={msg.id}
                                initial={{ opacity: 0, y: 6 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ duration: 0.16, ease: 'easeOut' }}
                                className="flex justify-end group"
                              >
                                <div className="max-w-[70%] px-4 py-2.5 rounded-[16px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] text-[14px] leading-[22px] text-[var(--color-text)] select-text">
                                  {msg.content}
                                </div>
                              </motion.div>
                            );
                          }

                          const shouldStreamReveal = Boolean(streamedMessageIds[msg.id]);

                          return (
                            <motion.div
                              key={msg.id}
                              initial={{ opacity: 0, y: 6 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ duration: 0.18, ease: 'easeOut' }}
                              className="space-y-2.5 group"
                            >
                              {msg.reasoningSummary && (
                                <p className="text-[13.5px] leading-[22px] text-[var(--color-text-secondary)]">
                                  {msg.reasoningSummary}
                                </p>
                              )}

                              {msg.toolCalls && msg.toolCalls.length > 0 && (
                                <DirectWorkLogGroup tools={msg.toolCalls} />
                              )}

                              {msg.fileDiffs && msg.fileDiffs.length > 0 && (() => {
                                const visibleDiffs = msg.fileDiffs.filter(
                                  (d) => !currentRevertedChangeIds.includes(`chg-${d.id}`)
                                );
                                if (visibleDiffs.length === 0) return null;
                                return (
                                  <DirectFileDiffGroup
                                    fileDiffs={visibleDiffs}
                                    onOpenEvidence={(diff) =>
                                      handleOpenEvidenceInRightPanel(
                                        resolveEvidenceIdForDiff(diff.filePath)
                                      )
                                    }
                                    onViewChanges={() => handleOpenChangesTab()}
                                    onSelectFileDiff={(diff) =>
                                      handleOpenChangesTab(undefined, undefined, {
                                        focusFileId: `chg-${diff.id}`,
                                        focusFilePath: diff.filePath,
                                      })
                                    }
                                    onRevertChanges={
                                      isRealDataMode
                                        ? undefined
                                        : () =>
                                            handleRequestRevertChanges(
                                              visibleDiffs.map((d) => `chg-${d.id}`),
                                              `该轮已编辑的 ${visibleDiffs.length} 个文件`
                                            )
                                    }
                                  />
                                );
                              })()}

                              {msg.content && (
                                <div className="text-[14px] leading-[24px] text-[var(--color-text)]">
                                  <MarkdownView
                                    content={msg.content}
                                    showToggle={false}
                                    enableStreamReveal={shouldStreamReveal}
                                    className="!bg-transparent !p-0 !shadow-none [&>div]:!p-0"
                                  />
                                </div>
                              )}

                              {msg.splitSuggestion && (
                                <SplitSuggestionCard
                                  suggestion={msg.splitSuggestion}
                                  onAccept={() =>
                                    respondToSplitSuggestion(currentConv.id, msg.id, 'accept')
                                  }
                                  onContinueSingle={() =>
                                    respondToSplitSuggestion(currentConv.id, msg.id, 'continue')
                                  }
                                />
                              )}

                              {msg.customerReplyDraft && (
                                <CustomerReplyDraftCard
                                  draft={msg.customerReplyDraft}
                                  onCopyAndRecord={(finalText) =>
                                    recordCustomerReplyEvidence(
                                      currentConv.id,
                                      msg.id,
                                      finalText,
                                      msg.customerReplyDraft!.customerMessage
                                    )
                                  }
                                  onDiscard={() =>
                                    discardCustomerReplyDraft(currentConv.id, msg.id)
                                  }
                                  onOpenEvidence={(evId) => handleOpenEvidenceInRightPanel(evId)}
                                />
                              )}

                              {msg.attachments && msg.attachments.length > 0 && (
                                <div className="space-y-1.5 pt-1">
                                  {msg.attachments.map((att) => (
                                    <button
                                      key={att.id}
                                      type="button"
                                      data-testid={`chat-attachment-btn-${att.fileId || att.id}`}
                                      onClick={() =>
                                        handleOpenEvidenceInRightPanel(att.fileId || 'ev-1')
                                      }
                                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-[8px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)] text-[12.5px] text-[var(--color-text)] cursor-pointer"
                                    >
                                      <FileText className="w-3.5 h-3.5 text-[var(--color-text-secondary)]" />
                                      <span>{att.title}</span>
                                    </button>
                                  ))}
                                </div>
                              )}

                              {msg.statusText && <DirectStatusLine text={msg.statusText} />}

                              {msg.errorInfo && (
                                <DirectErrorCard
                                  errorInfo={msg.errorInfo}
                                  onLinkClick={() =>
                                    addToast(
                                      '环境诊断信息',
                                      `请求 ID：${msg.errorInfo?.requestId || 'N/A'}`,
                                      'warning'
                                    )
                                  }
                                />
                              )}

                              <div className="flex items-center gap-3 pt-0.5 text-[12px] text-[var(--color-text-muted)]">
                                {typeof msg.durationSec === 'number' && (
                                  <span className="tabular-nums">用时 {msg.durationSec}秒</span>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleCopyMessage(msg.id, msg.content)}
                                  aria-label={copiedMessageId === msg.id ? '已复制' : '复制回答'}
                                  className="opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text)] transition-all cursor-pointer"
                                >
                                  {copiedMessageId === msg.id ? (
                                    <>
                                      <Check className="w-3 h-3 text-[var(--color-success)]" />
                                      <span className="text-[var(--color-success)]">已复制</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3 h-3" />
                                      <span>复制</span>
                                    </>
                                  )}
                                </button>
                              </div>
                            </motion.div>
                          );
                        }

                        if (msg.senderType === 'user') {
                          return (
                            <motion.div
                              key={msg.id}
                              initial={{ opacity: 0, y: 6 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ duration: 0.16, ease: 'easeOut' }}
                              className="flex flex-col items-end group"
                            >
                              <div className="max-w-[540px] px-4 py-3 rounded-[14px] bg-[var(--color-panel)] text-[14px] leading-[22px] text-[var(--color-text)] shadow-[inset_0_0_0_1px_var(--color-border)]">
                                {msg.content}
                              </div>
                              <div className="flex items-center gap-2 mt-1.5 pr-0.5">
                                <span className="text-[11.5px] text-[var(--color-text-secondary)] font-mono tabular-nums">
                                  {msg.timestamp}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleCopyMessage(msg.id, msg.content)}
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] text-[11px] transition-colors cursor-pointer ${
                                    copiedMessageId === msg.id
                                      ? 'bg-[var(--color-success-bg)] text-[var(--color-success)] font-medium animate-spring-pop'
                                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                                  }`}
                                  title="复制用户文案"
                                >
                                  {copiedMessageId === msg.id ? (
                                    <>
                                      <Check className="w-3 h-3 text-[var(--color-success)] inline-icon" />
                                      <span>已复制</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3 h-3 inline-icon" />
                                      <span>复制</span>
                                    </>
                                  )}
                                </button>
                              </div>
                            </motion.div>
                          );
                        }

                        const isToolsExpanded = expandedTools[msg.id] ?? true;
                        const shouldStreamReveal = Boolean(streamedMessageIds[msg.id]);

                        return (
                          <motion.div
                            key={msg.id}
                            initial={{ opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.18, ease: 'easeOut' }}
                            className="flex items-start gap-3.5"
                          >
                            <div className="w-8 h-8 rounded-full shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-bg)] flex items-center justify-center shrink-0 mt-0.5 overflow-hidden">
                              {renderRoleAvatar(msg.agentRoleIcon, msg.agentName)}
                            </div>
                            <div className="flex-1 min-w-0 space-y-3">
                              {/* Sender Name & Time (Clean unboxed metadata) */}
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2 text-[12px] text-[var(--color-text-secondary)]">
                                  <span className="text-[14px] font-semibold text-[var(--color-text)]">
                                    {msg.agentName || primaryAgent.name}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono tabular-nums">
                                    {msg.timestamp}
                                  </span>
                                  {msg.agentRoleIcon && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="font-mono text-[11px] uppercase text-[var(--color-text-muted)]">
                                        {msg.agentRoleIcon}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>

                              {/* Reasoning Summary on Top */}
                              {msg.reasoningSummary && (
                                <div className="px-3.5 py-2 rounded-[10px] bg-[var(--color-panel)] shadow-[inset_0_0_0_1px_var(--color-border)] text-[12px] text-[var(--color-text-secondary)] flex items-center gap-2">
                                  <span className="font-medium text-[var(--color-text)] shrink-0">思考过程</span>
                                  <span className="text-[var(--color-text-muted)]">·</span>
                                  <span className="truncate">{msg.reasoningSummary}</span>
                                </div>
                              )}

                              {/* Aggregated Tool Calls - 平滑展开收起过渡，外圆角12px = 内圆角8px + 内边距4px */}
                              {msg.toolCalls && msg.toolCalls.length > 0 && (
                                <div className="rounded-[12px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-panel)] overflow-hidden p-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedTools((prev) => ({
                                        ...prev,
                                        [msg.id]: !isToolsExpanded,
                                      }))
                                    }
                                    aria-expanded={isToolsExpanded}
                                    className="w-full px-3 py-2 rounded-[8px] flex items-center justify-between hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                                  >
                                    <div className="flex items-center gap-2 text-[13px]">
                                      <GitBranch className="w-4 h-4 text-[var(--color-text-secondary)] inline-icon" />
                                      <span className="font-semibold text-[var(--color-text)]">
                                        工具调用及执行日志
                                      </span>
                                      <span className="text-[12px] text-[var(--color-text-secondary)] font-mono tabular-nums">
                                        {msg.toolCallTimestamp}
                                      </span>
                                    </div>
                                    <ChevronDown
                                      className={`w-4 h-4 text-[var(--color-text-secondary)] transition-transform duration-150 ${
                                        isToolsExpanded ? '' : '-rotate-90'
                                      }`}
                                    />
                                  </button>

                                  <div className={`collapse-grid ${isToolsExpanded ? 'is-open' : ''}`}>
                                    <div>
                                      <div className="px-3 py-2.5 mt-1 rounded-[8px] bg-[var(--color-surface)] space-y-2">
                                        {msg.toolCalls.map((tc) => (
                                          <div
                                            key={tc.id}
                                            className="flex items-center justify-between text-[13px]"
                                          >
                                            <div className="flex items-center gap-2 min-w-0">
                                              <CheckCircle2 className="w-4 h-4 text-[var(--color-success)] shrink-0 inline-icon" />
                                              <span className="text-[var(--color-text)] font-mono text-[12.5px] truncate">
                                                {tc.title}
                                              </span>
                                            </div>
                                            <span className="text-[12px] text-[var(--color-text-secondary)] font-mono tabular-nums shrink-0 ml-2">
                                              {tc.duration}
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              )}

                              {/* Answer Body - Rich Markdown View with AI Streaming Blur-in Reveal */}
                              <div className="text-[14px] text-[var(--color-text)]">
                                <MarkdownView
                                  content={msg.content}
                                  showToggle={false}
                                  enableStreamReveal={shouldStreamReveal}
                                  className="!bg-transparent !p-0 !shadow-none"
                                />
                              </div>

                              {/* Chief Router Dispatch Breakdown Card */}
                              {msg.routerDispatch && (
                                <RouterDispatchCard
                                  plan={msg.routerDispatch}
                                  summary={buildRouterDispatchSummary({
                                    project: currentProject.name,
                                    branch: currentProject.branch,
                                    executors: msg.routerDispatch.steps.map((step) => step.agentName),
                                    approvalMode: approvalModeLabel(currentConv.approvalMode),
                                    budgetUsedRmb: dailyUsedRmb,
                                    budgetLimitRmb: dailyBudgetRmb,
                                  })}
                                  onConfirmDispatch={() =>
                                    confirmRouterDispatch(currentConv.id, msg.id)
                                  }
                                  onInspectAgent={(agentId) =>
                                    navigateToEntity('agents', agentId, 'overview')
                                  }
                                  onOpenTasks={() => navigateToEntity('tasks')}
                                />
                              )}

                              {/* Deliverable Cards - 6. 长文件名中间用省略号，后缀完整保留 */}
                              {msg.attachments && msg.attachments.length > 0 && (
                                <div className="space-y-2 pt-1">
                                  {msg.attachments.map((att) => (
                                    <button
                                      key={att.id}
                                      type="button"
                                      data-testid={`chat-attachment-btn-${att.fileId || att.id}`}
                                      onClick={() =>
                                        handleOpenEvidenceInRightPanel(att.fileId || 'ev-1')
                                      }
                                      className="w-full px-4 py-2.5 rounded-[10px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-panel)] hover:bg-[var(--color-surface-hover)] flex items-center justify-between transition-colors cursor-pointer group"
                                    >
                                      <div className="flex items-center gap-2.5 min-w-0">
                                        <FileText className="w-4 h-4 text-[var(--color-text-secondary)] shrink-0 inline-icon" />
                                        <MiddleEllipsisText
                                          text={att.title}
                                          maxChars={28}
                                          className="text-[13px] font-semibold text-[var(--color-text)]"
                                        />
                                        <span className="text-[12px] text-[var(--color-text-secondary)] font-mono tabular-nums shrink-0">
                                          {att.size}
                                        </span>
                                      </div>
                                      <ChevronRight className="w-4 h-4 text-[var(--color-text-secondary)] group-hover:translate-x-0.5 transition-transform shrink-0" />
                                    </button>
                                  ))}
                                </div>
                              )}

                              {/* Inline File Change Unified Diff Cards - 长文件名中间省略，后缀完整保留 */}
                              {msg.fileDiffs && msg.fileDiffs.length > 0 && (
                                <div className="space-y-3 pt-1">
                                  {msg.fileDiffs.map((diff) => (
                                    <div
                                      key={diff.id}
                                      className="rounded-[12px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] overflow-hidden"
                                    >
                                      <div className="px-3.5 py-2 bg-[var(--color-panel)] shadow-[inset_0_-1px_0_0_var(--color-border)] flex items-center justify-between text-[12px] font-mono">
                                        <div className="flex items-center gap-2.5 min-w-0">
                                          <span className="inline-flex items-center gap-1 text-[var(--color-text-secondary)] shrink-0">
                                            <GitBranch className="w-3.5 h-3.5 inline-icon" />
                                            {diff.branch}
                                          </span>
                                          <span className="text-[var(--color-success)] font-medium tabular-nums shrink-0">
                                            +{diff.additions}
                                          </span>
                                          <span className="text-[var(--color-danger)] font-medium tabular-nums shrink-0">
                                            -{diff.deletions}
                                          </span>
                                          <MiddleEllipsisText
                                            text={diff.filePath}
                                            maxChars={32}
                                            className="text-[var(--color-text)] font-medium"
                                          />
                                        </div>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleOpenEvidenceInRightPanel(
                                              resolveEvidenceIdForDiff(diff.filePath)
                                            )
                                          }
                                          className="p-1 rounded-[6px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] cursor-pointer shrink-0"
                                          title="在右侧面板查看完整文件"
                                        >
                                          <MoreHorizontal className="w-4 h-4" />
                                        </button>
                                      </div>

                                      <div className="font-mono text-[12px] leading-[20px] overflow-x-auto tabular-nums">
                                        {diff.lines.map((line, idx) => {
                                          const isAdd = line.type === 'add';
                                          const isDel = line.type === 'del';
                                          return (
                                            <div
                                              key={idx}
                                              className={`px-3 py-0.5 flex items-center ${
                                                isAdd
                                                  ? 'bg-[#EAF6EE] dark:bg-[rgba(56,178,107,0.14)] text-[var(--color-text)]'
                                                  : isDel
                                                  ? 'bg-[#FDECEC] dark:bg-[rgba(220,76,76,0.14)] text-[var(--color-text)]'
                                                  : 'text-[var(--color-text-secondary)]'
                                              }`}
                                            >
                                              <span className="w-7 text-right pr-2 select-none opacity-60 tabular-nums">
                                                {line.oldLine ?? '-'}
                                              </span>
                                              <span className="w-7 text-right pr-3 select-none opacity-60 tabular-nums">
                                                {line.newLine ?? '+'}
                                              </span>
                                              <span
                                                className={`w-4 select-none font-semibold ${
                                                  isAdd
                                                    ? 'text-[var(--color-success)]'
                                                    : isDel
                                                    ? 'text-[var(--color-danger)]'
                                                    : ''
                                                }`}
                                              >
                                                {isAdd ? '+' : isDel ? '-' : ' '}
                                              </span>
                                              <span className="whitespace-pre">{line.content}</span>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}

                              {/* Message Action Bar:
                                  3. 边框只套一层：容器里的按钮不加边框，鼠标悬停时变底色；
                                  4. 外圆角(10px) = 内圆角(6px) + 内边距(4px / p-1)
                                  5. 点赞、复制成功弹性动效，复制成功 2.5s 自动恢复 */}
                              <div className="pt-1 flex items-center justify-between text-[12px]">
                                <div className="inline-flex items-center gap-1 p-1 rounded-[10px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-panel)]">
                                  <button
                                    type="button"
                                    onClick={() => handleCopyMessage(msg.id, msg.content)}
                                    aria-label={copiedMessageId === msg.id ? '已复制文案' : '复制文案'}
                                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] transition-colors cursor-pointer font-medium ${
                                      copiedMessageId === msg.id
                                        ? 'bg-[var(--color-success-bg)] text-[var(--color-success)] animate-spring-pop'
                                        : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                                    }`}
                                    title="复制回答文本"
                                  >
                                    {copiedMessageId === msg.id ? (
                                      <>
                                        <Check className="w-3.5 h-3.5 text-[var(--color-success)] inline-icon" />
                                        <span>已复制文案</span>
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="w-3.5 h-3.5 inline-icon" />
                                        <span>复制文案</span>
                                      </>
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setInputText(`针对「${msg.agentName || primaryAgent.name}」方案提出追问：\n`);
                                      addToast('已填入输入框', '可在下方继续输入追问');
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                                    title="引用追问"
                                  >
                                    <MessageSquare className="w-3.5 h-3.5 inline-icon" />
                                    <span>引用追问</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      createTaskFromInput(msg.content.slice(0, 40));
                                      addToast('已转为任务工单', '已生成对应任务并在任务拓扑中排期');
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                                    title="转为研发任务"
                                  >
                                    <Plus className="w-3.5 h-3.5 inline-icon" />
                                    <span>转为任务</span>
                                  </button>
                                </div>

                                <div className="inline-flex items-center p-1 rounded-[10px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-panel)]">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setLikedMessages((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }));
                                      addToast(
                                        likedMessages[msg.id] ? '已取消评价' : '感谢评价',
                                        likedMessages[msg.id] ? '已撤回反馈' : '已记录优质回复样本'
                                      );
                                    }}
                                    aria-pressed={Boolean(likedMessages[msg.id])}
                                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] transition-colors cursor-pointer ${
                                      likedMessages[msg.id]
                                        ? 'bg-[var(--color-surface)] text-[var(--color-text)] font-medium shadow-2xs animate-spring-pop'
                                        : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                                    }`}
                                    title="点赞反馈"
                                  >
                                    <ThumbsUp className="w-3 h-3 inline-icon" />
                                    <span className="text-[11px]">{likedMessages[msg.id] ? '已赞' : '有帮助'}</span>
                                  </button>
                                </div>
                              </div>
                            </div>
                          </motion.div>
                        );
                      })}
                    </AnimatePresence>

                    {/* Animated Thinking & Streaming Indicator */}
                    {isGenerating &&
                      (spaceMode === 'single' ? (
                        <DirectStatusLine text={generatingStep} />
                      ) : (
                        <motion.div
                          initial={{ opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0 }}
                          className="flex items-start gap-3.5 p-4 rounded-[14px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-panel)]"
                        >
                          <div className="w-8 h-8 rounded-full bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)] flex items-center justify-center shrink-0">
                            <Bot className="w-4 h-4 text-[var(--color-text)]" />
                          </div>
                          <div className="flex-1 space-y-1.5">
                            <div className="flex items-center gap-2">
                              <span className="text-[13px] font-semibold text-[var(--color-text)]">
                                多智能体协同引擎
                              </span>
                              <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--color-success)]">
                                <Loader2 className="w-3 h-3 animate-spin inline-icon" />
                                流式推理中
                              </span>
                            </div>
                            <p className="text-[12.5px] text-[var(--color-text-secondary)] font-mono">
                              {generatingStep}
                            </p>
                          </div>
                        </motion.div>
                      ))}

                    {chatInlineApprovals.length > 0 && (
                      <div data-testid="chat-inline-approvals" className="space-y-3">
                        {chatInlineApprovals.map((approval) => (
                          <ChatInlineApprovalCard
                            key={approval.id}
                            approval={approval}
                            isRealDataMode={isRealDataMode}
                            onApprove={(target) =>
                              handleApprovalAction(target.id, '已批准')
                            }
                            onReject={(target) =>
                              handleApprovalAction(target.id, '已拒绝')
                            }
                            onReturn={(target) =>
                              handleApprovalAction(target.id, '驳回')
                            }
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>

          {/* Non-overlapping Flex Footer: Jump-to-latest row + Composer */}
          <div className="shrink-0 px-3 md:px-6 pb-4 pt-2 bg-[var(--color-surface)]">
            {showJumpToLatest && (
              <div className="flex justify-center mb-2">
                {spaceMode === 'single' ? (
                  <button
                    type="button"
                    data-testid="jump-to-latest-btn"
                    aria-label="滚动到底部"
                    onClick={() => scrollToBottom(true)}
                    className="h-8 px-3 rounded-full bg-[var(--color-surface-elevated)] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] border border-[var(--color-border)] shadow-sm flex items-center gap-1.5 text-[12px] transition-colors cursor-pointer"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                    <span>回到底部</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="jump-to-latest-btn"
                    onClick={() => scrollToBottom(true)}
                    className="px-3.5 py-1.5 rounded-full bg-[var(--color-text)] text-[var(--color-surface)] text-[12px] font-medium shadow-sm flex items-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer"
                  >
                    <ArrowDown className="w-3.5 h-3.5 inline-icon" />
                    <span>跳至最新</span>
                  </button>
                )}
              </div>
            )}

            {spaceMode === 'single' ? (
              <div className="max-w-[750px] mx-auto">
                <CodexComposer
                  value={inputText}
                  onChange={setInputText}
                  onSend={handleSend}
                  placeholder="和 NexusAgent 一起工作"
                  isGenerating={isGenerating}
                  isBudgetPaused={isBudgetPaused}
                  approvalMode={approvalMode}
                  onApprovalModeChange={handleApprovalModeChange}
                  selectedModel={selectedModel}
                  onModelChange={setSelectedModel}
                  reasoningEffort={reasoningEffort}
                  onReasoningEffortChange={setReasoningEffort}
                  onAttach={() => addToast('添加附件', '支持附加上下文文档或代码片段')}
                  testIdPrefix="direct"
                  rows={2}
                />
              </div>
            ) : (
              <div className="max-w-[780px] mx-auto bg-[var(--color-surface-elevated)] rounded-[18px] surface-elevated focus-dual-ring p-3">
                <div
                  data-testid="composer-quick-prompts"
                  className="flex items-center gap-1 pb-2 mb-2 shadow-[inset_0_-1px_0_0_var(--color-border)] overflow-x-auto text-[11.5px]"
                >
                  <span className="text-[var(--color-text-secondary)] whitespace-nowrap shrink-0 pr-1 font-medium">
                    {isBusinessProject ? '业务指令:' : '研发指令:'}
                  </span>
                  {dynamicQuickPrompts.map((qp) => (
                    <button
                      key={qp.label}
                      type="button"
                      onClick={() => handleQuickPrompt(qp.text)}
                      className="px-2.5 py-1 rounded-[6px] bg-transparent text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] whitespace-nowrap transition-colors cursor-pointer"
                    >
                      {qp.label}
                    </button>
                  ))}
                  {demoControlsVisible && (
                    <button
                      type="button"
                      onClick={handleSimulateSwarm}
                      disabled={isGenerating || isBudgetPaused}
                      className="px-2.5 py-1 rounded-[6px] bg-[var(--color-surface-muted)] text-[var(--color-text)] font-medium hover:bg-[var(--color-surface-hover)] flex items-center gap-1 whitespace-nowrap transition-colors cursor-pointer shrink-0 disabled:opacity-50 ml-auto"
                    >
                      <Play className="w-3 h-3 fill-current inline-icon" />
                      <span>{spaceMode === 'router' ? '总管一键协同派发' : '模拟多角色协同讨论'}</span>
                    </button>
                  )}
                </div>

                {showMentionMenu && (
                  <div className="mb-2 p-1.5 rounded-[12px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-panel)] flex items-center gap-1 flex-wrap">
                    <span className="text-[11px] text-[var(--color-text-secondary)] px-1.5">
                      按角色提及分发:
                    </span>
                    {agents.slice(0, 8).map((ag) => {
                      const role = `@${ag.displayName || ag.name}`;
                      return (
                        <button
                          key={ag.id}
                          type="button"
                          onClick={() => {
                            setInputText((prev) => `${prev} ${role} `.trimStart());
                            setShowMentionMenu(false);
                          }}
                          className="px-2 py-0.5 rounded-[6px] text-[12px] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                        >
                          {role}
                        </button>
                      );
                    })}
                  </div>
                )}

                <textarea
                  rows={2}
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  onCompositionStart={() => {
                    isComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    isComposingRef.current = false;
                    lastCompositionEndAtRef.current = Date.now();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const nativeEvt = e.nativeEvent as KeyboardEvent;
                      const blocked = shouldBlockEnterSend(
                        {
                          isComposing: nativeEvt.isComposing || isComposingRef.current,
                          keyCode: nativeEvt.keyCode || e.keyCode,
                          shiftKey: e.shiftKey,
                        },
                        lastCompositionEndAtRef.current,
                        Date.now(),
                        500
                      );
                      if (blocked) {
                        if (!e.shiftKey) e.preventDefault();
                        return;
                      }
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  placeholder={`向 ${currentProject.name} 发送消息…`}
                  className="w-full resize-none bg-transparent text-[14px] text-[var(--color-text)] placeholder:text-[var(--color-text-secondary)] focus:outline-none focus:!shadow-none"
                />

                <div className="flex items-center justify-between pt-2 shadow-[inset_0_1px_0_0_var(--color-border)] gap-2 flex-wrap">
                  <div className="flex items-center gap-1 flex-wrap">
                    <button
                      type="button"
                      onClick={() => addToast('附件上传', '支持将本地设计图或文档片段追加至上下文')}
                      title="上传文件"
                      aria-label="上传文件"
                      className="h-7 w-7 rounded-[6px] flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] transition-colors cursor-pointer"
                    >
                      <Paperclip className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowMentionMenu((m) => !m)}
                      title="提及智能体角色"
                      aria-label="提及智能体角色"
                      className={`h-7 w-7 rounded-[6px] flex items-center justify-center transition-colors cursor-pointer ${
                        showMentionMenu
                          ? 'bg-[var(--color-surface-muted)] text-[var(--color-text)]'
                          : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
                      }`}
                    >
                      <AtSign className="w-3.5 h-3.5" />
                    </button>
                    <CustomSelect
                      ariaLabel="切换基础模型"
                      variant="ghost"
                      size="xs"
                      placement="top"
                      value={selectedModel}
                      options={[
                        { value: 'GPT-4o', label: 'GPT-4o' },
                        { value: 'DeepSeek-R1', label: 'DeepSeek-R1' },
                        { value: 'Claude 3.5 Sonnet', label: 'Claude 3.5 Sonnet' },
                        { value: 'GPT-4o-mini', label: 'GPT-4o-mini' },
                      ]}
                      onChange={(val) => setSelectedModel(val)}
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="px-2 py-1 rounded-[6px] bg-[var(--color-panel)] text-[11px] font-mono tabular-nums text-[var(--color-text-secondary)] hidden sm:inline-flex items-center gap-1">
                      <span>预估 ~{(liveCostEstimate.estimatedTokens / 1000).toFixed(1)}k tok</span>
                      <span>·</span>
                      <span className="font-semibold text-[var(--color-text)]">
                        ¥{liveCostEstimate.estimatedCostRmb.toFixed(2)}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={handleSend}
                      disabled={!inputText.trim() || isGenerating || isBudgetPaused}
                      title="发送消息"
                      aria-label="发送消息"
                      className="w-7 h-7 rounded-[6px] bg-[var(--color-text)] text-[var(--color-surface)] flex items-center justify-center hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-40"
                    >
                      <Send className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
            )}
          </div>

          {rightPanelPrefs.open && (
            <GoalOutputPanel
              goalId={currentConv.id}
              goalTitle={currentConv.title}
              outputs={currentGoalContextData.outputs}
              tasks={tasks}
              runs={runs}
              subAgents={currentGoalSubAgents}
              changes={currentGoalChanges}
              revertedChangeIds={currentRevertedChangeIds}
              tabs={currentGoalPanelState.tabs}
              activeTabId={currentGoalPanelState.activeTabId}
              width={resolvedRightPanelWidth}
              maxSplitWidth={maxSplitWidth}
              isDrawerMode={isRightPanelDrawer}
              isFullWidth={rightPanelFullWidth}
              onWidthChange={handleRightPanelWidthChange}
              onSelectTab={handleSelectRightPanelTab}
              onCloseTab={handleCloseRightPanelTab}
              onAddNewTab={handleAddNewTab}
              onOpenOutput={handleOpenOutputInRightPanel}
              onOpenTasksTab={handleOpenTasksTab}
              onOpenSubAgentsTab={handleOpenSubAgentsTab}
              onOpenChangesTab={handleOpenChangesTab}
              onClearChangesSubAgentFilter={handleClearChangesSubAgentFilter}
              onOpenSideChatTab={handleOpenSideChatTab}
              onOpenTerminalTab={handleOpenTerminalTab}
              onUpdateSubAgentStatus={handleUpdateSubAgentStatus}
              onRequestRevertChanges={handleRequestRevertChanges}
              onToggleFullWidth={() => setRightPanelFullWidth((f) => !f)}
              onClosePanel={handleCloseRightPanel}
            />
          )}
        </div>
      )}

      {/* 变更撤销确认弹窗（应用内弹窗，不使用 window.confirm） */}
      <RevertConfirmDialog
        isOpen={Boolean(revertDialogState)}
        targetLabel={revertDialogState?.label || ''}
        onCancel={() => setRevertDialogState(null)}
        onConfirm={handleConfirmRevert}
      />

      {/* 创建频道弹窗（仅 ?dev=1 多智能体频道使用） */}
      <CreateChannelModal
        isOpen={isCreateChannelOpen}
        onClose={() => setIsCreateChannelOpen(false)}
        existingChannelNames={channels.map((c) => c.name)}
        agents={agents}
        onCreateChannel={handleCreateChannel}
      />
    </PageShell>
  );
};
