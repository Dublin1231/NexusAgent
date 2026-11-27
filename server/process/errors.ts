/** 能力门禁：processTreeKill=unverified（架构 §7.1 / 42230）。 */
export class ProcessTreeUnverifiedError extends Error {
  readonly code = 42230;
  readonly processTreeKill = 'unverified';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ProcessTreeUnverifiedError';
  }
}

/** src/shared/apiContracts 目前没有 42230，业务码由本错误对象携带。 */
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
