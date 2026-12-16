import type {
  AgentEvent,
  AgentItemKind,
  ItemTextChannel,
} from '../agents/types';
import type {
  ChatTextDeltaEventData,
  ChatTextFinishedEventData,
} from '../../src/shared/apiContracts';
import { redact, redactText } from '../logging';

export const DEFAULT_LOG_BUFFER_SIZE = 2000;
export const DEFAULT_LOG_FLUSH_INTERVAL_MS = 100;
export const DEFAULT_MAX_LOG_CHUNK_BYTES = 8 * 1024;

export type RunTextStreamEvent =
  | { event: 'chat.text.delta'; data: ChatTextDeltaEventData }
  | { event: 'chat.text.finished'; data: ChatTextFinishedEventData };

type RunTextStreamListener = (event: RunTextStreamEvent) => void;

const runTextStreamListeners = new Set<RunTextStreamListener>();

export function subscribeRunTextStream(listener: RunTextStreamListener): () => void {
  runTextStreamListeners.add(listener);
  return () => runTextStreamListeners.delete(listener);
}

export function publishRunTextDelta(data: ChatTextDeltaEventData): void {
  for (const listener of runTextStreamListeners) {
    listener({ event: 'chat.text.delta', data });
  }
}

export function publishRunTextFinished(data: ChatTextFinishedEventData): void {
  for (const listener of runTextStreamListeners) {
    listener({ event: 'chat.text.finished', data });
  }
}

export type TimerHandle = ReturnType<typeof setTimeout>;
export type TimerSetTimeout = (fn: () => void, ms: number) => TimerHandle;
export type TimerClearTimeout = (id: TimerHandle) => void;

export type RunStepStatus = 'running' | 'completed' | 'failed';
export type RunLogStream = ItemTextChannel | (string & {});

export interface ProjectedRunStep {
  runId: string;
  seq: number;
  itemId: string;
  kind: AgentItemKind;
  title: string;
  status: RunStepStatus;
  detail: Record<string, unknown>;
  detailJson: string;
  startedAt: string;
  endedAt: string | null;
  sseEvent: {
    event: 'run.step';
    data: {
      runId: string;
      step: {
        seq: number;
        kind: AgentItemKind;
        title: string;
        status: RunStepStatus;
      };
    };
  };
}

export interface RunLogChunk {
  runId: string;
  seq: number;
  stream: RunLogStream;
  chunk: string;
  byteLength: number;
  itemId?: string;
  firstEventAt: string;
  flushedAt: string;
  sourceSequences: number[];
  sseEvent: {
    event: 'run.log';
    data: {
      runId: string;
      seq: number;
      stream: RunLogStream;
      chunk: string;
    };
  };
}

