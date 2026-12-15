import type { AgentRun, EvidenceFile, ToastItem, WorkflowItem } from '../types/platform';
import { INITIAL_RUNS, INITIAL_WORKFLOWS } from '../data/initialData';
import { readDataMode } from '../services/api/http';
import { runsApi } from '../services/api/runsApi';
import {
  toRunStepViewModel,
  toRunViewModel,
  type RunStepViewModel,
  type RunViewModel,
} from '../utils/runsPanelHelpers';
import { createStore, type Store } from './createStore';

export interface RunsStoreDeps {
  isBudgetPaused: () => boolean;
  addToast: (title: string, description?: string, type?: ToastItem['type']) => void;
  addEvidenceFile: (name: string, type: EvidenceFile['type'], taskTitle: string) => string;
  refreshEvidenceList?: () => Promise<unknown> | void;
  closeCreateWorkflowModal: () => void;
}

export interface RunsStoreState {
  runs: RunViewModel[];
  activeRunId: string;
  runsTotal: number;
  runsPageSize: number;
  runsHasMore: boolean;
  runsLoading: boolean;
  runsLoaded: boolean;
  runsError: string | null;
  setActiveRunId: (id: string) => void;
  loadRuns: (options?: { append?: boolean }) => Promise<void>;
  refreshRun: (runId: string) => Promise<void>;
  loadRunSteps: (
    runId: string,
    options?: { append?: boolean; q?: string }
  ) => Promise<void>;
  loadRunEvent: (runId: string, stepId: string) => Promise<void>;
  loadRunLogs: (runId: string, options?: { append?: boolean }) => Promise<void>;
  loadRunCapabilities: (runId: string) => Promise<void>;
  cancelQueuedRun: (runId: string) => Promise<void>;
  promoteQueuedRun: (runId: string) => Promise<void>;
  togglePauseRun: (runId: string) => void;
  terminateRun: (runId: string, reason?: string) => void;
  sendRunInstruction: (runId: string, instruction: string) => void;
  saveRunStepAsEvidence: (runId: string, stepId: string) => Promise<void>;

  workflows: WorkflowItem[];
  activeWorkflowId: string;
  setActiveWorkflowId: (id: string) => void;
  workflowSubView: 'center' | 'editor';
  setWorkflowSubView: (v: 'center' | 'editor') => void;
  createWorkflowDraft: (
    name: string,
    description: string,
    fromPresetId?: string,
    aiGenerated?: boolean
  ) => void;
  updateWorkflowNode: (
    workflowId: string,
    nodeId: string,
    updates: Partial<WorkflowItem['nodes'][0]>
  ) => void;
  deleteWorkflowNode: (workflowId: string, nodeId: string) => void;
  addWorkflowNode: (workflowId: string) => void;
  publishWorkflow: (workflowId: string) => void;
}

interface RunsStoreApi {
  listRuns: typeof runsApi.listRuns;
  getRun: typeof runsApi.getRun;
  getRunSteps: typeof runsApi.getRunSteps;
  getRunLogs: typeof runsApi.getRunLogs;
  getRunEvent: typeof runsApi.getRunEvent;
  terminateRun: typeof runsApi.terminateRun;
  steerRun?: typeof runsApi.steerRun;
  cancelQueuedRun: typeof runsApi.cancelQueuedRun;
  promoteQueuedRun: typeof runsApi.promoteQueuedRun;
  getRunCapabilities: typeof runsApi.getRunCapabilities;
  saveEvidence: typeof runsApi.saveEvidence;
}

export interface RunsStoreOptions {
  isRealMode?: boolean;
  apiBacked?: boolean;
  api?: RunsStoreApi;
}

function mergeRunSummary(
  previous: RunViewModel,
  next: RunViewModel
): RunViewModel {
  return {
    ...next,
    steps: previous.steps,
    stepsLoaded: previous.stepsLoaded,
    stepsLoading: previous.stepsLoading,
    stepsHasMore: previous.stepsHasMore,
    stepsNextAfterSeq: previous.stepsNextAfterSeq,
    stepsQuery: previous.stepsQuery,
    logs: previous.logs,
    logsLoaded: previous.logsLoaded,
    logsLoading: previous.logsLoading,
    logsNextAfterSeq: previous.logsNextAfterSeq,
    steerCapability: previous.steerCapability,
  };
}

