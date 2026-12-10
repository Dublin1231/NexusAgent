import type { ModuleId } from '../../src/types/platform';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { AdapterRegistry } from '../agents/registry';
import { CAPABILITY_GATE_ERROR_CODE } from '../agents/registry';
import type { SqlDatabase } from '../db/driver';
import { DomainError, invalidTransition, notFound, versionConflict } from '../errors';
import type { EventHub, StreamEvent } from '../events/eventHub';
import { appendStateEvent } from '../events/stateEvents';
import type { Outbox } from '../events/outbox';
import { nowIso } from '../ids';
import { providerToAdapter, resolveExecutor } from '../orchestrator/executorResolver';
import { LOCAL_USER } from './actor';
import type { DomainService } from './domainService';
import { projectGoal } from './goalProjector';
import type { NotificationService } from './notificationService';
import { canTransitionTask } from './stateMachines';

export const INBOX_BLOCK_KINDS = ['dependency', 'credential', 'network', 'delete', 'other'] as const;
export type BlockKind = (typeof INBOX_BLOCK_KINDS)[number];

export type InboxItemKind = 'approval' | 'run_intervention' | 'run_resume' | 'blocked_task' | 'evidence_review';
export type InboxCategory = 'approval' | 'run' | 'task' | 'evidence';
export type InboxGateCode = typeof CAPABILITY_GATE_ERROR_CODE | null;

export const CODEX_COMMAND_GATE_MESSAGE =
  'Codex 进程树隔离尚未验证通过，暂不可派发命令类任务（42230），请改用 Claude Code 或等待 VR-212 通过';

const COMMAND_HINTS =
  /(npm|pnpm|yarn|npx|node\s|python|pip\s|pytest|vitest|jest|cargo|go\s+test|dotnet|mvn|gradle|git\s|powershell|cmd(?:\.exe)?|bash|shell|构建|编译|测试|回归|运行|执行|命令|脚本|部署|安装|迁移|lint|build|test|install|deploy|script|command|编码|实现|修复|开发)/i;
const READ_ONLY_HINTS = /(方案|评审|梳理|分析|设计|调研|文档|总结|阅读|审查|review|plan|analysis|design|research|document)/i;

const HIGH_RISK_ACTIONS = new Set(['credential', 'delete', 'network_write', 'publish', 'merge', 'command']);

export interface InboxItem {
  key: string;
  id: string;
  kind: InboxItemKind;
  category: InboxCategory;
  title: string;
  subtitle: string;
  requester: string;
  projectName: string;
  status: string;
  riskLevel: 'high' | 'normal';
  urgent: boolean;
  waitSince: string;
  waitingMinutes: number;
  waitText: string;
  goalId: string | null;
  taskId: string | null;
  runId: string | null;
  approvalId: string | null;
  evidenceId: string | null;
  blockKind: BlockKind | null;
  actionKind: string | null;
  targetModule: ModuleId;
  targetId: string;
  actions: string[];
  canQuickDecide: boolean;
  canUnblock: boolean;
  canResume: boolean;
  resumeCwd: string | null;
  gateCode: InboxGateCode;
  gateMessage: string | null;
}

export interface InboxSnapshot {
  items: InboxItem[];
  count: number;
  counts: {
    approvals: number;
    runs: number;
    blockedTasks: number;
    evidence: number;
    resumableRuns: number;
  };
  generatedAt: string;
}

export interface RunResumeGate {
  runId: string;
  adapterId: string;
  cwd: string | null;
  /** 除命令派发门禁外的 S-13 条件是否全部满足 */
  resumeReady: boolean;
  allowed: boolean;
  code: InboxGateCode;
  reason: string | null;
  willExecuteCommand: boolean;
}

export type AllowedRunResumeGate = RunResumeGate & { allowed: true; code: null; reason: null };

export interface UnblockedTaskResult {
  task: ReturnType<DomainService['getTask']>;
  blockKind: 'dependency';
  unblocked: true;
}

export interface InboxService {
  snapshot(): InboxSnapshot;
  unblockTask(taskId: string, input?: { note?: string }): UnblockedTaskResult;
  checkRunResume(runId: string): RunResumeGate;
  assertRunResumeAllowed(runId: string): AllowedRunResumeGate;
}

