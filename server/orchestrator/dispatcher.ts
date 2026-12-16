import type { AdapterFactory } from '../agents/adapterFactory';
import { detectAgent, type DetectedAgentEntry } from '../agents/detect';
import type { AdapterRegistry } from '../agents/registry';
import { CAPABILITY_GATE_ERROR_CODE } from '../agents/registry';
import { resolveCliCodexHome, verifyModelInGateway } from '../agents/codex/codexAdapter';
import { AgentAdapterError, type AgentTaskInput } from '../agents/types';
import type { SqlDatabase } from '../db/driver';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { resolveClaudeAuthMode, resolveCodexAuthMode } from '../config';
import { DomainError, invalidTransition, notFound } from '../errors';
import type { EventHub, StreamEvent } from '../events/eventHub';
import type { Actor } from '../services/actor';
import type { BudgetService } from '../services/budgetService';
import type { RunDto, RunService } from '../services/runService';
import type { SlotService } from '../services/slotService';
import { resolveExecutor } from './executorResolver';

const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:3425';
const DEFAULT_DETECT_TIMEOUT_MS = 5_000;
const DEFAULT_GATEWAY_TIMEOUT_MS = 10_000;

function deleteEnvCaseInsensitive(env: NodeJS.ProcessEnv, name: string): void {
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === name.toLowerCase()) delete env[key];
  }
}

const TERMINAL_RUN_EVENTS = new Set([
  'run.succeeded',
  'run.failed',
  'run.cancelled',
  'run.timeout',
  'run.interrupted',
  'run.start_failed',
]);

/** 任务描述里出现这些词时，按“会执行命令”处理（VR-212 fail-closed） */
const COMMAND_HINTS = /(npm|pnpm|yarn|npx|node\s|python|pip\s|pytest|vitest|jest|cargo|go\s+test|dotnet|mvn|gradle|git\s|powershell|cmd(?:\.exe)?|bash|shell|构建|编译|测试|回归|运行|执行|命令|脚本|部署|安装|迁移|lint|build|test|install|deploy|script|command|编码|实现|修复|开发)/i;
/** 明确只读的分析/评审类任务，没有命令线索时按“不执行命令”处理 */
const READ_ONLY_HINTS = /(方案|评审|梳理|分析|设计|调研|文档|总结|阅读|审查|review|plan|analysis|design|research|document)/i;

export type DispatchPrecheckReason =
  | 'not_git'
  | 'no_goal'
  | 'executor_disabled'
  | 'not_logged_in'
  | 'budget_exceeded'
  | 'gateway_down'
  | 'model_unavailable'
  | 'agent_unavailable'
  | 'no_tasks';

export interface DispatchPrecheckIssue {
  reason: DispatchPrecheckReason;
  message: string;
  details?: Record<string, unknown>;
}

export interface DispatchPrecheckSummary {
  project: {
    id: string;
    name: string;
    directoryPath: string;
    isGit: boolean;
    branch: string;
    commit: string;
  } | null;
  executor: {
    adapterId: string | null;
    providerId: string | null;
    permission: AgentTaskInput['permission'];
    willExecuteCommand: boolean;
    loginState: string | null;
  };
  model: string | null;
  budget: ReturnType<BudgetService['status']> | null;
}

export interface DispatchPrecheckResult {
  goalId: string;
  taskId: string;
  summary: DispatchPrecheckSummary;
  issues: DispatchPrecheckIssue[];
}

export interface DispatchOptions {
  taskId?: string;
  /** 用户显式重试「已阻塞」任务；仅由 domain retry 钩子传入，自动扫描不使用 */
  retry?: boolean;
  willExecuteCommand?: boolean;
  priority?: number;
  commit?: string;
  /** POST /runs 由 runs.start 负责预算拦截，预检不得提前改写 40904。 */
  skipBudgetCheck?: boolean;
}

export interface DispatchRunItem {
  taskId: string;
  runId: string;
  queuePosition: number;
  branch: string | null;
}

export interface DispatchResult {
  goalId: string;
  status: 'dispatching' | 'done' | 'stopped';
  taskId: string | null;
  runId: string | null;
  branch: string | null;
  queuePosition: number;
  queueLength: number;
  precheck: DispatchPrecheckSummary;
  dispatched: DispatchRunItem[];
  issues: DispatchPrecheckIssue[];
}

