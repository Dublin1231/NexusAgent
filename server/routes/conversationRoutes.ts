import express from 'express';
import type { ValidationFieldError } from '../../src/shared/apiContracts';
import { validationFailed } from '../errors';
import {
  GOAL_SEARCH_KINDS,
  type ConversationService,
  type GoalSearchKind,
  type PatchGoalInput,
} from '../services/conversationService';
import { body, readExpectedVersion } from '../validation';
import { handle, handleAsync } from './handler';

const PATCH_GOAL_FIELDS = new Set([
  'title',
  'pinned',
  'approvalMode',
  'archivedAt',
  'archived_at',
  'expectedVersion',
]);
const APPROVAL_MODES = ['on_request', 'full_access'] as const;
const THREAD_STATUSES = new Set(['idle', 'running', 'pending_approval', 'done']);
const GOAL_SEARCH_KIND_SET = new Set<string>(GOAL_SEARCH_KINDS);

function readQueryBool(req: express.Request, field: string): boolean | undefined {
  const raw = (req.query as Record<string, unknown>)[field];
  if (raw === undefined) return undefined;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  throw validationFailed([{ field, rule: 'enum:true|false', message: `${field} 只能是 true 或 false` }]);
}

function readPositiveInt(req: express.Request, field: string, fallback: number, max: number): number {
  const raw = (req.query as Record<string, unknown>)[field];
  if (raw === undefined) return fallback;
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw validationFailed([{ field, rule: `range:1..${max}`, message: `${field} 必须是 1..${max} 的整数` }]);
  }
  return value;
}

function readBodyBool(src: Record<string, unknown>, field: string): boolean | undefined {
  if (!(field in src)) return undefined;
  if (typeof src[field] !== 'boolean') {
    throw validationFailed([{ field, rule: 'type:boolean', message: `${field} 必须是布尔值` }]);
  }
  return src[field] as boolean;
}

function readArchivedAt(src: Record<string, unknown>): string | null | undefined {
  const hasCamel = 'archivedAt' in src;
  const hasSnake = 'archived_at' in src;
  if (!hasCamel && !hasSnake) return undefined;
  if (hasCamel && hasSnake && src.archivedAt !== src.archived_at) {
    throw validationFailed([{ field: 'archivedAt', rule: 'match', message: 'archivedAt 与 archived_at 不能同时传入不同值' }]);
  }
  const raw = hasCamel ? src.archivedAt : src.archived_at;
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw validationFailed([{ field: 'archivedAt', rule: 'type:string|null', message: 'archivedAt 必须是 ISO 时间字符串或 null' }]);
  }
  const time = Date.parse(raw);
  if (Number.isNaN(time)) {
    throw validationFailed([{ field: 'archivedAt', rule: 'datetime', message: 'archivedAt 必须是合法的 ISO 时间字符串' }]);
  }
  return new Date(time).toISOString();
}

function readSearchKinds(req: express.Request): GoalSearchKind[] {
  const raw = (req.query as Record<string, unknown>).kinds;
  if (raw === undefined) return [...GOAL_SEARCH_KINDS];
  if (typeof raw !== 'string') {
    throw validationFailed([{ field: 'kinds', rule: 'type:string', message: 'kinds 必须是逗号分隔的字符串' }]);
  }
  const parts = raw.split(',').map((part) => part.trim());
  if (parts.length === 0 || parts.some((part) => part === '' || !GOAL_SEARCH_KIND_SET.has(part))) {
    throw validationFailed([
      {
        field: 'kinds',
        rule: 'enum:output|file|task',
        message: 'kinds 只能是 output / file / task 的逗号分隔组合',
      },
    ]);
  }
  return [...new Set(parts)] as GoalSearchKind[];
}

