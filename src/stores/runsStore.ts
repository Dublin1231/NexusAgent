import type { AgentRun, EvidenceFile, ToastItem, WorkflowItem } from '../types/platform';
import { INITIAL_RUNS, INITIAL_WORKFLOWS } from '../data/initialData';
import { createStore, type Store } from './createStore';

export interface RunsStoreDeps {
  isBudgetPaused: () => boolean;
  addToast: (title: string, description?: string, type?: ToastItem['type']) => void;
  addEvidenceFile: (name: string, type: EvidenceFile['type'], taskTitle: string) => string;
  closeCreateWorkflowModal: () => void;
}

export interface RunsStoreState {
  runs: AgentRun[];
  activeRunId: string;
  setActiveRunId: (id: string) => void;
  togglePauseRun: (runId: string) => void;
  terminateRun: (runId: string, reason?: string) => void;
  sendRunInstruction: (runId: string, instruction: string) => void;
  saveRunStepAsEvidence: (runId: string, stepId: string) => void;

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

export function createRunsStore(getDeps: () => RunsStoreDeps): Store<RunsStoreState> {
  const store = createStore<RunsStoreState>({
    runs: INITIAL_RUNS,
    activeRunId: 'run-1',
    workflows: INITIAL_WORKFLOWS,
    activeWorkflowId: 'wf-1',
    workflowSubView: 'center',

    setActiveRunId: (id) => store.setState({ activeRunId: id }),

    togglePauseRun: (runId) => {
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
            timestamp: '11:23:05',
            title: `动态指令注入: ${instruction.slice(0, 28)}`,
            description: `管理员实时干预: ${instruction}`,
            category: '发布准备' as const,
            status: 'completed' as const,
            duration: '0.4s',
          };
          return {
            ...r,
            steps: [...r.steps, newStep],
          };
        }),
      }));
      deps.addToast('指令已下发至沙箱', '正在引导智能体调整执行路径 (steer)');
    },

    saveRunStepAsEvidence: (runId, stepId) => {
      const run = store.getState().runs.find((r) => r.id === runId);
      const step = run?.steps.find((s) => s.id === stepId);
      if (!run || !step) return;
      getDeps().addEvidenceFile(`${step.title}-执行凭证.log`, '测试日志', run.taskTitle);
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
