import express from 'express';
import type { ApprovalItem, GoalDivisionMode } from '../../src/types/platform';
import { ApiStatusCode, failResponse } from '../../src/shared/apiContracts';
import type { SqlDatabase } from '../db/driver';
import { TASK_USER_ACTIONS, type DomainService } from '../services/domainService';
import type { Dispatcher } from '../orchestrator/dispatcher';
import { LOCAL_USER } from '../services/actor';
import { runIdempotent } from '../services/idempotency';
import { TASK_STATUSES } from '../services/stateMachines';
import { DomainError, validationFailed } from '../errors';
import { Checker, body, queryStr, readExpectedVersion, readPageQuery } from '../validation';
import { handle, handleAsync } from './handler';

const BRANCH_PATTERN = /^[a-zA-Z0-9._/-]+$/;
const ID_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/;
const SHA_PATTERN = /^[0-9a-f]{7,40}$/;
const DIVISION_MODES: readonly GoalDivisionMode[] = ['auto', 'single', 'collab'];
const THREAD_STATUSES = ['idle', 'running', 'pending_approval', 'done'] as const;
const APPROVAL_TYPES: readonly ApprovalItem['type'][] = ['敏感发布', '批量删除', '外部通知', '高危脚本'];
const APPROVAL_STATUSES: readonly ApprovalItem['status'][] = ['待审批', '已批准', '已拒绝', '已驳回'];
const APPROVAL_DECISIONS = ['已批准', '已拒绝', '驳回'] as const;

const isImpact = (x: any) => x && typeof x.category === 'string' && typeof x.detail === 'string';
const isEvidenceSummary = (x: any) => x && typeof x.label === 'string' && typeof x.passed === 'boolean';

function sendMergeFailure(res: express.Response, err: unknown): boolean {
  if (
    err instanceof DomainError &&
    (err.code === ApiStatusCode.MERGE_CONFLICT || err.code === ApiStatusCode.MERGE_PRECHECK_FAILED)
  ) {
    res.status(409).json({
      ...failResponse(err.code, err.message, err.errors),
      ...(err.extra ?? {}),
    });
    return true;
  }
  return false;
}

function readIntegerQuery(req: express.Request, field: string, min: number, max: number, fallback: number): number {
  const raw = (req.query as Record<string, unknown>)[field];
  if (raw === undefined) return fallback;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw validationFailed([{ field, rule: `int:${min}..${max}`, message: `${field} 必须是 ${min}..${max} 的整数` }]);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw validationFailed([{ field, rule: `int:${min}..${max}`, message: `${field} 必须是 ${min}..${max} 的整数` }]);
  }
  return value;
}

