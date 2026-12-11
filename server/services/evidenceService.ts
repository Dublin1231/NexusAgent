import crypto from 'crypto';
import { ApiStatusCode } from '../../src/shared/apiContracts';
import type { EvidenceChainStep, EvidenceFile } from '../../src/types/platform';
import type { SqlDatabase } from '../db/driver';
import { DomainError, forbidden, invalidTransition, notFound, validationFailed, versionConflict } from '../errors';
import { appendStateEvent, redactText } from '../events/stateEvents';
import { newId, nowIso } from '../ids';
import type { Actor } from './actor';
import { canVerifyEvidence, type EvidenceStatus, type EvidenceVerifyTarget } from './stateMachines';
import type { Page } from './domainService';
import type { PageQuery } from '../validation';

export const sha256Hex = (text: string) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

export function formatSize(bytes: number | null): string | null {
  if (bytes === null) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export interface EvidenceVerification {
  fromStatus: string;
  toStatus: string;
  verifiedBy: string;
  verifiedAt: string;
  note: string;
  sha256AtVerify: string;
  integrityChecked: boolean;
}

/** 009 起数据库允许「审批记录」；前端 EvidenceFile['type'] 的补齐归 FE-07，服务端先在本模块扩展。 */
export type EvidenceType = EvidenceFile['type'] | '审批记录';

export type EvidenceDto = Omit<EvidenceFile, 'size' | 'taskGroupCompleteness' | 'type'> & {
  type: EvidenceType;
  size: string | null;
  taskGroupCompleteness: string | null;
  runId: string | null;
  goalId: string | null;
  version: number;
  createdAt: string;
  verifiedBy: string | null;
  verifiedAt: string | null;
  verificationNote: string | null;
};

interface EvidenceRow {
  id: string;
  task_id: string;
  goal_id: string | null;
  run_id: string | null;
  name: string;
  type: EvidenceType;
  status: EvidenceStatus;
  branch: string;
  commit_ref: string;
  sha256: string;
  size_bytes: number | null;
  content: string | null;
  submitter_name: string;
  display_json: string | null;
  chain_json: string;
  version: number;
  created_at: string;
  updated_at: string;
  task_title?: string | null;
}

export interface CreateEvidenceInput {
  taskId: string;
  runId: string;
  name: string;
  type: EvidenceType;
  content: string;
  branch?: string;
  /** 客户端可选传入，用于和服务端计算值比对；不一致返回 40002 */
  clientHash?: string;
}

const SELECT = 'SELECT e.*, t.title AS task_title FROM evidence e LEFT JOIN tasks t ON t.id = e.task_id';

export function createEvidenceService(db: SqlDatabase) {
  function getRow(id: string): EvidenceRow {
    const row = db.prepare(`${SELECT} WHERE e.id = ?`).get<EvidenceRow>(id);
    if (!row) throw notFound('存证', id);
    return row;
  }

  function lastVerification(id: string) {
    return db
      .prepare('SELECT verified_by, verified_at, note FROM evidence_verifications WHERE evidence_id = ? ORDER BY id DESC LIMIT 1')
      .get<{ verified_by: string; verified_at: string; note: string }>(id);
  }

  function toDto(r: EvidenceRow): EvidenceDto {
    const display = r.display_json ? (JSON.parse(r.display_json) as Partial<EvidenceFile>) : {};
    const v = lastVerification(r.id);
    return {
      id: r.id,
      name: r.name,
      size: display.size ?? formatSize(r.size_bytes === null ? null : Number(r.size_bytes)),
      dimensions: display.dimensions,
      type: r.type,
      taskGroup: display.taskGroup ?? r.task_title ?? '',
      taskGroupCompleteness: display.taskGroupCompleteness ?? null,
      taskId: r.task_id,
      taskTitle: display.taskTitle ?? r.task_title ?? '',
      submitter: r.submitter_name,
      updatedAt: r.updated_at,
      status: r.status,
      branch: r.branch,
      commit: r.commit_ref,
      hash: r.sha256,
      additions: display.additions,
      deletions: display.deletions,
      fileCount: display.fileCount,
      previewContent: r.content ?? display.previewContent,
      chain: JSON.parse(r.chain_json),
      runId: r.run_id,
      goalId: r.goal_id,
      version: Number(r.version),
      createdAt: r.created_at,
      verifiedBy: v?.verified_by ?? null,
      verifiedAt: v?.verified_at ?? null,
      verificationNote: v?.note ?? null,
    };
  }

  /** 写入一条存证；evidence 必须同时绑定任务、运行与提交（运行的 commit） */
  function insert(input: CreateEvidenceInput, actor: Actor): { dto: EvidenceDto; replayed: boolean } {
    const run = db
      .prepare('SELECT id, task_id, goal_id, commit_ref FROM runs WHERE id = ?')
      .get<{ id: string; task_id: string; goal_id: string | null; commit_ref: string }>(input.runId);
    if (!run) throw notFound('运行', input.runId);
    if (run.task_id !== input.taskId) {
      throw validationFailed([{ field: 'taskId', rule: 'match', message: 'taskId 必须与运行所属任务一致' }]);
    }
    const task = db.prepare('SELECT id, branch FROM tasks WHERE id = ?').get<{ id: string; branch: string }>(input.taskId);
    if (!task) throw notFound('任务', input.taskId);

    const content = redactText(input.content);
    const hash = sha256Hex(content);
    if (input.clientHash && input.clientHash.toLowerCase() !== hash) {
      throw validationFailed([{ field: 'hash', rule: 'server_computed', message: 'hash 由服务端计算，与提交内容不一致' }]);
    }
    const existing = db
      .prepare(`${SELECT} WHERE e.run_id = ? AND e.name = ? AND e.type = ?`)
      .get<EvidenceRow>(input.runId, input.name, input.type);
    if (existing) {
      if (existing.sha256 !== hash) {
        throw new DomainError(ApiStatusCode.IDEMPOTENCY_CONFLICT, '同一运行下同名同类型存证已存在，且内容不同');
      }
      return { dto: toDto(existing), replayed: true };
    }

    const id = newId('ev');
    const now = nowIso();
    const chain: EvidenceChainStep[] = [
      { id: 'c1', title: '存证登记', description: `由 ${actor.name} 登记，服务端计算 SHA-256`, timestamp: now, status: 'completed' },
    ];
    db.prepare(
      `INSERT INTO evidence (id, task_id, goal_id, run_id, name, type, status, branch, commit_ref, sha256, size_bytes, content,
         submitter_actor_type, submitter_id, submitter_name, chain_json, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '存证中', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      id, input.taskId, run.goal_id, run.id, input.name, input.type, input.branch ?? task.branch, run.commit_ref, hash,
      Buffer.byteLength(content, 'utf8'), content, actor.type, actor.id, actor.name, JSON.stringify(chain), now, now
    );
    appendStateEvent(db, 'evidence_state_events', {
      aggregateId: id,
      eventType: 'evidence.created',
      actorType: actor.type,
      actorId: actor.id,
      payload: { runId: run.id, taskId: input.taskId, sha256: hash, commit: run.commit_ref },
    });
    return { dto: toDto(getRow(id)), replayed: false };
  }

  return {
    toDto,
    list(filter: { status?: string; type?: string; taskId?: string; runId?: string }, q: PageQuery): Page<EvidenceDto> {
      const where = ['1 = 1'];
      const params: unknown[] = [];
      if (filter.status) (where.push('e.status = ?'), params.push(filter.status));
      if (filter.type) (where.push('e.type = ?'), params.push(filter.type));
      if (filter.taskId) (where.push('e.task_id = ?'), params.push(filter.taskId));
      if (filter.runId) (where.push('e.run_id = ?'), params.push(filter.runId));
      const base = `${SELECT} WHERE ${where.join(' AND ')}`;
      const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM (${base})`).get<{ n: number }>(...params)?.n ?? 0);
      const rows = db
        .prepare(`${base} ORDER BY ${q.sortColumn} ${q.order}, e.id ${q.order} LIMIT ? OFFSET ?`)
        .all<EvidenceRow>(...params, q.pageSize, (q.page - 1) * q.pageSize);
      return { items: rows.map(toDto), total, page: q.page, pageSize: q.pageSize, hasMore: q.page * q.pageSize < total };
    },

    all(): EvidenceDto[] {
      return db.prepare(`${SELECT} ORDER BY e.updated_at DESC, e.id DESC`).all<EvidenceRow>().map(toDto);
    },

    get(id: string): EvidenceDto & { verifications: EvidenceVerification[] } {
      const verifications = db
        .prepare('SELECT * FROM evidence_verifications WHERE evidence_id = ? ORDER BY id')
        .all<any>(id)
        .map((v) => ({
          fromStatus: v.from_status,
          toStatus: v.to_status,
          verifiedBy: v.verified_by,
          verifiedAt: v.verified_at,
          note: v.note,
          sha256AtVerify: v.sha256_at_verify,
          integrityChecked: v.integrity_checked === 1,
        }));
      return { ...toDto(getRow(id)), verifications };
    },

    create(input: CreateEvidenceInput, actor: Actor) {
      return db.transaction(() => insert(input, actor));
    },

    /** 供运行编排在同一事务里调用 */
    insertFromRun: insert,

    verify(
      id: string,
      input: { status: EvidenceVerifyTarget; note: string; confirm: boolean; expectedVersion: number },
      actor: Actor
    ): EvidenceDto & { replayed?: boolean; integrityChecked: boolean } {
      if (actor.type !== 'USER') throw forbidden('存证只能由用户核验');
      return db.transaction(() => {
        const r = getRow(id);
        if (r.status === input.status && r.status !== '已核验') {
          return { ...toDto(r), replayed: true, integrityChecked: r.content !== null };
        }
        if (!canVerifyEvidence(r.status, input.status)) throw invalidTransition('存证', r.status, input.status);
        if (Number(r.version) !== input.expectedVersion) throw versionConflict('存证', input.expectedVersion, Number(r.version));

        // 服务端重新计算哈希；没有正文的存证（如演示种子）无法做完整性校验，不能标记为已核验
        const integrityChecked = r.content !== null;
        if (input.status === '已核验') {
          if (!integrityChecked) {
            throw validationFailed([{ field: 'status', rule: 'integrity', message: '该存证没有可校验的正文，无法核验 SHA-256，请先补登' }]);
          }
          if (sha256Hex(r.content!) !== r.sha256) {
            throw new DomainError(ApiStatusCode.CONFLICT, '存证内容与登记时的 SHA-256 不一致，拒绝核验');
          }
        }
        const now = nowIso();
        const chain = JSON.parse(r.chain_json) as EvidenceChainStep[];
        chain.push({
          id: `c${chain.length + 1}`,
          title: input.status === '已核验' ? '人工核验通过' : input.status === '驳回' ? '存证复核驳回' : '转入待归档',
          description: `${actor.name}：${input.note}`,
          timestamp: now,
          status: input.status === '已核验' ? 'completed' : 'warning',
        });
        const res = db
          .prepare('UPDATE evidence SET status = ?, chain_json = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?')
          .run(input.status, JSON.stringify(chain), now, id, input.expectedVersion);
        if (res.changes !== 1) throw versionConflict('存证', input.expectedVersion, Number(getRow(id).version));
        db.prepare(
          `INSERT INTO evidence_verifications (evidence_id, from_status, to_status, verified_by, verified_at, note, sha256_at_verify, integrity_checked)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, r.status, input.status, actor.id, now, input.note, r.sha256, integrityChecked ? 1 : 0);
        appendStateEvent(db, 'evidence_state_events', {
          aggregateId: id,
          eventType: 'evidence.verified',
          actorType: actor.type,
          actorId: actor.id,
          payload: { from: r.status, to: input.status, note: input.note, integrityChecked },
        });
        return { ...toDto(getRow(id)), integrityChecked };
      });
    },
  };
}

export type EvidenceService = ReturnType<typeof createEvidenceService>;
