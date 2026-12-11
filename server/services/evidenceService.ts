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
  archivedAt: string | null;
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
  archived_at: string | null;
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

export interface SaveEvidenceInput {
  name: string;
  type: '测试日志' | '运行报告';
  content: string;
  clientHash?: string;
}

export interface EvidenceSourceLink {
  type: 'run_terminal' | 'merge_succeeded' | 'approval_decided';
  sourceId: string;
  title: string;
  status: string | null;
  timestamp: string;
  runId: string | null;
  mergeId: string | null;
  approvalId: string | null;
  details: Record<string, unknown>;
}

export interface EvidenceChainEvent {
  id: string;
  evidenceId: string;
  evidenceName: string;
  kind: 'evidence' | 'run' | 'merge' | 'approval';
  action: string;
  title: string;
  description: string;
  timestamp: string;
  status: 'completed' | 'pending' | 'warning';
  runId: string | null;
  mergeId: string | null;
  approvalId: string | null;
}

export interface GoalEvidenceChainItem {
  evidence: {
    id: string;
    name: string;
    type: EvidenceType;
    status: EvidenceStatus;
    branch: string;
    commit: string;
    hash: string;
    createdAt: string;
    updatedAt: string;
    archivedAt: string | null;
  };
  sources: EvidenceSourceLink[];
}

export interface MissingEvidenceItem {
  taskId: string;
  taskNumber: string;
  taskTitle: string;
  taskStatus: string;
  ownerName: string;
  branch: string;
  expectedTypes: EvidenceType[];
  presentTypes: EvidenceType[];
  missingTypes: EvidenceType[];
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
      archivedAt: r.archived_at,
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

  function archiveOne(
    row: EvidenceRow,
    input: { note?: string },
    actor: Actor
  ): { dto: EvidenceDto; replayed: boolean } {
    if (row.archived_at) return { dto: toDto(row), replayed: true };
    const now = nowIso();
    const chain = JSON.parse(row.chain_json) as EvidenceChainStep[];
    chain.push({
      id: `c${chain.length + 1}`,
      title: '存证归档',
      description: input.note?.trim() || `${actor.name}归档存证，原文件与哈希永久保留`,
      timestamp: now,
      status: 'completed',
    });
    const res = db
      .prepare('UPDATE evidence SET archived_at = ?, chain_json = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?')
      .run(now, JSON.stringify(chain), now, row.id, Number(row.version));
    if (res.changes !== 1) throw versionConflict('存证', Number(row.version), Number(getRow(row.id).version));
    appendStateEvent(db, 'evidence_state_events', {
      aggregateId: row.id,
      eventType: 'evidence.archived',
      actorType: actor.type,
      actorId: actor.id,
      payload: { note: input.note?.trim() || null },
    });
    return { dto: toDto(getRow(row.id)), replayed: false };
  }