/** 目标 / 任务 / 审批接口（v3.0 契约 7、9、11）。校验只在这里做一次；业务判断全部在 service。 */
export function createDomainRouter(db: SqlDatabase, svc: DomainService, dispatcher: Dispatcher): express.Router {
  const r = express.Router();
  const idemKey = (req: express.Request) => req.get('idempotency-key') ?? undefined;

  // ---------------- Goals ----------------
  r.get(
    '/api/v1/goals',
    handle((req) => {
      const c = new Checker(req.query as Record<string, unknown>);
      const threadStatus = c.oneOf('threadStatus', THREAD_STATUSES);
      c.done();
      const q = readPageQuery(req, { updatedAt: 'updated_at', createdAt: 'created_at' }, 'updatedAt');
      return svc.listGoals({ projectId: queryStr(req, 'projectId'), threadStatus }, q);
    })
  );

  r.get('/api/v1/goals/:id', handle((req) => svc.getGoal(req.params.id)));

  r.post(
    '/api/v1/goals',
    handle((req) => {
      const b = body(req);
      const c = new Checker(b);
      const input = {
        projectId: c.str('projectId', { required: true, pattern: ID_PATTERN })!,
        prompt: c.str('prompt', { required: true, min: 1, max: 8000 })!,
        divisionMode: c.oneOf('divisionMode', DIVISION_MODES, { required: true })!,
        providerId: c.str('providerId', { required: true, max: 80 })!,
        model: c.str('model', { required: true, max: 120 })!,
        autoDispatch: c.bool('autoDispatch') ?? true,
      };
      c.done();
      const { data, replayed } = runIdempotent(db, 'POST /goals', idemKey(req), b, () => svc.createGoal(input, LOCAL_USER));
      return { data, replayed };
    })
  );

  r.post(
    '/api/v1/goals/:id/split',
    handle((req) => {
      const c = new Checker(body(req));
      const input = {
        decision: c.oneOf('decision', ['accept', 'continue'] as const, { required: true })!,
        suggestionId: c.str('suggestionId', { required: true, pattern: ID_PATTERN })!,
        planId: c.str('planId', { pattern: ID_PATTERN }),
      };
      c.done();
      return svc.decideSplit(req.params.id, input, LOCAL_USER);
    })
  );

  r.post(
    '/api/v1/goals/:id/dispatch',
    handleAsync(async (req) => {
      const b = body(req);
      const c = new Checker(b);
      const willExecuteCommand = c.bool('willExecuteCommand');
      const commit = c.str('commit', { pattern: SHA_PATTERN });
      const rawPriority = b.priority;
      if (
        rawPriority !== undefined &&
        (typeof rawPriority !== 'number' || !Number.isInteger(rawPriority) || rawPriority < -10 || rawPriority > 10)
      ) {
        c.errors.push({ field: 'priority', rule: 'int:-10..10', message: 'priority 必须是 -10..10 的整数' });
      }
      const priority = typeof rawPriority === 'number' ? rawPriority : undefined;
      c.done();
      const goalId = req.params.id;
      const precheck = await dispatcher.precheckGoal(goalId, { willExecuteCommand, commit, priority });
      const { data, replayed } = runIdempotent(
        db,
        'POST /goals/:id/dispatch',
        idemKey(req),
        { goalId, willExecuteCommand, commit, priority },
        () => dispatcher.startPrechecked(precheck, LOCAL_USER, { willExecuteCommand, commit, priority })
      );
      svc.updateDispatchCard(goalId, data);
      return { data, replayed };
    })
  );

  // ---------------- Tasks ----------------
  r.get(
    '/api/v1/tasks',
    handle((req) => {
      const c = new Checker(req.query as Record<string, unknown>);
      const status = c.oneOf('status', TASK_STATUSES);
      const q = c.str('q', { max: 200 });
      const ownerId = c.str('ownerId', { max: 80 });
      const executorId = c.str('executorId', { max: 80 });
      if (ownerId && executorId && ownerId !== executorId) {
        c.errors.push({ field: 'executorId', rule: 'match', message: 'ownerId 与 executorId 不能同时传入不同值' });
      }
      c.done();
      const page = readPageQuery(req, { startedAt: 'started_at', createdAt: 'created_at', progress: 'progress', updatedAt: 'updated_at' }, 'createdAt');
      return svc.listTasks(
        { status, ownerId: ownerId ?? executorId, goalId: queryStr(req, 'goalId'), q },
        page
      );
    })
  );

  r.get('/api/v1/tasks/:id', handle((req) => svc.getTask(req.params.id)));
  r.get(
    '/api/v1/tasks/:id/commits',
    handleAsync(async (req) => svc.taskCommits(req.params.id, readIntegerQuery(req, 'limit', 1, 200, 50)))
  );
  r.get(
    '/api/v1/tasks/:id/deliverables',
    handle((req) => {
      const q = readPageQuery(
        req,
        { updatedAt: 'updated_at', createdAt: 'created_at', status: 'status', name: 'name' },
        'updatedAt'
      );
      const page = svc.taskDeliverables(req.params.id, q);
      const hasPageQuery = ['page', 'pageSize', 'sort', 'order'].some((field) => req.query[field] !== undefined);
      return hasPageQuery ? page : { items: page.items, total: page.total };
    })
  );

  r.post(
    '/api/v1/tasks',
    handle((req) => {
      const b = body(req);
      const c = new Checker(b);
      const input = {
        title: c.str('title', { required: true, min: 2, max: 120, label: '任务标题' })!,
        ownerId: c.str('ownerId', { max: 80 }),
        branch: c.str('branch', { max: 120, pattern: BRANCH_PATTERN }),
        dependencies: c.strArray('dependencies', { pattern: ID_PATTERN, max: 50 }),
        goalId: c.str('goalId', { pattern: ID_PATTERN }),
        projectId: c.str('projectId', { pattern: ID_PATTERN }),
        description: c.str('description', { max: 2000 }),
      };
      c.done();
      const { data, replayed } = runIdempotent(db, 'POST /tasks', idemKey(req), b, () => svc.createTask(input, LOCAL_USER));
      return { data, replayed };
    })
  );

  r.patch(
    '/api/v1/tasks/:id/status',
    handle((req) => {
      const c = new Checker(body(req));
      const status = c.oneOf('status', TASK_STATUSES, { required: true })!;
      const note = c.str('note', { max: 2000 });
      const commitHash = c.str('commitHash', { pattern: SHA_PATTERN });
      c.done();
      return svc.changeTaskStatus(req.params.id, { status, note, commitHash, expectedVersion: readExpectedVersion(req) }, LOCAL_USER);
    })
  );
  r.patch(
    '/api/v1/tasks/:id/state',
    handleAsync(async (req) => {
      const c = new Checker(body(req));
      const action = c.oneOf('action', TASK_USER_ACTIONS, { required: true })!;
      const note = c.str('note', { max: 2000 });
      c.done();
      return await svc.applyTaskAction(
        req.params.id,
        { action, note, expectedVersion: readExpectedVersion(req) },
        LOCAL_USER
      );
    })
  );

  // ---------------- Approvals ----------------
  r.get(
    '/api/v1/approvals',
    handle((req) => {
      const c = new Checker(req.query as Record<string, unknown>);
      const status = c.oneOf('status', APPROVAL_STATUSES);
      c.done();
      const q = readPageQuery(req, { timestamp: 'updated_at', createdAt: 'created_at', status: 'status' }, 'timestamp');
      return svc.listApprovals({ goalId: queryStr(req, 'goalId'), taskId: queryStr(req, 'taskId'), status }, q);
    })
  );

  r.get('/api/v1/approvals/:approvalId', handle((req) => svc.getApproval(req.params.approvalId)));

  r.post(
    '/api/v1/approvals',
    handle((req) => {
      const b = body(req);
      const c = new Checker(b);
      const input = {
        title: c.str('title', { required: true, max: 200 })!,
        type: c.oneOf('type', APPROVAL_TYPES, { required: true })!,
        goalId: c.str('goalId', { pattern: ID_PATTERN }),
        taskId: c.str('taskId', { pattern: ID_PATTERN }),
        actionSummary: c.str('actionSummary', { required: true, max: 2000 })!,
        commitHash: c.str('commitHash', { required: true, pattern: SHA_PATTERN })!,
        reason: c.str('reason', { max: 2000 }),
        validityNote: c.str('validityNote', { max: 500 }),
        impacts: c.objArray<ApprovalItem['impacts'][number]>('impacts', isImpact, 'impacts 每项需含 category / detail 字符串'),
        evidenceSummary: c.objArray<ApprovalItem['evidenceSummary'][number]>('evidenceSummary', isEvidenceSummary, 'evidenceSummary 每项需含 label 字符串与 passed 布尔值'),
      };
      c.done();
      const { data, replayed } = runIdempotent(db, 'POST /approvals', idemKey(req), b, () => svc.createApproval(input, LOCAL_USER));
      return { data, replayed };
    })
  );

  r.post(
    '/api/v1/approvals/:approvalId/decision',
    handleAsync(async (req, res) => {
      try {
        const c = new Checker(body(req));
        const decision = c.oneOf('decision', APPROVAL_DECISIONS, { required: true })!;
        const comment = c.str('comment', { max: 2000 });
        const commitHash = c.str('commitHash', { pattern: SHA_PATTERN });
        if (decision === '驳回' && !comment) c.errors.push({ field: 'comment', rule: 'required', message: '驳回必须填写退回意见' });
        c.done();
        return await svc.decideApprovalWithSideEffects(
          req.params.approvalId,
          { decision, comment, commitHash, expectedVersion: readExpectedVersion(req) },
          LOCAL_USER
        );
      } catch (err) {
        if (sendMergeFailure(res, err)) return undefined;
        throw err;
      }
    })
  );

  r.post(
    '/api/v1/approvals/:approvalId/resubmit',
    handle((req) => {
      const c = new Checker(body(req));
      const input = {
        actionSummary: c.str('actionSummary', { max: 2000 }),
        commitHash: c.str('commitHash', { pattern: SHA_PATTERN }),
        reason: c.str('reason', { max: 2000 }),
        validityNote: c.str('validityNote', { max: 500 }),
        impacts: c.objArray<ApprovalItem['impacts'][number]>('impacts', isImpact, 'impacts 每项需含 category / detail 字符串'),
        evidenceSummary: c.objArray<ApprovalItem['evidenceSummary'][number]>('evidenceSummary', isEvidenceSummary, 'evidenceSummary 每项需含 label 字符串与 passed 布尔值'),
      };
      c.done();
      return svc.resubmitApproval(req.params.approvalId, { ...input, expectedVersion: readExpectedVersion(req) }, LOCAL_USER);
    })
  );

  // ---------------- executors ----------------
  r.delete('/api/v1/executors/:id', handle((req) => svc.deleteExecutor(req.params.id)));

  return r;
}
