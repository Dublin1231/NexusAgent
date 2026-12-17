import type { SqlDatabase } from '../db/driver';
import type { Actor } from './actor';
import type { BudgetService } from './budgetService';
import type { DomainService } from './domainService';
import type { RunService } from './runService';
import type { Dispatcher } from '../orchestrator/dispatcher';
import type { WorktreeService } from '../worktree/worktreeService';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import { DomainError, invalidTransition, notFound } from '../errors';
import { newId, nowIso } from '../ids';
import { appendGoalUserMessage } from './conversationService';

export interface ChatRunFinishedInput {
  runId: string;
  finalText: string | null;
}

export interface ChatServiceDeps {
  db: SqlDatabase;
  budget: Pick<BudgetService, 'assertNotPaused'>;
  domain: Pick<DomainService, 'createTask'>;
  worktrees: Pick<WorktreeService, 'ensureForTask'> | null;
  runs: Pick<RunService, 'start'>;
  dispatcher: Pick<Dispatcher, 'precheckChatGoal'>;
}

interface ChatGoalRow {
  id: string;
  project_id: string;
  title: string;
  prompt: string;
  mode: 'router' | 'single' | 'multi';
  goal_kind: 'single' | 'collab';
  provider_id: string;
  primary_agent_id: string;
  archived_at: string | null;
}

interface ChatTaskRow {
  id: string;
  number: string;
  title: string;
  status: string;
}

interface ChatSessionRow {
  id: string;
  goal_id: string;
  task_id: string;
  adapter_id: string;
  agent_id: string;
  session_ref: string | null;
  latest_run_id: string | null;
  status: 'starting' | 'running' | 'idle' | 'failed';
}