export interface ProjectedRunUsage {
  runId: string;
  sequence: number;
  at: string;
  model: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  totalTokens: number;
  source: string;
  isFinalAdjustment: boolean;
  costUsd: number | null;
  costRmb: number | null;
  cumulative: {
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  sseEvent: {
    event: 'run.usage';
    data: {
      runId: string;
      tokens: number;
      inputTokens: number;
      cachedInputTokens: number;
      outputTokens: number;
      model: string;
      costRmb: number | null;
      source: string;
      isFinalAdjustment: boolean;
    };
  };
}

export interface RunEventSinkOptions {
  /** 可注入时钟（毫秒时间戳），默认 Date.now */
  now?: () => number;
  /** 可注入定时器，默认 globalThis.setTimeout */
  setTimeoutFn?: TimerSetTimeout;
  /** 可注入定时器取消函数，默认 globalThis.clearTimeout */
  clearTimeoutFn?: TimerClearTimeout;
  /** run_steps 投影与 run.step SSE 回调（由调用方写库/发布，本模块不直接操作 SQL/Outbox） */
  projectStep?: (runId: string, step: ProjectedRunStep) => void;
  /** 可选的 run_steps seq 分配器；续接等跨会话场景由调用方按库内 MAX(seq)+1 分配，默认内存递增 */
  allocateStepSeq?: (runId: string) => number;
  /** run.log 节流合并后的输出回调 */
  emitLog?: (runId: string, chunk: RunLogChunk) => void;
  /** run.usage 输出回调 */
  emitUsage?: (runId: string, usage: ProjectedRunUsage) => void;
  /** 可选人民币成本换算器（留给 BE-324 接入 PricingService） */
  resolveCostRmb?: (input: {
    model: string;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    source: string;
    costUsd: number | null;
  }) => number | null;
  /** 每个运行保留在内存环形缓冲中的最大 log chunk 条数，默认 2000 */
  logBufferSize?: number;
  /** item.text.delta 合并节流窗口（ms），默认 100 */
  logFlushIntervalMs?: number;
  /** 单个 run.log chunk 最大 UTF-8 字节数，默认 8192（8KB，架构 §3.4） */
  maxLogChunkBytes?: number;
}

export type ConsumeResult =
  | { kind: 'step'; step: ProjectedRunStep }
  | { kind: 'log_buffered'; pendingCount: number }
  | { kind: 'usage'; usage: ProjectedRunUsage }
  | { kind: 'ignored' };

export interface RunSinkStats {
  bufferedLogs: number;
  pendingDeltas: number;
  stepCount: number;
  lastLogSeq: number;
}

export interface RunEventSink {
  consume(runId: string, event: AgentEvent): ConsumeResult;
  flushLogs(runId: string): RunLogChunk[];
  getLogs(runId: string, afterSeq?: number): RunLogChunk[];
  dispose(runId: string): void;
  getStats(runId: string): RunSinkStats;
}

interface PendingLogDelta {
  stream: RunLogStream;
  text: string;
  at: string;
  sequence: number;
  itemId?: string;
}

interface StepState {
  seq: number;
  itemId: string;
  kind: AgentItemKind;
  title: string;
  status: RunStepStatus;
  detail: Record<string, unknown>;
  detailJson: string;
  startedAt: string;
  endedAt: string | null;
}

interface RunState {
  nextStepSeq: number;
  stepsByItemId: Map<string, StepState>;
  lastLogSeq: number;
  logBuffer: RingBuffer<RunLogChunk>;
  pendingDeltas: PendingLogDelta[];
  flushTimer: TimerHandle | null;
  cumulativeUsage: {
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
}

class RingBuffer<T> {
  private readonly items: Array<T | undefined>;
  private head = 0;
  private count = 0;

  constructor(readonly capacity: number) {
    this.items = new Array<T | undefined>(capacity);
  }

  get size(): number {
    return this.count;
  }

  push(item: T): void {
    if (this.count < this.capacity) {
      const idx = (this.head + this.count) % this.capacity;
      this.items[idx] = item;
      this.count += 1;
      return;
    }
    this.items[this.head] = item;
    this.head = (this.head + 1) % this.capacity;
  }

  filter(predicate: (item: T) => boolean): T[] {
    const result: T[] = [];
    for (let i = 0; i < this.count; i += 1) {
      const item = this.items[(this.head + i) % this.capacity];
      if (item !== undefined && predicate(item)) {
        result.push(item);
      }
    }
    return result;
  }

  clear(): void {
    this.items.fill(undefined);
    this.head = 0;
    this.count = 0;
  }
}

const VALID_ITEM_KINDS = new Set<AgentItemKind>(['command', 'file_change', 'tool', 'message']);

const DEFAULT_TITLES: Record<AgentItemKind, string> = {
  command: '执行命令',
  file_change: '变更文件',
  tool: '调用工具',
  message: '输出消息',
};

function assertPositiveInt(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${label} 必须是大于等于 1 的整数，收到：${value}`);
  }
  return value;
}

function assertNonNegativeFinite(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} 必须是非负有限数字，收到：${value}`);
  }
  return value;
}

