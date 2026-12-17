import fs from 'node:fs';
import path from 'node:path';
import {
  AgentAdapterError,
  type AgentAdapter,
  type AgentCapabilities,
  type AgentDetectResult,
  type AgentEvent,
  type AgentSession,
  type AgentStartOptions,
  type CapabilityVerificationEntry,
  type PermissionDecision,
  type PermissionRequest,
  type SessionHooks,
  type StopReason,
} from './types';
import { assertPathInsideRoot } from '../worktree/naming';

export interface FakeClock {
  now(): number;
  nowIso(): string;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

interface PendingTimer {
  wakeAt: number;
  resolve: () => void;
  reject: (err: Error) => void;
  cleanup?: () => void;
}

function createAbortError(message = 'Aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

/**
 * 可注入假时钟：支持毫秒推进与可中断睡眠，测试时无需等待真实时间。
 */
export class ManualFakeClock implements FakeClock {
  private currentMs: number;
  private waiters: PendingTimer[] = [];

  constructor(initialIso = '2026-11-28T00:00:00.000Z') {
    const parsed = Date.parse(initialIso);
    if (!Number.isFinite(parsed)) {
      throw new Error(`无效的初始时间：${initialIso}`);
    }
    this.currentMs = parsed;
  }

  now(): number {
    return this.currentMs;
  }

  nowIso(): string {
    return new Date(this.currentMs).toISOString();
  }

  get pendingWaiterCount(): number {
    return this.waiters.length;
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(createAbortError());
    }
    if (ms <= 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const entry: PendingTimer = {
        wakeAt: this.currentMs + ms,
        resolve,
        reject,
      };
      if (signal) {
        const onAbort = () => {
          this.removeWaiter(entry);
          reject(createAbortError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanup = () => signal.removeEventListener('abort', onAbort);
      }
      this.waiters.push(entry);
      this.waiters.sort((a, b) => a.wakeAt - b.wakeAt);
    });
  }

  async advance(ms: number): Promise<void> {
    if (ms < 0 || !Number.isFinite(ms)) {
      throw new Error(`advance 时长必须是非负有限数字：${ms}`);
    }
    const target = this.currentMs + ms;
    while (this.waiters.length > 0 && this.waiters[0].wakeAt <= target) {
      const next = this.waiters.shift()!;
      this.currentMs = next.wakeAt;
      next.cleanup?.();
      next.resolve();
      // 让微任务队列中的 async generator / promise 推进到下一个等待点
      await flushMicrotasks();
    }
    this.currentMs = target;
    await flushMicrotasks();
  }

  private removeWaiter(target: PendingTimer): void {
    const idx = this.waiters.indexOf(target);
    if (idx >= 0) this.waiters.splice(idx, 1);
  }
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

function createSystemClock(clockFn?: () => string): FakeClock {
  return {
    now: () => Date.now(),
    nowIso: () => (clockFn ? clockFn() : new Date().toISOString()),
    sleep: (ms: number, signal?: AbortSignal) => {
      if (signal?.aborted) return Promise.reject(createAbortError());
      if (ms <= 0) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          reject(createAbortError());
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
  };
}

function normalizeClock(clock?: (() => string) | FakeClock): FakeClock {
  if (!clock) return createSystemClock();
  if (typeof clock === 'function') return createSystemClock(clock);
  return clock;
}

/**
 * FakeAgentAdapter：只用于契约测试与 demo（NEXUS_ADAPTER=fake）。不启动任何子进程。
 * 默认输出确定性的事件序列：开始 → 步骤 → 产物 → 存证 → 结束。
 * 内置预设脚本覆盖：default / approval / usage / long-silence / nonzero-exit / force-kill，
 * 也可通过自定义 FakeScript 注入异常序列（乱序、重复结束、未知事件、非 0 退出码）。
 */
export type FakeScript = (task: AgentStartOptions['task']) => Omit<AgentEvent, 'at'>[];

export type FakeScriptPreset =
  | 'default'
  | 'approval'
  | 'usage'
  | 'long-silence'
  | 'nonzero-exit'
  | 'force-kill'
  | 'chat-stream'
  | 'chat-mvp0a';

export interface FakeWorktreeWrite {
  path: string;
  content: string;
}

export interface FakeAgentAdapterOptions {
  script?: FakeScriptPreset | FakeScript;
  stepDelayMs?: number;
  /** chat-stream 预设发出的 item.text.delta 段数，默认 3 */
  chatStreamChunks?: number;
  clock?: (() => string) | FakeClock;
  capabilities?: Partial<AgentCapabilities>;
  onSteer?: (text: string) => void;
  /** 可选的 worktree 写入动作；目标必须是 session workdir 内的相对路径 */
  worktreeWrite?: FakeWorktreeWrite;
  /** 按 turn 序号循环取用的写入动作；优先于 worktreeWrite */
  worktreeWrites?: FakeWorktreeWrite[];
  /** 测试钩子：有 resumeSessionRef 时模拟续接失败 */
  failResume?: boolean | string;
  /** 测试钩子：多个适配器实例共享 turn 计数 */
  turnCounts?: Map<string, number>;
  /** long-silence 脚本的无输出静默时长（ms），默认 240_000（4 分钟） */
  silentDelayMs?: number;
  /** nonzero-exit 脚本的退出码，默认 2 */
  exitCode?: number;
  /** force-kill 脚本强杀后报告的 leaked pid 列表，默认 [] */
  leakedPidsOnForceKill?: number[];
  /** 可选覆盖 session pid / sessionRef */
  pid?: number | null;
  sessionRef?: string | null;
  /** 测试钩子：记录 createSession 收到的子进程 env；未设置时零行为变化 */
  onSessionEnv?: (env: Record<string, string>) => void;
}

export const DEFAULT_FAKE_SCRIPT: FakeScript = (task) => [
  { sequence: 1, type: 'turn.status', payload: { status: 'started' } },
  { sequence: 2, type: 'item.text.delta', payload: { channel: 'assistant', text: `分析任务：${task.prompt.slice(0, 40)}` } },
  {
    sequence: 3,
    type: 'item.completed',
    payload: { itemId: 'item-1', kind: 'message', title: '步骤完成', summary: '步骤完成' },
  },
  {
    sequence: 4,
    type: 'artifact.created',
    payload: {
      name: 'fake-output.patch',
      kind: 'diff',
      content: `--- a/README.md\n+++ b/README.md\n@@\n+fake change for ${task.taskId}\n`,
    },
  },
  {
    sequence: 5,
    type: 'evidence.created',
    payload: {
      name: 'fake-test-log.txt',
      type: '测试日志',
      content: `fake run for ${task.taskId}: 3 passed, 0 failed\n`,
    },
  },
  { sequence: 6, type: 'turn.status', payload: { status: 'completed', exitCode: 0 } },
];

const DEFAULT_FAKE_CAPABILITIES: AgentCapabilities = {
  headless: true,
  customGateway: false,
  structuredEvents: true,
  approvalControl: true,
  loginDetection: false,
  worktreeCompatible: false,
  processTreeKill: false,
  steer: false,
  usage: true,
  resume: false,
};

interface PendingPermissionEntry {
  resolve: (decision: PermissionDecision) => void;
  reject: (err: Error) => void;
}

export class FakeAgentSession implements AgentSession {
  readonly pid: number | null;
  readonly sessionRef: string | null;

  private readonly clock: FakeClock;
  private readonly capabilities: AgentCapabilities;
  private readonly hooks: SessionHooks;
  private readonly task: AgentStartOptions['task'];
  private readonly opts: FakeAgentAdapterOptions;
  private readonly turnNumber: number;

  private eventsConsumed = false;
  private streamDone = false;
  private interruptRequested = false;
  private forceKilledState = false;
  private stopReasonValue: StopReason | null = null;
  private interruptCount = 0;

  private readonly abortController = new AbortController();
  private readonly streamDoneListeners: Array<() => void> = [];
  private readonly pendingPermissions = new Map<string, PendingPermissionEntry>();

  constructor(
    createOpts: AgentStartOptions & { hooks: SessionHooks },
    adapterOpts: FakeAgentAdapterOptions,
    capabilities: AgentCapabilities,
    sessionRef: string | null,
    turnNumber: number
  ) {
    this.task = createOpts.task;
    this.hooks = createOpts.hooks;
    this.opts = adapterOpts;
    this.capabilities = capabilities;
    this.clock = normalizeClock(adapterOpts.clock);
    this.pid = adapterOpts.pid === undefined ? null : adapterOpts.pid;
    this.sessionRef = sessionRef;
    this.turnNumber = turnNumber;
  }

  get interruptCalls(): number {
    return this.interruptCount;
  }

  get isForceKilled(): boolean {
    return this.forceKilledState;
  }

  get stopReason(): StopReason | null {
    return this.stopReasonValue;
  }

  /**
   * 显式回传审批决定（也可直接通过 SessionHooks.onPermissionRequest 的返回值回传）。
   */
  async respondPermission(callId: string, decision: PermissionDecision): Promise<void> {
    const entry = this.pendingPermissions.get(callId);
    if (!entry) {
      throw new AgentAdapterError('AGENT_START_FAILED', `未找到挂起的审批请求：${callId}`);
    }
    this.pendingPermissions.delete(callId);
    entry.resolve(decision);
  }

  private markStreamDone(): void {
    if (this.streamDone) return;
    this.streamDone = true;
    for (const [callId, entry] of this.pendingPermissions) {
      this.pendingPermissions.delete(callId);
      entry.reject(createAbortError('会话已结束'));
    }
    while (this.streamDoneListeners.length > 0) {
      this.streamDoneListeners.shift()!();
    }
  }

  private waitForStreamDone(timeoutMs: number): Promise<boolean> {
    if (this.streamDone) return Promise.resolve(true);
    if (timeoutMs <= 0) return Promise.resolve(this.streamDone);
    const doneAbort = new AbortController();
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const onDone = () => {
        if (settled) return;
        settled = true;
        doneAbort.abort();
        resolve(true);
      };
      this.streamDoneListeners.push(onDone);
      this.clock
        .sleep(timeoutMs, doneAbort.signal)
        .then(() => {
          if (settled) return;
          settled = true;
          const idx = this.streamDoneListeners.indexOf(onDone);
          if (idx >= 0) this.streamDoneListeners.splice(idx, 1);
          resolve(this.streamDone);
        })
        .catch(() => {
          // doneAbort triggered when stream finished early
        });
    });
  }

  private async maybeStepDelay(): Promise<boolean> {
    if (!this.opts.stepDelayMs || this.opts.stepDelayMs <= 0) return !this.shouldAbortStream();
    try {
      await this.clock.sleep(this.opts.stepDelayMs, this.abortController.signal);
      return !this.shouldAbortStream();
    } catch {
      return false;
    }
  }

  private shouldAbortStream(): boolean {
    if (this.forceKilledState) return true;
    return this.interruptRequested && this.opts.script !== 'force-kill';
  }

  private makeEvent(sequence: number, type: string, payload: Record<string, unknown>): AgentEvent {
    return { sequence, type, at: this.clock.nowIso(), payload };
  }

  private writeWorktreeFile(): string | null {
    const writes = this.opts.worktreeWrites;
    const spec =
      writes && writes.length > 0
        ? writes[(this.turnNumber - 1) % writes.length]
        : this.opts.worktreeWrite;
    if (!spec) return null;
    const relativePath = spec.path;
    if (!relativePath || relativePath.includes('\0')) {
      return 'worktreeWrite.path 非法或为空';
    }
    if (path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) {
      return `worktreeWrite 拒绝绝对路径：${relativePath}`;
    }
    if (relativePath.split(/[\\/]+/).some((segment) => segment === '..')) {
      return `worktreeWrite 拒绝 .. 路径穿越：${relativePath}`;
    }

    try {
      const target = assertPathInsideRoot(path.resolve(this.task.workdir, relativePath), this.task.workdir);
      const realWorktree = fs.realpathSync(this.task.workdir);
      let cursor = path.resolve(this.task.workdir);
      for (const segment of relativePath.split(/[\\/]+/).filter((part) => part && part !== '.')) {
        cursor = path.join(cursor, segment);
        let stat: fs.Stats;
        try {
          stat = fs.lstatSync(cursor);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') break;
          throw err;
        }
        if (stat.isSymbolicLink()) {
          const realCursor = fs.realpathSync(cursor);
          const relativeToRoot = path.relative(realWorktree, realCursor);
          if (
            relativeToRoot === '..' ||
            relativeToRoot.startsWith(`..${path.sep}`) ||
            path.isAbsolute(relativeToRoot)
          ) {
            throw new Error(`worktree 路径越出根目录：${cursor}`);
          }
        }
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, spec.content, 'utf8');
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  /**
   * chat-mvp0a：MVP-0a 验收脚本。
   * turn 1 只流式输出文字；turn 2 先请求审批，批准后继续输出文字并产生 usage。
   * 不在既有预设里复用，避免改变 chat-stream / approval 的既有行为。
   */
  private async *chatMvp0aFlow(): AsyncGenerator<AgentEvent> {
    let seq = 1;
    const step = async (): Promise<boolean> => {
      if (this.shouldAbortStream()) return false;
      if (!(await this.maybeStepDelay())) return false;
      return !this.shouldAbortStream();
    };

    yield this.makeEvent(seq++, 'turn.status', { status: 'started' });
    if (!(await step())) return;

    if (this.turnNumber === 1) {
      const chunkCount = 3;
      for (let chunk = 1; chunk <= chunkCount; chunk += 1) {
        yield this.makeEvent(seq++, 'item.text.delta', {
          channel: 'assistant',
          text: `turn 1 · chunk ${chunk}/${chunkCount}`,
        });
        if (!(await step())) return;
      }
      yield this.makeEvent(seq++, 'item.completed', {
        itemId: 'item-chat-mvp0a-1',
        kind: 'message',
        title: 'turn 1 完成',
        summary: 'turn 1 完成',
        status: 'completed',
      });
      if (!(await step())) return;
      yield this.makeEvent(seq++, 'turn.status', { status: 'completed', exitCode: 0 });
      return;
    }

    yield this.makeEvent(seq++, 'item.started', {
      itemId: 'item-chat-mvp0a-approval',
      kind: 'command',
      title: '执行需要审批的命令',
      detail: { command: 'rm -rf dist' },
    });
    if (!(await step())) return;
    const req: PermissionRequest = {
      callId: 'call-chat-mvp0a-approval',
      tool: 'Bash',
      command: 'rm -rf dist',
      paths: ['dist'],
      raw: { source: 'chat-mvp0a', taskId: this.task.taskId },
    };
    yield this.makeEvent(seq++, 'permission.requested', {
      callId: req.callId,
      tool: req.tool,
      command: req.command,
      paths: req.paths,
      raw: req.raw,
    });

    let decision: PermissionDecision;
    try {
      decision = await this.awaitPermission(req);
    } catch {
      return;
    }
    if (this.shouldAbortStream()) return;

    if (decision.behavior !== 'allow') {
      yield this.makeEvent(seq++, 'permission.resolved', {
        callId: req.callId,
        decision: 'deny',
        message: decision.message,
        interrupt: Boolean(decision.interrupt),
      });
      yield this.makeEvent(seq++, 'item.completed', {
        itemId: 'item-chat-mvp0a-approval',
        kind: 'command',
        title: '执行需要审批的命令',
        status: 'failed',
        detail: { denied: true, message: decision.message },
      });
      yield this.makeEvent(seq++, 'turn.status', {
        status: 'failed',
        exitCode: 1,
        message: decision.message,
      });
      return;
    }

    yield this.makeEvent(seq++, 'permission.resolved', {
      callId: req.callId,
      decision: 'allow',
    });
    if (!(await step())) return;
    yield this.makeEvent(seq++, 'item.completed', {
      itemId: 'item-chat-mvp0a-approval',
      kind: 'command',
      title: '执行需要审批的命令',
      status: 'completed',
      detail: { exitCode: 0 },
    });
    if (!(await step())) return;
    yield this.makeEvent(seq++, 'item.text.delta', {
      channel: 'assistant',
      text: 'turn 2 · chunk 1/2',
    });
    if (!(await step())) return;
    yield this.makeEvent(seq++, 'usage.delta', {
      model: 'gpt-5.3-codex',
      inputTokens: 1200,
      cachedInputTokens: 300,
      outputTokens: 150,
      source: 'agent_event',
    });
    if (!(await step())) return;
    yield this.makeEvent(seq++, 'item.text.delta', {
      channel: 'assistant',
      text: 'turn 2 · chunk 2/2',
    });
    if (!(await step())) return;
    yield this.makeEvent(seq++, 'usage.delta', {
      model: 'gpt-5.3-codex',
      inputTokens: 400,
      cachedInputTokens: 200,
      outputTokens: 320,
      source: 'agent_event',
      isFinalAdjustment: true,
    });
    if (!(await step())) return;
    yield this.makeEvent(seq++, 'item.completed', {
      itemId: 'item-chat-mvp0a-2',
      kind: 'message',
      title: 'turn 2 完成',
      summary: 'turn 2 完成',
      status: 'completed',
    });
    if (!(await step())) return;
    yield this.makeEvent(seq++, 'turn.status', { status: 'completed', exitCode: 0 });
  }

  private awaitPermission(req: PermissionRequest): Promise<PermissionDecision> {
    const manualPromise = new Promise<PermissionDecision>((resolve, reject) => {
      this.pendingPermissions.set(req.callId, { resolve, reject });
      const onAbort = () => {
        if (this.pendingPermissions.delete(req.callId)) {
          reject(createAbortError('审批等待已中断'));
        }
      };
      if (this.abortController.signal.aborted && this.shouldAbortStream()) {
        onAbort();
        return;
      }
      this.abortController.signal.addEventListener(
        'abort',
        () => {
          if (this.shouldAbortStream()) onAbort();
        },
        { once: true }
      );
    });
    const hookPromise = Promise.resolve()
      .then(() => this.hooks.onPermissionRequest(req))
      .finally(() => {
        this.pendingPermissions.delete(req.callId);
      });
    return Promise.race([hookPromise, manualPromise]);
  }

  async *events(): AsyncIterable<AgentEvent> {
    if (this.eventsConsumed) {
      throw new AgentAdapterError('AGENT_START_FAILED', 'AgentSession 事件流只能消费一次');
    }
    this.eventsConsumed = true;
    try {
      const worktreeError = this.writeWorktreeFile();
      if (worktreeError) {
        yield this.makeEvent(1, 'item.completed', {
          itemId: 'item-worktree-write',
          kind: 'file_change',
          title: '写入 worktree 文件',
          status: 'failed',
          detail: { error: worktreeError },
        });
        yield this.makeEvent(2, 'turn.status', { status: 'failed', exitCode: 1, message: worktreeError });
        return;
      }

      const script = this.opts.script ?? 'default';
      if (typeof script === 'function') {
        for (const ev of script(this.task)) {
          if (this.shouldAbortStream()) return;
          if (!(await this.maybeStepDelay())) return;
          if (this.shouldAbortStream()) return;
          yield { ...ev, at: this.clock.nowIso() };
        }
        return;
      }

      switch (script) {
        case 'chat-stream': {
          const configuredChunks = this.opts.chatStreamChunks ?? 3;
          const chunkCount = Number.isFinite(configuredChunks) ? Math.max(0, Math.trunc(configuredChunks)) : 3;
          const items: Omit<AgentEvent, 'at'>[] = [
            { sequence: 1, type: 'turn.status', payload: { status: 'started' } },
          ];
          for (let chunk = 1; chunk <= chunkCount; chunk += 1) {
            items.push({
              sequence: items.length + 1,
              type: 'item.text.delta',
              payload: {
                channel: 'assistant',
                text: `turn ${this.turnNumber} · chunk ${chunk}/${chunkCount}`,
              },
            });
          }
          items.push({
            sequence: items.length + 1,
            type: 'item.completed',
            payload: {
              itemId: 'item-chat-stream',
              kind: 'message',
              title: `turn ${this.turnNumber} 完成`,
              summary: `turn ${this.turnNumber} 完成`,
              status: 'completed',
            },
          });
          items.push({
            sequence: items.length + 1,
            type: 'turn.status',
            payload: { status: 'completed', exitCode: 0 },
          });
          for (const ev of items) {
            if (this.shouldAbortStream()) return;
            if (!(await this.maybeStepDelay())) return;
            if (this.shouldAbortStream()) return;
            yield { ...ev, at: this.clock.nowIso() };
          }
          return;
        }
        case 'chat-mvp0a': {
          for await (const ev of this.chatMvp0aFlow()) {
            yield ev;
          }
          return;
        }
        case 'default': {
          for (const ev of DEFAULT_FAKE_SCRIPT(this.task)) {
            if (this.shouldAbortStream()) return;
            if (!(await this.maybeStepDelay())) return;
            if (this.shouldAbortStream()) return;
            yield { ...ev, at: this.clock.nowIso() };
          }
          return;
        }
        case 'approval': {
          let seq = 1;
          yield this.makeEvent(seq++, 'turn.status', { status: 'started' });
          if (!(await this.maybeStepDelay())) return;
          yield this.makeEvent(seq++, 'item.started', {
            itemId: 'item-approval-1',
            kind: 'command',
            title: '执行需要审批的命令',
            detail: { command: 'rm -rf dist' },
          });
          if (!(await this.maybeStepDelay())) return;
          const req: PermissionRequest = {
            callId: 'call-approval-1',
            tool: 'Bash',
            command: 'rm -rf dist',
            paths: ['dist'],
            raw: { source: 'fake', taskId: this.task.taskId },
          };
          yield this.makeEvent(seq++, 'permission.requested', {
            callId: req.callId,
            tool: req.tool,
            command: req.command,
            paths: req.paths,
            raw: req.raw,
          });

          let decision: PermissionDecision;
          try {
            decision = await this.awaitPermission(req);
          } catch {
            return;
          }
          if (this.shouldAbortStream()) return;

          if (decision.behavior === 'allow') {
            yield this.makeEvent(seq++, 'permission.resolved', {
              callId: req.callId,
              decision: 'allow',
            });
            yield this.makeEvent(seq++, 'item.completed', {
              itemId: 'item-approval-1',
              kind: 'command',
              title: '执行需要审批的命令',
              status: 'completed',
              detail: { exitCode: 0 },
            });
            yield this.makeEvent(seq++, 'turn.status', { status: 'completed', exitCode: 0 });
            return;
          }

          yield this.makeEvent(seq++, 'permission.resolved', {
            callId: req.callId,
            decision: 'deny',
            message: decision.message,
            interrupt: Boolean(decision.interrupt),
          });
          yield this.makeEvent(seq++, 'item.completed', {
            itemId: 'item-approval-1',
            kind: 'command',
            title: '执行需要审批的命令',
            status: 'failed',
            detail: { denied: true, message: decision.message },
          });
          if (decision.interrupt) {
            yield this.makeEvent(seq++, 'turn.status', {
              status: 'failed',
              exitCode: 1,
              message: decision.message,
            });
          } else {
            yield this.makeEvent(seq++, 'item.text.delta', {
              channel: 'assistant',
              text: `已按审批意见调整：${decision.message}`,
            });
            yield this.makeEvent(seq++, 'turn.status', { status: 'completed', exitCode: 0 });
          }
          return;
        }
        case 'usage': {
          const model = this.task.model ?? 'fake-model-v1';
          const items: Omit<AgentEvent, 'at'>[] = [
            { sequence: 1, type: 'turn.status', payload: { status: 'started' } },
            { sequence: 2, type: 'item.started', payload: { itemId: 'item-u1', kind: 'tool', title: '分析上下文' } },
            {
              sequence: 3,
              type: 'usage.delta',
              payload: { model, inputTokens: 1200, cachedInputTokens: 300, outputTokens: 150, source: 'agent_event' },
            },
            { sequence: 4, type: 'item.completed', payload: { itemId: 'item-u1', kind: 'tool', title: '分析上下文', status: 'completed' } },
            { sequence: 5, type: 'item.text.delta', payload: { channel: 'assistant', text: '正在生成修改...' } },
            {
              sequence: 6,
              type: 'usage.delta',
              payload: { model, inputTokens: 400, cachedInputTokens: 200, outputTokens: 320, source: 'agent_event' },
            },
            {
              sequence: 7,
              type: 'usage.delta',
              payload: { model, inputTokens: 100, cachedInputTokens: 0, outputTokens: 80, source: 'agent_event', isFinalAdjustment: true },
            },
            { sequence: 8, type: 'turn.status', payload: { status: 'completed', exitCode: 0 } },
          ];
          for (const ev of items) {
            if (this.shouldAbortStream()) return;
            if (!(await this.maybeStepDelay())) return;
            if (this.shouldAbortStream()) return;
            yield { ...ev, at: this.clock.nowIso() };
          }
          return;
        }
        case 'long-silence': {
          const silentDelayMs = this.opts.silentDelayMs ?? 240_000;
          yield this.makeEvent(1, 'turn.status', { status: 'started' });
          yield this.makeEvent(2, 'item.text.delta', { channel: 'assistant', text: '进入长耗时静默阶段...' });
          try {
            await this.clock.sleep(silentDelayMs, this.abortController.signal);
          } catch {
            return;
          }
          if (this.shouldAbortStream()) return;
          yield this.makeEvent(3, 'heartbeat', { silentMs: silentDelayMs, message: '静默阶段结束恢复输出' });
          yield this.makeEvent(4, 'item.text.delta', { channel: 'assistant', text: '恢复输出并完成' });
          yield this.makeEvent(5, 'turn.status', { status: 'completed', exitCode: 0 });
          return;
        }
        case 'nonzero-exit': {
          const exitCode = this.opts.exitCode ?? 2;
          const items: Omit<AgentEvent, 'at'>[] = [
            { sequence: 1, type: 'turn.status', payload: { status: 'started' } },
            { sequence: 2, type: 'item.started', payload: { itemId: 'item-fail-1', kind: 'command', title: '执行测试命令' } },
            { sequence: 3, type: 'item.text.delta', payload: { channel: 'assistant', text: '命令返回非 0 退出码' } },
            {
              sequence: 4,
              type: 'item.completed',
              payload: { itemId: 'item-fail-1', kind: 'command', title: '执行测试命令', status: 'failed', detail: { exitCode } },
            },
            { sequence: 5, type: 'turn.status', payload: { status: 'failed', exitCode, message: `子进程退出码 ${exitCode}` } },
          ];
          for (const ev of items) {
            if (this.shouldAbortStream()) return;
            if (!(await this.maybeStepDelay())) return;
            if (this.shouldAbortStream()) return;
            yield { ...ev, at: this.clock.nowIso() };
          }
          return;
        }
        case 'force-kill': {
          yield this.makeEvent(1, 'turn.status', { status: 'started' });
          yield this.makeEvent(2, 'item.started', {
            itemId: 'item-hang-1',
            kind: 'command',
            title: '无响应挂起命令（忽略 interrupt）',
          });
          // 刻意忽略 interrupt()，只能由上层调用 stop(..., graceMs) 强杀中止
          await new Promise<void>((resolve) => {
            if (this.forceKilledState) {
              resolve();
              return;
            }
            const onForceKill = () => resolve();
            this.abortController.signal.addEventListener('abort', onForceKill, { once: true });
          });
          return;
        }
      }
    } finally {
      this.markStreamDone();
    }
  }

  async steer(text: string): Promise<void> {
    if (!this.capabilities.steer) {
      throw new AgentAdapterError('AGENT_UNSUPPORTED', 'FakeAgentAdapter 不支持 steer');
    }
    this.opts.onSteer?.(text);
  }

  async interrupt(): Promise<void> {
    this.interruptCount += 1;
    if (this.opts.script === 'force-kill') {
      // 模拟忽略协议层中断的进程：不置中断退出标记、不中止事件流
      return;
    }
    this.interruptRequested = true;
    this.abortController.abort();
  }

  async stop(reason: StopReason, graceMs: number): Promise<{ leaked: number[] }> {
    this.stopReasonValue = reason;
    await this.interrupt();
    const exitedWithinGrace = await this.waitForStreamDone(graceMs);
    if (!exitedWithinGrace && !this.streamDone) {
      this.forceKilledState = true;
      this.abortController.abort();
      await flushMicrotasks();
      this.markStreamDone();
      return { leaked: [...(this.opts.leakedPidsOnForceKill ?? [])] };
    }
    return { leaked: [] };
  }
}

export class FakeAgentAdapter implements AgentAdapter {
  readonly id = 'fake' as const;
  readonly displayName = 'Fake Agent（测试用）';
  readonly capabilities: AgentCapabilities;

  private sessionSeq = 0;
  private readonly turnCounts: Map<string, number>;

  constructor(private readonly opts: FakeAgentAdapterOptions = {}) {
    this.capabilities = { ...DEFAULT_FAKE_CAPABILITIES, ...opts.capabilities };
    this.turnCounts = opts.turnCounts ?? new Map<string, number>();
  }

  capabilityStatus(): Record<keyof AgentCapabilities, CapabilityVerificationEntry> {
    const out = {} as Record<keyof AgentCapabilities, CapabilityVerificationEntry>;
    for (const key of Object.keys(this.capabilities) as Array<keyof AgentCapabilities>) {
      out[key] = this.capabilities[key]
        ? { status: 'verified', evidence: 'FAKE_ADAPTER' }
        : { status: 'unverified', note: 'FakeAgentAdapter 默认未开启该能力' };
    }
    return out;
  }

  async detect(_opts?: { timeoutMs?: number }): Promise<AgentDetectResult> {
    return { installed: true, loginState: 'unknown', detail: '测试替身，不代表任何真实 Agent' };
  }

  async createSession(opts: AgentStartOptions & { hooks: SessionHooks }): Promise<FakeAgentSession> {
    if (opts.resumeSessionRef && this.opts.failResume) {
      const message =
        typeof this.opts.failResume === 'string'
          ? this.opts.failResume
          : `fake resume failed: ${opts.resumeSessionRef}`;
      throw new AgentAdapterError('AGENT_START_FAILED', message);
    }
    this.sessionSeq += 1;
    this.opts.onSessionEnv?.({ ...(opts.env ?? {}) });
    const sessionRef =
      this.opts.sessionRef !== undefined
        ? this.opts.sessionRef
        : opts.resumeSessionRef ?? `fake-session-${this.sessionSeq}`;
    const turnNumber =
      sessionRef === null ? 1 : (this.turnCounts.get(sessionRef) ?? 0) + 1;
    if (sessionRef !== null) this.turnCounts.set(sessionRef, turnNumber);
    return new FakeAgentSession(opts, this.opts, this.capabilities, sessionRef, turnNumber);
  }
}
