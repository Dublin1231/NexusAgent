import {
  KNOWN_AGENT_EVENT_TYPES,
  type AgentEvent,
  type AgentItemKind,
  type PermissionDecision,
  type TurnStatusPayload,
} from './types';

export type ValidationOutcome =
  | { kind: 'accept'; event: AgentEvent; terminal?: { succeeded: boolean; exitCode: number | null; message?: string } }
  | { kind: 'diagnostic'; unknown: true; reason: string; event: AgentEvent }
  | { kind: 'reject'; reason: string; event: AgentEvent };

const VALID_TURN_STATUSES = new Set(['started', 'running', 'completed', 'failed']);
const VALID_TEXT_CHANNELS = new Set(['assistant', 'reasoning_summary']);
const VALID_ITEM_KINDS = new Set<AgentItemKind>(['command', 'file_change', 'tool', 'message']);
const VALID_PERMISSION_DECISIONS = new Set(['allow', 'deny', 'auto']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function validateKnownPayload(type: string, p: Record<string, unknown>): string | null {
  switch (type) {
    case 'turn.status': {
      if (typeof p.status !== 'string' || !VALID_TURN_STATUSES.has(p.status)) {
        return 'turn.status 缺少合法的 status 字段';
      }
      if (p.exitCode !== undefined && p.exitCode !== null && (typeof p.exitCode !== 'number' || !Number.isInteger(p.exitCode))) {
        return 'turn.status 的 exitCode 必须是整数或 null';
      }
      if (p.message !== undefined && typeof p.message !== 'string') {
        return 'turn.status 的 message 必须是字符串';
      }
      return null;
    }
    case 'item.text.delta': {
      if (typeof p.text !== 'string') {
        return 'item.text.delta 缺少字符串字段 text';
      }
      if (p.channel !== undefined && (typeof p.channel !== 'string' || !VALID_TEXT_CHANNELS.has(p.channel))) {
        return 'item.text.delta 的 channel 必须是 assistant 或 reasoning_summary';
      }
      if (p.itemId !== undefined && !isNonEmptyString(p.itemId)) {
        return 'item.text.delta 的 itemId 必须是非空字符串';
      }
      return null;
    }
    case 'item.started': {
      if (!isNonEmptyString(p.itemId)) {
        return 'item.started 缺少非空字符串字段 itemId';
      }
      if (typeof p.kind !== 'string' || !VALID_ITEM_KINDS.has(p.kind as AgentItemKind)) {
        return 'item.started 缺少合法的 kind 字段（command/file_change/tool/message）';
      }
      if (p.title !== undefined && typeof p.title !== 'string') {
        return 'item.started 的 title 必须是字符串';
      }
      return null;
    }
    case 'item.completed': {
      if (!isNonEmptyString(p.itemId)) {
        return 'item.completed 缺少非空字符串字段 itemId';
      }
      if (typeof p.kind !== 'string' || !VALID_ITEM_KINDS.has(p.kind as AgentItemKind)) {
        return 'item.completed 缺少合法的 kind 字段（command/file_change/tool/message）';
      }
      if (p.title !== undefined && typeof p.title !== 'string') {
        return 'item.completed 的 title 必须是字符串';
      }
      if (p.status !== undefined && p.status !== 'completed' && p.status !== 'failed') {
        return 'item.completed 的 status 必须是 completed 或 failed';
      }
      return null;
    }
    case 'permission.requested': {
      if (!isNonEmptyString(p.callId)) {
        return 'permission.requested 缺少非空字符串字段 callId';
      }
      if (!isNonEmptyString(p.tool)) {
        return 'permission.requested 缺少非空字符串字段 tool';
      }
      if (p.command !== undefined && typeof p.command !== 'string') {
        return 'permission.requested 的 command 必须是字符串';
      }
      if (p.paths !== undefined && !isStringArray(p.paths)) {
        return 'permission.requested 的 paths 必须是字符串数组';
      }
      if (p.urls !== undefined && !isStringArray(p.urls)) {
        return 'permission.requested 的 urls 必须是字符串数组';
      }
      return null;
    }
    case 'permission.resolved': {
      if (!isNonEmptyString(p.callId)) {
        return 'permission.resolved 缺少非空字符串字段 callId';
      }
      if (typeof p.decision === 'string') {
        if (!VALID_PERMISSION_DECISIONS.has(p.decision)) {
          return 'permission.resolved 的 decision 必须是 allow、deny 或 auto';
        }
      } else if (isPlainObject(p.decision)) {
        const d = p.decision as Partial<PermissionDecision>;
        if (d.behavior !== 'allow' && d.behavior !== 'deny') {
          return 'permission.resolved 的 decision.behavior 必须是 allow 或 deny';
        }
        if (d.behavior === 'deny' && typeof d.message !== 'string') {
          return 'permission.resolved 当 decision.behavior 为 deny 时必须提供字符串 message';
        }
      } else {
        return 'permission.resolved 缺少合法的 decision 字段';
      }
      if (p.message !== undefined && typeof p.message !== 'string') {
        return 'permission.resolved 的 message 必须是字符串';
      }
      if (p.interrupt !== undefined && typeof p.interrupt !== 'boolean') {
        return 'permission.resolved 的 interrupt 必须是布尔值';
      }
      return null;
    }
    case 'usage.delta': {
      if (!isNonEmptyString(p.model)) {
        return 'usage.delta 缺少非空字符串字段 model';
      }
      if (!isNonNegativeFiniteNumber(p.inputTokens)) {
        return 'usage.delta 缺少非负有限数字字段 inputTokens';
      }
      if (!isNonNegativeFiniteNumber(p.outputTokens)) {
        return 'usage.delta 缺少非负有限数字字段 outputTokens';
      }
      if (p.cachedInputTokens !== undefined && !isNonNegativeFiniteNumber(p.cachedInputTokens)) {
        return 'usage.delta 的 cachedInputTokens 必须是非负有限数字';
      }
      if (!isNonEmptyString(p.source)) {
        return 'usage.delta 缺少非空字符串字段 source';
      }
      if (p.isFinalAdjustment !== undefined && typeof p.isFinalAdjustment !== 'boolean') {
        return 'usage.delta 的 isFinalAdjustment 必须是布尔值';
      }
      if (p.costUsd !== undefined && !isNonNegativeFiniteNumber(p.costUsd)) {
        return 'usage.delta 的 costUsd 必须是非负有限数字';
      }
      return null;
    }
    case 'artifact.created': {
      if (!isNonEmptyString(p.name) || !isNonEmptyString(p.kind) || typeof p.content !== 'string') {
        return 'artifact.created 缺少必填字段 name/kind/content';
      }
      return null;
    }
    case 'evidence.created': {
      if (!isNonEmptyString(p.name) || !isNonEmptyString(p.type) || typeof p.content !== 'string') {
        return 'evidence.created 缺少必填字段 name/type/content';
      }
      return null;
    }
    case 'heartbeat': {
      if (p.silentMs !== undefined && !isNonNegativeFiniteNumber(p.silentMs)) {
        return 'heartbeat 的 silentMs 必须是非负有限数字';
      }
      if (p.message !== undefined && typeof p.message !== 'string') {
        return 'heartbeat 的 message 必须是字符串';
      }
      return null;
    }
    default:
      return null;
  }
}

/**
 * 每个运行一个实例。规则（不能被适配器绕过）：
 * 1. sequence 必须是正整数且严格递增，否则拒绝（运行判失败）；
 * 2. 同一运行只允许一个结束事件，结束后再来任何事件都拒绝；
 * 3. 未知事件类型保留原文并标记 unknown=true，只记诊断，不改变状态、不丢弃、不中断；
 * 4. 已知事件类型同步校验必填字段，缺字段或类型非法时拒绝；
 * 5. 结束事件 exitCode 非 0 或 status=failed 一律不算成功；缺少 exitCode 也不算成功。
 */
export class RunEventValidator {
  private lastSequence = 0;
  private ended = false;

  get hasEnded() {
    return this.ended;
  }

  accept(event: AgentEvent): ValidationOutcome {
    if (!isPlainObject(event) || !isNonEmptyString(event.type) || !isNonEmptyString(event.at)) {
      return { kind: 'reject', reason: '事件信封缺少合法的 type 或 at 字段', event };
    }
    if (!Number.isInteger(event.sequence) || event.sequence <= this.lastSequence) {
      return { kind: 'reject', reason: `事件序号必须严格递增：上一条 ${this.lastSequence}，收到 ${event.sequence}`, event };
    }
    if (this.ended) {
      return { kind: 'reject', reason: '运行已结束，不能再接收事件（同一运行只能有一个结束事件）', event };
    }
    if (!isPlainObject(event.payload)) {
      return { kind: 'reject', reason: '事件 payload 必须是对象', event };
    }
    this.lastSequence = event.sequence;

    if (!(KNOWN_AGENT_EVENT_TYPES as readonly string[]).includes(event.type)) {
      return { kind: 'diagnostic', unknown: true, reason: `未知事件类型：${event.type}`, event };
    }

    const payloadError = validateKnownPayload(event.type, event.payload);
    if (payloadError) {
      return { kind: 'reject', reason: payloadError, event };
    }

    if (event.type === 'turn.status') {
      const p = event.payload as unknown as TurnStatusPayload;
      if (p.status === 'completed' || p.status === 'failed') {
        this.ended = true;
        const exitCode = typeof p.exitCode === 'number' ? p.exitCode : null;
        return {
          kind: 'accept',
          event,
          terminal: { succeeded: p.status === 'completed' && exitCode === 0, exitCode, message: p.message },
        };
      }
    }
    return { kind: 'accept', event };
  }
}
