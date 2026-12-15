import {
  INITIAL_PROJECTS,
  INITIAL_CONVERSATIONS,
  INITIAL_TASKS,
  INITIAL_EVIDENCE_FILES,
  INITIAL_RUNS,
  INITIAL_APPROVALS,
  INITIAL_NOTIFICATIONS,
} from '../../src/data/initialData';

/** demo 模式的种子源：纯构造函数，不保存模块级可变状态，也不提供任何变更方法；real 模式绝不引用 */
export function createDemoStore() {
  return {
    projects: [...INITIAL_PROJECTS],
    conversations: [...INITIAL_CONVERSATIONS],
    tasks: [...INITIAL_TASKS],
    evidenceFiles: [...INITIAL_EVIDENCE_FILES],
    runs: [...INITIAL_RUNS],
    approvals: [...INITIAL_APPROVALS],
    notifications: [...INITIAL_NOTIFICATIONS],
  };
}

export type DemoStore = ReturnType<typeof createDemoStore>;