/** 会话列表 / 消息 / 目标元数据接口；校验只在路由入口做一次 */
export function createConversationRouter(service: ConversationService): express.Router {
  const r = express.Router();

  r.get(
    '/api/v1/conversations',
    handle((req) => {
      const q = (req.query as Record<string, unknown>).q;
      if (q !== undefined && typeof q !== 'string') {
        throw validationFailed([{ field: 'q', rule: 'type:string', message: 'q 必须是字符串' }]);
      }
      const keyword = typeof q === 'string' ? q.trim() : '';
      if (keyword.length > 200) {
        throw validationFailed([{ field: 'q', rule: 'max:200', message: 'q 最多 200 个字符' }]);
      }
      const projectId = (req.query as Record<string, unknown>).projectId;
      const threadStatus = (req.query as Record<string, unknown>).threadStatus;
      if (projectId !== undefined && typeof projectId !== 'string') {
        throw validationFailed([{ field: 'projectId', rule: 'type:string', message: 'projectId 必须是字符串' }]);
      }
      if (threadStatus !== undefined && typeof threadStatus !== 'string') {
        throw validationFailed([{ field: 'threadStatus', rule: 'type:string', message: 'threadStatus 必须是字符串' }]);
      }
      if (typeof threadStatus === 'string' && threadStatus.trim() && !THREAD_STATUSES.has(threadStatus.trim())) {
        throw validationFailed([
          { field: 'threadStatus', rule: 'enum:idle|running|pending_approval|done', message: 'threadStatus 取值不支持' },
        ]);
      }
      return service.listGoals(
        {
          q: keyword || undefined,
          pinned: readQueryBool(req, 'pinned'),
          archived: readQueryBool(req, 'archived') ?? false,
          projectId: projectId?.trim() || undefined,
          threadStatus: threadStatus?.trim() || undefined,
        },
        {
          page: readPositiveInt(req, 'page', 1, 1_000_000),
          pageSize: readPositiveInt(req, 'pageSize', 20, 100),
        }
      );
    })
  );

  r.get(
    '/api/v1/conversations/:id/messages',
    handle((req) => {
      const rawCursor = (req.query as Record<string, unknown>).cursor;
      const cursor = rawCursor === undefined ? 0 : Number(rawCursor);
      if (!Number.isInteger(cursor) || cursor < 0) {
        throw validationFailed([{ field: 'cursor', rule: 'min:0', message: 'cursor 必须是 >= 0 的整数' }]);
      }
      return service.listMessages(req.params.id, {
        cursor,
        pageSize: readPositiveInt(req, 'pageSize', 50, 100),
      });
    })
  );

  r.post(
    '/api/v1/conversations/:id/messages',
    handleAsync(async (req) => {
      const b = body(req);
      const content = b.content;
      if (typeof content !== 'string' || content.trim() === '') {
        throw validationFailed([{ field: 'content', rule: 'required', message: 'content 不能为空' }]);
      }
      if (content.trim().length > 8000) {
        throw validationFailed([{ field: 'content', rule: 'max:8000', message: 'content 最多 8000 个字符' }]);
      }
      let runId: string | undefined;
      if ('runId' in b) {
        if (typeof b.runId !== 'string' || b.runId.trim() === '') {
          throw validationFailed([{ field: 'runId', rule: 'type:string', message: 'runId 必须是非空字符串' }]);
        }
        runId = b.runId.trim();
      }
      return service.sendUserMessage(req.params.id, content.trim(), { runId, rawContent: content });
    })
  );

  r.get(
    '/api/v1/goals/:id/context',
    handle((req) => service.getGoalContext(req.params.id))
  );

  r.get(
    '/api/v1/goals/:id/subagents',
    handle((req) => service.listGoalSubAgents(req.params.id))
  );

  r.get(
    '/api/v1/goals/:id/search',
    handle((req) => {
      const rawQ = (req.query as Record<string, unknown>).q;
      if (typeof rawQ !== 'string' || rawQ.trim() === '') {
        throw validationFailed([{ field: 'q', rule: 'required', message: 'q 不能为空' }]);
      }
      const q = rawQ.trim();
      if (q.length > 200) {
        throw validationFailed([{ field: 'q', rule: 'max:200', message: 'q 最多 200 个字符' }]);
      }
      return service.searchGoal(req.params.id, {
        q,
        kinds: readSearchKinds(req),
        page: readPositiveInt(req, 'page', 1, 1_000_000),
        pageSize: readPositiveInt(req, 'pageSize', 20, 100),
      });
    })
  );

  r.patch(
    '/api/v1/goals/:id',
    handle((req) => {
      const b = body(req);
      const unknown = Object.keys(b).filter((key) => !PATCH_GOAL_FIELDS.has(key));
      const errors: ValidationFieldError[] = unknown.map((field) => ({
        field,
        rule: 'readonly',
        message: `${field} 不在目标可修改字段白名单（title / pinned / approvalMode / archivedAt / archived_at）内`,
      }));
      if (errors.length) throw validationFailed(errors);

      let title: string | undefined;
      if ('title' in b) {
        if (typeof b.title !== 'string' || b.title.trim() === '') {
          errors.push({ field: 'title', rule: 'required', message: 'title 不能为空' });
        } else if (b.title.trim().length > 200) {
          errors.push({ field: 'title', rule: 'max:200', message: 'title 最多 200 个字符' });
        } else {
          title = b.title.trim();
        }
      }
      const pinned = readBodyBool(b, 'pinned');
      let approvalMode: 'on_request' | 'full_access' | undefined;
      if ('approvalMode' in b) {
        if (!APPROVAL_MODES.includes(b.approvalMode as (typeof APPROVAL_MODES)[number])) {
          errors.push({
            field: 'approvalMode',
            rule: `enum:${APPROVAL_MODES.join('|')}`,
            message: 'approvalMode 只能是 on_request 或 full_access',
          });
        } else {
          approvalMode = b.approvalMode as 'on_request' | 'full_access';
        }
      }
      const archivedAt = readArchivedAt(b);
      if (
        !('title' in b) &&
        !('pinned' in b) &&
        !('approvalMode' in b) &&
        !('archivedAt' in b) &&
        !('archived_at' in b)
      ) {
        errors.push({ field: 'body', rule: 'min:1', message: '至少提供一个可修改字段' });
      }
      if (errors.length) throw validationFailed(errors);

      const patch: PatchGoalInput = {
        title,
        pinned,
        approvalMode,
        archivedAt,
        expectedVersion: readExpectedVersion(req),
      };
      return service.patchGoal(req.params.id, patch);
    })
  );

  return r;
}
