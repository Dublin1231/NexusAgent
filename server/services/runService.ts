import crypto from 'crypto';
import type { SqlDatabase } from '../db/driver';
import type { AdapterFactory } from '../agents/adapterFactory';
import { AgentAdapterError, type AgentEvent } from '../agents/types';
import { RunEventValidator } from '../agents/runEventValidator';
import { appendStateEvent, redactPayload, redactText } from '../events/stateEvents';
import { DomainError, notFound } from '../errors';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { newId, nowIso } from '../ids';
import { createRunEventSink } from '../orchestrator/runEventSink';
import { buildPrompt } from '../orchestrator/promptBuilder';
import { ProcessTreeUnverifiedError } from '../process/errors';
import { RunTimeoutTracker, type TimeoutClass } from '../process/timeouts';
import type { WorktreeDto, WorktreeService } from '../worktree';
import type { Actor } from './actor';
import type { BudgetService } from './budgetService';
import type { EvidenceService } from './evidenceService';
import { SlotCancelledError, SlotTimeoutError, type SlotService } from './slotService';

const SYSTEM: Actor = { type: 'SYSTEM', id: 'run-orchestrator', name: '运行编排' };
/** 架构 §7.2 分级超时；goals/tasks 暂无 timeout_class 字段，本批统一按 coding 档 */
const TIMEOUT_CLASS: TimeoutClass = 'coding';

export interface RunDto {
  id: string;
  taskId: string;
  goalId: string | null;
  adapterId: string;
  status: '运行中' | '等待中' | '待人工干预' | '已完成' | '已终止';
  outcome: 'succeeded' | 'failed' | 'cancelled' | 'timeout' | 'interrupted' | 'start_failed' | null;
  failureReason: string | null;
  commit: string;
  priority: number;
  exitCode: number | null;
  model: string | null;
  totalTokens: number | null;
  durationMs: number | null;
  cwd: string | null;
  queuedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  version: number;
}

const toDto = (r: any): RunDto => ({
  id: r.id,
  taskId: r.task_id,
  goalId: r.goal_id,
  adapterId: r.adapter_id,
  status: r.status,
  outcome: r.outcome,
  failureReason: r.failure_reason,
  commit: r.commit_ref,
  priority: Number(r.priority),
  exitCode: r.exit_code === null ? null : Number(r.exit_code),
  model: r.model,
  totalTokens: r.total_tokens === null ? null : Number(r.total_tokens),
  durationMs: r.duration_ms === null ? null : Number(r.duration_ms),
  cwd: r.cwd ?? null,
  queuedAt: r.queued_at,
  startedAt: r.started_at,
  endedAt: r.ended_at,
  version: Number(r.version),
});

/**
 * 运行编排骨架：排队拿槽位 → 适配器 start → 消费事件（逐条校验、落 run_events）→ 产物/存证绑定运行与提交 → 结束。
 * 本阶段只允许注入 FakeAgentAdapter（NEXUS_ADAPTER=fake）；没有真实子进程、worktree、Job Object。
 */