export interface InboxServiceDeps {
  db: SqlDatabase;
  registry: AdapterRegistry;
  domain: DomainService;
  notifications: NotificationService;
  now?: () => number;
}

interface ApprovalRow {
  id: string;
  goal_id: string | null;
  task_id: string | null;
  run_id: string | null;
  title: string;
  type: string;
  requester_name: string;
  project_name: string;
  status: string;
  action_summary: string;
  action_kind: string | null;
  created_at: string;
}

interface RunRow {
  id: string;
  task_id: string;
  goal_id: string | null;
  adapter_id: string;
  executor_id: string | null;
  status: string;
  outcome: string | null;
  session_ref: string | null;
  cwd: string | null;
  worktree_id: string | null;
  will_execute_command: number | null;
  started_at: string | null;
  ended_at: string | null;
  updated_at: string;
  queued_at: string;
  task_title: string | null;
  task_description: string | null;
  owner_id: string | null;
  project_id: string | null;
  project_name: string | null;
  goal_provider: string | null;
  executor_name: string | null;
  executor_permission: string | null;
  worktree_status: string | null;
  worktree_path: string | null;
  worktree_run_count: number | null;
}

interface TaskRow {
  id: string;
  goal_id: string | null;
  project_id: string | null;
  number: string;
  title: string;
  description: string;
  status: string;
  owner_id: string;
  owner_name: string;
  block_kind: string | null;
  block_detail: string | null;
  latest_commit_hash: string | null;
  version: number;
  updated_at: string;
  project_name: string | null;
  project_commit: string | null;
  goal_provider: string | null;
}

interface EvidenceRow {
  id: string;
  task_id: string;
  goal_id: string | null;
  name: string;
  type: string;
  status: string;
  submitter_name: string;
  updated_at: string;
  task_title: string | null;
  project_name: string | null;
}

const RUN_SELECT = `SELECT r.id, r.task_id, COALESCE(r.goal_id, t.goal_id) AS goal_id, r.adapter_id, r.executor_id,
    r.status, r.outcome, r.session_ref, r.cwd, r.worktree_id, r.will_execute_command,
    r.started_at, r.ended_at, r.updated_at, r.queued_at,
    t.title AS task_title, t.description AS task_description, t.owner_id,
    t.project_id, p.name AS project_name, g.provider_id AS goal_provider,
    e.name AS executor_name, e.permission AS executor_permission,
    w.status AS worktree_status, w.path AS worktree_path,
    (SELECT COUNT(*) FROM runs r2 WHERE r2.worktree_id = r.worktree_id) AS worktree_run_count
  FROM runs r
  LEFT JOIN tasks t ON t.id = r.task_id
  LEFT JOIN projects p ON p.id = t.project_id
  LEFT JOIN goals g ON g.id = COALESCE(r.goal_id, t.goal_id)
  LEFT JOIN executors e ON e.id = r.executor_id
  LEFT JOIN worktrees w ON w.id = r.worktree_id`;

const TASK_SELECT = `SELECT t.*, p.name AS project_name, p.commit_ref AS project_commit, g.provider_id AS goal_provider
  FROM tasks t
  LEFT JOIN projects p ON p.id = t.project_id
  LEFT JOIN goals g ON g.id = t.goal_id`;

const ITEM_RANK: Record<InboxItemKind, number> = {
  approval: 1,
  run_intervention: 3,
  run_resume: 4,
  blocked_task: 5,
  evidence_review: 6,
};

function normalizeBlockKind(raw: string | null): BlockKind {
  return (INBOX_BLOCK_KINDS as readonly string[]).includes(raw ?? '') ? (raw as BlockKind) : 'other';
}

function actionKindForBlock(kind: BlockKind): string {
  switch (kind) {
    case 'credential':
      return 'credential';
    case 'network':
      return 'network_write';
    case 'delete':
      return 'delete';
    default:
      return 'command';
  }
}

function approvalTypeForBlock(kind: BlockKind): '敏感发布' | '批量删除' | '外部通知' | '高危脚本' {
  switch (kind) {
    case 'delete':
      return '批量删除';
    case 'network':
      return '外部通知';
    default:
      return '高危脚本';
  }
}

