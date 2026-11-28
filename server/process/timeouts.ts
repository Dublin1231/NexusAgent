export type TimeoutClass = 'chat' | 'coding' | 'long';

export const MINUTE_MS = 60_000;

/**
 * 分级运行超时默认阈值（架构 §7.2）：
 * - chat: 5 分钟
 * - coding: 30 分钟
 * - long: 120 分钟
 */
export const DEFAULT_RUN_TIMEOUTS_MS: Readonly<Record<TimeoutClass, number>> = Object.freeze({
  chat: 5 * MINUTE_MS,
  coding: 30 * MINUTE_MS,
  long: 120 * MINUTE_MS,
});

/** 心跳无输出首次提示阈值（架构 §7.2：3 分钟无输出，只提示不终止）。 */
export const DEFAULT_HEARTBEAT_IDLE_MS = 3 * MINUTE_MS;

/** 持续无输出时的递增提示步长（1 分钟）。 */
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 1 * MINUTE_MS;

export type TimerHandle = ReturnType<typeof setTimeout>;
export type TimerSetTimeout = (fn: () => void, ms: number) => TimerHandle;
export type TimerClearTimeout = (id: TimerHandle) => void;

export interface HeartbeatNotice {
  runId: string;
  silentMinutes: number;
  silentMs: number;
  lastOutputAt: number;
  lastOutputAtIso: string;
  message: string;
}

export interface RunTimeoutOptions {
  runId: string;
  timeoutClass?: TimeoutClass;
  /** 按类别覆盖默认阈值（毫秒），与 BackendSettings.runTimeoutsMs 对齐。 */
  timeoutsMs?: Partial<Record<TimeoutClass, number>>;
  /** 直接覆盖本次运行的超时阈值（毫秒），优先级高于 timeoutsMs[timeoutClass]。 */
  timeoutMs?: number;
  /** 无输出首次提示阈值（毫秒），默认 3 分钟。 */
  heartbeatIdleMs?: number;
  /** 持续无输出递增提示间隔（毫秒），默认 1 分钟。 */
  heartbeatIntervalMs?: number;
  /** 超时回调：仅通知调用方执行优雅停止与后续回收，本模块不操作进程。 */
  onTimeout: (runId: string, reason: string) => void;
  /** 无输出心跳提示回调：只提示「已 n 分钟无输出」，不终止运行。 */
  onHeartbeatNotice?: (notice: HeartbeatNotice) => void;
  /** 是否在创建时立即进入首个 turn 计时（默认 true）。 */
  autoStart?: boolean;
  /** 可注入时钟（毫秒时间戳）。 */
  now?: () => number;
  /** 可注入 setTimeout。 */
  setTimeoutFn?: TimerSetTimeout;
  /** 可注入 clearTimeout。 */
  clearTimeoutFn?: TimerClearTimeout;
}

export interface RunTimeoutSnapshot {
  runId: string;
  timeoutClass: TimeoutClass;
  timeoutMs: number;
  startedAt: number | null;
  lastOutputAt: number | null;
  lastOutputAtIso: string | null;
  elapsedMs: number;
  pausedMs: number;
  remainingMs: number;
  silentMs: number;
  inTurn: boolean;
  paused: boolean;
  timedOut: boolean;
  disposed: boolean;
}