  return {
    toDto,
    list(
      filter: { status?: string; type?: string; taskId?: string; runId?: string; archived?: boolean },
      q: PageQuery
    ): Page<EvidenceDto> {
      const where = ['1 = 1'];
      const params: unknown[] = [];
      if (filter.status) (where.push('e.status = ?'), params.push(filter.status));
      if (filter.type) (where.push('e.type = ?'), params.push(filter.type));
      if (filter.taskId) (where.push('e.task_id = ?'), params.push(filter.taskId));
      if (filter.runId) (where.push('e.run_id = ?'), params.push(filter.runId));
      if (filter.archived !== undefined) {
        where.push(filter.archived ? 'e.archived_at IS NOT NULL' : 'e.archived_at IS NULL');
      }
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

    saveFromRun(runId: string, input: SaveEvidenceInput, actor: Actor) {
      return db.transaction(() => {
        const run = db.prepare('SELECT task_id FROM runs WHERE id = ?').get<{ task_id: string }>(runId);
        if (!run) throw notFound('运行', runId);
        return insert(
          {
            taskId: run.task_id,
            runId,
            name: input.name,
            type: input.type,
            content: input.content,
            clientHash: input.clientHash,
          },
          actor
        );
      });
    },

    archive(id: string, input: { note?: string }, actor: Actor) {
      if (actor.type !== 'USER') throw forbidden('存证只能由用户归档');
      return db.transaction(() => archiveOne(getRow(id), input, actor));
    },

    archiveMany(ids: string[], input: { note?: string }, actor: Actor) {
      if (actor.type !== 'USER') throw forbidden('存证只能由用户归档');
      return db.transaction(() => {
        const items = ids.map((id) => ({ id, ...archiveOne(getRow(id), input, actor) }));
        return {
          items: items.map((item) => item.dto),
          archivedIds: items.filter((item) => !item.replayed).map((item) => item.id),
          replayedIds: items.filter((item) => item.replayed).map((item) => item.id),
        };
      });
    },

    content(id: string) {
      const row = getRow(id);
      if (row.content === null) throw notFound('存证正文', id);
      return {
        evidence: toDto(row),
        content: row.content,
        hashMatches: sha256Hex(row.content) === row.sha256,
      };
    },

    goalEvidenceChain(goalId: string) {
      if (!db.prepare('SELECT 1 FROM goals WHERE id = ?').get(goalId)) throw notFound('目标', goalId);
      const rows = db
        .prepare(
          `${SELECT}
           WHERE e.goal_id = ?
              OR e.task_id IN (SELECT id FROM tasks WHERE goal_id = ?)
           ORDER BY e.created_at, e.id`
        )
        .all<EvidenceRow>(goalId, goalId);

      const events: EvidenceChainEvent[] = [];
      const items: GoalEvidenceChainItem[] = [];
      for (const row of rows) {
        const links = db
          .prepare(
            `SELECT source_type, source_id, created_at
             FROM evidence_auto_registrations
             WHERE evidence_id = ?
             ORDER BY created_at, source_type, source_id`
          )
          .all<{ source_type: EvidenceSourceLink['type']; source_id: string; created_at: string }>(row.id);
        const sources: EvidenceSourceLink[] = [];

        for (const link of links) {
          if (link.source_type === 'run_terminal') {
            const run = db
              .prepare('SELECT id, status, outcome, commit_ref, started_at, ended_at FROM runs WHERE id = ?')
              .get<{
                id: string;
                status: string;
                outcome: string | null;
                commit_ref: string;
                started_at: string | null;
                ended_at: string | null;
              }>(link.source_id);
            const timestamp = run?.ended_at ?? run?.started_at ?? link.created_at;
            const source: EvidenceSourceLink = {
              type: link.source_type,
              sourceId: link.source_id,
              title: run ? `运行终态 · ${run.status}` : '运行终态来源',
              status: run?.outcome ?? run?.status ?? null,
              timestamp,
              runId: run?.id ?? link.source_id,
              mergeId: null,
              approvalId: null,
              details: run
                ? { outcome: run.outcome, commit: run.commit_ref, startedAt: run.started_at, endedAt: run.ended_at }
                : { missingSource: true },
            };
            sources.push(source);
            events.push({
              id: `source:${link.source_type}:${link.source_id}`,
              evidenceId: row.id,
              evidenceName: row.name,
              kind: 'run',
              action: 'run_terminal',
              title: source.title,
              description: run
                ? `运行 ${run.id} 以 ${run.outcome ?? run.status} 结束，提交 ${run.commit_ref}`
                : `运行 ${link.source_id} 当前不可读取`,
              timestamp,
              status: run ? 'completed' : 'warning',
              runId: source.runId,
              mergeId: null,
              approvalId: null,
            });
            continue;
          }

          if (link.source_type === 'merge_succeeded') {
            const merge = db
              .prepare(
                `SELECT id, approval_id, status, source_branch, target_branch, merge_commit, created_at, finished_at
                 FROM merges WHERE id = ?`
              )
              .get<{
                id: string;
                approval_id: string | null;
                status: string;
                source_branch: string | null;
                target_branch: string;
                merge_commit: string | null;
                created_at: string;
                finished_at: string | null;
              }>(link.source_id);
            const timestamp = merge?.finished_at ?? merge?.created_at ?? link.created_at;
            const source: EvidenceSourceLink = {
              type: link.source_type,
              sourceId: link.source_id,
              title: merge ? `合并 · ${merge.status}` : '合并来源',
              status: merge?.status ?? null,
              timestamp,
              runId: null,
              mergeId: merge?.id ?? link.source_id,
              approvalId: merge?.approval_id ?? null,
              details: merge
                ? {
                    sourceBranch: merge.source_branch,
                    targetBranch: merge.target_branch,
                    mergeCommit: merge.merge_commit,
                  }
                : { missingSource: true },
            };
            sources.push(source);
            events.push({
              id: `source:${link.source_type}:${link.source_id}`,
              evidenceId: row.id,
              evidenceName: row.name,
              kind: 'merge',
              action: 'merge_succeeded',
              title: source.title,
              description: merge
                ? `合并 ${merge.id} 合入 ${merge.target_branch}，提交 ${merge.merge_commit ?? '未记录'}`
                : `合并 ${link.source_id} 当前不可读取`,
              timestamp,
              status: merge?.status === 'succeeded' ? 'completed' : 'warning',
              runId: null,
              mergeId: source.mergeId,
              approvalId: source.approvalId,
            });
            continue;
          }

          const approvalId = link.source_id.replace(/:r\d+$/, '');
          const approval = db
            .prepare(
              `SELECT id, run_id, title, status, revision, decision_comment, decided_by, decided_at, created_at
               FROM approvals WHERE id = ?`
            )
            .get<{
              id: string;
              run_id: string | null;
              title: string;
              status: string;
              revision: number;
              decision_comment: string | null;
              decided_by: string | null;
              decided_at: string | null;
              created_at: string;
            }>(approvalId);
          const merge = db
            .prepare('SELECT id FROM merges WHERE approval_id = ? ORDER BY created_at DESC, id DESC LIMIT 1')
            .get<{ id: string }>(approvalId);
          const timestamp = approval?.decided_at ?? approval?.created_at ?? link.created_at;
          const source: EvidenceSourceLink = {
            type: link.source_type,
            sourceId: link.source_id,
            title: approval ? `审批 · ${approval.status}` : '审批来源',
            status: approval?.status ?? null,
            timestamp,
            runId: approval?.run_id ?? null,
            mergeId: merge?.id ?? null,
            approvalId,
            details: approval
              ? {
                  revision: Number(approval.revision),
                  title: approval.title,
                  decidedBy: approval.decided_by,
                  decisionComment: approval.decision_comment,
                }
              : { missingSource: true },
          };
          sources.push(source);
          events.push({
            id: `source:${link.source_type}:${link.source_id}`,
            evidenceId: row.id,
            evidenceName: row.name,
            kind: 'approval',
            action: 'approval_decided',
            title: source.title,
            description: approval
              ? `审批 ${approval.id} revision ${approval.revision}：${approval.status}`
              : `审批 ${approvalId} 当前不可读取`,
            timestamp,
            status: approval ? 'completed' : 'warning',
            runId: source.runId,
            mergeId: source.mergeId,
            approvalId,
          });
        }

        const stateEvents = db
          .prepare(
            `SELECT id, event_type, actor_type, actor_id, payload_json, created_at
             FROM evidence_state_events
             WHERE aggregate_id = ?
             ORDER BY created_at, id`
          )
          .all<{
            id: number;
            event_type: string;
            actor_type: string;
            actor_id: string | null;
            payload_json: string;
            created_at: string;
          }>(row.id);

        for (const stateEvent of stateEvents) {
          const payload = JSON.parse(stateEvent.payload_json) as Record<string, unknown>;
          const title =
            stateEvent.event_type === 'evidence.created'
              ? '存证生成'
              : stateEvent.event_type === 'evidence.verified'
                ? `存证核验 · ${String(payload.to ?? '')}`
                : stateEvent.event_type === 'evidence.archived'
                  ? '存证归档'
                  : stateEvent.event_type;
          events.push({
            id: `evidence:${row.id}:${stateEvent.id}`,
            evidenceId: row.id,
            evidenceName: row.name,
            kind: 'evidence',
            action: stateEvent.event_type,
            title,
            description:
              stateEvent.event_type === 'evidence.created'
                ? `由 ${stateEvent.actor_type}:${stateEvent.actor_id ?? 'system'} 登记，服务端计算 SHA-256`
                : stateEvent.event_type === 'evidence.verified'
                  ? `${stateEvent.actor_type}:${stateEvent.actor_id ?? 'system'} 将状态改为 ${String(payload.to ?? '')}`
                  : stateEvent.event_type === 'evidence.archived'
                    ? `${stateEvent.actor_type}:${stateEvent.actor_id ?? 'system'} 归档存证，正文与哈希保留`
                    : `${stateEvent.actor_type}:${stateEvent.actor_id ?? 'system'} ${stateEvent.event_type}`,
            timestamp: stateEvent.created_at,
            status: 'completed',
            runId: row.run_id,
            mergeId: null,
            approvalId: null,
          });
        }

        if (stateEvents.length === 0) {
          const fallback = JSON.parse(row.chain_json) as EvidenceChainStep[];
          for (const step of fallback) {
            events.push({
              id: `chain:${row.id}:${step.id}`,
              evidenceId: row.id,
              evidenceName: row.name,
              kind: 'evidence',
              action: 'evidence.chain_step',
              title: step.title,
              description: step.description,
              timestamp: step.timestamp,
              status: step.status === 'warning' ? 'warning' : step.status === 'pending' ? 'pending' : 'completed',
              runId: row.run_id,
              mergeId: null,
              approvalId: null,
            });
          }
        }

        items.push({
          evidence: {
            id: row.id,
            name: row.name,
            type: row.type,
            status: row.status,
            branch: row.branch,
            commit: row.commit_ref,
            hash: row.sha256,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            archivedAt: row.archived_at,
          },
          sources,
        });
      }

      events.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id));
      return { goalId, items, events, total: items.length };
    },

