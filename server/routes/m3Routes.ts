import express from 'express';
import type { ExecutorConfig } from '../../src/types/platform';
import type { SqlDatabase } from '../db/driver';
import { LOCAL_USER } from '../services/actor';
import type { BudgetService } from '../services/budgetService';
import type { CatalogService } from '../services/catalogService';
import type { EvidenceService } from '../services/evidenceService';
import { runIdempotent } from '../services/idempotency';
import type { Dispatcher } from '../orchestrator/dispatcher';
import type { RunService } from '../services/runService';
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
const EVIDENCE_TYPES = ['设计稿', '代码Diff', '测试日志', '运行报告', '截屏存证', '客户回复'] as const;
const EVIDENCE_STATUSES = ['已核验', '待归档', '存证中', '存证缺失', '驳回'] as const;
const VERIFY_TARGETS = ['已核验', '待归档', '驳回'] as const;
const PERMISSIONS: readonly ExecutorConfig['permission'][] = ['只读', '可写', '需审批'];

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
      const c = new Checker(req.query as Record<string, unknown>);
      const permission = c.oneOf('permission', PERMISSIONS);
      c.done();
      const items = d.catalog.listExecutors({ providerId: queryStr(req, 'providerId'), permission });
      return { items, total: items.length, page: 1, pageSize: items.length, hasMore: false };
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
  r.get('/api/v1/model-providers', handle(() => {
    const items = d.catalog.listProviders(d.dataMode === 'real' ? createRealModelProviders() : createInitialModelProviders());
    return { items, total: items.length, page: 1, pageSize: items.length, hasMore: false };
  }));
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
  r.get('/api/v1/runs', handle((req) => d.runs.list({ taskId: queryStr(req, 'taskId') })));
  r.get('/api/v1/runs/:id', handle((req) => ({ ...d.runs.get(req.params.id), ...d.runs.events(req.params.id) })));
  r.get(
    '/api/v1/runs/:id/logs',
    handle((req) => {
      const raw = queryStr(req, 'afterSeq');
      if (raw !== undefined && !/^\d+$/.test(raw)) {
        throw validationFailed([{ field: 'afterSeq', rule: 'int>=0', message: 'afterSeq 必须是非负整数' }]);
      }
      return d.runs.logs(req.params.id, raw === undefined ? 0 : Number(raw));
    })
  );
  r.post(
    '/api/v1/runs',
    handle((req) => {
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
      return d.runs.start({ ...input, priority: pr as number | undefined }, LOCAL_USER);
    })
  );
  r.post('/api/v1/runs/:id/terminate', handle((req) => d.runs.terminate(req.params.id, LOCAL_USER)));
  r.post(
    '/api/v1/runs/:id/cancel-queue',
    handleAsync(async (req) => d.dispatcher.cancelQueued(req.params.id, LOCAL_USER))
  );
  r.post('/api/v1/runs/:id/promote', handle((req) => d.dispatcher.promoteQueued(req.params.id)));

  return r;
}