function assertPositiveFiniteMs(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} 必须是大于 0 的有限毫秒数，收到：${value}`);
  }
  return value;
}

function formatTimeoutDuration(ms: number): string {
  if (ms % MINUTE_MS === 0) {
    return `${ms / MINUTE_MS} 分钟`;
  }
  return `${ms}ms`;
}

/**
 * 纯内存运行超时与无输出心跳计时器（BE-306）：
 * - 分级超时：chat 5 分钟 / coding 30 分钟 / long 120 分钟（常量可覆盖）；
 * - 扣除「待人工干预」累计时长（paused_ms），pause()/resume() 幂等；
 * - 计时口径：turnEnded() 立即停止 provider 计时（快照/清理等收尾不计入），turnStarted() 继续累计；
 * - 心跳：onOutput() 更新 last_output_at 并重置无输出计时，3 分钟起按分钟递增触发提示；
 * - 排队超时已由 SlotService + RunService 接线，本模块不重复实现。
 */
export class RunTimeoutTracker {
  readonly runId: string;
  readonly timeoutClass: TimeoutClass;
  readonly timeoutMs: number;
  readonly heartbeatIdleMs: number;
  readonly heartbeatIntervalMs: number;

  private readonly onTimeout: (runId: string, reason: string) => void;
  private readonly onHeartbeatNotice?: (notice: HeartbeatNotice) => void;
  private readonly now: () => number;
  private readonly setTimeoutFn: TimerSetTimeout;
  private readonly clearTimeoutFn: TimerClearTimeout;

  private disposed = false;
  private timedOut = false;
  private inTurn = false;
  private paused = false;

  private startedAt: number | null = null;
  private turnActiveStartAt: number | null = null;
  private accumulatedActiveMs = 0;

  private pauseStartedAt: number | null = null;
  private accumulatedPausedMs = 0;

  private lastOutputAt: number | null = null;
  private silenceSegmentStartAt: number | null = null;
  private accumulatedSilentMs = 0;
  private lastNotifiedMinute = 0;

  private timeoutTimer: TimerHandle | null = null;
  private heartbeatTimer: TimerHandle | null = null;

  constructor(options: RunTimeoutOptions) {
    this.runId = options.runId;
    this.timeoutClass = options.timeoutClass ?? 'coding';

    const resolvedTimeoutMs =
      options.timeoutMs ?? options.timeoutsMs?.[this.timeoutClass] ?? DEFAULT_RUN_TIMEOUTS_MS[this.timeoutClass];
    this.timeoutMs = assertPositiveFiniteMs(resolvedTimeoutMs, 'timeoutMs');
    this.heartbeatIdleMs = assertPositiveFiniteMs(
      options.heartbeatIdleMs ?? DEFAULT_HEARTBEAT_IDLE_MS,
      'heartbeatIdleMs'
    );
    this.heartbeatIntervalMs = assertPositiveFiniteMs(
      options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS,
      'heartbeatIntervalMs'
    );

    this.onTimeout = options.onTimeout;
    this.onHeartbeatNotice = options.onHeartbeatNotice;
    this.now = options.now ?? (() => Date.now());
    this.setTimeoutFn = options.setTimeoutFn ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
    this.clearTimeoutFn = options.clearTimeoutFn ?? ((id) => globalThis.clearTimeout(id));

    if (options.autoStart !== false) {
      this.turnStarted();
    }
  }

  /** 开始或恢复一个 Agent turn 的 provider 计时（幂等）。 */
  turnStarted(): void {
    if (this.disposed || this.timedOut || this.inTurn) return;
    const t = this.now();
    if (this.startedAt === null) {
      this.startedAt = t;
    }
    if (this.lastOutputAt === null) {
      this.lastOutputAt = t;
    }
    this.inTurn = true;
    // 新 turn 开始时重置无输出静默累计，避免将上一轮收尾耗时算作无输出。
    this.accumulatedSilentMs = 0;
    this.lastNotifiedMinute = 0;

    if (!this.paused) {
      this.turnActiveStartAt = t;
      this.silenceSegmentStartAt = t;
      this.scheduleTimeoutTimer(t);
      this.scheduleHeartbeatTimer(t);
    }
  }

  /** Agent turn 结束：立即停止 provider 计时与心跳，后续收尾不计入（幂等）。 */
  turnEnded(): void {
    if (this.disposed || this.timedOut || !this.inTurn) return;
    const t = this.now();
    this.flushActiveSegments(t);
    this.inTurn = false;
    this.clearTimers();
  }

  /** 进入「待人工干预」暂停态：停止计时与无输出提醒，重复调用幂等。 */
  pause(): void {
    if (this.disposed || this.timedOut || this.paused) return;
    const t = this.now();
    if (this.inTurn) {
      this.flushActiveSegments(t);
    }
    this.paused = true;
    this.pauseStartedAt = t;
    this.clearTimers();
  }

  /** 退出「待人工干预」恢复计时：累加 paused_ms 并重排剩余定时器，重复调用幂等。 */
  resume(): void {
    if (this.disposed || this.timedOut || !this.paused) return;
    const t = this.now();
    if (this.pauseStartedAt !== null) {
      this.accumulatedPausedMs += Math.max(0, t - this.pauseStartedAt);
      this.pauseStartedAt = null;
    }
    this.paused = false;
    if (this.inTurn) {
      this.turnActiveStartAt = t;
      this.silenceSegmentStartAt = t;
      this.scheduleTimeoutTimer(t);
      this.scheduleHeartbeatTimer(t);
    }
  }

  /** 收到 Agent 输出：更新 last_output_at 并重置无输出提示计时。 */
  onOutput(): void {
    if (this.disposed || this.timedOut) return;
    const t = this.now();
    this.lastOutputAt = t;
    this.accumulatedSilentMs = 0;
    this.lastNotifiedMinute = 0;
    this.silenceSegmentStartAt = this.inTurn && !this.paused ? t : null;
    if (this.inTurn && !this.paused) {
      this.clearHeartbeatTimer();
      this.scheduleHeartbeatTimer(t);
    }
  }

  /** 清理全部定时器；调用后不再触发任何回调（幂等）。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.inTurn = false;
    this.turnActiveStartAt = null;
    this.silenceSegmentStartAt = null;
    this.clearTimers();
  }

  getElapsedMs(at = this.now()): number {
    if (this.inTurn && !this.paused && this.turnActiveStartAt !== null) {
      return this.accumulatedActiveMs + Math.max(0, at - this.turnActiveStartAt);
    }
    return this.accumulatedActiveMs;
  }

  getPausedMs(at = this.now()): number {
    if (this.paused && this.pauseStartedAt !== null) {
      return this.accumulatedPausedMs + Math.max(0, at - this.pauseStartedAt);
    }
    return this.accumulatedPausedMs;
  }

  getSilentMs(at = this.now()): number {
    if (this.inTurn && !this.paused && this.silenceSegmentStartAt !== null) {
      return this.accumulatedSilentMs + Math.max(0, at - this.silenceSegmentStartAt);
    }
    return this.accumulatedSilentMs;
  }

  getSnapshot(at = this.now()): RunTimeoutSnapshot {
    const elapsedMs = this.getElapsedMs(at);
    return {
      runId: this.runId,
      timeoutClass: this.timeoutClass,
      timeoutMs: this.timeoutMs,
      startedAt: this.startedAt,
      lastOutputAt: this.lastOutputAt,
      lastOutputAtIso: this.lastOutputAt === null ? null : new Date(this.lastOutputAt).toISOString(),
      elapsedMs,
      pausedMs: this.getPausedMs(at),
      remainingMs: Math.max(0, this.timeoutMs - elapsedMs),
      silentMs: this.getSilentMs(at),
      inTurn: this.inTurn,
      paused: this.paused,
      timedOut: this.timedOut,
      disposed: this.disposed,
    };
  }

  private flushActiveSegments(t: number): void {
    if (this.turnActiveStartAt !== null) {
      this.accumulatedActiveMs += Math.max(0, t - this.turnActiveStartAt);
      this.turnActiveStartAt = null;
    }
    if (this.silenceSegmentStartAt !== null) {
      this.accumulatedSilentMs += Math.max(0, t - this.silenceSegmentStartAt);
      this.silenceSegmentStartAt = null;
    }
  }

  private scheduleTimeoutTimer(t: number): void {
    this.clearTimeoutTimer();
    const remaining = Math.max(0, this.timeoutMs - this.getElapsedMs(t));
    this.timeoutTimer = this.setTimeoutFn(() => {
      this.timeoutTimer = null;
      this.handleTimeoutFire();
    }, remaining);
  }

  private handleTimeoutFire(): void {
    if (this.disposed || this.timedOut || !this.inTurn || this.paused) return;
    const t = this.now();
    const elapsed = this.getElapsedMs(t);
    if (elapsed < this.timeoutMs) {
      this.scheduleTimeoutTimer(t);
      return;
    }
    this.flushActiveSegments(t);
    this.timedOut = true;
    this.inTurn = false;
    this.clearTimers();
    this.onTimeout(
      this.runId,
      `运行超时（${this.timeoutClass} 档，阈值 ${formatTimeoutDuration(this.timeoutMs)}）`
    );
  }

  private scheduleHeartbeatTimer(t: number): void {
    this.clearHeartbeatTimer();
    if (!this.onHeartbeatNotice) return;
    const silentMs = this.getSilentMs(t);
    let delayMs: number;
    if (silentMs < this.heartbeatIdleMs) {
      delayMs = this.heartbeatIdleMs - silentMs;
    } else {
      const step = Math.floor((silentMs - this.heartbeatIdleMs) / this.heartbeatIntervalMs) + 1;
      const nextSilentTarget = this.heartbeatIdleMs + step * this.heartbeatIntervalMs;
      delayMs = Math.max(1, nextSilentTarget - silentMs);
    }
    this.heartbeatTimer = this.setTimeoutFn(() => {
      this.heartbeatTimer = null;
      this.handleHeartbeatFire();
    }, delayMs);
  }

  private handleHeartbeatFire(): void {
    if (this.disposed || this.timedOut || !this.inTurn || this.paused) return;
    const t = this.now();
    if (this.getElapsedMs(t) >= this.timeoutMs) return;

    const silentMs = this.getSilentMs(t);
    if (silentMs < this.heartbeatIdleMs) {
      this.scheduleHeartbeatTimer(t);
      return;
    }

    const silentMinutes = Math.max(1, Math.floor(silentMs / MINUTE_MS));
    if (silentMinutes > this.lastNotifiedMinute) {
      this.lastNotifiedMinute = silentMinutes;
      const lastOutputAt = this.lastOutputAt ?? t;
      this.onHeartbeatNotice?.({
        runId: this.runId,
        silentMinutes,
        silentMs,
        lastOutputAt,
        lastOutputAtIso: new Date(lastOutputAt).toISOString(),
        message: `已 ${silentMinutes} 分钟无输出`,
      });
    }

    if (!this.disposed && !this.timedOut && this.inTurn && !this.paused) {
      this.scheduleHeartbeatTimer(this.now());
    }
  }

  private clearTimeoutTimer(): void {
    if (this.timeoutTimer !== null) {
      this.clearTimeoutFn(this.timeoutTimer);
      this.timeoutTimer = null;
    }
  }

  private clearHeartbeatTimer(): void {
    if (this.heartbeatTimer !== null) {
      this.clearTimeoutFn(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearTimeoutTimer();
    this.clearHeartbeatTimer();
  }
}

export function createRunTimeoutTracker(options: RunTimeoutOptions): RunTimeoutTracker {
  return new RunTimeoutTracker(options);
}