export function createRunService(deps: {
  db: SqlDatabase;
  slots: SlotService;
  budget: BudgetService;
  evidence: EvidenceService;
  /** 返回 null 表示当前模式不允许任何适配器（real 默认） */
  adapterFactory: AdapterFactory | null;
  /** null 表示当前模式不启用 worktree 隔离（demo 内存种子数据没有真实仓库） */
  worktrees: Pick<WorktreeService, 'ensureForTask'> | null;
  /** 固定值或实时读取设置；null / undefined 表示不超时 */
  queueTimeoutMs?: number | null | (() => number | null | undefined);
}) {
  const { db, slots, budget, evidence, worktrees } = deps;
  const running = new Map<string, Promise<void>>();
  const sink = createRunEventSink({
    projectStep: (runId, step) => {
      db.prepare(
        `INSERT INTO run_steps (run_id, seq, kind, title, status, detail_json, started_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (run_id, seq) DO UPDATE SET
           kind = excluded.kind,
           title = excluded.title,
           status = excluded.status,
           detail_json = excluded.detail_json,
           ended_at = excluded.ended_at`
      ).run(runId, step.seq, step.kind, step.title, step.status, step.detailJson, step.startedAt, step.endedAt);
    },
  });

  const getRow = (id: string) => {
    const r = db.prepare('SELECT * FROM runs WHERE id = ?').get<any>(id);
    if (!r) throw notFound('运行', id);
    return r;
  };

  function transition(id: string, fields: Record<string, unknown>, eventType: string, payload: Record<string, unknown> = {}) {
    db.transaction(() => {
      const sets = Object.keys(fields).map((k) => `${k} = ?`);
      db.prepare(`UPDATE runs SET ${[...sets, 'version = version + 1', 'updated_at = ?'].join(', ')} WHERE id = ?`).run(
        ...Object.values(fields),
        nowIso(),
        id
      );
      appendStateEvent(db, 'run_state_events', { aggregateId: id, eventType, actorType: SYSTEM.type, actorId: SYSTEM.id, payload });
    });
  }

  function diagnostic(runId: string, kind: string, detail: Record<string, unknown>) {
    db.prepare('INSERT INTO run_diagnostics (run_id, kind, detail_json, created_at) VALUES (?, ?, ?, ?)').run(
      runId,
      kind,
      JSON.stringify(redactPayload(detail)),
      nowIso()
    );
  }

  function finish(runId: string, outcome: RunDto['outcome'], reason: string | null, exitCode: number | null) {
    const r = getRow(runId);
    if (r.status === '已完成' || r.status === '已终止') return;
    const ended = nowIso();
    const durationMs = r.started_at ? Date.parse(ended) - Date.parse(r.started_at) : null;
    transition(
      runId,
      {
        status: outcome === 'succeeded' ? '已完成' : '已终止',
        outcome,
        failure_reason: reason,
        exit_code: exitCode,
        ended_at: ended,
        duration_ms: durationMs,
      },
      `run.${outcome}`,
      { reason, exitCode }
    );
  }

  function handleEvent(runId: string, taskId: string, ev: AgentEvent, validator: RunEventValidator): 'continue' | 'stop' {
    const outcome = validator.accept(ev);
    if (outcome.kind === 'reject') {
      diagnostic(runId, 'event.rejected', { reason: outcome.reason, sequence: ev.sequence, type: ev.type });
      return 'stop';
    }
    if (outcome.kind === 'diagnostic') {
      diagnostic(runId, 'event.unknown', { reason: outcome.reason, sequence: ev.sequence, type: ev.type });
      return 'continue';
    }
    sink.consume(runId, ev);
    db.transaction(() => {
      db.prepare('INSERT INTO run_events (run_id, sequence, event_type, payload_json, received_at) VALUES (?, ?, ?, ?, ?)').run(
        runId,
        ev.sequence,
        ev.type,
        JSON.stringify(redactPayload(ev.payload)),
        nowIso()
      );
      if (ev.type === 'artifact.created') {
        const content = redactText(String(ev.payload.content ?? ''));
        const r = getRow(runId);
        db.prepare(
          'INSERT INTO artifacts (id, run_id, task_id, goal_id, commit_ref, name, kind, sha256, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(
          newId('art'), runId, taskId, r.goal_id, r.commit_ref, String(ev.payload.name ?? 'artifact'), String(ev.payload.kind ?? 'file'),
          crypto.createHash('sha256').update(content, 'utf8').digest('hex'), Buffer.byteLength(content, 'utf8'), nowIso()
        );
      }
      if (ev.type === 'evidence.created') {
        evidence.insertFromRun(
          {
            taskId,
            runId,
            name: String(ev.payload.name ?? 'evidence'),
            type: (ev.payload.type as any) ?? '运行报告',
            content: String(ev.payload.content ?? ''),
          },
          { type: 'AGENT', id: getRow(runId).adapter_id, name: `${getRow(runId).adapter_id}（适配器）` }
        );
      }
    });
    if (outcome.terminal) {
      const t = outcome.terminal;
      if (t.succeeded) finish(runId, 'succeeded', null, t.exitCode);
      else finish(runId, 'failed', t.exitCode === null ? '结束事件缺少退出码' : `退出码 ${t.exitCode}${t.message ? `：${t.message}` : ''}`, t.exitCode);
    }
    return 'continue';
  }

  function isStartFailure(err: unknown): boolean {
    if (err instanceof ProcessTreeUnverifiedError) return true;
    return (
      err instanceof AgentAdapterError && (err.code === 'AGENT_NOT_INSTALLED' || err.code === 'AGENT_START_FAILED')
    );
  }

  async function execute(runId: string) {
    const r = getRow(runId);
    let lease;
    try {
      const timeoutMs =
        typeof deps.queueTimeoutMs === 'function' ? deps.queueTimeoutMs() ?? undefined : deps.queueTimeoutMs ?? undefined;
      lease = await slots.acquire(runId, { priority: Number(r.priority), timeoutMs });
    } catch (err) {
      if (err instanceof SlotCancelledError) return finish(runId, 'cancelled', '排队时被取消', null);
      if (err instanceof SlotTimeoutError) return finish(runId, 'timeout', err.message, null);
      throw err;
    }
    let sessionEstablished = false;
    try {
      if (getRow(runId).status !== '等待中') return; // 排队期间已被终止
      if (!deps.adapterFactory) {
        throw new DomainError(ApiStatusCode.AGENT_UNAVAILABLE, '当前没有可用的 Agent 适配器');
      }
      const adapter = deps.adapterFactory();
      const task = db
        .prepare(
          `SELECT t.id, t.goal_id, t.number, t.title, t.description,
                  g.model AS goal_model, g.approval_mode AS goal_approval_mode,
                  p.id AS project_id, p.name AS project_name, p.directory_path, p.is_git
           FROM tasks t
           LEFT JOIN goals g ON g.id = t.goal_id
           LEFT JOIN projects p ON p.id = g.project_id
           WHERE t.id = ?`
        )
        .get<any>(r.task_id);
      if (!task) throw notFound('任务', r.task_id);
      let workdir = task.directory_path ?? '';
      let worktree: WorktreeDto | null = null;
      if (task.goal_id) {
        if (!workdir.trim()) {
          finish(runId, 'start_failed', '任务未绑定工作目录，无法创建 worktree 绑定', null);
          return;
        }
        // 非 Git 项目没有 worktree 隔离语义，仍在项目目录内运行
        if (worktrees && Number(task.is_git) === 1) {
          try {
            const ensured = await worktrees.ensureForTask({
              projectId: task.project_id,
              projectSlug: task.project_name ?? task.project_id,
              repoPath: workdir,
              taskId: task.id,
              taskShort: task.number || task.id,
              goalId: task.goal_id,
            });
            worktree = ensured.worktree;
            workdir = worktree.path;
          } catch (err) {
            diagnostic(runId, 'worktree.ensure_failed', { message: (err as Error).message });
            finish(runId, 'start_failed', `worktree 绑定失败：${(err as Error).message}`, null);
            return;
          }
        }
      }
      const approvalMode: 'on_request' | 'full_access' = task.goal_approval_mode ?? 'on_request';
      const promptResult = buildPrompt(
        {
          worktree: {
            path: workdir || null,
            branch: worktree?.branch ?? null,
            baseRef: worktree?.baseRef ?? null,
          },
          task: { title: task.title, spec: task.description, number: task.number, id: task.id },
          revisionFeedbacks: null,
          predecessorSummaries: null,
        },
        { provider: adapter.id }
      );
      if (promptResult.truncated) {
        diagnostic(runId, 'prompt.truncated', {
          sections: promptResult.truncatedSections,
          charCount: promptResult.charCount,
        });
      }
      const session = await adapter.createSession({
        task: {
          taskId: task.id,
          goalId: task.goal_id ?? '',
          prompt: promptResult.prompt,
          workdir,
          model: task.goal_model ?? undefined,
          permission: '只读',
        },
        env: {},
        approvalMode,
        hooks: {
          onPermissionRequest: async () => ({
            behavior: 'deny',
            message: '审批策略引擎待 BE-324c 接入',
            interrupt: false,
          }),
        },
      });
      transition(
        runId,
        {
          status: '运行中',
          started_at: nowIso(),
          pid: session.pid,
          session_ref: session.sessionRef,
          approval_mode: approvalMode,
          timeout_class: TIMEOUT_CLASS,
          worktree_id: worktree?.id ?? null,
        },
        'run.started',
        { adapterId: adapter.id }
      );
      sessionEstablished = true;
      const validator = new RunEventValidator();
      let timedOut = false;
      const tracker = new RunTimeoutTracker({
        runId,
        timeoutClass: TIMEOUT_CLASS,
        onTimeout: (id) => {
          if (timedOut) return;
          timedOut = true;
          diagnostic(id, 'run.timeout', { timeoutClass: TIMEOUT_CLASS });
          session.stop('timeout', 5000).catch((err) => {
            diagnostic(id, 'session.stop_failed', { reason: 'timeout', message: (err as Error).message });
          });
          finish(id, 'timeout', '运行超时', null);
        },
        onHeartbeatNotice: (notice) => {
          diagnostic(runId, 'run.heartbeat', {
            silentMinutes: notice.silentMinutes,
            silentMs: notice.silentMs,
            lastOutputAt: notice.lastOutputAtIso,
            message: notice.message,
          });
        },
      });
      try {
        for await (const ev of session.events()) {
          if (timedOut) break;
          if (getRow(runId).status === '已终止') {
            await session.stop('user', 5000);
            break;
          }
          tracker.onOutput();
          if (handleEvent(runId, r.task_id, ev, validator) === 'stop') {
            await session.stop('protocol_error', 5000);
            finish(runId, 'failed', '事件序列不合法（详见运行诊断）', null);
            break;
          }
          if (ev.type === 'turn.status') {
            const status = ev.payload.status;
            if (status === 'started' || status === 'running') tracker.turnStarted();
            else tracker.turnEnded();
          }
        }
      } finally {
        tracker.dispose();
      }
      if (!validator.hasEnded) finish(runId, 'failed', '事件流在结束事件之前中断', null);
    } catch (err) {
      diagnostic(runId, 'adapter.error', { message: (err as Error).message });
      if (!sessionEstablished && isStartFailure(err)) {
        finish(runId, 'start_failed', (err as Error).message, null);
      } else {
        finish(runId, 'failed', `适配器异常：${(err as Error).message}`, null);
      }
    } finally {
      sink.dispose(runId);
      lease.release();
    }
  }

  return {
    get: (id: string) => toDto(getRow(id)),
    list(filter: { taskId?: string }) {
      const rows = filter.taskId
        ? db.prepare('SELECT * FROM runs WHERE task_id = ? ORDER BY queued_at, id').all(filter.taskId)
        : db.prepare('SELECT * FROM runs ORDER BY queued_at DESC, id DESC').all();
      return rows.map(toDto);
    },
    events(id: string) {
      getRow(id);
      return {
        events: db.prepare('SELECT sequence, event_type AS type, payload_json, received_at FROM run_events WHERE run_id = ? ORDER BY sequence').all<any>(id)
          .map((e) => ({ sequence: Number(e.sequence), type: e.type, payload: JSON.parse(e.payload_json), receivedAt: e.received_at })),
        diagnostics: db.prepare('SELECT kind, detail_json, created_at FROM run_diagnostics WHERE run_id = ? ORDER BY id').all<any>(id)
          .map((d) => ({ kind: d.kind, detail: JSON.parse(d.detail_json), createdAt: d.created_at })),
        artifacts: db.prepare('SELECT id, name, kind, sha256, size_bytes, commit_ref FROM artifacts WHERE run_id = ? ORDER BY created_at, id').all<any>(id)
          .map((a) => ({ id: a.id, name: a.name, kind: a.kind, sha256: a.sha256, sizeBytes: Number(a.size_bytes), commit: a.commit_ref })),
      };
    },
    /** GET /runs/:id/logs：内存环形缓冲中的 run.log 切片（运行结束 dispose 后为空） */
    logs(id: string, afterSeq = 0) {
      getRow(id);
      return sink.getLogs(id, afterSeq).map((c) => ({
        seq: c.seq,
        stream: c.stream,
        chunk: c.chunk,
        byteLength: c.byteLength,
        itemId: c.itemId ?? null,
        firstEventAt: c.firstEventAt,
        flushedAt: c.flushedAt,
      }));
    },

    /** 创建运行并排队（不等待执行结束）；预算拦截点 = 运行指令 */
    start(input: { taskId: string; commit: string; priority?: number }, actor: Actor): RunDto {
      const adapterFactory = deps.adapterFactory;
      if (!adapterFactory) {
        throw new DomainError(ApiStatusCode.AGENT_UNAVAILABLE, '当前没有可用的 Agent 适配器（真实适配器尚未接入；FakeAgentAdapter 仅在 NEXUS_ADAPTER=fake 时启用）');
      }
      const adapterId = adapterFactory().id;
      budget.assertNotPaused('启动运行');
      const task = db.prepare('SELECT id, goal_id FROM tasks WHERE id = ?').get<{ id: string; goal_id: string | null }>(input.taskId);
      if (!task) throw notFound('任务', input.taskId);
      const id = newId('run');
      const now = nowIso();
      db.transaction(() => {
        db.prepare(
          `INSERT INTO runs (id, task_id, goal_id, adapter_id, status, commit_ref, priority, queued_at, version, created_at, updated_at)
           VALUES (?, ?, ?, ?, '等待中', ?, ?, ?, 1, ?, ?)`
        ).run(id, task.id, task.goal_id, adapterId, input.commit, input.priority ?? 0, now, now, now);
        appendStateEvent(db, 'run_state_events', { aggregateId: id, eventType: 'run.queued', actorType: actor.type, actorId: actor.id, payload: { priority: input.priority ?? 0 } });
      });
      const p = execute(id).catch((err) => diagnostic(id, 'orchestrator.error', { message: (err as Error).message })).finally(() => running.delete(id));
      running.set(id, p);
      return toDto(getRow(id));
    },

    /** 启动恢复用（§7.3 第 3 步）：将已落库的「等待中」运行按原优先级重新放入内存队列，幂等跳过已在队列/执行中的运行 */
    requeue(id: string): boolean {
      if (running.has(id) || slots.has(id)) return false;
      const r = getRow(id);
      if (r.status !== '等待中') return false;
      const p = execute(id)
        .catch((err) => diagnostic(id, 'orchestrator.error', { message: (err as Error).message }))
        .finally(() => running.delete(id));
      running.set(id, p);
      return true;
    },

    /** 终止：排队中直接取消；运行中标记终止，适配器在下一条事件前 stop（真实进程树终止未实现） */
    terminate(id: string, actor: Actor): RunDto {
      const r = getRow(id);
      if (r.status === '已完成' || r.status === '已终止') {
        throw new DomainError(ApiStatusCode.INVALID_STATE_TRANSITION, `运行状态不允许从「${r.status}」变为「已终止」`);
      }
      if (!slots.cancel(id)) {
        db.transaction(() => {
          db.prepare("UPDATE runs SET status = '已终止', outcome = 'cancelled', failure_reason = ?, ended_at = ?, version = version + 1, updated_at = ? WHERE id = ?").run(
            '用户终止', nowIso(), nowIso(), id
          );
          appendStateEvent(db, 'run_state_events', { aggregateId: id, eventType: 'run.cancelled', actorType: actor.type, actorId: actor.id, payload: {} });
        });
      }
      return toDto(getRow(id));
    },

    /** 测试用：等待某个运行的编排协程结束 */
    async waitFor(id: string) {
      await running.get(id);
    },
    async drain() {
      await Promise.all([...running.values()]);
    },
  };
}

export type RunService = ReturnType<typeof createRunService>;