function normalizeKind(raw: unknown): AgentItemKind {
  if (typeof raw === 'string' && VALID_ITEM_KINDS.has(raw as AgentItemKind)) {
    return raw as AgentItemKind;
  }
  return 'tool';
}

function normalizeNonNegativeNumber(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return raw;
  }
  return 0;
}

function resolveStepTitle(
  payload: Record<string, unknown>,
  kind: AgentItemKind,
  fallbackTitle?: string
): string {
  if (typeof payload.title === 'string' && payload.title.trim().length > 0) {
    return redactText(payload.title);
  }
  if (fallbackTitle && fallbackTitle.trim().length > 0) {
    return fallbackTitle;
  }
  if (typeof payload.summary === 'string' && payload.summary.trim().length > 0) {
    return redactText(payload.summary.trim().slice(0, 120));
  }
  return DEFAULT_TITLES[kind];
}

function buildStepDetail(
  itemId: string,
  sequence: number,
  payload: Record<string, unknown>,
  existingDetail?: Record<string, unknown>
): Record<string, unknown> {
  const detail: Record<string, unknown> = existingDetail ? { ...existingDetail } : { itemId };
  detail.itemId = itemId;
  detail.sourceSequence = sequence;
  if (payload.detail !== undefined) {
    detail.detail = redact(payload.detail);
  }
  if (typeof payload.summary === 'string') {
    detail.summary = redactText(payload.summary);
  }
  return detail;
}

function toProjectedRunStep(runId: string, state: StepState): ProjectedRunStep {
  return {
    runId,
    seq: state.seq,
    itemId: state.itemId,
    kind: state.kind,
    title: state.title,
    status: state.status,
    detail: state.detail,
    detailJson: state.detailJson,
    startedAt: state.startedAt,
    endedAt: state.endedAt,
    sseEvent: {
      event: 'run.step',
      data: {
        runId,
        step: {
          seq: state.seq,
          kind: state.kind,
          title: state.title,
          status: state.status,
        },
      },
    },
  };
}

/**
 * 按 UTF-8 字节上限切分文本，避免切断多字节字符或代理对。
 */
function splitUtf8ByMaxBytes(text: string, maxBytes: number): string[] {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return [text];
  }
  const parts: string[] = [];
  let start = 0;
  let bytes = 0;
  let idx = 0;
  while (idx < text.length) {
    const code = text.codePointAt(idx)!;
    const charLen = code > 0xffff ? 2 : 1;
    const charBytes = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (bytes > 0 && bytes + charBytes > maxBytes) {
      parts.push(text.slice(start, idx));
      start = idx;
      bytes = 0;
    }
    bytes += charBytes;
    idx += charLen;
  }
  if (start < text.length) {
    parts.push(text.slice(start));
  }
  return parts;
}

/**
 * 构建纯内存 + 依赖注入的 AgentEvent 消费端（BE-323）：
 * - `item.started` / `item.completed` → 计算 `run_steps` 投影参数与 `run.step` SSE payload，经 `projectStep` 回调输出；
 * - `item.text.delta` → 写入每运行内存环形缓冲（默认 2000 条）并按节流窗口（默认 100ms）合并切片（≤8KB），经 `emitLog` 回调输出；
 * - `usage.delta` → 计算单次与累计 token，经 `emitUsage` 回调输出 `run.usage`；
 * - 其余事件（如 `turn.status`、`permission.*`、`artifact.created`、`evidence.created`、`heartbeat`）由 `runService.ts` / `RunSupervisor` 处理，此处忽略不重复处理。
 */
