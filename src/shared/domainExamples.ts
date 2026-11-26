/**
 * 契约示例的编译期校验文件。
 *
 * 本文件不被任何运行时模块引用，只用于 `tsc --noEmit` 验证
 * `BACKEND_API_CONTRACT.md` 中的示例 JSON 能被 `domain.ts` 类型接受。
 */

import { ApiStatusCode } from './apiContracts';
import type {
  ApiResponse,
  EvidenceVerifyResult,
  PaginatedPayload,
  Project,
  StreamEventEnvelope,
  Task,
  TurnStatusEventData,
} from './domain';

/** 抽查接口 1：GET /api/v1/projects */
export const projectsResponseExample = {
  code: ApiStatusCode.OK,
  message: 'OK',
  traceId: 'nx-m9x8a1-7f2c11',
  timestamp: 1760087280000,
  revision: 1025,
  data: {
    items: [
      {
        id: 'proj-cs',
        name: '客服智能平台',
        status: '正常运行',
        branch: 'main',
        commit: 'a1b2c3d',
        candidateBranch: 'work/integration',
        candidateCommit: 'f6e7d8c',
        updatedAt: '2026-10-10 14:28',
        directory: '/workspace/ai-company',
      },
    ],
    total: 1,
    page: 1,
    pageSize: 20,
    hasMore: false,
  },
} satisfies ApiResponse<PaginatedPayload<Project>>;

/** 抽查接口 2：POST /api/v1/tasks */
export const createTaskResponseExample = {
  code: ApiStatusCode.OK,
  message: 'OK',
  traceId: 'nx-m9x8c3-1a2b3c',
  timestamp: 1760087320000,
  revision: 1027,
  data: {
    id: 'task-1760087320000',
    number: '8.',
    title: '补充断网重连自动化回归测试',
    description: '由工作台指派生成: 补充断网重连自动化回归测试',
    status: '进行中',
    ownerId: 'agent-qa',
    ownerName: 'Codex',
    upstreamName: '代码合并 (4.)',
    branch: 'work/integration',
    startedAt: '刚刚',
    duration: '预计 30m',
    progress: 0,
    fileCount: 1,
    primaryFile: '执行计划.md',
    additions: 12,
    deletions: 0,
    latestCommitMsg: '自动创建子研发任务节点',
    latestCommitHash: '99c1d2e',
    latestCommitTime: '刚刚',
    nextStep: '分发代码实现',
    notes: '补充断网重连自动化回归测试',
    dependencies: ['task-4'],
  },
} satisfies ApiResponse<Task>;

/** 抽查接口 3：PATCH /api/v1/evidence/:fileId/verify */
export const verifyEvidenceResponseExample = {
  code: ApiStatusCode.OK,
  message: 'OK',
  traceId: 'nx-m9x8d4-4e5f6a',
  timestamp: 1760087350000,
  revision: 1028,
  data: {
    fileId: 'ev-5',
    status: '已核验',
    note: '技术负责人校验 SHA-256 签名一致',
    verifiedAt: '刚刚',
  },
} satisfies ApiResponse<EvidenceVerifyResult>;

/** 附加校验：SSE 事件信封（mock 中已出现的事件名）。 */
export const turnStatusEventExample = {
  id: '1026',
  revision: 1026,
  event: 'turn.status',
  data: { status: 'running' },
} satisfies StreamEventEnvelope<'turn.status', TurnStatusEventData>;
