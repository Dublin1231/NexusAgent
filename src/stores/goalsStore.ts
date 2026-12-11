import type {
  Conversation,
  EvidenceFile,
  ExecutorConfig,
  GoalDivisionMode,
  LocalExecutionMode,
  ModelProviderId,
  ModuleId,
  ProjectItem,
  TaskNode,
  ToastItem,
} from '../types/platform';
import { INITIAL_CONVERSATIONS, INITIAL_PROJECTS, INITIAL_TASKS } from '../data/initialData';
import { goalsApi } from '../services/api/goalsApi';
import {
  conversationsApi,
  dispatchReasons,
  type DispatchGoalResult,
  type SendUserMessageResult,
} from '../services/api/conversationsApi';
import { tasksApi, type TaskStateAction } from '../services/api/tasksApi';
import type { RealApiError } from '../services/api/http';
import { buildRouterDispatchPlan } from '../utils/soloCompanyHelpers';
import { DIRECT_ASSISTANT_NAME } from '../utils/directThreadHelpers';
import {
  ACTIVE_PROJECT_STORAGE_KEY,
  applySplitSuggestionDecision,
  classifyGoal,
  loadRecentProjectsFromStorage,
  resolveGoalSubmitStrategy,
} from '../utils/workbenchHelpers';
import { generateCustomerReplyDraft, isCustomerReplyPrompt } from '../utils/customerDraftHelpers';
import { createStore, type Store } from './createStore';

/** real 模式尚未打开任何项目时的占位（不是演示数据，不会写入后端） */
export const NO_PROJECT_PLACEHOLDER: ProjectItem = {
  id: '',
  name: '未打开项目',
  status: '需关注',
  branch: '无 Git',
  commit: '',
  candidateBranch: '无 Git',
  candidateCommit: '',
  updatedAt: '',
  directory: '',
  directory_path: null,
  isGit: false,
};

export interface GoalsStoreDeps {
  isRealMode: boolean;
  getExecutors: () => ExecutorConfig[];
  getActiveProviderId: () => ModelProviderId;
  getSelectedModel: () => string;
  isBudgetPaused: () => boolean;
  recordCostUsage: (costRmb: number) => void;
  setActiveModule: (m: ModuleId) => void;
  addToast: (title: string, description?: string, type?: ToastItem['type']) => void;
  prependEvidence: (file: EvidenceFile) => void;
  refreshRealSnapshot: () => Promise<void>;
  realAction: (fn: () => Promise<unknown>, okTitle: string, okDesc?: string) => Promise<boolean>;
}

export interface GoalsStoreState {
  projects: ProjectItem[];
  activeProjectId: string;
  currentProject: ProjectItem;
  setActiveProjectId: (id: string) => void;
  createProject: (input: {
    name: string;
    projectType?: 'dev' | 'business';
    businessGoal?: string;
    directory: string;
    branch: string;
    candidateBranch?: string;
  }) => ProjectItem;
  updateProjectBranch: (projectId: string, branch: string) => void;
  openLocalProject: (project: ProjectItem, warning?: string) => void;
  removeProject: (projectId: string) => void;

  isStartPage: boolean;
  setIsStartPage: (v: boolean) => void;
  localMode: LocalExecutionMode;
  setLocalMode: (m: LocalExecutionMode) => void;
  goalDivisionMode: GoalDivisionMode;
  setGoalDivisionMode: (m: GoalDivisionMode) => void;

  conversations: Conversation[];
  activeConversationId: string;
  setActiveConversationId: (id: string) => void;
  sendMessage: (
    convId: string,
    content: string,
    modelName?: string,
    mode?: 'router' | 'single' | 'multi',
    autoDispatch?: boolean
  ) => Promise<void>;
  confirmRouterDispatch: (convId: string, messageId: string) => Promise<void>;
  appendGoalMessage: (convId: string, content: string, runId?: string) => Promise<SendUserMessageResult | null>;
  loadConversationContext: (convId: string) => Promise<void>;
  createNewConversation: (mode?: 'router' | 'single' | 'multi', agentId?: string) => void;
  toggleConversationMode: (convId: string, mode: 'router' | 'single' | 'multi') => void;
  submitStartPagePrompt: (
    prompt: string,
    modelName?: string,
    autoDispatch?: boolean,
    divisionModeOverride?: GoalDivisionMode
  ) => Promise<void>;
  switchGoalToCollab: (convId: string) => void;
  respondToSplitSuggestion: (
    convId: string,
    messageId: string,
    decision: 'accept' | 'continue'
  ) => void;
  recordCustomerReplyEvidence: (
    convId: string,
    messageId: string,
    finalDraftText: string,
    customerMessage: string
  ) => void;
  discardCustomerReplyDraft: (convId: string, messageId: string) => void;

  tasks: TaskNode[];
  activeTaskId: string;
  setActiveTaskId: (id: string) => void;
  createTaskFromInput: (text: string) => void;
  resolveBlockerTask: (taskId: string) => void;
  applyTaskAction: (
    taskId: string,
    action: TaskStateAction,
    expectedVersion?: number
  ) => Promise<void>;
  advanceTaskStatus: (taskId: string, targetStatus?: TaskNode['status']) => void;
  autoSimulateAllTasks: () => void;

  applyGoalsSnapshot: (snap: {
    projects: ProjectItem[];
    conversations: Conversation[];
    tasks: TaskNode[];
  }) => void;
}

function resolveCurrentProject(projects: ProjectItem[], activeProjectId: string): ProjectItem {
  return projects.find((p) => p.id === activeProjectId) || projects[0] || NO_PROJECT_PLACEHOLDER;
}

