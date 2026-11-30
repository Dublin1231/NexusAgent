/**
 * 并发槽位（OQ-08）：全局上限（默认 4，读取 worktreeMaxParallel）+ 排队。
 * 队列按优先级降序、同优先级先到先得；支持取消与排队超时。纯内存，不涉及子进程。
 */
export class SlotCancelledError extends Error {
  constructor(public readonly id: string) {
    super(`已取消排队：${id}`);
  }
}
export class SlotTimeoutError extends Error {
  constructor(public readonly id: string, public readonly timeoutMs: number) {
    super(`排队超时（${timeoutMs}ms）：${id}`);
  }
}

export interface SlotLease {
  id: string;
  release(): void;
}

interface Waiter {
  id: string;
  priority: number;
  seq: number;
  resolve: (lease: SlotLease) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export class SlotService {
  private readonly active = new Set<string>();
  private queue: Waiter[] = [];
  private seq = 0;

  constructor(private readonly limit: () => number) {}

  get activeCount() {
    return this.active.size;
  }
  get queuedIds() {
    return this.queue.map((w) => w.id);
  }

  has(id: string): boolean {
    return this.active.has(id) || this.queue.some((w) => w.id === id);
  }

  acquire(id: string, opts: { priority?: number; timeoutMs?: number } = {}): Promise<SlotLease> {
    if (this.active.has(id) || this.queue.some((w) => w.id === id)) {
      return Promise.reject(new Error(`重复申请槽位：${id}`));
    }
    return new Promise<SlotLease>((resolve, reject) => {
      const w: Waiter = { id, priority: opts.priority ?? 0, seq: this.seq++, resolve, reject };
      if (opts.timeoutMs !== undefined && opts.timeoutMs > 0) {
        w.timer = setTimeout(() => {
          this.removeWaiter(id);
          reject(new SlotTimeoutError(id, opts.timeoutMs!));
        }, opts.timeoutMs);
      }
      this.queue.push(w);
      this.queue.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
      this.pump();
    });
  }

  /** 取消排队中的申请；已在运行的不受影响，返回 false */
  cancel(id: string): boolean {
    const w = this.removeWaiter(id);
    if (!w) return false;
    w.reject(new SlotCancelledError(id));
    return true;
  }

  /** 把排队中的申请提到队首；不影响已在运行的，id 不在队列里返回 false */
  promote(id: string): boolean {
    const index = this.queue.findIndex((w) => w.id === id);
    if (index < 0) return false;
    const [w] = this.queue.splice(index, 1);
    this.queue.unshift(w);
    this.pump();
    return true;
  }

  /** 上限调小后不会中断已在运行的任务，只影响后续放行 */
  pump() {
    const max = Math.max(1, Math.floor(this.limit()));
    while (this.active.size < max && this.queue.length > 0) {
      const w = this.queue.shift()!;
      if (w.timer) clearTimeout(w.timer);
      this.active.add(w.id);
      let released = false;
      w.resolve({
        id: w.id,
        release: () => {
          if (released) return;
          released = true;
          this.active.delete(w.id);
          this.pump();
        },
      });
    }
  }

  private removeWaiter(id: string): Waiter | undefined {
    const i = this.queue.findIndex((w) => w.id === id);
    if (i < 0) return undefined;
    const [w] = this.queue.splice(i, 1);
    if (w.timer) clearTimeout(w.timer);
    return w;
  }
}