function toDemoRunViewModel(run: AgentRun): RunViewModel {
  return {
    ...run,
    adapterId: run.agentId,
    outcome: null,
    failureReason: null,
    commit: '—',
    queuePosition: null,
    usageSource: null,
    inputTokens: null,
    outputTokens: null,
    steps: run.steps.map((step, index) => ({
      ...step,
      seq: index + 1,
      kind: 'message',
      sourceSequence: null,
      detail: {},
      durationMs: null,
    })),
    stepsLoaded: true,
    stepsLoading: false,
    stepsHasMore: false,
    stepsNextAfterSeq: 0,
    stepsQuery: '',
    logs: [],
    logsLoaded: false,
    logsLoading: false,
    logsNextAfterSeq: 0,
    steerCapability: { loaded: false, status: 'unknown', note: null },
  };
}

export function createRunsStore(
  getDeps: () => RunsStoreDeps,
  options: RunsStoreOptions = {}
): Store<RunsStoreState> {
  const isRealMode = options.isRealMode ?? readDataMode() === 'real';
  const apiBacked = options.apiBacked ?? isRealMode;
  const api = options.api ?? runsApi;
  const saveEvidenceApi = api.saveEvidence ?? runsApi.saveEvidence;
  const steerRunApi = api.steerRun ?? runsApi.steerRun;
  const initialRuns = apiBacked ? [] : INITIAL_RUNS.map(toDemoRunViewModel);
  const stepRequestVersion = new Map<string, number>();
  const steerInFlight = new Set<string>();
  const store = createStore<RunsStoreState>({
    runs: initialRuns,
    activeRunId: apiBacked ? '' : initialRuns[0]?.id ?? '',
    runsTotal: initialRuns.length,
    runsPageSize: 30,
    runsHasMore: false,
    runsLoading: false,
    runsLoaded: !apiBacked,
    runsError: null,
    workflows: INITIAL_WORKFLOWS,
    activeWorkflowId: 'wf-1',
    workflowSubView: 'center',

    setActiveRunId: (id) => store.setState({ activeRunId: id }),

    loadRuns: async (loadOptions = {}) => {
      if (!apiBacked) return;
      const current = store.getState();
      if (current.runsLoading) return;
      const append = loadOptions.append === true;
      const page = append ? Math.floor(current.runs.length / current.runsPageSize) + 1 : 1;
      store.setState({ runsLoading: true, runsError: null });
      try {
        const result = await api.listRuns({
          page,
          pageSize: current.runsPageSize,
          order: 'desc',
          sort: 'queuedAt',
        });
        const incoming = result.items.map(toRunViewModel);
        store.setState((prev) => {
          const existingById = new Map(prev.runs.map((run) => [run.id, run]));
          const mergedIncoming = incoming.map((run) => {
            const previous = existingById.get(run.id);
            return previous ? mergeRunSummary(previous, run) : run;
          });
          const existingIds = new Set(prev.runs.map((run) => run.id));
          const runs = append
            ? [
                ...prev.runs,
                ...mergedIncoming.filter((run) => !existingIds.has(run.id)),
              ]
            : mergedIncoming;
          return {
            ...prev,
            runs,
            runsTotal: result.total,
            runsHasMore: result.hasMore,
            runsLoading: false,
            runsLoaded: true,
            runsError: null,
            activeRunId: runs.some((run) => run.id === prev.activeRunId)
              ? prev.activeRunId
              : runs[0]?.id ?? '',
          };
        });
      } catch (err) {
        const message = (err as { message?: string }).message ?? '读取运行列表失败';
        store.setState({ runsLoading: false, runsLoaded: true, runsError: message });
        getDeps().addToast('读取运行列表失败', message, 'danger');
      }
    },

    refreshRun: async (runId) => {
      if (!apiBacked) return;
      const current = store.getState().runs.find((run) => run.id === runId);
      if (!current) return;
      try {
        const page = await api.listRuns({
          taskId: current.taskId,
          page: 1,
          pageSize: 100,
          order: 'desc',
          sort: 'queuedAt',
        });
        const detail = page.items.find((item) => item.id === runId);
        if (!detail) return;
        store.setState((prev) => ({
          ...prev,
          runs: prev.runs.map((run) =>
            run.id === runId
              ? mergeRunSummary(run, toRunViewModel(detail))
              : run
          ),
        }));
      } catch {
        // 单条刷新失败不覆盖现有列表；下一轮 SSE/轮询会再次尝试。
      }
    },

    loadRunSteps: async (runId, stepOptions = {}) => {
      if (!apiBacked) return;
      const run = store.getState().runs.find((item) => item.id === runId);
      if (!run) return;
      const append = stepOptions.append === true;
      if (append && run.stepsLoading) return;
      const afterSeq = append ? run.stepsNextAfterSeq : 0;
      const query =
        stepOptions.q !== undefined ? stepOptions.q.trim() : append ? run.stepsQuery : '';
      const requestVersion = (stepRequestVersion.get(runId) ?? 0) + 1;
      stepRequestVersion.set(runId, requestVersion);
      store.setState((prev) => ({
        ...prev,
        runs: prev.runs.map((item) =>
          item.id === runId ? { ...item, stepsLoading: true } : item
        ),
      }));
      try {
        const result = await api.getRunSteps(runId, {
          afterSeq,
          limit: 100,
          q: query,
        });
        if (stepRequestVersion.get(runId) !== requestVersion) return;
        const incoming = result.items.map(toRunStepViewModel);
        store.setState((prev) => ({
          ...prev,
          runs: prev.runs.map((item) => {
            if (item.id !== runId) return item;
            const existingSeqs = new Set(append ? item.steps.map((step) => step.seq) : []);
            const steps = append
              ? [...item.steps, ...incoming.filter((step) => !existingSeqs.has(step.seq))]
              : incoming;
            return {
              ...item,
              steps,
              stepsLoaded: true,
              stepsLoading: false,
              stepsHasMore: result.hasMore,
              stepsNextAfterSeq: result.nextAfterSeq,
              stepsQuery: query,
              currentStepTitle: steps[steps.length - 1]?.title ?? '—',
              toolCallCount: steps.filter((step) => step.kind === 'tool').length,
            };
          }),
        }));
      } catch (err) {
        if (stepRequestVersion.get(runId) !== requestVersion) return;
        const message = (err as { message?: string }).message ?? '读取运行步骤失败';
        store.setState((prev) => ({
          ...prev,
          runs: prev.runs.map((item) =>
            item.id === runId ? { ...item, stepsLoading: false, stepsLoaded: true } : item
          ),
        }));
        getDeps().addToast('读取运行步骤失败', message, 'danger');
      }
    },

    loadRunEvent: async (runId, stepId) => {
      if (!apiBacked) return;
      const run = store.getState().runs.find((item) => item.id === runId);
      const step = run?.steps.find((item) => item.id === stepId);
      if (!step || step.rawEvent || step.rawEventLoading) return;
      if (step.sourceSequence === null) {
        store.setState((prev) => ({
          ...prev,
          runs: prev.runs.map((item) =>
            item.id === runId
              ? {
                  ...item,
                  steps: item.steps.map((current) =>
                    current.id === stepId
                      ? { ...current, rawEventError: '该步骤未关联原始事件' }
                      : current
                  ),
                }
              : item
          ),
        }));
        return;
      }
      const updateStep = (patch: Partial<RunStepViewModel>) => {
        store.setState((prev) => ({
          ...prev,
          runs: prev.runs.map((item) =>
            item.id === runId
              ? {
                  ...item,
                  steps: item.steps.map((current) =>
                    current.id === stepId ? { ...current, ...patch } : current
                  ),
                }
              : item
          ),
        }));
      };
      updateStep({ rawEventLoading: true, rawEventError: null });
      try {
        const event = await api.getRunEvent(runId, step.sourceSequence);
        updateStep({ rawEvent: event, rawEventLoading: false });
      } catch (err) {
        updateStep({
          rawEventLoading: false,
          rawEventError: (err as { message?: string }).message ?? '读取原始事件失败',
        });
      }
    },

    loadRunLogs: async (runId, logOptions = {}) => {
      if (!apiBacked) return;
      const run = store.getState().runs.find((item) => item.id === runId);
      if (!run || run.logsLoading) return;
      const append = logOptions.append === true;
      const afterSeq = append ? run.logsNextAfterSeq : 0;
      store.setState((prev) => ({
        ...prev,
        runs: prev.runs.map((item) =>
          item.id === runId ? { ...item, logsLoading: true } : item
        ),
      }));
      try {
        const chunks = await api.getRunLogs(runId, afterSeq);
        store.setState((prev) => ({
          ...prev,
          runs: prev.runs.map((item) => {
            if (item.id !== runId) return item;
            const existingSeqs = new Set(append ? item.logs.map((log) => log.seq) : []);
            const logs = append
              ? [...item.logs, ...chunks.filter((chunk) => !existingSeqs.has(chunk.seq))]
              : chunks;
            return {
              ...item,
              logs,
              logsLoaded: true,
              logsLoading: false,
              logsNextAfterSeq: logs.reduce(
                (max, chunk) => Math.max(max, chunk.seq),
                afterSeq
              ),
            };
          }),
        }));
      } catch (err) {
        const message = (err as { message?: string }).message ?? '读取运行日志失败';
        store.setState((prev) => ({
          ...prev,
          runs: prev.runs.map((item) =>
            item.id === runId ? { ...item, logsLoading: false, logsLoaded: true } : item
          ),
        }));
        getDeps().addToast('读取运行日志失败', message, 'danger');
      }
    },

    loadRunCapabilities: async (runId) => {
      if (!apiBacked) return;
      const run = store.getState().runs.find((item) => item.id === runId);
      if (!run || run.steerCapability.loaded) return;
      try {
        const result = await api.getRunCapabilities(run.adapterId);
        const entry = result.capabilityStatus?.steer ?? result.capabilities?.steer;
        const status =
          entry?.status === 'verified'
            ? 'verified'
            : entry?.status === 'unverified'
            ? 'unverified'
            : 'unknown';
        store.setState((prev) => ({
          ...prev,
          runs: prev.runs.map((item) =>
            item.id === runId
              ? {
                  ...item,
                  steerCapability: {
                    loaded: true,
                    status,
                    note: entry?.note ?? null,
                  },
                }
              : item
          ),
        }));
      } catch (err) {
        store.setState((prev) => ({
          ...prev,
          runs: prev.runs.map((item) =>
            item.id === runId
              ? {
                  ...item,
                  steerCapability: {
                    loaded: true,
                    status: 'unknown',
                    note: (err as { message?: string }).message ?? null,
                  },
                }
              : item
          ),
        }));
      }
    },

    cancelQueuedRun: async (runId) => {
      if (!apiBacked) return;
      try {
        await api.cancelQueuedRun(runId);
        getDeps().addToast('已取消排队', '该运行不会再被派发');
        await store.getState().loadRuns();
        await store.getState().refreshRun(runId);
      } catch (err) {
        getDeps().addToast(
          '取消排队失败',
          (err as { message?: string }).message ?? '请求未成功',
          'danger'
        );
      }
    },

    promoteQueuedRun: async (runId) => {
      if (!apiBacked) return;
      try {
        await api.promoteQueuedRun(runId);
        getDeps().addToast('已提到队首', '运行排位已更新');
        await store.getState().loadRuns();
        await store.getState().refreshRun(runId);
      } catch (err) {
        getDeps().addToast(
          '提到队首失败',
          (err as { message?: string }).message ?? '请求未成功',
          'danger'
        );
      }
    },

    togglePauseRun: (runId) => {
      if (isRealMode) {
        getDeps().addToast('暂停 / 继续未接入', '当前后端没有运行暂停或恢复接口', 'warning');
        return;
      }
      const deps = getDeps();
      store.setState((prev) => ({
        ...prev,
        runs: prev.runs.map((r) => {
          if (r.id !== runId) return r;
          const nextStatus = r.status === '运行中' ? '等待中' : '运行中';
          deps.addToast(
            nextStatus === '等待中' ? '智能体运行已挂起' : '智能体运行已继续',
            `已将任务 ${r.title} 设为 ${nextStatus}`
          );
          return { ...r, status: nextStatus };
        }),
      }));
    },

    terminateRun: (runId, reason) => {
      if (apiBacked) {
        const run = store.getState().runs.find((item) => item.id === runId);
        if (!run || !['运行中', '等待中', '待人工干预'].includes(run.status)) {
          getDeps().addToast('当前运行不可终止', '只有排队中或执行中的运行可以终止', 'warning');
          return;
        }
        void api
          .terminateRun(runId)
          .then(async () => {
            getDeps().addToast('终止请求已提交', '正在等待进程树回收与状态落库');
            await store.getState().refreshRun(runId);
          })
          .catch((err: { message?: string }) => {
            getDeps().addToast(
              '终止运行失败',
              err.message ?? '请求未成功',
              'danger'
            );
          });
        return;
      }
      store.setState((prev) => ({
        ...prev,
        runs: prev.runs.map((r) =>
          r.id === runId
            ? {
                ...r,
                status: '已终止',
                currentStepTitle: reason ? `人工终止: ${reason}` : '已被管理员主动终止',
                steps: r.steps.map((s) =>
                  s.status === 'running' ? { ...s, status: 'failed', duration: '终止' } : s
                ),
              }
            : r
        ),
      }));
      getDeps().addToast('运行流已终止', '沙箱容器资源已安全释放', 'warning');
    },

    sendRunInstruction: (runId, instruction) => {
      const deps = getDeps();
      if (!instruction.trim()) return;
      if (apiBacked) {
        const capability = store
          .getState()
          .runs.find((run) => run.id === runId)?.steerCapability;
        if (!capability?.loaded) {
          deps.addToast('正在检查干预能力', '能力状态返回前不会下发指令', 'warning');
          return;
        }
        if (capability.status !== 'verified') {
          deps.addToast(
            '当前执行者未通过 steer 能力验证',
            capability.note ?? '为避免运行失控，干预入口保持禁用',
            'warning'
          );
          return;
        }
        if (steerInFlight.has(runId)) return;
        steerInFlight.add(runId);
        void steerRunApi(runId, instruction.trim())
          .then(async () => {
            deps.addToast('指令已下发至沙箱', '正在引导智能体调整执行路径 (steer)');
            await Promise.all([
              store.getState().refreshRun(runId),
              store.getState().loadRunSteps(runId),
            ]);
          })
          .catch((err: { message?: string }) => {
            deps.addToast('下发干预指令失败', err.message, 'danger');
          })
          .finally(() => steerInFlight.delete(runId));
        return;
      }
      if (deps.isBudgetPaused()) {
        deps.addToast('今日预算已达上限 · 已暂停', '当前已暂停下发沙箱执行指令', 'danger');
        return;
      }
      store.setState((prev) => ({
        ...prev,
        runs: prev.runs.map((r) => {
          if (r.id !== runId) return r;
          const newStep = {
            id: `rs-${Date.now()}`,
            seq: r.steps.length + 1,
            kind: 'message',
            timestamp: '11:23:05',
            title: `动态指令注入: ${instruction.slice(0, 28)}`,
            description: `管理员实时干预: ${instruction}`,
            category: '发布准备' as const,
            status: 'completed' as const,
            duration: '0.4s',
            sourceSequence: null,
            detail: { description: `管理员实时干预: ${instruction}` },
            durationMs: 400,
          } satisfies RunStepViewModel;
          return {
            ...r,
            steps: [...r.steps, newStep],
          };
        }),
      }));
      deps.addToast('指令已下发至沙箱', '正在引导智能体调整执行路径 (steer)');
    },

    saveRunStepAsEvidence: async (runId, stepId) => {
      const run = store.getState().runs.find((r) => r.id === runId);
      const step = run?.steps.find((s) => s.id === stepId);
      if (!run || !step) return;
      const name = `${step.title}-执行凭证.log`;
      const content = [
        `运行：${run.title} (${run.id})`,
        `任务：${run.taskTitle}`,
        `步骤：${step.title}`,
        `状态：${step.status}`,
        step.command ? `命令：${step.command}` : null,
        step.outputSummary ? `输出摘要：${step.outputSummary}` : null,
        step.description ? `详情：${step.description}` : null,
      ]
        .filter((line): line is string => line !== null)
        .join('\n');
      if (apiBacked) {
        try {
          const saved = await saveEvidenceApi(runId, {
            name,
            type: '测试日志',
            content,
          });
          getDeps().addToast(
            saved.replayed ? '存证已存在' : '步骤存证已保存',
            `${saved.name} · ${saved.status}`
          );
          await getDeps().refreshEvidenceList?.();
        } catch (err) {
          getDeps().addToast(
            '步骤存证保存失败',
            (err as { message?: string }).message ?? '请求未成功',
            'danger'
          );
        }
        return;
      }
      getDeps().addEvidenceFile(name, '测试日志', run.taskTitle);
    },

    setActiveWorkflowId: (id) => store.setState({ activeWorkflowId: id }),
    setWorkflowSubView: (v) => store.setState({ workflowSubView: v }),

    createWorkflowDraft: (name, description, fromPresetId, aiGenerated) => {
      const deps = getDeps();
      const workflows = store.getState().workflows;
      const preset = workflows.find((w) => w.id === fromPresetId) || workflows[0];
      const id = `wf-${Date.now()}`;
      const newWf: WorkflowItem = {
        id,
        name: name || '自定义研发流水线草稿',
        category: aiGenerated ? 'AI 生成流水线' : '定制研发',
        description:
          description ||
          '根据业务规范定制的多智能体协同流水线，覆盖从代码提交到生产审批全链路。',
        status: '草稿',
        isPreset: false,
        isShared: false,
        nodeCount: 5,
        approvalCount: 1,
        branchCount: 1,
        usageCount: 0,
        updatedAt: '刚刚',
        version: 'v0.1 草稿',
        creator: '当前用户',
        avgDuration: '预计 3m',
        successRate: '-',
        requiredConnectors: preset.requiredConnectors,
        nodes: [
          { id: 'wn-1', type: '触发器', title: '代码分支提交触发', summary: '监听分支 push 事件', workdir: '/workspace' },
          { id: 'wn-2', type: '脚本执行', title: '代码静态检查与扫描', summary: '运行 lint 与安全性测试' },
          {
            id: 'wn-3',
            type: '脚本执行',
            title: '执行全量自动化回归',
            summary: '运行前后端集成测试用例',
            command: 'npm run test:integration',
            workdir: '/workspace',
            timeoutMinutes: 15,
            stopOnFailure: true,
            retryPolicy: '失败重试1次',
            agentName: 'Codex · 测试',
            saveAsEvidence: true,
          },
          { id: 'wn-4', type: '人工审批', title: '安全合规双人终审', summary: '高危发布必须审批' },
          { id: 'wn-5', type: '智能体协同', title: '生产发布与镜像签名', summary: '触发容器灰度上线', command: 'npm run release:prod' },
        ],
      };
      store.setState((prev) => ({
        ...prev,
        workflows: [newWf, ...prev.workflows],
        activeWorkflowId: id,
        workflowSubView: 'editor',
      }));
      deps.closeCreateWorkflowModal();
      deps.addToast('工作流草稿已创建', `已进入画布编排 ${newWf.name}`);
    },

    updateWorkflowNode: (workflowId, nodeId, updates) => {
      store.setState((prev) => ({
        ...prev,
        workflows: prev.workflows.map((w) =>
          w.id === workflowId
            ? {
                ...w,
                updatedAt: '刚刚',
                nodes: w.nodes.map((n) => (n.id === nodeId ? { ...n, ...updates } : n)),
              }
            : w
        ),
      }));
    },

    deleteWorkflowNode: (workflowId, nodeId) => {
      store.setState((prev) => ({
        ...prev,
        workflows: prev.workflows.map((w) =>
          w.id === workflowId
            ? {
                ...w,
                nodeCount: Math.max(1, w.nodes.length - 1),
                nodes: w.nodes.filter((n) => n.id !== nodeId),
              }
            : w
        ),
      }));
      getDeps().addToast('节点已移除', '工作流 DAG 拓扑已更新', 'warning');
    },

    addWorkflowNode: (workflowId) => {
      store.setState((prev) => ({
        ...prev,
        workflows: prev.workflows.map((w) => {
          if (w.id !== workflowId) return w;
          const newNode = {
            id: `wn-${Date.now()}`,
            type: '脚本执行' as const,
            title: '自动化存证归档',
            summary: '计算执行日志哈希并推送到证据中心',
            command: 'pnpm run archive:evidence',
            workdir: '/workspace',
            timeoutMinutes: 5,
            stopOnFailure: true,
          };
          return {
            ...w,
            nodeCount: w.nodes.length + 1,
            nodes: [...w.nodes, newNode],
          };
        }),
      }));
      getDeps().addToast('已添加新节点', '可在右侧面板配置指令与参数');
    },

    publishWorkflow: (workflowId) => {
      store.setState((prev) => ({
        ...prev,
        workflows: prev.workflows.map((w) =>
          w.id === workflowId
            ? {
                ...w,
                status: '已发布',
                version: 'v1.4',
                updatedAt: '刚刚',
              }
            : w
        ),
      }));
      getDeps().addToast('流水线发布成功', '版本 v1.4 正式生效并开放协同触发');
    },
  });

  return store;
}
