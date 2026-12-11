/**
 * real 模式前端数据接入兼容层：
 * 具体实现按业务域拆分在 `./api/*` 与 `./sseClient`，本文件保持原有导出接口不变。
 */
export type { DataMode, RealApiError } from './api/http';
export { readDataMode } from './api/http';
export { normalizeTask } from './api/tasksApi';
export type {
  TaskCommitDto,
  TaskCommitsResult,
  TaskDeliverableDto,
  TaskDeliverablesQuery,
  TaskDeliverablesResult,
  TaskDetailDto,
  TaskStateAction,
} from './api/tasksApi';
export { normalizeEvidence } from './api/evidenceApi';
export type { RealSnapshot } from './api/bootstrapApi';
export type { BudgetStatusDto } from './api/budgetApi';
export type { CreateModelVendorInput, CreateExecutorInput } from './api/settingsApi';
export type {
  RunCapabilitiesDto,
  RunEventDto,
  RunListItemDto,
  RunListQuery,
  RunListResult,
  RunLogChunkDto,
  RunStepItemDto,
  RunStepsResult,
} from './api/runsApi';
export { STREAM_EVENT_TYPES, subscribeRealEvents, sseClient, createSseClient } from './sseClient';

import { bootstrapApi } from './api/bootstrapApi';
import { goalsApi } from './api/goalsApi';
import { tasksApi } from './api/tasksApi';
import { approvalsApi } from './api/approvalsApi';
import { evidenceApi } from './api/evidenceApi';
import { budgetApi } from './api/budgetApi';
import { settingsApi } from './api/settingsApi';
import { runsApi } from './api/runsApi';

export const realApi = {
  ...bootstrapApi,
  ...goalsApi,
  ...tasksApi,
  ...approvalsApi,
  ...evidenceApi,
  ...budgetApi,
  ...settingsApi,
  ...runsApi,
};