export interface CancelQueueResult {
  run: RunDto;
  queueLength: number;
}

export interface PromoteResult {
  runId: string;
  queuePosition: number;
  queueLength: number;
  queuedIds: string[];
}

export interface DispatcherDeps {
  db: SqlDatabase;
  runs: RunService;
  slots: SlotService;
  budget: BudgetService;
  registry: AdapterRegistry;
  adapterFactory: AdapterFactory | null;
  hub?: Pick<EventHub, 'subscribe'>;
  detect?: (adapterId: string) => Promise<Pick<DetectedAgentEntry, 'installed' | 'loginState' | 'detail'>>;
  fetchFn?: typeof fetch;
  gatewayBaseUrl?: string;
  gatewayRuntime?: () => { running: boolean; baseUrl: string | null };
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  detectTimeoutMs?: number;
  gatewayTimeoutMs?: number;
}

interface GoalRow {
  id: string;
  project_id: string;
  title: string;
  prompt: string;
  provider_id: string;
  model: string;
  project_name: string | null;
  directory_path: string | null;
  is_git: number | null;
  branch: string | null;
  commit_ref: string | null;
}

interface TaskRow {
  id: string;
  goal_id: string | null;
  title: string;
  description: string;
  status: string;
  owner_id: string;
  owner_name: string;
  branch: string;
  dependencies_json: string;
}

interface GoalDispatchState {
  goalId: string;
  actor: Actor;
  options: DispatchOptions;
  taskIds: string[];
  nextIndex: number;
  activeRunId: string | null;
  status: 'dispatching' | 'done' | 'stopped';
  summary: DispatchPrecheckSummary;
  dispatched: DispatchRunItem[];
  issues: DispatchPrecheckIssue[];
}

function inferWillExecuteCommand(
  permission: AgentTaskInput['permission'],
  text: string,
  explicit: boolean | undefined
): boolean {
  if (explicit !== undefined) return explicit;
  if (permission === '可写' || permission === '需审批') return true;
  if (COMMAND_HINTS.test(text)) return true;
  if (READ_ONLY_HINTS.test(text)) return false;
  // 无明确线索时 fail-closed：宁可拦下 Codex，也不放过命令类任务
  return true;
}

function isTerminalRunEvent(eventType: string): boolean {
  return TERMINAL_RUN_EVENTS.has(eventType);
}

function runOutcomeOf(eventType: string): string {
  return eventType.startsWith('run.') ? eventType.slice(4) : eventType;
}

function emptySummary(): DispatchPrecheckSummary {
  return {
    project: null,
    executor: {
      adapterId: null,
      providerId: null,
      permission: '只读',
      willExecuteCommand: false,
      loginState: null,
    },
    model: null,
    budget: null,
  };
}