export function createGoalsStore(
  isRealMode: boolean,
  getDeps: () => GoalsStoreDeps
): Store<GoalsStoreState> {
  const initialProjects = isRealMode ? [] : loadRecentProjectsFromStorage(INITIAL_PROJECTS);
  const initialActiveProjectId = (() => {
    try {
      const saved =
        typeof window !== 'undefined' ? window.localStorage?.getItem(ACTIVE_PROJECT_STORAGE_KEY) : null;
      if (saved && initialProjects.some((p) => p.id === saved)) return saved;
    } catch {}
    return initialProjects[0]?.id || 'proj-cs';
  })();

  const baseStore = createStore<GoalsStoreState>({
    projects: initialProjects,
    activeProjectId: initialActiveProjectId,
    currentProject: resolveCurrentProject(initialProjects, initialActiveProjectId),
    isStartPage: true,
    localMode: 'local',
    goalDivisionMode: 'auto',
    conversations: isRealMode ? [] : INITIAL_CONVERSATIONS,
    activeConversationId: 'conv-3',
    tasks: isRealMode ? [] : INITIAL_TASKS,
    activeTaskId: 'task-3a',

    setActiveProjectId: (id) => {
      updateState((prev) => {
        const targetProj = prev.projects.find((p) => p.id === id);
        const hasGoal = prev.conversations.some((c) => c.projectId === id);
        return {
          ...prev,
          activeProjectId: id,
          localMode: targetProj && targetProj.isGit === false ? 'local' : prev.localMode,
          isStartPage: !hasGoal ? true : prev.isStartPage,
        };
      });
    },

    createProject: (input) => {
      const now = new Date();
      const updatedAt = `2026-10-31 ${now.getHours().toString().padStart(2, '0')}:${now
        .getMinutes()
        .toString()
        .padStart(2, '0')}`;
      const pType = input.projectType || 'dev';
      const newProj: ProjectItem = {
        id: `proj-${Date.now()}`,
        name: input.name.trim(),
        projectType: pType,
        businessGoal: input.businessGoal?.trim(),
        status: '正常运行',
        branch: pType === 'business' ? '业务主线' : input.branch.trim() || 'main',
        commit: pType === 'business' ? 'biz-v1' : Math.random().toString(16).slice(2, 9),
        candidateBranch:
          pType === 'business'
            ? '阶段目标评审'
            : input.candidateBranch?.trim() || 'work/codex-space',
        candidateCommit: Math.random().toString(16).slice(2, 9),
        updatedAt,
        directory:
          pType === 'business'
            ? `business://${input.name.trim()}`
            : input.directory.trim() || `/workspace/${input.name.trim()}`,
      };
      updateState((prev) => ({
        ...prev,
        projects: [newProj, ...prev.projects],
      }));
      baseStore.getState().setActiveProjectId(newProj.id);
      return newProj;
    },

    updateProjectBranch: (projectId, branch) => {
      updateState((prev) => ({
        ...prev,
        projects: prev.projects.map((p) => (p.id === projectId ? { ...p, branch } : p)),
      }));
    },

    openLocalProject: (project, warning) => {
      const deps = getDeps();
      updateState((prev) => {
        const filtered = prev.projects.filter(
          (p) => p.directory !== project.directory && p.id !== project.id
        );
        const hasGoal = prev.conversations.some((c) => c.projectId === project.id);
        return {
          ...prev,
          projects: [project, ...filtered],
          activeProjectId: project.id,
          localMode: project.isGit === false ? 'local' : prev.localMode,
          isStartPage: !hasGoal ? true : prev.isStartPage,
        };
      });
      if (warning) {
        deps.addToast(`已打开 ${project.name}`, warning, 'warning');
      } else {
        deps.addToast(`已切换项目 ${project.name}`, project.directory);
      }
    },

    removeProject: (projectId) => {
      const deps = getDeps();
      updateState((prev) => {
        if (prev.projects.length <= 1) {
          deps.addToast('至少保留一个工作区记录', '移除记录不会删除磁盘上的本地文件夹', 'warning');
          return prev;
        }
        const next = prev.projects.filter((p) => p.id !== projectId);
        const nextActiveId =
          prev.activeProjectId === projectId && next[0] ? next[0].id : prev.activeProjectId;
        deps.addToast('已从最近项目移除', '仅移除工作台记录，磁盘文件未受影响');
        return {
          ...prev,
          projects: next,
          activeProjectId: nextActiveId,
        };
      });
    },

    setIsStartPage: (v) => updateState({ isStartPage: v }),
    setLocalMode: (m) => updateState({ localMode: m }),
    setGoalDivisionMode: (m) => updateState({ goalDivisionMode: m }),
    setActiveConversationId: (id) => updateState({ activeConversationId: id }),

    confirmRouterDispatch: async (convId, messageId) => {
      const deps = getDeps();
      let addedCost = 0.08;
      let dispatchResult: DispatchGoalResult | null = null;
      if (deps.isRealMode) {
        const target = baseStore.getState().conversations.find((c) => c.id === convId);
        const willExecuteCommand = target?.mode !== 'single';
        try {
          dispatchResult = await conversationsApi.dispatch(convId, { willExecuteCommand });
        } catch (err) {
          const apiError = err as RealApiError & { data?: { reasons?: Array<{ reason: string; message: string }> } };
          const reasonText = dispatchReasons(apiError).join('；');
          deps.addToast(
            '派发未通过',
            reasonText || `${apiError.message}${apiError.code ? `（${apiError.code}）` : ''}`,
            'danger'
          );
          if (apiError.code === 42210) deps.setActiveModule('tasks');
          return;
        }
      }
      updateState((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) => {
          if (c.id !== convId) return c;
          return {
            ...c,
            messages: c.messages.map((m) => {
              if (m.id !== messageId || !m.routerDispatch) return m;
              addedCost = m.routerDispatch.totalEstimatedCostRmb;
              const branch = dispatchResult?.branch || undefined;
              const queuePosition = dispatchResult?.queuePosition ?? 0;
              return {
                ...m,
                routerDispatch: {
                  ...m.routerDispatch,
                  dispatched: true,
                  intentSummary: queuePosition > 0
                    ? `${m.routerDispatch.intentSummary} · 排队中 · 第 ${queuePosition} 位`
                    : m.routerDispatch.intentSummary,
                  steps: m.routerDispatch.steps.map((s, idx) => ({
                    ...s,
                    status: idx === 0 ? 'completed' : idx === 1 ? 'running' : 'pending',
                  })),
                },
              };
            }),
          };
        }),
      }));
      deps.recordCostUsage(addedCost);
      const summary = dispatchResult
        ? `任务 ${dispatchResult.taskId || '已创建'} · 运行 ${dispatchResult.runId || '排队中'}${
            dispatchResult.queuePosition > 0 ? ` · 第 ${dispatchResult.queuePosition} 位` : ''
          }`
        : `已计入今日用量 ¥${addedCost.toFixed(2)}`;
      deps.addToast('已派发团队协作任务', summary);
      if (deps.isRealMode) await deps.refreshRealSnapshot();
    },

    appendGoalMessage: async (convId, content, runId) => {
      const deps = getDeps();
      if (!deps.isRealMode) return null;
      try {
        const result = await conversationsApi.sendMessage(convId, content, runId);
        if (result.notice) deps.addToast('消息已追加', result.notice);
        await deps.refreshRealSnapshot();
        return result;
      } catch (err) {
        const apiError = err as RealApiError;
        deps.addToast('消息追加未成功', `${apiError.message}${apiError.code ? `（${apiError.code}）` : ''}`, 'danger');
        return null;
      }
    },

    loadConversationContext: async (convId) => {
      const deps = getDeps();
      if (!deps.isRealMode) return;
      const [context, subagents] = await Promise.all([
        conversationsApi.context(convId),
        conversationsApi.subagents(convId),
      ]);
      updateState((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) =>
          c.id === convId
            ? {
                ...c,
                title: context.title || c.title,
                threadStatus: context.status,
              }
            : c
        ),
      }));
      void subagents;
    },

    sendMessage: async (
      convId,
      content,
      modelName = 'GPT-4o',
      mode,
      autoDispatch = true
    ) => {
      const deps = getDeps();
      if (!content.trim()) return;
      if (deps.isBudgetPaused()) {
        deps.addToast('今日预算已达上限 · 已暂停', '请在设置中调高日预算后再发起新对话执行', 'danger');
        return;
      }
      if (deps.isRealMode) {
        const result = await baseStore.getState().appendGoalMessage(convId, content, undefined);
        if (!result) return;
        return;
      }

      const now = new Date();
      const nowStr = `${(now.getMonth() + 1).toString().padStart(2, '0')}-${now
        .getDate()
        .toString()
        .padStart(2, '0')} ${now.getHours().toString().padStart(2, '0')}:${now
        .getMinutes()
        .toString()
        .padStart(2, '0')}`;
      const userMsgId = `msg-${Date.now()}`;
      const replyId = `msg-reply-${Date.now() + 1}`;
      const effectiveMode = mode || 'router';

      updateState((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) => {
          if (c.id !== convId) return c;
          return {
            ...c,
            mode: effectiveMode,
            updatedAt: '刚刚',
            messages: [
              ...c.messages,
              {
                id: userMsgId,
                senderType: 'user',
                timestamp: nowStr,
                content,
              },
            ],
          };
        }),
      }));

      let aiText = '';
      let chatUnavailable = deps.isRealMode;
      let chatUnavailableTitle = '对话后端未接入';
      let chatUnavailableText = '对话后端未接入。当前 real 模式尚未接入对话后端，本次消息未发送给任何模型。';
      let chatUnavailableToast = 'real 模式未接入对话后端，请使用目标 / 任务流程';
      if (!deps.isRealMode) {
        const currentProjectSnapshot = baseStore.getState().currentProject;
        try {
          const res = await fetch('/api/gemini/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              prompt: content,
              projectName: currentProjectSnapshot.name,
              model: modelName,
            }),
          });
          const data = await res.json().catch(() => null);
          if (res.ok && data?.reply) {
            aiText = data.reply;
          }
        } catch {
          // demo 模式沿用本地兜底回复
        }
      }

      if (chatUnavailable) {
        updateState((prev) => ({
          ...prev,
          conversations: prev.conversations.map((c) => {
            if (c.id !== convId) return c;
            return {
              ...c,
              updatedAt: '刚刚',
              messages: [
                ...c.messages,
                {
                  id: replyId,
                  senderType: 'agent',
                  agentName: '系统提示',
                  timestamp: nowStr,
                  content: chatUnavailableText,
                },
              ],
            };
          }),
        }));
        deps.addToast(chatUnavailableTitle, chatUnavailableToast, 'warning');
        return;
      }

      const currentProject = baseStore.getState().currentProject;
      const executors = deps.getExecutors();
      const projType = currentProject.projectType || 'dev';
      const dispatchPlan =
        effectiveMode === 'router'
          ? buildRouterDispatchPlan(content, modelName, projType, autoDispatch, executors)
          : undefined;

      if (dispatchPlan && autoDispatch) {
        deps.recordCostUsage(dispatchPlan.totalEstimatedCostRmb);
      } else {
        deps.recordCostUsage(0.04);
      }

      updateState((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) => {
          if (c.id !== convId) return c;
          const activeExec = executors[0] || { id: 'exec-codex', name: 'Codex' };
          const isMentionClaude = content.includes('@Claude');
          const isMentionQA = content.includes('@测试');

          const responderName =
            effectiveMode === 'router'
              ? '团队协作调度'
              : effectiveMode === 'single'
              ? activeExec.name || DIRECT_ASSISTANT_NAME
              : isMentionClaude
              ? 'Claude Code'
              : isMentionQA
              ? 'Codex · 测试'
              : activeExec.name;

          const responderIcon =
            effectiveMode === 'router'
              ? 'architect'
              : isMentionClaude
              ? 'architect'
              : isMentionQA
              ? 'qa'
              : 'fe';

          const fallbackContent =
            effectiveMode === 'router'
              ? projType === 'business'
                ? `已完成业务目标分析与任务拆解：\n\n1. **业务目标对齐**：聚焦项目「${currentProject.name}」，已将需求拆解为策略规划、内容产出与合规核验三个阶段。\n2. **用量评估**：本轮团队协作预计消耗 \`${dispatchPlan?.totalEstimatedTokens} Tokens\`（约 \`¥${dispatchPlan?.totalEstimatedCostRmb.toFixed(2)}\`），已在下方展开派发流向卡片。\n3. **交付物沉淀**：各执行者完成后，产出方案将归档至存证中心供您核验。`
                : `已完成工程意图拆解与任务派发：\n\n1. **代码基线校验**：当前聚焦在 \`${currentProject.name}\` (\`${currentProject.branch} @ ${currentProject.commit}\`)。\n2. **执行者派发方案**：已将「${content.slice(0, 32)}」拆解派发给 \`Claude Code\`、\`Codex\` 与 \`Codex · 测试\`（详见上方派发卡片）。\n3. **用量估算**：本轮预计消耗 \`${dispatchPlan?.totalEstimatedTokens} Tokens\`（约 \`¥${dispatchPlan?.totalEstimatedCostRmb.toFixed(2)}\`）。`
              : effectiveMode === 'single'
              ? projType === 'business'
                ? `已结合工作区 **${currentProject.name}** 的业务上下文完成梳理：\n\n- 针对「${content.slice(0, 36)}」，已对齐当前目标与最近执行记录，可直接展开上方工作日志查看检索明细。`
                : `已检查工作区 **${currentProject.name}**（分支 \`${currentProject.branch}\`）的上下文与脚本输出：\n\n- 针对「${content.slice(0, 36)}」，核心检查均已完成且类型校验无异常。如需进一步修改代码或运行回归命令，请直接继续说明。`
              : `已收到指令并分析完毕：\n\n1. **项目上下文**：当前聚焦在 \`${currentProject.name}\`。\n2. **执行方案**：针对任务「${content.slice(0, 36)}...」，相关执行者协作链条已就绪。\n3. **存证留痕**：本轮执行记录已写入审计总线。`;

          const directToolCalls =
            projType === 'business'
              ? [
                  {
                    id: `tc-${Date.now()}`,
                    title: '读取 workspace-brief.md',
                    toolName: '文件读取',
                    duration: '0.4s',
                    status: 'completed' as const,
                    command: 'cat docs/workspace-brief.md',
                    output: `Workspace: ${currentProject.name}\nGoal: ${currentProject.businessGoal || '业务指标梳理与转化优化'}`,
                  },
                ]
              : [
                  {
                    id: `tc-read-${Date.now()}`,
                    title: '读取 package.json',
                    toolName: '文件读取',
                    duration: '0.3s',
                    status: 'completed' as const,
                    command: 'cat package.json',
                    output: '{\n  "name": "nexus-workspace",\n  "scripts": {\n    "typecheck": "tsc --noEmit",\n    "test": "vitest run"\n  }\n}',
                  },
                  {
                    id: `tc-cmd-${Date.now() + 1}`,
                    title: '检查工作区分支与类型状态',
                    toolName: 'Shell 沙箱',
                    duration: '1.1s',
                    status: 'completed' as const,
                    command: 'git status --short && pnpm typecheck',
                    output: `On branch ${currentProject.branch}\n✓ tsc --noEmit passed (0 errors)`,
                  },
                ];

          return {
            ...c,
            mode: effectiveMode,
            updatedAt: '刚刚',
            messages: [
              ...c.messages,
              {
                id: replyId,
                senderType: 'agent',
                agentId: activeExec.id,
                agentName: responderName,
                agentRoleIcon: responderIcon,
                timestamp: nowStr,
                reasoningSummary:
                  effectiveMode === 'router'
                    ? `团队协作拆解 · 预估消耗 ¥${(dispatchPlan?.totalEstimatedCostRmb || 0.08).toFixed(2)} · 拆解派发给 3 个执行者`
                    : effectiveMode === 'single'
                    ? `已读取工作区 ${currentProject.name} 上下文并校验当前状态。`
                    : `调用 ${modelName} 分析项目 ${currentProject.name}`,
                routerDispatch: dispatchPlan,
                content: aiText || fallbackContent,
                toolCallTimestamp: nowStr,
                durationSec: effectiveMode === 'single' ? 12 : undefined,
                toolCalls:
                  effectiveMode === 'single'
                    ? directToolCalls
                    : projType === 'business'
                    ? [
                        {
                          id: `tc-${Date.now()}`,
                          title: `检索 ${currentProject.name} 业务知识库与增长指标`,
                          toolName: '业务知识引擎',
                          duration: '0.8s',
                          status: 'completed',
                          command: 'nexus-kb query --project="business" --topK=5',
                          output: '✓ 已命中 5 份行业竞品基准与 Q4 渠道转化率历史样本',
                        },
                      ]
                    : [
                        {
                          id: `tc-${Date.now()}`,
                          title: `检查 ${currentProject.name} 代码仓库状态`,
                          toolName: '代码检视器',
                          duration: '1.1s',
                          status: 'completed',
                          command: 'git status --short && pnpm typecheck',
                          output: 'M src/components/ChatPanel.tsx\nM src/routes/chat.ts\n✓ tsc --noEmit passed (0 errors)',
                        },
                      ],
              },
            ],
          };
        }),
      }));

      deps.addToast(
        effectiveMode === 'router'
          ? '已生成目标拆解方案'
          : effectiveMode === 'single'
          ? `${executors[0]?.name || DIRECT_ASSISTANT_NAME} 已响应`
          : '执行者已响应',
        `模型 ${modelName} 处理完毕`
      );
    },

    submitStartPagePrompt: async (
      prompt,
      modelNameOverride,
      autoDispatch = true,
      divisionModeOverride
    ) => {
      const deps = getDeps();
      const modelName = modelNameOverride ?? deps.getSelectedModel();
      const trimmed = prompt.trim();
      if (!trimmed) return;
      const st = baseStore.getState();

      if (deps.isRealMode) {
        try {
          const out = await goalsApi.createGoal({
            projectId: st.activeProjectId,
            prompt: trimmed,
            divisionMode: divisionModeOverride ?? st.goalDivisionMode,
            providerId: deps.getActiveProviderId(),
            model: modelName,
            autoDispatch,
          });
          await deps.refreshRealSnapshot();
          updateState({
            activeConversationId: out.goal.id,
            isStartPage: false,
          });
          deps.setActiveModule('chat');
        } catch (err) {
          const e = err as RealApiError;
          deps.addToast('创建目标未成功', `${e.message}${e.code ? `（${e.code}）` : ''}`, 'danger');
        }
        return;
      }

      if (deps.isBudgetPaused()) {
        deps.addToast('今日预算已达上限 · 已暂停', '请在设置 → 偏好设置调整每日预算后继续', 'danger');
        return;
      }

      const id = `conv-${Date.now()}`;
      const title = trimmed.length > 28 ? `${trimmed.slice(0, 28)}…` : trimmed;
      const now = new Date();
      const nowStr = `${(now.getMonth() + 1).toString().padStart(2, '0')}-${now
        .getDate()
        .toString()
        .padStart(2, '0')} ${now.getHours().toString().padStart(2, '0')}:${now
        .getMinutes()
        .toString()
        .padStart(2, '0')}`;
      const executors = deps.getExecutors();
      const primaryExecutor = executors[0] || { id: 'exec-codex', name: 'Codex' };
      const currentProject = st.currentProject;

      if (isCustomerReplyPrompt(trimmed)) {
        const draft = generateCustomerReplyDraft(trimmed);
        const taskId = `task-reply-${Date.now()}`;
        const replyTask: TaskNode = {
          id: taskId,
          number: `${st.tasks.length + 1}.`,
          title: `起草客户回复：${draft.customerMessage.slice(0, 18)}`,
          description: '独立完成起草客户回复草稿（人工复核复制，不自动发送）',
          goalTitle: '起草客户回复',
          status: '待审批',
          ownerId: primaryExecutor.id,
          ownerName: primaryExecutor.name,
          branch: currentProject.isGit === false ? '无 Git' : currentProject.branch || 'main',
          startedAt: '刚刚',
          duration: '约 10s',
          progress: 90,
          fileCount: 1,
          primaryFile: '客户回复草稿.md',
          additions: 0,
          deletions: 0,
          latestCommitMsg: '已生成带依据的客户回复草稿',
          latestCommitHash: currentProject.commit || 'HEAD',
          latestCommitTime: '刚刚',
          nextStep: '人工核对草稿后点击「复制回复」归档存证',
          notes:
            draft.sensitiveMatches.length > 0
              ? `命中敏感词：${draft.sensitiveMatches.join('、')}`
              : '常规售后回复草稿',
          dependencies: [],
        };

        const replyConv: Conversation = {
          id,
          projectId: st.activeProjectId,
          title: `起草客户回复 · ${draft.customerMessage.slice(0, 14)}`,
          subtitle: '独立完成 · 仅生成草稿，不会自动发送',
          pinned: false,
          updatedAt: '刚刚',
          mode: 'single',
          goalKind: 'single',
          goalAutoClassified: false,
          goalTaskIds: [taskId],
          primaryAgentId: primaryExecutor.id,
          threadStatus: 'idle',
          messages: [
            {
              id: `msg-u-${Date.now()}`,
              senderType: 'user',
              timestamp: nowStr,
              content: trimmed,
            },
            {
              id: `msg-draft-${Date.now() + 1}`,
              senderType: 'agent',
              agentId: primaryExecutor.id,
              agentName: primaryExecutor.name,
              timestamp: nowStr,
              reasoningSummary:
                draft.sensitiveMatches.length > 0
                  ? `已按规范起草回复，检测到敏感词（${draft.sensitiveMatches.join('、')}），建议人工确认后再复制使用。`
                  : '已结合项目演示规范起草回复草稿，供人工审阅复制。',
              content: '已为您整理回复草稿与参考依据，请审阅后再决定是否复制使用：',
              customerReplyDraft: draft,
              durationSec: 4,
            },
          ],
        };

        updateState((prev) => ({
          ...prev,
          tasks: [replyTask, ...prev.tasks],
          conversations: [replyConv, ...prev.conversations],
          activeConversationId: id,
          isStartPage: false,
        }));
        deps.setActiveModule('chat');
        deps.recordCostUsage(0.02);
        deps.addToast(
          '已生成客户回复草稿',
          draft.sensitiveMatches.length > 0
            ? '命中敏感词，请人工确认后再复制（不会自动发送）'
            : '仅生成草稿，不会自动发送'
        );
        return;
      }

      const modeChoice = divisionModeOverride ?? st.goalDivisionMode;
      const classification = classifyGoal(trimmed, { isGit: currentProject.isGit });
      const strategy = resolveGoalSubmitStrategy(modeChoice, classification);

      if (strategy === 'direct_collab') {
        const dispatchPlan = buildRouterDispatchPlan(
          trimmed,
          modelName,
          currentProject.projectType || 'dev',
          autoDispatch,
          executors
        );
        const createdTaskIds: string[] = [];
        const newTasks: TaskNode[] = dispatchPlan.steps.map((step, idx) => {
          const tid = `task-goal-${Date.now()}-${idx + 1}`;
          createdTaskIds.push(tid);
          return {
            id: tid,
            number: `${st.tasks.length + idx + 1}.`,
            title: step.taskSummary,
            description: `目标「${title}」团队协作拆解子任务`,
            goalTitle: title,
            status: idx === 0 ? '进行中' : idx === 1 ? '待开始' : '待审批',
            ownerId: step.agentId,
            ownerName: step.agentName,
            branch: currentProject.isGit === false ? '无 Git' : currentProject.branch || 'main',
            startedAt: '刚刚',
            duration: idx === 0 ? '约 15m' : '待排期',
            progress: idx === 0 ? 35 : 0,
            fileCount: idx === 0 ? 2 : 0,
            primaryFile: idx === 0 ? 'src/index.ts' : '待产出',
            additions: idx === 0 ? 24 : 0,
            deletions: idx === 0 ? 6 : 0,
            latestCommitMsg: step.taskSummary,
            latestCommitHash: currentProject.commit || 'HEAD',
            latestCommitTime: '刚刚',
            nextStep: '等待执行者产出并提交验收',
            notes: step.taskSummary,
            dependencies: idx === 0 ? [] : [createdTaskIds[idx - 1]],
          };
        });

        const newGoal: Conversation = {
          id,
          projectId: st.activeProjectId,
          title,
          subtitle: `已拆成 ${newTasks.length} 个任务 · ${dispatchPlan.steps.length} 个执行者`,
          pinned: false,
          updatedAt: '刚刚',
          mode: 'router',
          goalKind: 'collab',
          goalAutoClassified: false,
          goalTaskIds: createdTaskIds,
          primaryAgentId: primaryExecutor.id,
          threadStatus: 'running',
          messages: [
            {
              id: `msg-u-${Date.now()}`,
              senderType: 'user',
              timestamp: nowStr,
              content: trimmed,
            },
            {
              id: `msg-g-${Date.now() + 1}`,
              senderType: 'agent',
              agentId: primaryExecutor.id,
              agentName: '团队协作调度',
              timestamp: nowStr,
              content: `已将目标「${title}」拆解为 ${newTasks.length} 项子任务并分配至对应执行者。`,
              routerDispatch: dispatchPlan,
            },
          ],
        };

        updateState((prev) => ({
          ...prev,
          tasks: [...newTasks, ...prev.tasks],
          conversations: [newGoal, ...prev.conversations],
          activeConversationId: id,
          isStartPage: false,
        }));
        deps.setActiveModule('chat');
        deps.recordCostUsage(dispatchPlan.totalEstimatedCostRmb);
        deps.addToast('已按团队协作拆解', '已进入目标视图查看任务与待决策事项');
        return;
      }

      const taskId = `task-single-${Date.now()}`;
      const singleTask: TaskNode = {
        id: taskId,
        number: `${st.tasks.length + 1}.`,
        title,
        description: trimmed,
        goalTitle: title,
        status: '进行中',
        ownerId: primaryExecutor.id,
        ownerName: primaryExecutor.name,
        branch: currentProject.isGit === false ? '无 Git' : currentProject.branch || 'main',
        startedAt: '刚刚',
        duration: '进行中',
        progress: 20,
        fileCount: 1,
        primaryFile: 'README.md',
        additions: 4,
        deletions: 2,
        latestCommitMsg: title,
        latestCommitHash: currentProject.commit || 'HEAD',
        latestCommitTime: '刚刚',
        nextStep: '等待执行者输出改动',
        notes: trimmed,
        dependencies: [],
      };

      if (strategy === 'single_with_split_suggestion') {
        const previewPlan = buildRouterDispatchPlan(
          trimmed,
          modelName,
          currentProject.projectType || 'dev',
          false,
          executors
        );
        const stepCount = previewPlan.steps.length;
        const uniqueExecCount = new Set(previewPlan.steps.map((s) => s.agentName)).size || stepCount;

        const suggestedConv: Conversation = {
          id,
          projectId: st.activeProjectId,
          title,
          subtitle: '已先由 1 个执行者开始 · 等待确认是否拆分',
          pinned: false,
          updatedAt: '刚刚',
          mode: 'single',
          goalKind: 'single',
          goalAutoClassified: true,
          goalTaskIds: [taskId],
          primaryAgentId: primaryExecutor.id,
          threadStatus: 'idle',
          messages: [
            {
              id: `msg-u-${Date.now()}`,
              senderType: 'user',
              timestamp: nowStr,
              content: trimmed,
            },
            {
              id: `msg-suggest-${Date.now() + 1}`,
              senderType: 'agent',
              agentId: primaryExecutor.id,
              agentName: primaryExecutor.name,
              timestamp: nowStr,
              reasoningSummary: `已先由 ${primaryExecutor.name} 独立开始处理；${classification.reason}，如需多执行者并行可点击下方同意拆分。`,
              content: `我已先以**独立完成**方式接手「${title}」并检查工作区 **${currentProject.name}** 上下文。由于该目标涉及多个阶段，下方给出团队协作拆分建议，请确认是否拆分：`,
              splitSuggestion: {
                id: `split-${Date.now()}`,
                taskCount: stepCount,
                executorCount: uniqueExecCount,
                usageMultiplier: null,
                reason: classification.reason,
                proposedPlan: previewPlan,
                status: 'pending',
              },
              durationSec: 6,
            },
          ],
        };

        updateState((prev) => ({
          ...prev,
          tasks: [singleTask, ...prev.tasks],
          conversations: [suggestedConv, ...prev.conversations],
          activeConversationId: id,
          isStartPage: false,
        }));
        deps.setActiveModule('chat');
        deps.recordCostUsage(0.04);
        deps.addToast(
          '已先按独立完成启动，并生成拆分建议',
          `任务较大，可在对话中确认是否拆成 ${stepCount} 个任务`
        );
        return;
      }

      const newConv: Conversation = {
        id,
        projectId: st.activeProjectId,
        title,
        pinned: false,
        updatedAt: '刚刚',
        mode: 'single',
        goalKind: 'single',
        goalAutoClassified: modeChoice === 'auto',
        goalTaskIds: [taskId],
        primaryAgentId: primaryExecutor.id,
        threadStatus: 'idle',
        messages: [],
      };
      updateState((prev) => ({
        ...prev,
        tasks: [singleTask, ...prev.tasks],
        conversations: [newConv, ...prev.conversations],
        activeConversationId: id,
        isStartPage: false,
      }));
      deps.setActiveModule('chat');
      await baseStore.getState().sendMessage(id, trimmed, modelName, 'single', autoDispatch);
    },

    respondToSplitSuggestion: (convId, messageId, decision) => {
      const deps = getDeps();
      const st = baseStore.getState();
      const target = st.conversations.find((c) => c.id === convId);
      if (!target) return;
      const targetMsg = target.messages.find((m) => m.id === messageId);
      if (!targetMsg?.splitSuggestion || targetMsg.splitSuggestion.status !== 'pending') return;

      if (deps.isRealMode) {
        const suggestionId = targetMsg.splitSuggestion.id;
        void deps.realAction(
          () => goalsApi.decideSplit(convId, { decision, suggestionId }),
          decision === 'accept' ? '已确认拆分' : '已选择继续独立完成',
          decision === 'accept' ? '任务已创建；尚未接入真实执行者，任务处于待开始' : undefined
        );
        return;
      }

      const outcome = applySplitSuggestionDecision(targetMsg.splitSuggestion, decision);

      if (outcome.shouldSplitTasks) {
        const dispatchPlan = {
          ...targetMsg.splitSuggestion.proposedPlan,
          dispatched: true,
          steps: targetMsg.splitSuggestion.proposedPlan.steps.map((s, idx) => ({
            ...s,
            status: (idx === 0 ? 'running' : 'pending') as 'running' | 'pending',
          })),
        };
        const currentProject = st.currentProject;
        const createdTaskIds: string[] = [];
        const newTasks: TaskNode[] = dispatchPlan.steps.map((step, idx) => {
          const tid = `task-split-${Date.now()}-${idx + 1}`;
          createdTaskIds.push(tid);
          return {
            id: tid,
            number: `${st.tasks.length + idx + 1}.`,
            title: step.taskSummary,
            description: `由目标「${target.title}」确认拆分生成`,
            goalTitle: target.title,
            status: idx === 0 ? '进行中' : '待开始',
            ownerId: step.agentId,
            ownerName: step.agentName,
            branch: currentProject.isGit === false ? '无 Git' : currentProject.branch || 'main',
            startedAt: '刚刚',
            duration: '约 15m',
            progress: idx === 0 ? 30 : 0,
            fileCount: 0,
            primaryFile: '待产出',
            additions: 0,
            deletions: 0,
            latestCommitMsg: step.taskSummary,
            latestCommitHash: currentProject.commit || 'HEAD',
            latestCommitTime: '刚刚',
            nextStep: '等待执行者接手',
            notes: step.taskSummary,
            dependencies: idx === 0 ? [] : [createdTaskIds[idx - 1]],
          };
        });

        updateState((prev) => ({
          ...prev,
          tasks: [...newTasks, ...prev.tasks],
          conversations: prev.conversations.map((c) => {
            if (c.id !== convId) return c;
            return {
              ...c,
              mode: 'router',
              goalKind: 'collab',
              goalTaskIds: [...(c.goalTaskIds || []), ...createdTaskIds],
              subtitle: `已拆成 ${createdTaskIds.length} 个任务 · ${dispatchPlan.steps.length} 个执行者`,
              messages: [
                ...c.messages.map((m) =>
                  m.id === messageId
                    ? { ...m, splitSuggestion: outcome.updatedSuggestion }
                    : m
                ),
                {
                  id: `msg-split-ok-${Date.now()}`,
                  senderType: 'agent',
                  agentName: '团队协作调度',
                  timestamp: '刚刚',
                  content: `已确认拆分为 ${createdTaskIds.length} 项任务并进入团队协作目标视图。`,
                  routerDispatch: dispatchPlan,
                },
              ],
            };
          }),
        }));
        deps.recordCostUsage(dispatchPlan.totalEstimatedCostRmb);
        deps.addToast('已同意拆分并转为团队协作', `已生成 ${createdTaskIds.length} 项子任务`);
        return;
      }

      updateState((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) => {
          if (c.id !== convId) return c;
          return {
            ...c,
            splitSuggestionDismissed: true,
            subtitle: '独立完成',
            messages: c.messages.map((m) =>
              m.id === messageId
                ? {
                    ...m,
                    reasoningSummary: `已由 ${m.agentName || '当前执行者'} 继续以独立完成方式推进处理。`,
                    content: `我已继续以**独立完成**方式推进「${c.title}」，不再拆分为团队协作任务。`,
                    splitSuggestion: outcome.updatedSuggestion,
                  }
                : m
            ),
          };
        }),
      }));
      deps.addToast('已继续独立完成', '本目标不再弹出拆分建议');
    },

    recordCustomerReplyEvidence: (convId, messageId, finalDraftText, customerMessage) => {
      const deps = getDeps();
      const st = baseStore.getState();
      const currentProject = st.currentProject;
      const executors = deps.getExecutors();
      const now = new Date();
      const stamp = `${(now.getMonth() + 1).toString().padStart(2, '0')}-${now
        .getDate()
        .toString()
        .padStart(2, '0')} ${now.getHours().toString().padStart(2, '0')}:${now
        .getMinutes()
        .toString()
        .padStart(2, '0')}`;
      const evId = `ev-reply-${Date.now()}`;
      const snippet = (customerMessage || '客户咨询').slice(0, 14);
      const newEvidence: EvidenceFile = {
        id: evId,
        name: `客户回复草稿-${snippet}.md`,
        size: `${Math.max(1, Math.ceil(finalDraftText.length / 512))} KB`,
        type: '客户回复',
        taskGroup: '客户回复草稿',
        taskGroupCompleteness: '1/1',
        taskId: convId,
        taskTitle: `起草客户回复：${snippet}`,
        submitter: executors[0]?.name || 'Codex',
        updatedAt: stamp,
        status: '已核验',
        branch: currentProject.isGit === false ? '无 Git' : currentProject.branch || 'main',
        commit: currentProject.commit || 'HEAD',
        hash: `${Date.now().toString(16)}${'a7c9e2f14b8d0635'.repeat(3)}`.slice(0, 64),
        previewContent: `# 客户回复草稿（已人工复制）\n\n## 客户原消息\n${customerMessage}\n\n## 最终复制回复\n${finalDraftText}\n\n---\n> 说明：本平台仅生成草稿，由操作者人工核对并手动复制，未自动对外发送。`,
        chain: [
          { id: 'c1', title: '收到客户消息', description: `原文摘要：${snippet}`, timestamp: stamp, status: 'completed' },
          { id: 'c2', title: '生成带依据草稿', description: '按项目演示规范起草回复并完成敏感词规则校验', timestamp: stamp, status: 'completed' },
          { id: 'c3', title: '人工复核并复制', description: '已复制到剪贴板并写入存证记录（未自动发送）', timestamp: stamp, status: 'completed' },
        ],
      };

      deps.prependEvidence(newEvidence);
      updateState((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) => {
          if (c.id !== convId) return c;
          return {
            ...c,
            messages: c.messages.map((m) =>
              m.id === messageId && m.customerReplyDraft
                ? {
                    ...m,
                    customerReplyDraft: {
                      ...m.customerReplyDraft,
                      draftText: finalDraftText,
                      status: 'copied',
                      evidenceId: evId,
                    },
                  }
                : m
            ),
          };
        }),
      }));
      deps.addToast('已复制回复并写入存证', '可在左侧「存证 → 客户回复」中查看记录');
    },

    discardCustomerReplyDraft: (convId, messageId) => {
      updateState((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) => {
          if (c.id !== convId) return c;
          return {
            ...c,
            messages: c.messages.map((m) =>
              m.id === messageId && m.customerReplyDraft
                ? {
                    ...m,
                    customerReplyDraft: {
                      ...m.customerReplyDraft,
                      status: 'discarded',
                    },
                  }
                : m
            ),
          };
        }),
      }));
      getDeps().addToast('已丢弃回复草稿', '不会发送或写入存证', 'warning');
    },

    switchGoalToCollab: (convId) => {
      const deps = getDeps();
      const st = baseStore.getState();
      const target = st.conversations.find((c) => c.id === convId);
      if (!target) return;
      const firstUserText =
        target.messages.find((m) => m.senderType === 'user')?.content || target.title;
      const executors = deps.getExecutors();
      const currentProject = st.currentProject;
      const dispatchPlan = buildRouterDispatchPlan(
        firstUserText,
        deps.getSelectedModel(),
        currentProject.projectType || 'dev',
        true,
        executors
      );
      const createdTaskIds: string[] = [];
      const newTasks: TaskNode[] = dispatchPlan.steps.map((step, idx) => {
        const tid = `task-upgrade-${Date.now()}-${idx + 1}`;
        createdTaskIds.push(tid);
        return {
          id: tid,
          number: `${st.tasks.length + idx + 1}.`,
          title: step.taskSummary,
          description: `由目标「${target.title}」转为团队协作拆分`,
          goalTitle: target.title,
          status: idx === 0 ? '进行中' : '待开始',
          ownerId: step.agentId,
          ownerName: step.agentName,
          branch: currentProject.isGit === false ? '无 Git' : currentProject.branch || 'main',
          startedAt: '刚刚',
          duration: '约 15m',
          progress: idx === 0 ? 30 : 0,
          fileCount: 0,
          primaryFile: '待产出',
          additions: 0,
          deletions: 0,
          latestCommitMsg: step.taskSummary,
          latestCommitHash: currentProject.commit || 'HEAD',
          latestCommitTime: '刚刚',
          nextStep: '等待执行者接手',
          notes: step.taskSummary,
          dependencies: idx === 0 ? [] : [createdTaskIds[idx - 1]],
        };
      });
      updateState((prev) => ({
        ...prev,
        tasks: [...newTasks, ...prev.tasks],
        conversations: prev.conversations.map((c) => {
          if (c.id !== convId) return c;
          return {
            ...c,
            mode: 'router',
            goalKind: 'collab',
            goalTaskIds: [...(c.goalTaskIds || []), ...createdTaskIds],
            subtitle: `已拆成 ${createdTaskIds.length} 个任务 · ${dispatchPlan.steps.length} 个执行者`,
            messages: [
              ...c.messages,
              {
                id: `msg-collab-${Date.now()}`,
                senderType: 'agent',
                agentName: '团队协作调度',
                timestamp: '刚刚',
                content: `已将该目标切换为团队协作模式，并拆分为 ${createdTaskIds.length} 项子任务。`,
                routerDispatch: dispatchPlan,
              },
            ],
          };
        }),
      }));
      deps.addToast('已转为团队协作目标', '可在目标视图中查看拆分任务与审批进度');
    },

    createNewConversation: (mode = 'router', agentId = 'exec-codex') => {
      const deps = getDeps();
      const st = baseStore.getState();
      const executors = deps.getExecutors();
      const currentProject = st.currentProject;
      const id = `conv-${Date.now()}`;
      const primaryExec = executors[0] || { id: 'exec-codex', name: 'Codex' };
      const newConv: Conversation = {
        id,
        projectId: st.activeProjectId,
        title:
          mode === 'router'
            ? '团队协作任务拆解'
            : mode === 'multi'
            ? '多执行者联调会话'
            : '新对话',
        subtitle:
          mode === 'router'
            ? '交代目标后，拆成多个任务分配给执行者团队协作'
            : mode === 'multi'
            ? 'Claude Code、Codex、Codex · 测试 联合会话'
            : undefined,
        pinned: false,
        updatedAt: '刚刚',
        mode,
        primaryAgentId: agentId,
        threadStatus: mode === 'single' ? 'idle' : undefined,
        messages: [
          {
            id: `m-init-${Date.now()}`,
            senderType: 'agent',
            agentId,
            agentName:
              mode === 'router'
                ? '团队协作调度'
                : mode === 'single'
                ? primaryExec.name || DIRECT_ASSISTANT_NAME
                : executors.find((e) => e.id === agentId)?.name || primaryExec.name,
            agentRoleIcon: 'architect',
            timestamp: '刚刚',
            content:
              mode === 'router'
                ? `当前关联项目 **${currentProject.name}**。直接描述今天的目标，系统将评估拆解方案并分配至已接入的执行者。`
                : mode === 'single'
                ? `已连接工作区 **${currentProject.name}**${currentProject.projectType !== 'business' ? `（分支 \`${currentProject.branch}\`）` : ''}。请直接输入需要处理的任务或问题。`
                : `已加载项目 **${currentProject.name}**。请在下方输入需求或任务描述。`,
          },
        ],
      };
      updateState((prev) => ({
        ...prev,
        conversations: [newConv, ...prev.conversations],
        activeConversationId: id,
        isStartPage: false,
      }));
      deps.setActiveModule('chat');
      if (mode !== 'single') {
        deps.addToast('新会话已创建', `当前模式：${mode === 'router' ? '团队协作' : '多执行者频道'}`);
      }
    },

    toggleConversationMode: (convId, mode) => {
      updateState((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) => (c.id === convId ? { ...c, mode } : c)),
      }));
    },

    setActiveTaskId: (id) => updateState({ activeTaskId: id }),

    createTaskFromInput: (text) => {
      const deps = getDeps();
      if (!text.trim()) return;
      if (deps.isRealMode) {
        deps.addToast('新建任务未接入', '真实模式尚未接入任务创建入口', 'warning');
        return;
      }
      if (deps.isBudgetPaused()) {
        deps.addToast('今日预算已达上限 · 已暂停', '当前已阻塞创建新任务，请先提高预算上限', 'danger');
        return;
      }
      const st = baseStore.getState();
      const executors = deps.getExecutors();
      const primaryExec = executors[0] || { id: 'exec-codex', name: 'Codex' };
      const newId = `task-${Date.now()}`;
      const newTask: TaskNode = {
        id: newId,
        number: `${st.tasks.length + 1}.`,
        title: text.trim(),
        description: `由用户快速指派生成: ${text.trim()}`,
        status: '进行中',
        ownerId: primaryExec.id,
        ownerName: primaryExec.name,
        upstreamName: '代码合并 (4.)',
        branch: st.currentProject.isGit === false ? '无 Git' : st.currentProject.branch || 'main',
        startedAt: '刚刚',
        duration: '预计 30m',
        progress: 0,
        fileCount: 1,
        primaryFile: '执行计划.md',
        additions: 12,
        deletions: 0,
        latestCommitMsg: '自动创建子研发任务节点',
        latestCommitHash: '99c1d2e',
        latestCommitTime: '刚刚',
        nextStep: '分发代码实现',
        notes: text.trim(),
        dependencies: ['task-4'],
      };
      updateState((prev) => ({
        ...prev,
        tasks: [...prev.tasks, newTask],
        activeTaskId: newId,
      }));
      deps.addToast('新任务已加入任务列表', `节点 ${newTask.number} ${newTask.title}`);
    },

    resolveBlockerTask: (taskId) => {
      updateState((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                status: '进行中',
                progress: 75,
                notes: '管理员已授权注入 LLM_API_KEY 环境变量，阻断已消除，任务自动恢复执行。',
              }
            : t
        ),
      }));
      getDeps().addToast('卡点已解除', '已为执行者注入凭证，任务继续执行');
    },

    applyTaskAction: async (taskId, action, expectedVersion) => {
      const deps = getDeps();
      const task = baseStore.getState().tasks.find((item) => item.id === taskId);
      if (!task) return;
      const label: Record<TaskStateAction, string> = {
        cancel: '取消任务',
        retry: '重试',
        accept: '确认验收',
      };

      if (deps.isRealMode) {
        await deps.realAction(
          () =>
            tasksApi.applyTaskState(
              taskId,
              action,
              expectedVersion ?? task.version ?? 1
            ),
          `任务已${label[action]}`,
          `${task.number} ${task.title}`
        );
        return;
      }

      updateState((prev) => ({
        ...prev,
        tasks: prev.tasks.map((item) => {
          if (item.id !== taskId) return item;
          if (action === 'cancel') {
            return { ...item, status: '已阻塞', notes: item.notes || '用户取消任务' };
          }
          if (action === 'retry') {
            return { ...item, status: '进行中', progress: 0 };
          }
          return { ...item, status: '已完成', progress: 100 };
        }),
      }));
      deps.addToast(`任务已${label[action]}`, `${task.number} ${task.title}`);
    },

    advanceTaskStatus: (taskId, targetStatus) => {
      const deps = getDeps();
      updateState((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) => {
          if (t.id !== taskId) return t;
          let nextStatus: TaskNode['status'] = targetStatus || '进行中';
          let nextProgress = t.progress;
          if (!targetStatus) {
            if (t.status === '待开始') {
              nextStatus = '进行中';
              nextProgress = 45;
            } else if (t.status === '进行中') {
              nextStatus = '待审批';
              nextProgress = 90;
            } else if (t.status === '待审批' || t.status === '已阻塞') {
              nextStatus = '已完成';
              nextProgress = 100;
            } else if (t.status === '已完成') {
              nextStatus = '进行中';
              nextProgress = 50;
            }
          } else {
            nextStatus = targetStatus;
            nextProgress = targetStatus === '已完成' ? 100 : targetStatus === '待开始' ? 0 : 60;
          }
          return {
            ...t,
            status: nextStatus,
            progress: nextProgress,
          };
        }),
      }));
      deps.addToast('任务状态已推进', '拓扑关联状态已同步更新');
    },

    autoSimulateAllTasks: () => {
      getDeps().addToast('开始自动模拟全拓扑流转', '智能体协同依次完成各任务节点');
      updateState((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) => ({
          ...t,
          status: '已完成',
          progress: 100,
        })),
      }));
    },

    applyGoalsSnapshot: (snap) => {
      updateState((prev) => {
        const nextActiveProjectId =
          snap.projects.length > 0 && !snap.projects.some((p) => p.id === prev.activeProjectId)
            ? snap.projects[0].id
            : prev.activeProjectId;
        return {
          ...prev,
          projects: snap.projects,
          conversations: snap.conversations,
          tasks: snap.tasks,
          activeProjectId: nextActiveProjectId,
        };
      });
    },
  });

  function updateState(
    updater: Partial<GoalsStoreState> | ((prev: GoalsStoreState) => GoalsStoreState)
  ) {
    baseStore.setState((prev) => {
      const merged = typeof updater === 'function' ? updater(prev) : { ...prev, ...updater };
      const nextCurrentProject = resolveCurrentProject(merged.projects, merged.activeProjectId);
      if (
        merged.currentProject === nextCurrentProject ||
        (merged.projects === prev.projects && merged.activeProjectId === prev.activeProjectId)
      ) {
        return merged;
      }
      return {
        ...merged,
        currentProject: nextCurrentProject,
      };
    });
  }

  return baseStore;
}
