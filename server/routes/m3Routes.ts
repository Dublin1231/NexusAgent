import express from 'express';
import type { ExecutorConfig } from '../../src/types/platform';
import type { SqlDatabase } from '../db/driver';
import { LOCAL_USER } from '../services/actor';
import type { BudgetService } from '../services/budgetService';
import type { CatalogService } from '../services/catalogService';
import type { EvidenceService } from '../services/evidenceService';
import { runIdempotent } from '../services/idempotency';
import type { Dispatcher } from '../orchestrator/dispatcher';
import { runGoalId, type RunService } from '../services/runService';
import { appendGoalUserMessage } from '../services/conversationService';
import {
  RUN_QUERY_STATUSES,
  RUN_STEP_KINDS,
  RUN_STEP_STATUSES,
  createRunQueryService,
  type RunQueryStatus,
} from '../services/runQueryService';
import type { SettingsService } from '../services/settingsService';
import type { UsageService } from '../services/usageService';
import { Checker, body, queryStr, readExpectedVersion, readPageQuery } from '../validation';
import { validationFailed } from '../errors';
import { handle, handleAsync } from './handler';
import { createInitialModelProviders, createRealModelProviders } from '../../src/data/agentCatalog';

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/;
const SHA_PATTERN = /^[0-9a-f]{7,40}$/;
const SHA256_PATTERN = /^[0-9a-fA-F]{64}$/;
const BRANCH_PATTERN = /^[a-zA-Z0-9._/-]+$/;
const EVIDENCE_TYPES = ['设计稿', '代码Diff', '测试日志', '运行报告', '截屏存证', '客户回复', '审批记录'] as const;
const EVIDENCE_STATUSES = ['已核验', '待归档', '存证中', '存证缺失', '驳回'] as const;
const VERIFY_TARGETS = ['已核验', '待归档', '驳回'] as const;
const PERMISSIONS: readonly ExecutorConfig['permission'][] = ['只读', '可写', '需审批'];

function readInteger(raw: unknown, field: string, min: number, max: number, fallback?: number): number {
  if (raw === undefined && fallback !== undefined) return fallback;
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+$/.test(text)) {
    throw validationFailed([{ field, rule: `int:${min}..${max}`, message: `${field} 必须是 ${min}..${max} 的整数` }]);
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw validationFailed([{ field, rule: `int:${min}..${max}`, message: `${field} 必须是 ${min}..${max} 的整数` }]);
  }
  return value;
}

function readPageParams(req: express.Request): { page: number; pageSize: number } {
  const q = req.query as Record<string, unknown>;
  return {
    page: readInteger(q.page, 'page', 1, Number.MAX_SAFE_INTEGER, 1),
    pageSize: readInteger(q.pageSize, 'pageSize', 1, 100, 20),
  };
}

function paginate<T>(items: T[], page: number, pageSize: number) {
  const total = items.length;
  const start = (page - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    total,
    page,
    pageSize,
    hasMore: start + pageSize < total,
  };
}

function readEnumQuery<T extends string>(raw: unknown, field: string, values: readonly T[]): T | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !values.includes(raw as T)) {
    throw validationFailed([{ field, rule: `enum:${values.join('|')}`, message: `${field} 必须是 ${values.join(' / ')} 之一` }]);
  }
  return raw as T;
}

function readBoolQuery(raw: unknown, field: string): boolean | undefined {
  if (raw === undefined) return undefined;
  if (raw !== 'true' && raw !== 'false') {
    throw validationFailed([{ field, rule: 'enum:true|false', message: `${field} 必须是 true 或 false` }]);
  }
  return raw === 'true';
}

function readOptionalStringQuery(raw: unknown, field: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw validationFailed([{ field, rule: 'type:string', message: `${field} 必须是非空字符串` }]);
  }
  return raw.trim();
}