    detectMissingForGoal(goalId: string) {
      if (!db.prepare('SELECT 1 FROM goals WHERE id = ?').get(goalId)) throw notFound('目标', goalId);
      const tasks = db
        .prepare(
          `SELECT id, number, title, status, owner_name, branch
           FROM tasks
           WHERE goal_id = ? AND status = '已完成'
           ORDER BY created_at, id`
        )
        .all<{
          id: string;
          number: string;
          title: string;
          status: string;
          owner_name: string;
          branch: string;
        }>(goalId);

      const items: MissingEvidenceItem[] = [];
      for (const task of tasks) {
        const presentTypes = db
          .prepare('SELECT DISTINCT type FROM evidence WHERE task_id = ? ORDER BY type')
          .all<{ type: EvidenceType }>(task.id)
          .map((row) => row.type);
        // 期望的类型只来自该任务真实发生过的流程事件，不为无运行/无合并/无审批的任务编造交付物。
        const expectedTypes: EvidenceType[] = [];
        if (db.prepare('SELECT 1 FROM runs WHERE task_id = ? LIMIT 1').get(task.id)) {
          expectedTypes.push('运行报告');
        }
        if (db.prepare("SELECT 1 FROM merges WHERE task_id = ? AND status = 'succeeded' LIMIT 1").get(task.id)) {
          expectedTypes.push('代码Diff');
        }
        if (
          db
            .prepare("SELECT 1 FROM approvals WHERE task_id = ? AND status IN ('已批准', '已拒绝', '已驳回') LIMIT 1")
            .get(task.id)
        ) {
          expectedTypes.push('审批记录');
        }
        const missingTypes = expectedTypes.filter((type) => !presentTypes.includes(type));
        if (missingTypes.length === 0) continue;
        items.push({
          taskId: task.id,
          taskNumber: task.number,
          taskTitle: task.title,
          taskStatus: task.status,
          ownerName: task.owner_name,
          branch: task.branch,
          expectedTypes,
          presentTypes,
          missingTypes,
        });
      }
      return { goalId, items, total: items.length, checkedTaskCount: tasks.length };
    },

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
