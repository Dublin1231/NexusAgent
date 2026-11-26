import {
  INITIAL_PROJECTS,
  INITIAL_CONVERSATIONS,
  INITIAL_TASKS,
  INITIAL_EVIDENCE_FILES,
  INITIAL_RUNS,
  INITIAL_WORKFLOWS,
  INITIAL_AGENTS,
  INITIAL_APPROVALS,
  INITIAL_NOTIFICATIONS,
} from '../../src/data/initialData';

/** demo 模式的内存种子数据（与迁移前 server.ts 的 store 相同）；real 模式绝不引用 */
export function createDemoStore() {
  return {
    projects: [...INITIAL_PROJECTS],
    conversations: [...INITIAL_CONVERSATIONS],
    tasks: [...INITIAL_TASKS],
    evidenceFiles: [...INITIAL_EVIDENCE_FILES],
    runs: [...INITIAL_RUNS],
    workflows: [...INITIAL_WORKFLOWS],
    agents: [...INITIAL_AGENTS],
    approvals: [...INITIAL_APPROVALS],
    notifications: [...INITIAL_NOTIFICATIONS],
  };
}

export type DemoStore = ReturnType<typeof createDemoStore>;