function readRunStatuses(req: express.Request): RunQueryStatus[] | undefined {
  const raw = (req.query as Record<string, unknown>).status;
  if (raw === undefined) return undefined;
  const rawValues = Array.isArray(raw) ? raw : [raw];
  if (rawValues.some((value) => typeof value !== 'string')) {
    throw validationFailed([
      { field: 'status', rule: `enum:${RUN_QUERY_STATUSES.join('|')}`, message: 'status 必须是运行状态，可逗号分隔或重复传参' },
    ]);
  }
  const statuses = (rawValues as string[])
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean);
  if (
    statuses.length === 0 ||
    statuses.some((value) => !(RUN_QUERY_STATUSES as readonly string[]).includes(value))
  ) {
    throw validationFailed([
      { field: 'status', rule: `enum:${RUN_QUERY_STATUSES.join('|')}`, message: 'status 必须是运行状态，可逗号分隔或重复传参' },
    ]);
  }
  return [...new Set(statuses)] as RunQueryStatus[];
}

export interface M3Deps {
  db: SqlDatabase;
  evidence: EvidenceService;
  catalog: CatalogService;
  budget: BudgetService;
  settings: SettingsService;
  usage: UsageService;
  runs: RunService;
  dispatcher: Dispatcher;
  dataMode: 'demo' | 'real';
}

