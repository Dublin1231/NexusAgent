import express from 'express';
import type { SqlDatabase } from '../db/driver';
import { validationFailed } from '../errors';
import { LOCAL_USER } from '../services/actor';
import type { EvidenceService } from '../services/evidenceService';
import { runIdempotent } from '../services/idempotency';
import { Checker, body, queryStr, readPageQuery } from '../validation';
import { handle } from './handler';

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/;
const SHA256_PATTERN = /^[0-9a-fA-F]{64}$/;
const SAVE_EVIDENCE_TYPES = ['测试日志', '运行报告'] as const;
const EVIDENCE_STATUSES = ['已核验', '待归档', '存证中', '存证缺失', '驳回'] as const;
const EVIDENCE_TYPES = ['设计稿', '代码Diff', '测试日志', '运行报告', '截屏存证', '客户回复', '审批记录'] as const;

export interface EvidenceExtraDeps {
  db: SqlDatabase;
  evidence: EvidenceService;
}

/**
 * BE-503b：存证补充接口。只导出路由工厂，由 server/app.ts（W）负责注册。
 * 归档接口只写 archived_at，不物理删除；所有写接口保持幂等。
 */
export function createEvidenceExtraRouter(d: EvidenceExtraDeps): express.Router {
  const r = express.Router();
  const idemKey = (req: express.Request) => req.get('idempotency-key') ?? undefined;

  function readId(raw: unknown, field = 'id'): string {
    const c = new Checker({ [field]: raw });
    const id = c.str(field, { required: true, pattern: ID_PATTERN })!;
    c.done();
    return id;
  }

  r.post(
    '/api/v1/runs/:id/save-evidence',
    handle((req) => {
      const runId = readId(req.params.id);
      const b = body(req);
      const c = new Checker(b);
      const input = {
        name: c.str('name', { required: true, max: 200 })!,
        type: c.oneOf('type', SAVE_EVIDENCE_TYPES, { required: true })!,
        content: c.str('content', { required: true, max: 1_000_000 })!,
        clientHash: c.str('hash', { pattern: SHA256_PATTERN }),
      };
      c.done();
      const out = runIdempotent(d.db, 'POST /runs/:id/save-evidence', idemKey(req), b, () =>
        d.evidence.saveFromRun(runId, input, LOCAL_USER)
      );
      return { data: out.data.dto, replayed: out.replayed || out.data.replayed };
    })
  );

  r.post(
    '/api/v1/evidence/batch-archive',
    handle((req) => {
      const b = body(req);
      const c = new Checker(b);
      const ids = c.strArray('ids', { pattern: ID_PATTERN, max: 100 });
      const note = c.str('note', { max: 500 });
      c.done();
      if (!ids || ids.length === 0) {
        throw validationFailed([{ field: 'ids', rule: 'required', message: 'ids 至少包含 1 个存证 ID' }]);
      }
      return d.evidence.archiveMany(ids, { note }, LOCAL_USER);
    })
  );

  r.post(
    '/api/v1/evidence/:id/archive',
    handle((req) => {
      const id = readId(req.params.id);
      const b = body(req);
      const c = new Checker(b);
      const note = c.str('note', { max: 500 });
      c.done();
      const out = d.evidence.archive(id, { note }, LOCAL_USER);
      return { data: out.dto, replayed: out.replayed };
    })
  );

  r.get(
    '/api/v1/evidence/archived/list',
    handle((req) => {
      const c = new Checker(req.query as Record<string, unknown>);
      const status = c.oneOf('status', EVIDENCE_STATUSES);
      const type = c.oneOf('type', EVIDENCE_TYPES);
      c.done();
      const q = readPageQuery(req, { updatedAt: 'e.updated_at', createdAt: 'e.created_at' }, 'updatedAt');
      return d.evidence.list(
        { status, type, taskId: queryStr(req, 'taskId'), runId: queryStr(req, 'runId'), archived: true },
        q
      );
    })
  );

  r.get(
    '/api/v1/evidence/:id/content',
    handle((req) => d.evidence.content(readId(req.params.id)))
  );

  r.get(
    '/api/v1/goals/:id/evidence-chain',
    handle((req) => d.evidence.goalEvidenceChain(readId(req.params.id)))
  );

  r.get(
    '/api/v1/goals/:id/evidence-missing',
    handle((req) => d.evidence.detectMissingForGoal(readId(req.params.id)))
  );

  return r;
}