export function createChatService(deps: ChatServiceDeps) {
  const { db } = deps;

  function appendStoredMessage(
    goalId: string,
    content: string,
    options: { agentId: string; agentName: string }
  ): void {
    const now = nowIso();
    const seq =
      Number(
        db
          .prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM goal_messages WHERE goal_id = ?')
          .get<{ s: number }>(goalId)?.s ?? 0
      ) + 1;
    const message = {
      id: newId('msg'),
      senderType: 'agent' as const,
      agentId: options.agentId,
      agentName: options.agentName,
      timestamp: now,
      content,
    };
    db.prepare(
      `INSERT INTO goal_messages
         (id, goal_id, seq, sender_type, message_json, created_at, kind, ref_type, ref_id, payload_json)
       VALUES (?, ?, ?, 'agent', ?, ?, 'text', NULL, NULL, '{}')`
    ).run(message.id, goalId, seq, JSON.stringify(message), now);
    db.prepare('UPDATE goals SET updated_at = ?, version = version + 1 WHERE id = ?').run(now, goalId);
  }

  function getGoal(goalId: string): ChatGoalRow {
    const goal = db
      .prepare(
        `SELECT id, project_id, title, prompt, mode, goal_kind, provider_id, primary_agent_id, archived_at
           FROM goals WHERE id = ?`
      )
      .get<ChatGoalRow>(goalId);
    if (!goal) throw notFound('目标', goalId);
    return goal;
  }

  function hasSession(goalId: string): boolean {
    return Boolean(db.prepare('SELECT 1 FROM chat_sessions WHERE goal_id = ?').get(goalId));
  }

  function getSession(goalId: string): ChatSessionRow | undefined {
    return db
      .prepare(
        `SELECT id, goal_id, task_id, adapter_id, agent_id, session_ref, latest_run_id, status
           FROM chat_sessions WHERE goal_id = ?`
      )
      .get<ChatSessionRow>(goalId);
  }

  function canStartChat(goalId: string): boolean {
    const goal = db
      .prepare(
        `SELECT mode, goal_kind, archived_at FROM goals WHERE id = ?`
      )
      .get<Pick<ChatGoalRow, 'mode' | 'goal_kind' | 'archived_at'>>(goalId);
    if (!goal || goal.archived_at) return false;
    if (goal.mode !== 'single' || goal.goal_kind !== 'single') return false;
    return !hasSession(goalId);
  }

  function isChatRun(runId: string): boolean {
    return Boolean(db.prepare('SELECT 1 FROM chat_turns WHERE run_id = ?').get(runId));
  }

  function insertChatTurn(runId: string, chatSessionId: string, turnNo: number, createdAt: string): void {
    db.prepare(
      `INSERT INTO chat_turns (run_id, chat_session_id, turn_no, created_at)
       VALUES (?, ?, ?, ?)`
    ).run(runId, chatSessionId, turnNo, createdAt);
  }

  function activeTaskRun(taskId: string): { id: string; status: string } | undefined {
    return db
      .prepare(
        `SELECT id, status FROM runs
          WHERE task_id = ? AND status IN ('等待中', '运行中', '待人工干预')
          ORDER BY queued_at DESC, id DESC LIMIT 1`
      )
      .get<{ id: string; status: string }>(taskId);
  }

  return {
    canStartChat,
    hasSession,
    isChatRun,

    async sendFirstTurn(goalId: string, rawContent: string, actor: Actor) {
      deps.budget.assertNotPaused('发送消息');
      const goal = getGoal(goalId);
      if (goal.archived_at) throw invalidTransition('目标', '已归档', '发起对话');
      if (goal.mode !== 'single' || goal.goal_kind !== 'single') {
        throw invalidTransition('目标', `${goal.mode}/${goal.goal_kind}`, '发起单角色对话');
      }
      if (hasSession(goalId)) {
        return sendNextTurn(goal, rawContent, actor);
      }

      const precheck = await deps.dispatcher.precheckChatGoal(goalId, {
        text: rawContent,
        skipBudgetCheck: true,
      });
      const project = precheck.summary.project!;

      const tasks = db
        .prepare(
          `SELECT id, number, title, status FROM tasks
            WHERE goal_id = ?
            ORDER BY created_at, rowid`
        )
        .all<ChatTaskRow>(goalId);
      if (tasks.length > 1) {
        throw invalidTransition('目标', `包含 ${tasks.length} 个任务`, '发起单角色对话');
      }
      if (tasks.length === 1 && tasks[0].status !== '待开始') {
        throw invalidTransition('任务', tasks[0].status, '发起单角色对话');
      }
      if (tasks.length !== 1) {
        throw invalidTransition('目标', '没有绑定任务', '发起单角色对话');
      }
      const task = tasks[0];

      if (deps.worktrees) {
        try {
          await deps.worktrees.ensureForTask({
            projectId: project.id,
            projectSlug: project.name,
            repoPath: project.directoryPath,
            taskId: task.id,
            taskShort: task.number || task.id,
            goalId,
          });
        } catch (err) {
          const message = `worktree 准备失败：${err instanceof Error ? err.message : String(err)}`;
          throw new DomainError(ApiStatusCode.DISPATCH_PRECHECK_FAILED, message, undefined, {
            data: {
              reasons: [{ reason: 'worktree_unavailable', message }],
              summary: precheck.summary,
            },
          });
        }
      }

      const adapterId = precheck.summary.executor.adapterId!;
      const agentId = precheck.summary.executor.providerId ?? goal.primary_agent_id;
      const commit = project.commit.trim() || '0000000';

      return db.transaction(() => {
        appendGoalUserMessage(db, goalId, rawContent);

        const chatId = newId('chat');
        const now = nowIso();
        db.prepare(
          `INSERT INTO chat_sessions
             (id, goal_id, task_id, adapter_id, agent_id, session_ref, latest_run_id, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, 'starting', ?, ?)`
        ).run(chatId, goalId, task.id, adapterId, agentId, now, now);

        const run = deps.runs.start(
          {
            taskId: task.id,
            commit,
            priority: 0,
            willExecuteCommand: precheck.summary.executor.willExecuteCommand,
            promptMode: 'raw',
            rawPrompt: rawContent,
          },
          actor
        );
        insertChatTurn(run.id, chatId, 1, nowIso());
        db.prepare('UPDATE chat_sessions SET latest_run_id = ?, status = ?, updated_at = ? WHERE id = ?').run(
          run.id,
          'running',
          nowIso(),
          chatId
        );
        return { delivery: 'chat_run' as const, runId: run.id, taskId: task.id };
      });
    },

    /** 旧装配兼容：多 turn 已接入，不再写占位系统消息 */
    appendMultiTurnUnavailable(_goalId: string): void {},

    onRunFinished(input: ChatRunFinishedInput): void {
      const run = db
        .prepare(
          `SELECT id, task_id, goal_id, session_ref, outcome, failure_reason
             FROM runs WHERE id = ?`
        )
        .get<{
          id: string;
          task_id: string;
          goal_id: string | null;
          session_ref: string | null;
          outcome: string | null;
          failure_reason: string | null;
        }>(input.runId);
      if (!run) return;
      const session = db
        .prepare(
          `SELECT s.id, s.goal_id, s.task_id, s.adapter_id, s.agent_id, s.session_ref, s.latest_run_id, s.status
             FROM chat_turns ct
             JOIN chat_sessions s ON s.id = ct.chat_session_id
            WHERE ct.run_id = ?`
        )
        .get<ChatSessionRow>(input.runId);
      if (!session) return;

      const outcome = run.outcome ?? 'failed';
      const nextStatus = outcome === 'succeeded' ? 'idle' : 'failed';
      const isLatest = session.latest_run_id === input.runId;
      db.transaction(() => {
        db.prepare(
          `UPDATE chat_sessions
              SET session_ref = CASE WHEN ? = 1 THEN COALESCE(?, session_ref) ELSE session_ref END,
                  status = ?, updated_at = ?
            WHERE id = ?`
        ).run(
          isLatest ? 1 : 0,
          run.session_ref,
          isLatest ? nextStatus : session.status,
          nowIso(),
          session.id
        );

        if (outcome === 'succeeded') {
          if (input.finalText !== null && input.finalText.trim().length > 0) {
            const executor = db
              .prepare(
                `SELECT name FROM executors
                  WHERE id = ? OR provider_id = ?
                  ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END
                  LIMIT 1`
              )
              .get<{ name: string }>(session.agent_id, session.agent_id, session.agent_id);
            appendStoredMessage(session.goal_id, input.finalText, {
              agentId: session.agent_id,
              agentName: executor?.name ?? session.agent_id,
            });
          }
          return;
        }

        const reason = run.failure_reason ? `：${run.failure_reason}` : '';
        appendStoredMessage(
          session.goal_id,
          `本次运行未完成（原因码：${outcome}）${reason}`,
          { agentId: 'system', agentName: '系统' }
        );
      });
    },
  };

  async function sendNextTurn(goal: ChatGoalRow, rawContent: string, actor: Actor) {
    const precheck = await deps.dispatcher.precheckChatGoal(goal.id, {
      text: rawContent,
      skipBudgetCheck: true,
    });
    const project = precheck.summary.project!;
    const adapterId = precheck.summary.executor.adapterId!;

    const result = db.transaction(() => {
      const session = getSession(goal.id);
      if (!session) throw invalidTransition('对话', '未建立', '发送后续 turn');
      if (session.adapter_id !== adapterId) {
        throw new DomainError(
          ApiStatusCode.CONFLICT,
          `对话绑定的执行者 ${session.adapter_id} 与当前执行者 ${adapterId} 不一致，请新建对话`
        );
      }

      const active = activeTaskRun(session.task_id);
      if (active) {
        throw new DomainError(
          ApiStatusCode.CONFLICT,
          `该对话任务已有未结束的运行（${active.status}），请等待本次运行结束后再发送`
        );
      }

      const task = db
        .prepare('SELECT id, number, title, status FROM tasks WHERE id = ? AND goal_id = ?')
        .get<ChatTaskRow>(session.task_id, goal.id);
      if (!task) throw invalidTransition('任务', '不存在', '发送后续 turn');
      if (task.status === '待审批' || task.status === '已完成') {
        throw new DomainError(
          ApiStatusCode.CONFLICT,
          `任务当前为「${task.status}」，该对话不能继续发起后续 turn`
        );
      }

      const worktree = db
        .prepare('SELECT id, status FROM worktrees WHERE task_id = ?')
        .get<{ id: string; status: string }>(task.id);
      if (!worktree) {
        throw new DomainError(ApiStatusCode.CONFLICT, '该对话任务没有可用的 worktree，不能继续发起后续 turn');
      }
      if (worktree.status === 'merged' || worktree.status === 'removed') {
        throw new DomainError(
          ApiStatusCode.CONFLICT,
          `worktree 当前为「${worktree.status}」，该对话不能继续发起后续 turn`
        );
      }
      if (worktree.status !== 'ready' && worktree.status !== 'in_use') {
        throw new DomainError(
          ApiStatusCode.CONFLICT,
          `worktree 当前为「${worktree.status}」，需先完成恢复后再发送`
        );
      }

      const sessionRef = session.session_ref?.trim();
      if (!sessionRef) {
        throw new DomainError(
          ApiStatusCode.CONFLICT,
          '对话缺少可续接的 session_ref，不能新开 thread；请检查首 turn 是否成功或新建对话'
        );
      }

      const claimed = db
        .prepare(
          `UPDATE chat_sessions
              SET status = 'starting', updated_at = ?
            WHERE id = ? AND status IN ('idle', 'failed')`
        )
        .run(nowIso(), session.id);
      if (claimed.changes !== 1) {
        throw new DomainError(ApiStatusCode.CONFLICT, '该对话已有进行中的 turn，请等待当前运行结束后再发送');
      }

      appendGoalUserMessage(db, goal.id, rawContent);
      const turnNo =
        Number(
          db
            .prepare('SELECT COALESCE(MAX(turn_no), 0) AS n FROM chat_turns WHERE chat_session_id = ?')
            .get<{ n: number }>(session.id)?.n ?? 0
        ) + 1;
      const run = deps.runs.start(
        {
          taskId: task.id,
          commit: project.commit.trim() || '0000000',
          priority: 0,
          willExecuteCommand: precheck.summary.executor.willExecuteCommand,
          promptMode: 'raw',
          rawPrompt: rawContent,
          chatResumeSessionRef: sessionRef,
        },
        actor
      );
      insertChatTurn(run.id, session.id, turnNo, nowIso());
      db.prepare('UPDATE chat_sessions SET latest_run_id = ?, status = ?, updated_at = ? WHERE id = ?').run(
        run.id,
        'running',
        nowIso(),
        session.id
      );
      return { delivery: 'chat_run' as const, runId: run.id, taskId: task.id };
    });
    return result;
  }
}

export type ChatService = ReturnType<typeof createChatService>;