/** 存证 / 执行者 / 模型来源 / 预算 / 运行（Fake）接口；校验只在路由入口做一次 */
export function createM3Router(d: M3Deps): express.Router {
  const r = express.Router();
  const runQueries = createRunQueryService({ db: d.db, dispatcher: d.dispatcher });
  const idemKey = (req: express.Request) => req.get('idempotency-key') ?? undefined;

  // ---------------- evidence ----------------
  r.get(
    '/api/v1/evidence',
    handle((req) => {
      const c = new Checker(req.query as Record<string, unknown>);
      const status = c.oneOf('status', EVIDENCE_STATUSES);
      const type = c.oneOf('type', EVIDENCE_TYPES);
      c.done();
      const q = readPageQuery(req, { updatedAt: 'e.updated_at', createdAt: 'e.created_at' }, 'updatedAt');
      return d.evidence.list({ status, type, taskId: queryStr(req, 'taskId'), runId: queryStr(req, 'runId') }, q);
    })
  );
  r.get('/api/v1/evidence/:id', handle((req) => d.evidence.get(req.params.id)));
  r.post(
    '/api/v1/evidence',
    handle((req) => {
      const b = body(req);
      const c = new Checker(b);
      const input = {
        taskId: c.str('taskId', { required: true, pattern: ID_PATTERN })!,
        runId: c.str('runId', { required: true, pattern: ID_PATTERN, label: 'runId（存证必须绑定运行）' })!,
        name: c.str('name', { required: true, max: 200 })!,
        type: c.oneOf('type', EVIDENCE_TYPES, { required: true })!,
        content: c.str('content', { required: true, max: 1_000_000 })!,
        branch: c.str('branch', { max: 120, pattern: BRANCH_PATTERN }),
        clientHash: c.str('hash', { pattern: SHA256_PATTERN }),
      };
      c.done();
      const out = runIdempotent(d.db, 'POST /evidence', idemKey(req), b, () => d.evidence.create(input, LOCAL_USER));
      return { data: out.data.dto, replayed: out.replayed || out.data.replayed };
    })
  );
  r.patch(
    '/api/v1/evidence/:fileId/verify',
    handle((req) => {
      const c = new Checker(body(req));
      const status = c.oneOf('status', VERIFY_TARGETS, { required: true })!;
      const note = c.str('note', { required: true, max: 500, label: '核验说明' })!;
      const confirm = c.bool('confirm');
      c.done();
      // OQ-06：核验需二次确认
      if (confirm !== true) throw validationFailed([{ field: 'confirm', rule: 'required:true', message: '核验需要二次确认（confirm: true）' }]);
      return d.evidence.verify(req.params.fileId, { status, note, confirm, expectedVersion: readExpectedVersion(req) }, LOCAL_USER);
    })
  );

  // ---------------- executors ----------------
  r.get(
    '/api/v1/executors',
    handle((req) => {
      const q = req.query as Record<string, unknown>;
      const c = new Checker(q);
      const permission = c.oneOf('permission', PERMISSIONS);
      c.done();
      const { page, pageSize } = readPageParams(req);
      const items = d.catalog.listExecutors({ providerId: readOptionalStringQuery(q.providerId, 'providerId'), permission });
      return paginate(items, page, pageSize);
    })
  );
  r.post(
    '/api/v1/executors',
    handle((req) => {
      const b = body(req);
      const c = new Checker(b);
      const input = {
        name: c.str('name', { required: true, max: 60 })!,
        providerId: c.str('providerId', { required: true, max: 40 })! as ExecutorConfig['providerId'],
        model: c.str('model', { required: true, max: 120 })!,
        roleTag: c.str('roleTag', { max: 60 }) ?? '',
        permission: c.oneOf('permission', PERMISSIONS, { required: true })!,
        vendorId: c.str('vendorId', { max: 80 }) ?? null,
      };
      c.done();
      const out = runIdempotent(d.db, 'POST /executors', idemKey(req), b, () => d.catalog.createExecutor(input));
      return { data: out.data, replayed: out.replayed };
    })
  );
  r.patch(
    '/api/v1/executors/:id',
    handle((req) => {
      const b = body(req);
      const c = new Checker(b);
      const patch: Partial<Omit<ExecutorConfig, 'id'>> = {
        name: c.str('name', { max: 60 }),
        providerId: c.str('providerId', { max: 40 }) as ExecutorConfig['providerId'] | undefined,
        model: c.str('model', { max: 120 }),
        roleTag: c.str('roleTag', { max: 60 }),
        permission: c.oneOf('permission', PERMISSIONS),
      };
      // 显式传 vendorId（含 null / 空串）表示修改绑定；未传则保持原值
      if ('vendorId' in b) patch.vendorId = c.str('vendorId', { max: 80 }) ?? null;
      c.done();
      return d.catalog.updateExecutor(req.params.id, patch, readExpectedVersion(req));
    })
  );

  // ---------------- model providers ----------------
  r.get(
    '/api/v1/model-providers',
    handle((req) => {
      const q = req.query as Record<string, unknown>;
      const kind = readEnumQuery(q.kind, 'kind', ['subscription', 'custom-api'] as const);
      const enabled = readBoolQuery(q.enabled, 'enabled');
      const { page, pageSize } = readPageParams(req);
      const items = d.catalog
        .listProviders(d.dataMode === 'real' ? createRealModelProviders() : createInitialModelProviders())
        .filter((provider) => (kind === undefined || provider.kind === kind) && (enabled === undefined || provider.enabled === enabled))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return paginate(items, page, pageSize);
    })
  );
  r.post(
    '/api/v1/model-providers',
    handle((req) => {
      const b = body(req);
      const c = new Checker(b);
      const requiresKey = c.bool('requiresKey') ?? true;
      const input = {
        name: c.str('name', { required: true, max: 40 })!,
        protocol: c.oneOf('protocol', ['openai', 'anthropic'] as const) ?? 'openai',
        baseUrl: c.str('baseUrl', { required: true, max: 300, pattern: /^https?:\/\/[^\s]+$/ })!,
        models: c.strArray('models', { max: 32 }),
        requiresKey,
        apiKey: c.str('apiKey', { max: 400, required: requiresKey }),
      };
      if (!input.models || input.models.length === 0) c.errors.push({ field: 'models', rule: 'min:1', message: '至少填写一个模型' });
      c.done();
      // 幂等记录只保存“请求体去掉 apiKey”的摘要与不含密钥的响应
      const { apiKey: _omit, ...hashable } = b;
      const out = runIdempotent(d.db, 'POST /model-providers', idemKey(req), hashable, () => d.catalog.createVendor({ ...input, models: input.models! }));
      return { data: out.data, replayed: out.replayed };
    })
  );
  r.delete('/api/v1/model-providers/:id', handle((req) => d.catalog.deleteVendor(req.params.id)));

  // ---------------- budget ----------------
  r.get('/api/v1/budget', handle(() => d.budget.status()));
  // TASKS.md BE-327 原文把 /budget/today 列为独立交付项；语义与上面相同（localDateOf 当天）
  r.get('/api/v1/budget/today', handle(() => d.budget.status()));
  r.put(
    '/api/v1/budget',
    handle((req) => {
      const raw = body(req).dailyBudgetRmb;
      if (raw !== null && (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0)) {
        throw validationFailed([{ field: 'dailyBudgetRmb', rule: 'positive|null', message: 'dailyBudgetRmb 必须是正数或 null（未设置）' }]);
      }
      return d.budget.setDailyBudget(raw as number | null);
    })
  );

  // ---------------- pricing ----------------
  r.get('/api/v1/pricing', handle(() => ({ items: d.usage.listPricing() })));
  r.put(
    '/api/v1/pricing',
    handle((req) => {
      const b = body(req);
      const modelPattern = typeof b.modelPattern === 'string' ? b.modelPattern.trim() : '';
      const vendorId = typeof b.vendorId === 'string' && b.vendorId.trim() ? b.vendorId.trim() : null;
      const input = b.inputPerMtokRmb;
      const output = b.outputPerMtokRmb;
      const cached = b.cachedInputPerMtokRmb;
      const errors = [];
      if (!modelPattern || modelPattern.length > 200) {
        errors.push({ field: 'modelPattern', rule: 'required|max:200', message: 'modelPattern 必须为 1-200 个字符' });
      }
      if (typeof input !== 'number' || !Number.isFinite(input) || input <= 0) {
        errors.push({ field: 'inputPerMtokRmb', rule: 'positive', message: 'inputPerMtokRmb 必须是正数' });
      }
      if (typeof output !== 'number' || !Number.isFinite(output) || output <= 0) {
        errors.push({ field: 'outputPerMtokRmb', rule: 'positive', message: 'outputPerMtokRmb 必须是正数' });
      }
      if (
        cached !== undefined &&
        cached !== null &&
        (typeof cached !== 'number' || !Number.isFinite(cached) || cached <= 0)
      ) {
        errors.push({ field: 'cachedInputPerMtokRmb', rule: 'positive|null', message: 'cachedInputPerMtokRmb 必须是正数或 null' });
      }
      if (errors.length) throw validationFailed(errors);
      return d.usage.upsertUserPrice({
        modelPattern,
        vendorId,
        inputPerMtokRmb: input as number,
        cachedInputPerMtokRmb: (cached as number | null | undefined) ?? null,
        outputPerMtokRmb: output as number,
      });
    })
  );

  // ---------------- runs（仅 Fake 适配器） ----------------
  r.get(
    '/api/v1/runs',
    handle((req) => {
      const c = new Checker(req.query as Record<string, unknown>);
      const taskId = c.str('taskId', { pattern: ID_PATTERN });
      const goalId = c.str('goalId', { pattern: ID_PATTERN });
      const adapterId = c.str('adapterId', { max: 80 });
      const executorId = c.str('executorId', { max: 80 });
      const statuses = readRunStatuses(req);
      c.done();
      const page = readPageQuery(
        req,
        { queuedAt: 'r.queued_at', startedAt: 'r.started_at', endedAt: 'r.ended_at' },
        'queuedAt'
      );
      return runQueries.list(
        { taskId, goalId, adapterId, executorId, statuses },
        {
          page: page.page,
          pageSize: page.pageSize,
          order: page.order,
          sortColumn: page.sortColumn as 'r.queued_at' | 'r.started_at' | 'r.ended_at',
        }
      );
    })
  );
  r.get('/api/v1/runs/:id', handle((req) => ({ ...d.runs.get(req.params.id), ...d.runs.events(req.params.id) })));
  r.get(
    '/api/v1/runs/:id/steps',
    handle((req) => {
      const c = new Checker(req.query as Record<string, unknown>);
      const kind = c.oneOf('kind', RUN_STEP_KINDS);
      const status = c.oneOf('status', RUN_STEP_STATUSES);
      const q = c.str('q', { max: 200 });
      const afterSeq = readInteger((req.query as Record<string, unknown>).afterSeq, 'afterSeq', 0, Number.MAX_SAFE_INTEGER, 0);
      const limit = readInteger((req.query as Record<string, unknown>).limit, 'limit', 1, 500, 100);
      c.done();
      return runQueries.steps(req.params.id, { afterSeq, limit, q, kind, status });
    })
  );
  r.get(
    '/api/v1/runs/:id/logs',
    handle((req) => {
      const afterSeq = readInteger(
        (req.query as Record<string, unknown>).afterSeq,
        'afterSeq',
        0,
        Number.MAX_SAFE_INTEGER,
        0
      );
      return d.runs.logs(req.params.id, afterSeq);
    })
  );
  r.get(
    '/api/v1/runs/:id/events/:seq',
    handle((req) => {
      const sequence = readInteger(req.params.seq, 'seq', 1, Number.MAX_SAFE_INTEGER);
      return runQueries.event(req.params.id, sequence);
    })
  );
  r.post(
    '/api/v1/runs',
    handleAsync(async (req) => {
      const c = new Checker(body(req));
      const input = {
        taskId: c.str('taskId', { required: true, pattern: ID_PATTERN })!,
        commit: c.str('commit', { required: true, pattern: SHA_PATTERN })!,
      };
      const pr = body(req).priority;
      if (pr !== undefined && (!Number.isInteger(pr) || (pr as number) < -10 || (pr as number) > 10)) {
        c.errors.push({ field: 'priority', rule: 'int:-10..10', message: 'priority 必须是 -10..10 的整数' });
      }
      c.done();
      const precheck = await d.dispatcher.precheckTaskById(input.taskId, {
        priority: pr as number | undefined,
        commit: input.commit,
        skipBudgetCheck: true,
      });
      return d.runs.start(
        {
          ...input,
          priority: pr as number | undefined,
          willExecuteCommand: precheck.summary.executor.willExecuteCommand,
        },
        LOCAL_USER
      );
    })
  );
  r.post('/api/v1/runs/:id/terminate', handle((req) => d.runs.terminate(req.params.id, LOCAL_USER)));
  r.post('/api/v1/runs/:id/resume', handle((req) => d.runs.resume(req.params.id, LOCAL_USER)));
  r.post(
    '/api/v1/runs/:id/steer',
    handleAsync(async (req) => {
      const c = new Checker(body(req));
      const instruction = c.str('instruction', { required: true, max: 8000, label: '引导指令' })!;
      c.done();
      const run = d.runs.get(req.params.id);
      const goalId = runGoalId(d.db, run.id);
      if (goalId) {
        // 与会话路径同序：预算检查 -> 消息落库 -> steer；无关联目标时只 steer、不落库
        d.budget.assertNotPaused('运行中追加指令');
        appendGoalUserMessage(d.db, goalId, instruction);
      }
      return d.runs.steer(run.id, instruction);
    })
  );
  r.post(
    '/api/v1/runs/:id/cancel-queue',
    handleAsync(async (req) => d.dispatcher.cancelQueued(req.params.id, LOCAL_USER))
  );
  r.post('/api/v1/runs/:id/promote', handle((req) => d.dispatcher.promoteQueued(req.params.id)));

  return r;
}
