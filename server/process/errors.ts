/**
 * 进程树隔离无法确认时 fail-closed，返回 42230。
 *
 * 本类当前用于 procguard / Job 校验失败，以及启动或校验超时；
 * 能力门禁未通过时由 CodexCapabilityGateError 携带同一业务码，不经过本类。
 * src/shared/apiContracts 已定义 CAPABILITY_GATE_FAILED = 42230。
 *
 * processTreeKill 字段是历史保留的固定标记，不代表 capabilities.json 里的能力状态。
 */
export class ProcessTreeUnverifiedError extends Error {
  readonly code = 42230;
  readonly processTreeKill = 'unverified';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ProcessTreeUnverifiedError';
  }
}

/** 本地可执行文件解析失败；不携带 42230，由适配器映射为启动失败或未安装。 */
export class ExecutableResolutionError extends Error {
  readonly code = 'EXECUTABLE_NOT_RESOLVED';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ExecutableResolutionError';
  }
}

export class AgentProcessTreeLeakError extends Error {
  readonly code = 'AGENT_PROCESS_TREE_LEAK';

  constructor(
    public readonly leftoverPids: number[],
    message = `进程树终止后仍有残留进程：${leftoverPids.join(', ')}`
  ) {
    super(message);
    this.name = 'AgentProcessTreeLeakError';
  }
}