function inferWillExecuteCommand(permission: string | null, text: string): boolean {
  if (permission === '可写' || permission === '需审批') return true;
  if (COMMAND_HINTS.test(text)) return true;
  if (READ_ONLY_HINTS.test(text)) return false;
  return true;
}

function waitInfo(iso: string, nowMs: number): { waitSince: string; waitingMinutes: number; waitText: string } {
  const parsed = Date.parse(iso);
  const minutes = Number.isFinite(parsed) ? Math.max(0, Math.floor((nowMs - parsed) / 60_000)) : 0;
  return { waitSince: iso, waitingMinutes: minutes, waitText: `已等待 ${minutes} 分钟` };
}

function approvalRiskLevel(row: ApprovalRow): 'high' | 'normal' {
  if (row.action_kind) return HIGH_RISK_ACTIONS.has(row.action_kind) ? 'high' : 'normal';
  return row.type === '外部通知' ? 'normal' : 'high';
}

export function createInboxService(deps: InboxServiceDeps): InboxService {
  const { db, registry, domain, notifications } = deps;
  const nowMs = deps.now ?? Date.now;

  const getTaskRow = (id: string): TaskRow => {
    const row = db.prepare(`${TASK_SELECT} WHERE t.id = ?`).get<TaskRow>(id);
    if (!row) throw notFound('任务', id);
    return row;
  };

  const getRunRow = (id: string): RunRow => {
    const row = db.prepare(`${RUN_SELECT} WHERE r.id = ?`).get<RunRow>(id);
    if (!row) throw notFound('运行', id);
    return row;
  };

  const assertCodexCommandGate = (task: TaskRow): void => {
    const resolved = resolveExecutor(db, { provider_id: task.goal_provider }, { owner_id: task.owner_id });
    const adapterId = resolved.providerId ? providerToAdapter(resolved.providerId) ?? resolved.providerId : null;
    if (adapterId !== 'codex-cli') return;
    const permission = resolved.executor?.permission ?? '只读';
    if (!inferWillExecuteCommand(permission, `${task.title}\n${task.description}`)) return;
    const status = registry.getCapabilityStatus(adapterId);
    if (status?.processTreeKill.status === 'verified') return;
    throw new DomainError(ApiStatusCode.CAPABILITY_GATE_FAILED, CODEX_COMMAND_GATE_MESSAGE, undefined, {
      reason: 'codex_vr212_unverified',
      missingCapabilities: ['processTreeKill'],
    });
  };

  const evaluateRunResumeRow = (row: RunRow): RunResumeGate => {
    const willExecuteCommand =
      row.will_execute_command === null
        ? inferWillExecuteCommand(row.executor_permission, `${row.task_title ?? ''}\n${row.task_description ?? ''}`)
        : Number(row.will_execute_command) === 1;
    const base = {
      runId: row.id,
      adapterId: row.adapter_id,
      cwd: row.cwd,
      resumeReady: false,
      willExecuteCommand,
    };
    if (row.status !== '已终止' || row.outcome !== 'interrupted') {
      return { ...base, allowed: false, code: null, reason: '运行不是「已终止 · 应用关闭时中断」状态' };
    }
    if (!row.session_ref?.trim()) {
      return { ...base, allowed: false, code: null, reason: '运行缺少 session_ref，不能原生续接' };
    }
    if (!row.cwd?.trim()) {
      return { ...base, allowed: false, code: null, reason: '运行缺少原 cwd，不能原生续接' };
    }
    if (!row.worktree_id || !row.worktree_status || row.worktree_status === 'removed') {
      return { ...base, allowed: false, code: null, reason: '原 worktree 已删除或不存在' };
    }
    if (Number(row.worktree_run_count ?? 0) !== 1) {
      return { ...base, allowed: false, code: null, reason: '原 worktree 不是该运行独占，不能做文件级恢复' };
    }
    base.resumeReady = true;
    const capabilityStatus = registry.getCapabilityStatus(row.adapter_id);
    const policy = registry.getPolicy(row.adapter_id);
    if (capabilityStatus?.resume.status !== 'verified' || !policy.supportsNativeResume) {
      return {
        ...base,
        resumeReady: false,
        allowed: false,
        code: CAPABILITY_GATE_ERROR_CODE,
        reason: `适配器 ${row.adapter_id} 未同时满足 resume=verified 与 supportsNativeResume=true`,
      };
    }
    if (
      (providerToAdapter(row.adapter_id) ?? row.adapter_id) === 'codex-cli' &&
      willExecuteCommand &&
      capabilityStatus.processTreeKill.status !== 'verified'
    ) {
      return {
        ...base,
        allowed: false,
        code: CAPABILITY_GATE_ERROR_CODE,
        reason: CODEX_COMMAND_GATE_MESSAGE,
      };
    }
    return { ...base, allowed: true, code: null, reason: null };
  };

  const evaluateRunResume = (runId: string): RunResumeGate => evaluateRunResumeRow(getRunRow(runId));

  const buildApprovalItems = (now: number): InboxItem[] => {
    const rows = db
      .prepare("SELECT * FROM approvals WHERE status = '待审批' ORDER BY created_at ASC, id ASC")
      .all<ApprovalRow>();
    return rows.map((row) => {
      const riskLevel = approvalRiskLevel(row);
      const wait = waitInfo(row.created_at, now);
      return {
        key: `approval:${row.id}`,
        id: row.id,
        kind: 'approval',
        category: 'approval',
        title: row.title,
        subtitle: row.action_summary,
        requester: row.requester_name,
        projectName: row.project_name,
        status: row.status,
        riskLevel,
        urgent: riskLevel === 'high',
        ...wait,
        goalId: row.goal_id,
        taskId: row.task_id,
        runId: row.run_id,
        approvalId: row.id,
        evidenceId: null,
        blockKind: null,
        actionKind: row.action_kind,
        targetModule: 'inbox',
        targetId: row.id,
        actions: riskLevel === 'high' ? ['view_detail'] : ['approve', 'reject', 'view_detail'],
        canQuickDecide: riskLevel === 'normal',
        canUnblock: false,
        canResume: false,
        resumeCwd: null,
        gateCode: null,
        gateMessage: null,
      };
    });
  };

  const buildInterventionItems = (now: number): InboxItem[] => {
    const rows = db
      .prepare(`${RUN_SELECT} WHERE r.status = '待人工干预' ORDER BY r.updated_at ASC, r.id ASC`)
      .all<RunRow>();
    return rows.map((row) => {
      const wait = waitInfo(row.updated_at, now);
      return {
        key: `run:${row.id}`,
        id: row.id,
        kind: 'run_intervention',
        category: 'run',
        title: `${row.task_title ?? row.id} · 待人工干预`,
        subtitle: `执行者：${row.executor_name ?? row.adapter_id}`,
        requester: row.executor_name ?? row.adapter_id,
        projectName: row.project_name ?? '',
        status: row.status,
        riskLevel: 'high',
        urgent: true,
        ...wait,
        goalId: row.goal_id,
        taskId: row.task_id,
        runId: row.id,
        approvalId: null,
        evidenceId: null,
        blockKind: null,
        actionKind: null,
        targetModule: 'runs',
        targetId: row.id,
        actions: ['view_detail', 'open_run'],
        canQuickDecide: false,
        canUnblock: false,
        canResume: false,
        resumeCwd: null,
        gateCode: null,
        gateMessage: null,
      };
    });
  };

  const buildResumeItems = (now: number): InboxItem[] => {
    const rows = db
      .prepare(
        `${RUN_SELECT}
         WHERE r.status = '已终止' AND r.outcome = 'interrupted'
           AND r.session_ref IS NOT NULL AND TRIM(r.session_ref) <> ''
           AND r.cwd IS NOT NULL AND TRIM(r.cwd) <> ''
           AND r.worktree_id IS NOT NULL
         ORDER BY COALESCE(r.ended_at, r.updated_at) ASC, r.id ASC`
      )
      .all<RunRow>();
    const items: InboxItem[] = [];
    for (const row of rows) {
      const gate = evaluateRunResumeRow(row);
      if (!gate.resumeReady) continue;
      const since = row.ended_at ?? row.updated_at;
      const wait = waitInfo(since, now);
      items.push({
        key: `run_resume:${row.id}`,
        id: row.id,
        kind: 'run_resume',
        category: 'run',
        title: `${row.task_title ?? row.id} · 被中断的运行`,
        subtitle: `可在原 worktree 继续（cwd: ${row.cwd}）`,
        requester: row.executor_name ?? row.adapter_id,
        projectName: row.project_name ?? '',
        status: row.status,
        riskLevel: 'normal',
        urgent: false,
        ...wait,
        goalId: row.goal_id,
        taskId: row.task_id,
        runId: row.id,
        approvalId: null,
        evidenceId: null,
        blockKind: null,
        actionKind: null,
        targetModule: 'runs',
        targetId: row.id,
        actions: gate.allowed ? ['resume', 'view_detail'] : ['view_detail'],
        canQuickDecide: false,
        canUnblock: false,
        canResume: gate.allowed,
        resumeCwd: row.cwd,
        gateCode: gate.code,
        gateMessage: gate.reason,
      });
    }
    return items;
  };

  const buildBlockedTaskItems = (now: number): InboxItem[] => {
    const rows = db.prepare(`${TASK_SELECT} WHERE t.status = '已阻塞' ORDER BY t.updated_at ASC, t.id ASC`).all<TaskRow>();
    return rows.map((row) => {
      const blockKind = normalizeBlockKind(row.block_kind);
      const wait = waitInfo(row.updated_at, now);
      return {
        key: `task:${row.id}`,
        id: row.id,
        kind: 'blocked_task',
        category: 'task',
        title: `${row.number} ${row.title}`,
        subtitle: row.block_detail || row.description || `阻塞原因：${blockKind}`,
        requester: row.owner_name,
        projectName: row.project_name ?? '',
        status: row.status,
        riskLevel: blockKind === 'dependency' ? 'normal' : 'high',
        urgent: blockKind !== 'dependency',
        ...wait,
        goalId: row.goal_id,
        taskId: row.id,
        runId: null,
        approvalId: null,
        evidenceId: null,
        blockKind,
        actionKind: blockKind === 'dependency' ? null : actionKindForBlock(blockKind),
        targetModule: 'tasks',
        targetId: row.id,
        actions: blockKind === 'dependency' ? ['unblock', 'view_detail'] : ['request_unblock', 'view_detail'],
        canQuickDecide: false,
        canUnblock: blockKind === 'dependency',
        canResume: false,
        resumeCwd: null,
        gateCode: null,
        gateMessage: null,
      };
    });
  };

  const buildEvidenceItems = (now: number): InboxItem[] => {
    const rows = db
      .prepare(
        `SELECT e.id, e.task_id, e.goal_id, e.name, e.type, e.status, e.submitter_name, e.updated_at,
                t.title AS task_title, p.name AS project_name
         FROM evidence e
         LEFT JOIN tasks t ON t.id = e.task_id
         LEFT JOIN projects p ON p.id = t.project_id
         WHERE e.status = '待归档'
         ORDER BY e.updated_at ASC, e.id ASC`
      )
      .all<EvidenceRow>();
    return rows.map((row) => {
      const wait = waitInfo(row.updated_at, now);
      return {
        key: `evidence:${row.id}`,
        id: row.id,
        kind: 'evidence_review',
        category: 'evidence',
        title: row.name,
        subtitle: `${row.type} · ${row.task_title ?? '未关联任务'}`,
        requester: row.submitter_name,
        projectName: row.project_name ?? '',
        status: row.status,
        riskLevel: 'normal',
        urgent: false,
        ...wait,
        goalId: row.goal_id,
        taskId: row.task_id,
        runId: null,
        approvalId: null,
        evidenceId: row.id,
        blockKind: null,
        actionKind: null,
        targetModule: 'files',
        targetId: row.id,
        actions: ['verify', 'view_detail'],
        canQuickDecide: false,
        canUnblock: false,
        canResume: false,
        resumeCwd: null,
        gateCode: null,
        gateMessage: null,
      };
    });
  };

  const createApprovalRequired = (
    task: TaskRow,
    blockKind: BlockKind
  ): { approvalId: string; actionKind: string } => {
    const actionKind = actionKindForBlock(blockKind);
    const existing = db
      .prepare(
        "SELECT id FROM approvals WHERE task_id = ? AND status = '待审批' AND action_kind = ? AND run_id IS NULL ORDER BY created_at ASC LIMIT 1"
      )
      .get<{ id: string }>(task.id, actionKind);
    if (existing) return { approvalId: existing.id, actionKind };

    const approval = db.transaction(() => {
      const dto = domain.createApproval(
        {
          title: `任务「${task.title}」解除阻塞（${blockKind}）`,
          type: approvalTypeForBlock(blockKind),
          goalId: task.goal_id ?? undefined,
          taskId: task.id,
          actionSummary: `解除任务「${task.title}」的阻塞，block_kind=${blockKind}`,
          commitHash: task.latest_commit_hash ?? task.project_commit ?? '',
          reason: task.block_detail || `任务阻塞原因为 ${blockKind}，需要人工审批后才能解除`,
          validityNote: '一键解除仅适用于 block_kind=dependency；本次解除经审批后生效',
          impacts: [{ category: '阻塞解除', detail: `block_kind=${blockKind}` }],
          evidenceSummary: [{ label: `后端校验 block_kind=${blockKind}`, passed: true }],
        },
        LOCAL_USER
      );
      db.prepare('UPDATE approvals SET action_kind = ? WHERE id = ?').run(actionKind, dto.id);
      notifications.create({
        category: '审批通知',
        title: `待您审批：${dto.title}`,
        description: dto.actionSummary,
        targetModule: 'inbox',
        targetSubId: dto.id,
        goalId: task.goal_id,
      });
      return dto;
    });
    return { approvalId: approval.id, actionKind };
  };

  return {
    snapshot() {
      const now = nowMs();
      const items = [
        ...buildApprovalItems(now),
        ...buildInterventionItems(now),
        ...buildResumeItems(now),
        ...buildBlockedTaskItems(now),
        ...buildEvidenceItems(now),
      ].sort((a, b) => {
        const approvalRank = (item: InboxItem) =>
          item.kind === 'approval' ? (item.riskLevel === 'high' ? 0 : 2) : ITEM_RANK[item.kind];
        return (
          approvalRank(a) - approvalRank(b) ||
          b.waitingMinutes - a.waitingMinutes ||
          a.key.localeCompare(b.key)
        );
      });
      return {
        items,
        count: items.length,
        counts: {
          approvals: items.filter((item) => item.kind === 'approval').length,
          runs: items.filter((item) => item.kind === 'run_intervention').length,
          blockedTasks: items.filter((item) => item.kind === 'blocked_task').length,
          evidence: items.filter((item) => item.kind === 'evidence_review').length,
          resumableRuns: items.filter((item) => item.kind === 'run_resume').length,
        },
        generatedAt: new Date(now).toISOString(),
      };
    },

    unblockTask(taskId, input = {}) {
      const task = getTaskRow(taskId);
      if (task.status !== '已阻塞') throw invalidTransition('任务', task.status, '进行中');
      const blockKind = normalizeBlockKind(task.block_kind);

      if (blockKind !== 'dependency') {
        const { approvalId, actionKind } = createApprovalRequired(task, blockKind);
        throw new DomainError(
          ApiStatusCode.CONFLICT,
          `任务阻塞原因为 ${blockKind}，不能一键解除；已生成审批单 ${approvalId}`,
          undefined,
          { requiresApproval: true, approvalId, actionKind, blockKind }
        );
      }

      assertCodexCommandGate(task);
      if (!canTransitionTask(task.status as '已阻塞', '进行中')) {
        throw invalidTransition('任务', task.status, '进行中');
      }

      db.transaction(() => {
        const now = nowIso();
        const changed = db
          .prepare(
            `UPDATE tasks
             SET status = '进行中', block_kind = NULL, block_detail = NULL,
                 notes = COALESCE(?, notes), started_at = COALESCE(started_at, ?),
                 version = version + 1, updated_at = ?
             WHERE id = ? AND version = ? AND status = '已阻塞'`
          )
          .run(input.note ?? null, now, now, task.id, task.version);
        if (changed.changes !== 1) {
          const latest = Number(
            db.prepare('SELECT version FROM tasks WHERE id = ?').get<{ version: number }>(task.id)?.version ?? 0
          );
          throw versionConflict('任务', task.version, latest);
        }
        appendStateEvent(db, 'task_state_events', {
          aggregateId: task.id,
          eventType: 'task.unblocked',
          actorType: LOCAL_USER.type,
          actorId: LOCAL_USER.id,
          payload: { from: '已阻塞', to: '进行中', blockKind, note: input.note ?? null },
        });
        if (task.goal_id) projectGoal(db, task.goal_id);
      });

      return { task: domain.getTask(task.id), blockKind: 'dependency', unblocked: true };
    },

    checkRunResume: evaluateRunResume,

    assertRunResumeAllowed(runId) {
      const gate = evaluateRunResume(runId);
      if (gate.allowed) {
        return { ...gate, allowed: true, code: null, reason: null };
      }
      if (gate.code === CAPABILITY_GATE_ERROR_CODE) {
        throw new DomainError(ApiStatusCode.CAPABILITY_GATE_FAILED, gate.reason ?? CODEX_COMMAND_GATE_MESSAGE, undefined, {
          reason: 'resume_capability_gate',
          runId,
        });
      }
      throw new DomainError(ApiStatusCode.CONFLICT, gate.reason ?? '运行不满足续接条件', undefined, { runId });
    },
  };
}