export function createRunEventSink(options: RunEventSinkOptions = {}): RunEventSink {
  const now = options.now ?? (() => Date.now());
  const setTimeoutFn: TimerSetTimeout = options.setTimeoutFn ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimeoutFn: TimerClearTimeout = options.clearTimeoutFn ?? ((id) => globalThis.clearTimeout(id));
  const logBufferSize = assertPositiveInt(options.logBufferSize ?? DEFAULT_LOG_BUFFER_SIZE, 'logBufferSize');
  const logFlushIntervalMs = assertNonNegativeFinite(
    options.logFlushIntervalMs ?? DEFAULT_LOG_FLUSH_INTERVAL_MS,
    'logFlushIntervalMs'
  );
  const maxLogChunkBytes = assertPositiveInt(options.maxLogChunkBytes ?? DEFAULT_MAX_LOG_CHUNK_BYTES, 'maxLogChunkBytes');

  const runs = new Map<string, RunState>();

  function getOrCreateRun(runId: string): RunState {
    let state = runs.get(runId);
    if (!state) {
      state = {
        nextStepSeq: 1,
        stepsByItemId: new Map<string, StepState>(),
        lastLogSeq: 0,
        logBuffer: new RingBuffer<RunLogChunk>(logBufferSize),
        pendingDeltas: [],
        flushTimer: null,
        cumulativeUsage: {
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
        },
      };
      runs.set(runId, state);
    }
    return state;
  }

  function handleStepEvent(runId: string, event: AgentEvent): ProjectedRunStep {
    const state = getOrCreateRun(runId);
    const payload = event.payload ?? {};
    const rawItemId = typeof payload.itemId === 'string' && payload.itemId.trim().length > 0
      ? payload.itemId
      : `__seq_${event.sequence}`;
    const existing = state.stepsByItemId.get(rawItemId);
    const kind = normalizeKind(payload.kind ?? existing?.kind);

    if (event.type === 'item.started') {
      if (existing) {
        // 重复投影同一 item.started 时保持 seq 与 startedAt 不变；若步骤已结束则不回退状态
        if (existing.status === 'running') {
          existing.kind = kind;
          existing.title = resolveStepTitle(payload, kind, existing.title);
          existing.detail = buildStepDetail(rawItemId, event.sequence, payload, existing.detail);
          existing.detailJson = JSON.stringify(existing.detail);
        }
        const projected = toProjectedRunStep(runId, existing);
        options.projectStep?.(runId, projected);
        return projected;
      }

      const detail = buildStepDetail(rawItemId, event.sequence, payload);
      const seq = options.allocateStepSeq ? options.allocateStepSeq(runId) : state.nextStepSeq++;
      state.nextStepSeq = Math.max(state.nextStepSeq, seq + 1);
      const created: StepState = {
        seq,
        itemId: rawItemId,
        kind,
        title: resolveStepTitle(payload, kind),
        status: 'running',
        detail,
        detailJson: JSON.stringify(detail),
        startedAt: event.at,
        endedAt: null,
      };
      state.stepsByItemId.set(rawItemId, created);
      const projected = toProjectedRunStep(runId, created);
      options.projectStep?.(runId, projected);
      return projected;
    }

    // item.completed
    const completedStatus: RunStepStatus = payload.status === 'failed' ? 'failed' : 'completed';
    if (existing) {
      existing.kind = kind;
      existing.title = resolveStepTitle(payload, kind, existing.title);
      existing.status = completedStatus;
      existing.detail = buildStepDetail(rawItemId, event.sequence, payload, existing.detail);
      existing.detailJson = JSON.stringify(existing.detail);
      existing.endedAt = existing.endedAt ?? event.at;
      const projected = toProjectedRunStep(runId, existing);
      options.projectStep?.(runId, projected);
      return projected;
    }

    const detail = buildStepDetail(rawItemId, event.sequence, payload);
    const seq = options.allocateStepSeq ? options.allocateStepSeq(runId) : state.nextStepSeq++;
    state.nextStepSeq = Math.max(state.nextStepSeq, seq + 1);
    const created: StepState = {
      seq,
      itemId: rawItemId,
      kind,
      title: resolveStepTitle(payload, kind),
      status: completedStatus,
      detail,
      detailJson: JSON.stringify(detail),
      startedAt: event.at,
      endedAt: event.at,
    };
    state.stepsByItemId.set(rawItemId, created);
    const projected = toProjectedRunStep(runId, created);
    options.projectStep?.(runId, projected);
    return projected;
  }

  function flushLogs(runId: string): RunLogChunk[] {
    const state = runs.get(runId);
    if (!state) return [];

    if (state.flushTimer !== null) {
      clearTimeoutFn(state.flushTimer);
      state.flushTimer = null;
    }
    if (state.pendingDeltas.length === 0) {
      return [];
    }

    const deltas = state.pendingDeltas.splice(0, state.pendingDeltas.length);
    const flushedAt = new Date(now()).toISOString();
    const emitted: RunLogChunk[] = [];

    // 按相邻同 stream 分组，保证不同 channel（assistant / reasoning_summary）不混拼
    interface StreamBatch {
      stream: RunLogStream;
      texts: string[];
      firstEventAt: string;
      itemId?: string;
      sourceSequences: number[];
    }
    const batches: StreamBatch[] = [];
    for (const d of deltas) {
      const last = batches[batches.length - 1];
      if (last && last.stream === d.stream) {
        last.texts.push(d.text);
        last.sourceSequences.push(d.sequence);
        if (d.itemId !== undefined) last.itemId = d.itemId;
      } else {
        batches.push({
          stream: d.stream,
          texts: [d.text],
          firstEventAt: d.at,
          itemId: d.itemId,
          sourceSequences: [d.sequence],
        });
      }
    }

    for (const batch of batches) {
      const rawJoined = batch.texts.join('');
      const sanitized = redactText(rawJoined);
      if (sanitized.length === 0) continue;
      const parts = splitUtf8ByMaxBytes(sanitized, maxLogChunkBytes);
      const canMapExactRanges = parts.length > 1 && sanitized === rawJoined;
      let deltaRanges: Array<{ start: number; end: number; sequence: number }> | null = null;
      if (canMapExactRanges) {
        deltaRanges = [];
        let cursor = 0;
        for (let i = 0; i < batch.texts.length; i += 1) {
          const len = batch.texts[i].length;
          deltaRanges.push({ start: cursor, end: cursor + len, sequence: batch.sourceSequences[i] });
          cursor += len;
        }
      }

      let partCursor = 0;
      for (const part of parts) {
        const partStart = partCursor;
        const partEnd = partStart + part.length;
        partCursor = partEnd;

        let partSequences: number[];
        if (deltaRanges) {
          partSequences = [];
          for (const dr of deltaRanges) {
            if (dr.end > partStart && dr.start < partEnd) {
              partSequences.push(dr.sequence);
            }
          }
        } else {
          partSequences = [...batch.sourceSequences];
        }

        const seq = ++state.lastLogSeq;
        const chunk: RunLogChunk = {
          runId,
          seq,
          stream: batch.stream,
          chunk: part,
          byteLength: Buffer.byteLength(part, 'utf8'),
          ...(batch.itemId !== undefined ? { itemId: batch.itemId } : {}),
          firstEventAt: batch.firstEventAt,
          flushedAt,
          sourceSequences: partSequences,
          sseEvent: {
            event: 'run.log',
            data: {
              runId,
              seq,
              stream: batch.stream,
              chunk: part,
            },
          },
        };
        state.logBuffer.push(chunk);
        emitted.push(chunk);
        options.emitLog?.(runId, chunk);
      }
    }

    return emitted;
  }

  function handleTextDelta(runId: string, event: AgentEvent): ConsumeResult {
    const payload = event.payload ?? {};
    const text = typeof payload.text === 'string' ? payload.text : '';
    if (text.length === 0) {
      return { kind: 'ignored' };
    }

    const state = getOrCreateRun(runId);
    const stream: RunLogStream = typeof payload.channel === 'string' && payload.channel.length > 0
      ? payload.channel
      : 'assistant';
    const itemId = typeof payload.itemId === 'string' && payload.itemId.length > 0 ? payload.itemId : undefined;

    state.pendingDeltas.push({
      stream,
      text,
      at: event.at,
      sequence: event.sequence,
      itemId,
    });

    if (state.flushTimer === null) {
      state.flushTimer = setTimeoutFn(() => {
        const current = runs.get(runId);
        if (!current) return;
        current.flushTimer = null;
        flushLogs(runId);
      }, logFlushIntervalMs);
    }

    return { kind: 'log_buffered', pendingCount: state.pendingDeltas.length };
  }

  function handleUsageDelta(runId: string, event: AgentEvent): ProjectedRunUsage {
    const state = getOrCreateRun(runId);
    const payload = event.payload ?? {};
    const model = typeof payload.model === 'string' && payload.model.trim().length > 0 ? payload.model : 'unknown';
    const inputTokens = normalizeNonNegativeNumber(payload.inputTokens);
    const cachedInputTokens = normalizeNonNegativeNumber(payload.cachedInputTokens);
    const outputTokens = normalizeNonNegativeNumber(payload.outputTokens);
    const totalTokens = inputTokens + outputTokens;
    const source = typeof payload.source === 'string' && payload.source.trim().length > 0 ? payload.source : 'agent_event';
    const isFinalAdjustment = payload.isFinalAdjustment === true;
    const costUsd = typeof payload.costUsd === 'number' && Number.isFinite(payload.costUsd) && payload.costUsd >= 0
      ? payload.costUsd
      : null;

    state.cumulativeUsage.inputTokens += inputTokens;
    state.cumulativeUsage.cachedInputTokens += cachedInputTokens;
    state.cumulativeUsage.outputTokens += outputTokens;
    state.cumulativeUsage.totalTokens += totalTokens;

    const costRmb = options.resolveCostRmb
      ? options.resolveCostRmb({ model, inputTokens, cachedInputTokens, outputTokens, source, costUsd })
      : null;

    const usage: ProjectedRunUsage = {
      runId,
      sequence: event.sequence,
      at: event.at,
      model,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      totalTokens,
      source,
      isFinalAdjustment,
      costUsd,
      costRmb,
      cumulative: { ...state.cumulativeUsage },
      sseEvent: {
        event: 'run.usage',
        data: {
          runId,
          tokens: totalTokens,
          inputTokens,
          cachedInputTokens,
          outputTokens,
          model,
          costRmb,
          source,
          isFinalAdjustment,
        },
      },
    };

    options.emitUsage?.(runId, usage);
    return usage;
  }

  function consume(runId: string, event: AgentEvent): ConsumeResult {
    switch (event.type) {
      case 'item.started':
      case 'item.completed':
        return { kind: 'step', step: handleStepEvent(runId, event) };
      case 'item.text.delta':
        return handleTextDelta(runId, event);
      case 'usage.delta':
        return { kind: 'usage', usage: handleUsageDelta(runId, event) };
      default:
        return { kind: 'ignored' };
    }
  }

  function getLogs(runId: string, afterSeq = 0): RunLogChunk[] {
    const state = runs.get(runId);
    if (!state) return [];
    const normalizedAfter = Number.isFinite(afterSeq) ? afterSeq : 0;
    return state.logBuffer.filter((entry) => entry.seq > normalizedAfter);
  }

  function dispose(runId: string): void {
    const state = runs.get(runId);
    if (!state) return;
    if (state.flushTimer !== null) {
      clearTimeoutFn(state.flushTimer);
      state.flushTimer = null;
    }
    state.pendingDeltas.length = 0;
    state.logBuffer.clear();
    state.stepsByItemId.clear();
    runs.delete(runId);
  }

  function getStats(runId: string): RunSinkStats {
    const state = runs.get(runId);
    if (!state) {
      return { bufferedLogs: 0, pendingDeltas: 0, stepCount: 0, lastLogSeq: 0 };
    }
    return {
      bufferedLogs: state.logBuffer.size,
      pendingDeltas: state.pendingDeltas.length,
      stepCount: state.stepsByItemId.size,
      lastLogSeq: state.lastLogSeq,
    };
  }

  return {
    consume,
    flushLogs,
    getLogs,
    dispose,
    getStats,
  };
}
