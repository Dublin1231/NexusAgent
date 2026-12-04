import type { AgentTaskInput } from '../agents/types';
import type { SqlDatabase } from '../db/driver';

export interface ExecutorRow {
  id: string;
  provider_id: string;
  vendor_id: string | null;
  permission: AgentTaskInput['permission'];
  archived_at: string | null;
}

export interface ExecutorResolutionIssue {
  reason: 'executor_disabled';
  message: string;
  details?: Record<string, unknown>;
}

export interface ExecutorResolution {
  executor: ExecutorRow | null;
  providerId: string | null;
  issue: ExecutorResolutionIssue | null;
}

const PROVIDER_ALIASES: Record<string, string> = {
  codex: 'codex-cli',
  'codex-cli': 'codex-cli',
  claude: 'claude-code',
  'claude-code': 'claude-code',
  fake: 'fake',
};

export function providerToAdapter(providerId: string | null | undefined): string | null {
  if (!providerId) return null;
  return PROVIDER_ALIASES[providerId.trim()] ?? null;
}

/**
 * 解析任务绑定的执行者。owner_id 既可能是 executors.id，也可能是人工指派/模型来源别名；
 * 只有命中 executors 或来源别名时才视为派发执行者，其余情况回退目标 provider。
 */
export function resolveExecutor(
  db: SqlDatabase,
  goal: { provider_id?: string | null },
  task: { owner_id?: string | null }
): ExecutorResolution {
  const owner = task.owner_id?.trim() ?? '';
  if (!owner) {
    return { executor: null, providerId: goal.provider_id || null, issue: null };
  }
  const executor = db
    .prepare('SELECT id, provider_id, vendor_id, permission, archived_at FROM executors WHERE id = ?')
    .get<ExecutorRow>(owner);
  if (executor) {
    if (executor.archived_at) {
      return {
        executor,
        providerId: executor.provider_id,
        issue: {
          reason: 'executor_disabled',
          message: `执行者 ${owner} 已归档，不能派发`,
          details: { executorId: owner },
        },
      };
    }
    return { executor, providerId: executor.provider_id, issue: null };
  }
  if (/^exec[-_]/i.test(owner)) {
    return {
      executor: null,
      providerId: null,
      issue: {
        reason: 'executor_disabled',
        message: `任务绑定的执行者不存在：${owner}`,
        details: { executorId: owner },
      },
    };
  }
  // owner_id 也用于人工指派，只有匹配模型来源别名时才当作派发执行者
  if (providerToAdapter(owner)) {
    return { executor: null, providerId: owner, issue: null };
  }
  return { executor: null, providerId: goal.provider_id || null, issue: null };
}