export function createDispatcher(deps: DispatcherDeps) {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const codexAuthMode = resolveCodexAuthMode(env);
  const claudeAuthMode = resolveClaudeAuthMode(env);
  const cliCodexHome =
    codexAuthMode === 'cli'
      ? resolveCliCodexHome({
          explicitCodexHome: env.NEXUS_CODEX_HOME,
          baseEnv: env,
          platform,
        })
      : null;

  const detectEnvFor = (adapterId: string): NodeJS.ProcessEnv => {
    if (adapterId === 'codex-cli') {
      if (cliCodexHome) return { ...env, CODEX_HOME: cliCodexHome };
      const explicitHome = env.NEXUS_CODEX_HOME?.trim();
      if (explicitHome) return { ...env, CODEX_HOME: explicitHome };
      return env;
    }
    if (adapterId === 'claude-code' && claudeAuthMode === 'cli') {
      const out = { ...env };
      deleteEnvCaseInsensitive(out, 'ANTHROPIC_BASE_URL');
      deleteEnvCaseInsensitive(out, 'ANTHROPIC_API_KEY');
      deleteEnvCaseInsensitive(out, 'ANTHROPIC_AUTH_TOKEN');
      return out;
    }
    return env;
  };

  const states = new Map<string, GoalDispatchState>();
  const detect =
    deps.detect ??
    ((adapterId: string) =>
      detectAgent(adapterId, {
        registry: deps.registry,
        timeoutMs: deps.detectTimeoutMs ?? DEFAULT_DETECT_TIMEOUT_MS,
        platform,
        env: detectEnvFor(adapterId),
      }));

  const goalRow = (goalId: string): GoalRow => {
    const row = deps.db
      .prepare(
        `SELECT g.id, g.project_id, g.title, g.prompt, g.provider_id, g.model,
                p.name AS project_name, p.directory_path, p.is_git, p.branch, p.commit_ref
         FROM goals g
         LEFT JOIN projects p ON p.id = g.project_id AND p.archived_at IS NULL
         WHERE g.id = ?`
      )
      .get<GoalRow>(goalId);
    if (!row) throw notFound('目标', goalId);
    return row;
  };

  const remainingTasks = (goalId: string): TaskRow[] =>
    deps.db
      .prepare(
        `SELECT id, goal_id, title, description, status, owner_id, owner_name, branch, dependencies_json
         FROM tasks
         WHERE goal_id = ?
         ORDER BY created_at, rowid`
      )
      .all<TaskRow>(goalId)
      .filter((task) => isTaskDispatchable(task));

  const taskRow = (taskId: string, goalId: string): TaskRow => {
    const row = deps.db
      .prepare(
        `SELECT id, goal_id, title, description, status, owner_id, owner_name, branch, dependencies_json
         FROM tasks
         WHERE id = ? AND goal_id = ?`
      )
      .get<TaskRow>(taskId, goalId);
    if (!row) throw notFound('任务', taskId);
    return row;
  };

  const taskById = (taskId: string): TaskRow => {
    const row = deps.db
      .prepare(
        `SELECT id, goal_id, title, description, status, owner_id, owner_name, branch, dependencies_json
         FROM tasks
         WHERE id = ?`
      )
      .get<TaskRow>(taskId);
    if (!row) throw notFound('任务', taskId);
    return row;
  };

  const hasLiveRun = (taskId: string): boolean =>
    Boolean(
      deps.db
        .prepare("SELECT 1 FROM runs WHERE task_id = ? AND status IN ('等待中', '运行中', '待人工干预') LIMIT 1")
        .get(taskId)
    );

  const hasPendingMergeApproval = (taskId: string): boolean =>
    Boolean(
      deps.db
        .prepare(
          "SELECT 1 FROM approvals WHERE task_id = ? AND action_kind = 'merge' AND status = '待审批' LIMIT 1"
        )
        .get(taskId)
    );

  const latestSucceededRunAt = (taskId: string): string | null =>
    deps.db
      .prepare(
        `SELECT COALESCE(ended_at, updated_at) AS at
         FROM runs
         WHERE task_id = ? AND outcome = 'succeeded'
         ORDER BY COALESCE(ended_at, updated_at) DESC, rowid DESC
         LIMIT 1`
      )
      .get<{ at: string | null }>(taskId)?.at ?? null;

  const latestRejectedMergeApprovalAt = (taskId: string): string | null =>
    deps.db
      .prepare(
        `SELECT COALESCE(decided_at, updated_at) AS at
         FROM approvals
         WHERE task_id = ? AND action_kind = 'merge' AND status IN ('已拒绝', '已驳回')
         ORDER BY COALESCE(decided_at, updated_at) DESC, rowid DESC
         LIMIT 1`
      )
      .get<{ at: string | null }>(taskId)?.at ?? null;

  function isTaskDispatchable(task: Pick<TaskRow, 'id' | 'status'>, options: DispatchOptions = {}): boolean {
    if (hasLiveRun(task.id)) return false;
    if (task.status === '待开始') return true;
    if (options.retry && task.status === '已阻塞') return true;
    if (task.status !== '进行中') return false;
    if (hasPendingMergeApproval(task.id)) return false;
    const succeededAt = latestSucceededRunAt(task.id);
    if (!succeededAt) return true;
    const rejectedAt = latestRejectedMergeApprovalAt(task.id);
    return rejectedAt !== null && rejectedAt > succeededAt;
  }

  function resolveAdapterId(): string | null {
    if (!deps.adapterFactory) return null;
    const active = deps.adapterFactory();
    // 实际运行永远由 adapterFactory 决定；能力门禁必须与 session 创建时使用同一 id
    return active.id;
  }

  function isGatewayMode(adapterId: string | null): boolean {
    if (adapterId === 'codex-cli') return codexAuthMode !== 'cli';
    if (adapterId === 'claude-code') return claudeAuthMode !== 'cli';
    return false;
  }

  function gatewayUrlFor(adapterId: string | null): string | null {
    if (adapterId === 'codex-cli') {
      if (codexAuthMode === 'cli') return null;
      if (deps.gatewayRuntime) return deps.gatewayRuntime().baseUrl;
      return deps.gatewayBaseUrl ?? env.NEXUS_GATEWAY_URL ?? DEFAULT_GATEWAY_URL;
    }
    if (adapterId === 'claude-code') {
      if (claudeAuthMode === 'cli') return null;
      // Claude 只有显式配置网关时才做零消耗模型校验；订阅模式免本地登录
      if (deps.gatewayRuntime) return deps.gatewayRuntime().baseUrl;
      return deps.gatewayBaseUrl ?? env.ANTHROPIC_BASE_URL ?? null;
    }
    return null;
  }

  async function precheckTask(
    goal: GoalRow,
    task: TaskRow,
    options: DispatchOptions
  ): Promise<DispatchPrecheckResult> {
    const summary = emptySummary();
    const issues: DispatchPrecheckIssue[] = [];

    const project =
      goal.project_id && goal.directory_path !== null
        ? {
            id: goal.project_id,
            name: goal.project_name ?? goal.project_id,
            directoryPath: goal.directory_path,
            isGit: Number(goal.is_git) === 1,
            branch: goal.branch ?? '',
            commit: goal.commit_ref ?? '',
          }
        : null;
    summary.project = project;

    if (!project) {
      issues.push({
        reason: 'not_git',
        message: `目标绑定的项目不存在或已归档：${goal.project_id}`,
      });
    } else if (!project.isGit) {
      issues.push({
        reason: 'not_git',
        message: `项目「${project.name}」不是 Git 仓库，Dispatcher 拒绝派发`,
        details: { projectId: project.id, directoryPath: project.directoryPath },
      });
    }

    if (!isTaskDispatchable(task, options)) {
      issues.push({
        reason: 'no_tasks',
        message: `任务「${task.title}」状态为「${task.status}」或已有成功/进行中的运行/待审批合并，不能再次派发`,
        details: { taskId: task.id, status: task.status },
      });
    }

    const resolved = resolveExecutor(deps.db, goal, task);
    if (resolved.issue) issues.push(resolved.issue);
    const adapterId = resolveAdapterId();
    const permission = resolved.executor?.permission ?? '只读';
    const text = [task.title, task.description, task.owner_name, goal.title, goal.prompt].filter(Boolean).join('\n');
    const willExecuteCommand = inferWillExecuteCommand(permission, text, options.willExecuteCommand);

    summary.executor = {
      adapterId,
      providerId: resolved.providerId,
      permission,
      willExecuteCommand,
      loginState: null,
    };

    if (!adapterId) {
      issues.push({
        reason: 'agent_unavailable',
        message: '当前没有可用的 Agent 适配器（NEXUS_ADAPTER=none 或 auto 尚未选择）',
      });
    } else if (!deps.registry.has(adapterId)) {
      issues.push({
        reason: 'executor_disabled',
        message: `适配器 ${adapterId} 未启用`,
        details: { adapterId },
      });
    } else if (adapterId !== 'fake') {
      const detected = await detect(adapterId);
      summary.executor.loginState = detected.loginState;
      if (!detected.installed) {
        issues.push({
          reason: 'executor_disabled',
          message: `执行者 ${adapterId} 未安装或不可用${detected.detail ? `：${detected.detail}` : ''}`,
          details: { adapterId },
        });
      } else {
        const gatewayMode = gatewayUrlFor(adapterId) !== null;
        if (!gatewayMode && detected.loginState !== 'detected') {
          issues.push({
            reason: 'not_logged_in',
            message: `执行者 ${adapterId} 未登录（当前登录态：${detected.loginState}）`,
            details: { adapterId, loginState: detected.loginState },
          });
        }
      }
    }

    if (!options.skipBudgetCheck) {
      const budget = deps.budget.status();
      summary.budget = budget;
      try {
        deps.budget.assertNotPaused('派发目标');
      } catch (err) {
        if (err instanceof DomainError && err.code === ApiStatusCode.BUDGET_PAUSED) {
          issues.push({
            reason: 'budget_exceeded',
            message: err.message,
            details: { budget },
          });
        } else {
          throw err;
        }
      }
    }

    const model = goal.model?.trim() || null;
    summary.model = model;
    const gatewayUrl = gatewayUrlFor(adapterId);
    if (adapterId && adapterId !== 'fake' && isGatewayMode(adapterId)) {
      if (!gatewayUrl) {
        if (deps.gatewayRuntime) {
          issues.push({
            reason: 'gateway_down',
            message: '网关未运行，拒绝派发（fail closed）；请先启动网关',
            details: { adapterId },
          });
        }
      } else if (!model) {
        issues.push({
          reason: 'model_unavailable',
          message: '目标未指定模型，无法做启动前零消耗校验',
          details: { adapterId },
        });
      } else {
        try {
          await verifyModelInGateway({
            gatewayBaseUrl: gatewayUrl,
            model,
            fetchFn: deps.fetchFn,
            timeoutMs: deps.gatewayTimeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS,
          });
        } catch (err) {
          const adapterError = err instanceof AgentAdapterError ? err : null;
          issues.push({
            reason: adapterError?.code === 'GATEWAY_UNREACHABLE' ? 'gateway_down' : 'model_unavailable',
            message: (err as Error).message,
            details: { adapterId, gatewayUrl, model, code: adapterError?.code ?? null },
          });
        }
      }
    }

    if (issues.length > 0) {
      return { goalId: goal.id, taskId: task.id, summary, issues };
    }

    const gate = deps.registry.checkCapabilityGate({ adapterId: adapterId!, permission, willExecuteCommand });
    if (!gate.allowed) {
      throw new DomainError(
        ApiStatusCode.CAPABILITY_GATE_FAILED,
        gate.reason ?? `能力门禁未通过（${CAPABILITY_GATE_ERROR_CODE}）`,
        undefined,
        {
          data: {
            reasons: [
              {
                reason: 'capability_gate',
                message: gate.reason,
                adapterId: gate.adapterId,
                missingCapabilities: gate.missingCapabilities,
              },
            ],
            summary,
          },
        }
      );
    }

    return { goalId: goal.id, taskId: task.id, summary, issues };
  }

  async function inspectTaskById(taskId: string, options: DispatchOptions): Promise<DispatchPrecheckResult> {
    const task = taskById(taskId);
    if (!task.goal_id) {
      return {
        goalId: '',
        taskId: task.id,
        summary: emptySummary(),
        issues: [
          {
            reason: 'no_goal',
            message: `任务 ${task.id} 未绑定目标，不能派发`,
            details: { taskId: task.id },
          },
        ],
      };
    }
    return precheckTask(goalRow(task.goal_id), task, options);
  }

  async function precheckTaskById(taskId: string, options: DispatchOptions = {}): Promise<DispatchPrecheckResult> {
    const result = await inspectTaskById(taskId, options);
    if (result.issues.length > 0) throwPrecheckFailure(result.issues, result.summary);
    return result;
  }

  function throwPrecheckFailure(issues: DispatchPrecheckIssue[], summary: DispatchPrecheckSummary): never {
    throw new DomainError(
      ApiStatusCode.DISPATCH_PRECHECK_FAILED,
      `派发前校验失败：${issues.map((i) => i.message).join('；')}`,
      undefined,
      {
        data: {
          reasons: issues,
          summary,
        },
      }
    );
  }

  function queuePositionOf(runId: string): number {
    const index = deps.slots.queuedIds.indexOf(runId);
    return index < 0 ? 0 : index + 1;
  }

  /** 已绑定的 worktree 分支；排队中/未绑定/非 Git 项目均为 null */
  function boundBranchOf(goal: GoalRow, taskId: string): string | null {
    if (Number(goal.is_git) !== 1) return null;
    return (
      deps.db
        .prepare("SELECT branch FROM worktrees WHERE task_id = ? AND status IN ('ready', 'in_use', 'merged')")
        .get<{ branch: string }>(taskId)?.branch ?? null
    );
  }

  function commitFor(goal: GoalRow, options: DispatchOptions): string {
    return options.commit ?? (goal.commit_ref?.trim() || '0000000');
  }

  function startTask(state: GoalDispatchState, goal: GoalRow, task: TaskRow, summary: DispatchPrecheckSummary): void {
    const run = deps.runs.start(
      {
        taskId: task.id,
        commit: commitFor(goal, state.options),
        priority: state.options.priority,
        willExecuteCommand: summary.executor.willExecuteCommand,
      },
      state.actor
    );
    state.activeRunId = run.id;
    state.dispatched.push({ taskId: task.id, runId: run.id, queuePosition: 0, branch: boundBranchOf(goal, task.id) });
    state.summary = summary;
  }

  async function dispatchNext(state: GoalDispatchState): Promise<void> {
    if (state.status !== 'dispatching' || state.activeRunId) return;
    while (state.nextIndex < state.taskIds.length) {
      const taskId = state.taskIds[state.nextIndex];
      const precheck = await inspectTaskById(taskId, state.options);
      if (precheck.issues.length > 0) {
        state.status = 'stopped';
        state.issues.push(...precheck.issues);
        return;
      }
      const goal = goalRow(state.goalId);
      const task = taskRow(taskId, state.goalId);
      startTask(state, goal, task, precheck.summary);
      const last = state.dispatched[state.dispatched.length - 1];
      last.queuePosition = queuePositionOf(last.runId);
      return;
    }
    state.status = 'done';
  }

  function startPrechecked(
    precheck: DispatchPrecheckResult,
    actor: Actor,
    options: DispatchOptions = {}
  ): DispatchResult {
    const { goalId } = precheck;
    const existing = states.get(goalId);
    if (existing && existing.status === 'dispatching') {
      const active = existing.dispatched[existing.dispatched.length - 1];
      return {
        goalId,
        status: existing.status,
        taskId: active?.taskId ?? null,
        runId: existing.activeRunId,
        branch: active?.branch ?? null,
        queuePosition: existing.activeRunId ? queuePositionOf(existing.activeRunId) : 0,
        queueLength: deps.slots.queuedIds.length,
        precheck: existing.summary,
        dispatched: [...existing.dispatched],
        issues: [...existing.issues],
      };
    }

    const goal = goalRow(goalId);
    const tasks = remainingTasks(goalId);
    const task = taskRow(precheck.taskId, goalId);
    const startIndex = tasks.findIndex((t) => t.id === task.id);
    const state: GoalDispatchState = {
      goalId,
      actor,
      options: { ...options, taskId: undefined },
      taskIds: tasks.slice(startIndex < 0 ? 0 : startIndex).map((t) => t.id),
      nextIndex: 0,
      activeRunId: null,
      status: 'dispatching',
      summary: precheck.summary,
      dispatched: [],
      issues: [],
    };
    states.set(goalId, state);

    startTask(state, goal, task, precheck.summary);
    const first = state.dispatched[0];
    first.queuePosition = queuePositionOf(first.runId);
    return {
      goalId,
      status: state.status,
      taskId: first.taskId,
      runId: first.runId,
      branch: first.branch,
      queuePosition: first.queuePosition,
      queueLength: deps.slots.queuedIds.length,
      precheck: state.summary,
      dispatched: [...state.dispatched],
      issues: [...state.issues],
    };
  }

  async function dispatchGoal(goalId: string, actor: Actor, options: DispatchOptions = {}): Promise<DispatchResult> {
    const precheck = await precheckGoal(goalId, options);
    return startPrechecked(precheck, actor, options);
  }

  async function precheckGoal(goalId: string, options: DispatchOptions = {}): Promise<DispatchPrecheckResult> {
    const goal = goalRow(goalId);
    const tasks = remainingTasks(goalId);
    if (tasks.length === 0 && !options.taskId) {
      throwPrecheckFailure([{ reason: 'no_tasks', message: `目标 ${goalId} 没有待派发任务` }], emptySummary());
    }
    const task = options.taskId ? taskRow(options.taskId, goalId) : tasks[0];
    const result = await precheckTask(goal, task, options);
    if (result.issues.length > 0) throwPrecheckFailure(result.issues, result.summary);
    return result;
  }

  /**
   * 单角色对话首 turn 的派发预检：不要求任务已存在（首 turn 由对话流程绑定唯一任务），
   * 但沿用与 dispatcher 相同的项目 Git、执行者、登录态、网关/模型与能力门禁判断。
   */
  async function precheckChatGoal(
    goalId: string,
    options: { text: string; willExecuteCommand?: boolean; skipBudgetCheck?: boolean } = { text: '' }
  ): Promise<DispatchPrecheckResult> {
    const goal = goalRow(goalId);
    const summary = emptySummary();
    const issues: DispatchPrecheckIssue[] = [];

    const project =
      goal.project_id && goal.directory_path !== null
        ? {
            id: goal.project_id,
            name: goal.project_name ?? goal.project_id,
            directoryPath: goal.directory_path,
            isGit: Number(goal.is_git) === 1,
            branch: goal.branch ?? '',
            commit: goal.commit_ref ?? '',
          }
        : null;
    summary.project = project;

    if (!project) {
      issues.push({
        reason: 'not_git',
        message: `目标绑定的项目不存在或已归档：${goal.project_id}`,
      });
    } else if (!project.isGit) {
      issues.push({
        reason: 'not_git',
        message: `项目「${project.name}」不是 Git 仓库，Dispatcher 拒绝派发`,
        details: { projectId: project.id, directoryPath: project.directoryPath },
      });
    }

    const existingTask = deps.db
      .prepare('SELECT id, owner_id FROM tasks WHERE goal_id = ? ORDER BY created_at, rowid LIMIT 1')
      .get<{ id: string; owner_id: string }>(goalId);
    const resolved = resolveExecutor(deps.db, goal, { owner_id: existingTask?.owner_id ?? goal.provider_id });
    if (resolved.issue) issues.push(resolved.issue);
    const adapterId = resolveAdapterId();
    const permission = resolved.executor?.permission ?? '只读';
    const text = [goal.title, goal.prompt, options.text].filter(Boolean).join('\n');
    const willExecuteCommand = inferWillExecuteCommand(permission, text, options.willExecuteCommand);

    summary.executor = {
      adapterId,
      providerId: resolved.providerId,
      permission,
      willExecuteCommand,
      loginState: null,
    };

    if (!adapterId) {
      issues.push({
        reason: 'agent_unavailable',
        message: '当前没有可用的 Agent 适配器（NEXUS_ADAPTER=none 或 auto 尚未选择）',
      });
    } else if (!deps.registry.has(adapterId)) {
      issues.push({
        reason: 'executor_disabled',
        message: `适配器 ${adapterId} 未启用`,
        details: { adapterId },
      });
    } else if (adapterId !== 'fake') {
      const detected = await detect(adapterId);
      summary.executor.loginState = detected.loginState;
      if (!detected.installed) {
        issues.push({
          reason: 'executor_disabled',
          message: `执行者 ${adapterId} 未安装或不可用${detected.detail ? `：${detected.detail}` : ''}`,
          details: { adapterId },
        });
      } else {
        const gatewayMode = gatewayUrlFor(adapterId) !== null;
        if (!gatewayMode && detected.loginState !== 'detected') {
          issues.push({
            reason: 'not_logged_in',
            message: `执行者 ${adapterId} 未登录（当前登录态：${detected.loginState}）`,
            details: { adapterId, loginState: detected.loginState },
          });
        }
      }
    }

    if (!options.skipBudgetCheck) {
      const budget = deps.budget.status();
      summary.budget = budget;
      try {
        deps.budget.assertNotPaused('派发目标');
      } catch (err) {
        if (err instanceof DomainError && err.code === ApiStatusCode.BUDGET_PAUSED) {
          issues.push({
            reason: 'budget_exceeded',
            message: err.message,
            details: { budget },
          });
        } else {
          throw err;
        }
      }
    }

    const model = goal.model?.trim() || null;
    summary.model = model;
    const gatewayUrl = gatewayUrlFor(adapterId);
    if (adapterId && adapterId !== 'fake' && isGatewayMode(adapterId)) {
      if (!gatewayUrl) {
        if (deps.gatewayRuntime) {
          issues.push({
            reason: 'gateway_down',
            message: '网关未运行，拒绝派发（fail closed）；请先启动网关',
            details: { adapterId },
          });
        }
      } else if (!model) {
        issues.push({
          reason: 'model_unavailable',
          message: '目标未指定模型，无法做启动前零消耗校验',
          details: { adapterId },
        });
      } else {
        try {
          await verifyModelInGateway({
            gatewayBaseUrl: gatewayUrl,
            model,
            fetchFn: deps.fetchFn,
            timeoutMs: deps.gatewayTimeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS,
          });
        } catch (err) {
          const adapterError = err instanceof AgentAdapterError ? err : null;
          issues.push({
            reason: adapterError?.code === 'GATEWAY_UNREACHABLE' ? 'gateway_down' : 'model_unavailable',
            message: (err as Error).message,
            details: { adapterId, gatewayUrl, model, code: adapterError?.code ?? null },
          });
        }
      }
    }

    if (issues.length > 0) {
      throwPrecheckFailure(issues, summary);
    }

    const gate = deps.registry.checkCapabilityGate({ adapterId: adapterId!, permission, willExecuteCommand });
    if (!gate.allowed) {
      throw new DomainError(
        ApiStatusCode.CAPABILITY_GATE_FAILED,
        gate.reason ?? `能力门禁未通过（${CAPABILITY_GATE_ERROR_CODE}）`,
        undefined,
        {
          data: {
            reasons: [
              {
                reason: 'capability_gate',
                message: gate.reason,
                adapterId: gate.adapterId,
                missingCapabilities: gate.missingCapabilities,
              },
            ],
            summary,
          },
        }
      );
    }

    return { goalId: goal.id, taskId: existingTask?.id ?? '', summary, issues };
  }

  function onRunTerminal(event: Pick<StreamEvent, 'aggregateId' | 'eventType'>): void {
    for (const state of states.values()) {
      if (state.status !== 'dispatching' || state.activeRunId !== event.aggregateId) continue;
      const outcome = runOutcomeOf(event.eventType);
      state.activeRunId = null;
      if (outcome !== 'succeeded') {
        state.status = 'stopped';
        state.issues.push({
          reason: 'agent_unavailable',
          message: `前序任务未成功完成（${outcome}），停止顺序派发`,
          details: { runId: event.aggregateId, outcome },
        });
        return;
      }
      state.nextIndex += 1;
      void dispatchNext(state).catch((err) => {
        state.status = 'stopped';
        state.issues.push({
          reason: 'agent_unavailable',
          message: `自动派发下一任务失败：${(err as Error).message}`,
        });
      });
      return;
    }
  }

  const unsubscribe =
    deps.hub?.subscribe((event) => {
      if (event.aggregateType !== 'run') return;
      if (!isTerminalRunEvent(event.eventType)) return;
      onRunTerminal(event);
    }) ?? null;

  async function cancelQueued(runId: string, actor: Actor): Promise<CancelQueueResult> {
    const run = deps.runs.get(runId);
    if (run.status !== '等待中') {
      throw invalidTransition('运行', run.status, '取消排队');
    }
    if (!deps.slots.cancel(runId)) {
      throw invalidTransition('运行', run.status, '取消排队');
    }
    await deps.runs.waitFor(runId);
    const after = deps.runs.get(runId);
    if (after.status === '等待中') {
      deps.runs.terminate(runId, actor);
    }
    return { run: deps.runs.get(runId), queueLength: deps.slots.queuedIds.length };
  }

  function promoteQueued(runId: string): PromoteResult {
    const run = deps.runs.get(runId);
    if (run.status !== '等待中' || !deps.slots.promote(runId)) {
      throw invalidTransition('运行', run.status, '提到队首');
    }
    return {
      runId,
      queuePosition: queuePositionOf(runId),
      queueLength: deps.slots.queuedIds.length,
      queuedIds: [...deps.slots.queuedIds],
    };
  }

  return {
    dispatchGoal,
    precheckTaskById,
    startPrechecked,
    precheckGoal,
    precheckChatGoal,
    cancelQueued,
    promoteQueued,
    queuePositionOf,
    getGoalState(goalId: string): GoalDispatchState | null {
      const state = states.get(goalId);
      return state ? { ...state, dispatched: [...state.dispatched], issues: [...state.issues] } : null;
    },
    handleRunTerminal(event: Pick<StreamEvent, 'aggregateType' | 'aggregateId' | 'eventType'>): void {
      if (event.aggregateType !== 'run' || !isTerminalRunEvent(event.eventType)) return;
      onRunTerminal(event);
    },
    dispose(): void {
      unsubscribe?.();
    },
  };
}

export type Dispatcher = ReturnType<typeof createDispatcher>;