export interface InboxNotifierOptions {
  db: SqlDatabase;
  hub: Pick<EventHub, 'subscribe'>;
  outbox: Pick<Outbox, 'flush'>;
  debounceMs?: number;
  now?: () => number;
}

function isInboxRelevantEvent(event: StreamEvent): boolean {
  if (event.aggregateType === 'inbox') return false;
  if (event.aggregateType === 'approval') return event.eventType.startsWith('approval.');
  if (event.aggregateType === 'task') {
    return ['task.created', 'task.status_changed', 'task.unblocked'].includes(event.eventType);
  }
  if (event.aggregateType === 'run') {
    return [
      'run.updated',
      'run.interrupted',
      'run.started',
      'run.awaiting_approval',
      'run.succeeded',
      'run.failed',
      'run.cancelled',
      'run.timeout',
      'run.start_failed',
      'run.resumed',
    ].includes(event.eventType);
  }
  if (event.aggregateType === 'evidence') return event.eventType.startsWith('evidence.');
  if (event.aggregateType === 'worktree') {
    return ['worktree.removed', 'worktree.orphaned'].includes(event.eventType);
  }
  return false;
}

/** 订阅已发布的状态事件，合并 300ms 内的变化后写一条 inbox.updated（只通知，不携带业务数据）。 */
export function startInboxUpdatedNotifier(options: InboxNotifierOptions): () => void {
  const { db, hub, outbox } = options;
  const debounceMs = options.debounceMs ?? 300;
  const now = options.now ?? Date.now;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let emitting = false;
  let stopped = false;

  const emit = () => {
    timer = null;
    if (stopped) return;
    try {
      emitting = true;
      const seq = Number(
        db
          .prepare(
            "SELECT COALESCE(MAX(sequence), 0) AS seq FROM sse_log WHERE aggregate_type = 'inbox' AND aggregate_id = 'inbox'"
          )
          .get<{ seq: number }>()?.seq ?? 0
      );
      db.prepare(
        `INSERT INTO sse_log (aggregate_type, aggregate_id, goal_id, event_type, sequence, actor_type, created_at, published)
         VALUES ('inbox', 'inbox', NULL, 'inbox.updated', ?, 'SYSTEM', ?, 0)`
      ).run(seq + 1, new Date(now()).toISOString());
      outbox.flush();
    } catch (err) {
      console.error('[NexusAgent inbox] inbox.updated 发布失败', (err as Error).message);
    } finally {
      emitting = false;
    }
  };

  const unsubscribe = hub.subscribe((event) => {
    if (stopped || emitting || !isInboxRelevantEvent(event)) return;
    if (timer) return;
    timer = setTimeout(emit, debounceMs);
    (timer as unknown as { unref?: () => void }).unref?.();
  });

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
    unsubscribe();
  };
}
