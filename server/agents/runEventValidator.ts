import { KNOWN_AGENT_EVENT_TYPES, type AgentEvent, type TurnStatusPayload } from './types';

export type ValidationOutcome =
  | { kind: 'accept'; event: AgentEvent; terminal?: { succeeded: boolean; exitCode: number | null; message?: string } }
  | { kind: 'diagnostic'; reason: string; event: AgentEvent }
  | { kind: 'reject'; reason: string; event: AgentEvent };

/**
 * 每个运行一个实例。规则（不能被适配器绕过）：
 * 1. sequence 必须是正整数且严格递增，否则拒绝（运行判失败）；
 * 2. 同一运行只允许一个结束事件，结束后再来任何事件都拒绝；
 * 3. 未知事件类型只记诊断，不改变状态；
 * 4. 结束事件 exitCode 非 0 或 status=failed 一律不算成功；缺少 exitCode 也不算成功。
 */
export class RunEventValidator {
  private lastSequence = 0;
  private ended = false;

  get hasEnded() {
    return this.ended;
  }

  accept(event: AgentEvent): ValidationOutcome {
    if (!Number.isInteger(event.sequence) || event.sequence <= this.lastSequence) {
      return { kind: 'reject', reason: `事件序号必须严格递增：上一条 ${this.lastSequence}，收到 ${event.sequence}`, event };
    }
    if (this.ended) {
      return { kind: 'reject', reason: '运行已结束，不能再接收事件（同一运行只能有一个结束事件）', event };
    }
    this.lastSequence = event.sequence;

    if (!(KNOWN_AGENT_EVENT_TYPES as readonly string[]).includes(event.type)) {
      return { kind: 'diagnostic', reason: `未知事件类型：${event.type}`, event };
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
