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

const MULTI_TURN_UNAVAILABLE_TEXT = '多轮对话尚未接入，本条消息已保存，未发送给 Agent。';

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
    return Boolean(db.prepare('SELECT 1 FROM chat_sessions WHERE latest_run_id = ?').get(runId));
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
        throw invalidTransition('对话', '已建立', '重复发起首 turn');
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
      let task = tasks[0];
      if (!task) {
        const created = deps.domain.createTask(
          {
            goalId,
            projectId: goal.project_id,
            title: rawContent.slice(0, 120),
            ownerId: goal.provider_id,
          },
          actor
        );
        task = { id: created.id, number: created.number, title: created.title, status: created.status };
      }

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
        db.prepare('UPDATE chat_sessions SET latest_run_id = ?, status = ?, updated_at = ? WHERE id = ?').run(
          run.id,
          'running',
          nowIso(),
          chatId
        );
        return { delivery: 'chat_run' as const, runId: run.id, taskId: task.id };
      });
    },

    appendMultiTurnUnavailable(goalId: string): void {
      db.transaction(() => {
        appendStoredMessage(goalId, MULTI_TURN_UNAVAILABLE_TEXT, {
          agentId: 'system',
          agentName: '系统',
        });
      });
    },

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
          `SELECT id, goal_id, task_id, adapter_id, agent_id, session_ref, latest_run_id, status
             FROM chat_sessions WHERE latest_run_id = ?`
        )
        .get<ChatSessionRow>(input.runId);
      if (!session) return;

      const outcome = run.outcome ?? 'failed';
      const nextStatus = outcome === 'succeeded' ? 'idle' : 'failed';
      db.transaction(() => {
        db.prepare(
          `UPDATE chat_sessions
              SET session_ref = COALESCE(?, session_ref), status = ?, updated_at = ?
            WHERE id = ?`
        ).run(run.session_ref, nextStatus, nowIso(), session.id);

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
}

export type ChatService = ReturnType<typeof createChatService>;
