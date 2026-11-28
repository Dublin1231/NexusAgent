import type { AgentEvent } from '../types';
import {
  isNonEmptyString,
  isPlainObject,
  type ClaudeDecodeDiagnostic,
  type ClaudeDecoderLineResult,
  type ClaudeDecoderOptions,
  type ClaudeDecoderState,
} from './claudeProtocolTypes';
import { createClaudeCoreDecoder } from './streamJsonProtocol';

export interface AgentSdkProtocolDecoder {
  pushLine(line: string): ClaudeDecoderLineResult;
  push(record: unknown, lineNumber?: number): ClaudeDecoderLineResult;
  pushRecord(record: unknown, lineNumber?: number): ClaudeDecoderLineResult;
  recordSpawnPid(pid: number): void;
  recordCanUseToolRequest(req: {
    toolName: string;
    input: unknown;
    toolUseID?: unknown;
    blockedPath?: unknown;
    raw?: unknown;
    at?: string;
    lineNumber?: number;
  }): ClaudeDecoderLineResult;
  recordCanUseToolResponse(res: {
    toolName?: string;
    toolUseID?: unknown;
    decision?: unknown;
    allow?: boolean;
    reason?: string;
    at?: string;
    lineNumber?: number;
  }): ClaudeDecoderLineResult;
  markStopRequested(): void;
  pushError(err: unknown, at?: string): ClaudeDecoderLineResult;
  finish(processExitCode?: number | null): ClaudeDecoderLineResult;
  getState(): ClaudeDecoderState;
}

/**
 * 创建 Claude Agent SDK 协议解码器。
 * 兼容三种输入形态：
 * 1. 运行时直传 `SDKMessage` 原生对象（`{ type: 'system'|'stream_event'|'assistant'|'user'|'result', ... }`）；
 * 2. P2 录包信封 `{ scenario, seq, ts, kind, payload }`；
 * 3. P2b 录包信封 `{ kind, pid?, cwd?, message?, toolName?, input?, allow?, reason? }`。
 */
export function createAgentSdkDecoder(options: ClaudeDecoderOptions = {}): AgentSdkProtocolDecoder {
  const core = createClaudeCoreDecoder('agent-sdk', options);
  let lineCounter = 0;

  function pushRecord(record: unknown, lineNumber?: number): ClaudeDecoderLineResult {
    const eventsOut: AgentEvent[] = [];
    const diagOut: ClaudeDecodeDiagnostic[] = [];

    if (!isPlainObject(record)) {
      core.addDiagnostic(diagOut, 'invalid_record', '记录不是 JSON 对象', {
        lineNumber,
        raw: record,
      });
      return { events: eventsOut, diagnostics: diagOut };
    }

    const wrapperTs = isNonEmptyString(record.ts) ? record.ts : undefined;

    // 形态 A/B：P2 或 P2b 录包信封（含 kind 字段）
    if (isNonEmptyString(record.kind)) {
      switch (record.kind) {
        case 'spawn_hook': {
          const payloadObj = isPlainObject(record.payload) ? record.payload : record;
          if (typeof payloadObj.pid === 'number') {
            core.recordSpawnPid(payloadObj.pid);
          }
          return { events: eventsOut, diagnostics: diagOut };
        }

        case 'sdk_message': {
          const innerMsg = 'payload' in record ? record.payload : record.message;
          return core.pushSdkMessage(innerMsg, wrapperTs, lineNumber);
        }

        case 'canUseTool_request': {
          const req = isPlainObject(record.payload) ? record.payload : record;
          return core.recordCanUseToolRequest({
            toolName: typeof req.toolName === 'string' ? req.toolName : '',
            input: req.input,
            toolUseID: req.toolUseID,
            blockedPath: req.blockedPath,
            raw: req,
            at: wrapperTs,
            lineNumber,
          });
        }

        case 'canUseTool_response': {
          const res = isPlainObject(record.payload) ? record.payload : record;
          return core.recordCanUseToolResponse({
            toolName: typeof res.toolName === 'string' ? res.toolName : undefined,
            toolUseID: res.toolUseID,
            decision: res.decision,
            allow: typeof res.allow === 'boolean' ? res.allow : undefined,
            reason: typeof res.reason === 'string' ? res.reason : undefined,
            at: wrapperTs,
            lineNumber,
          });
        }

        case 'canUseTool': {
          // P2b vr211b 单条记录同时包含请求与决定
          const reqRes = core.recordCanUseToolRequest({
            toolName: typeof record.toolName === 'string' ? record.toolName : '',
            input: record.input,
            toolUseID: record.toolUseID,
            raw: record,
            at: wrapperTs,
            lineNumber,
          });
          const toolUseIDFromReq =
            reqRes.events[0] && isNonEmptyString(reqRes.events[0].payload.callId)
              ? reqRes.events[0].payload.callId
              : record.toolUseID;
          const respRes = core.recordCanUseToolResponse({
            toolName: typeof record.toolName === 'string' ? record.toolName : undefined,
            toolUseID: toolUseIDFromReq,
            decision: record.decision,
            allow: typeof record.allow === 'boolean' ? record.allow : undefined,
            reason: typeof record.reason === 'string' ? record.reason : undefined,
            at: wrapperTs,
            lineNumber,
          });
          return {
            events: [...reqRes.events, ...respRes.events],
            diagnostics: [...reqRes.diagnostics, ...respRes.diagnostics],
          };
        }

        case 'steer_pushed': {
          // 控制面 steer 注入标记，不改变平台事件序列
          return { events: eventsOut, diagnostics: diagOut };
        }

        case 'interrupt_called': {
          core.markStopRequested();
          return { events: eventsOut, diagnostics: diagOut };
        }

        case 'error': {
          const errPayload = 'payload' in record ? record.payload : record;
          return core.pushError(errPayload, wrapperTs);
        }

        default: {
          core.addDiagnostic(diagOut, 'invalid_record', `未识别的 SDK 录包 kind=${record.kind}`, {
            lineNumber,
            rawType: record.kind,
            raw: record,
          });
          return { events: eventsOut, diagnostics: diagOut };
        }
      }
    }

    // 形态 C：原生 SDKMessage 对象（for await (const msg of query()) 直接喂入）
    if (isNonEmptyString(record.type)) {
      return core.pushSdkMessage(record, wrapperTs, lineNumber);
    }

    core.addDiagnostic(diagOut, 'invalid_record', '无法识别的 agent-sdk 记录结构（缺少 kind 或 type）', {
      lineNumber,
      raw: record,
    });
    return { events: eventsOut, diagnostics: diagOut };
  }

  function pushLine(line: string): ClaudeDecoderLineResult {
    lineCounter += 1;
    const trimmed = line.trim();
    if (!trimmed) {
      return { events: [], diagnostics: [] };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const diagOut: ClaudeDecodeDiagnostic[] = [];
      core.addDiagnostic(diagOut, 'parse_error', `JSON 解析失败：${(err as Error).message}`, {
        lineNumber: lineCounter,
        raw: trimmed,
      });
      return { events: [], diagnostics: diagOut };
    }
    return pushRecord(parsed, lineCounter);
  }

  return {
    pushLine,
    push: pushRecord,
    pushRecord,
    recordSpawnPid: core.recordSpawnPid,
    recordCanUseToolRequest: core.recordCanUseToolRequest,
    recordCanUseToolResponse: core.recordCanUseToolResponse,
    markStopRequested: core.markStopRequested,
    pushError: core.pushError,
    finish: core.finish,
    getState: core.getState,
  };
}

export function decodeAgentSdkLines(
  lines: Iterable<string>,
  options: ClaudeDecoderOptions = {}
): { events: AgentEvent[]; diagnostics: ClaudeDecodeDiagnostic[]; state: ClaudeDecoderState } {
  const decoder = createAgentSdkDecoder(options);
  const events: AgentEvent[] = [];
  for (const line of lines) {
    const res = decoder.pushLine(line);
    events.push(...res.events);
  }
  const tail = decoder.finish(options.processExitCode);
  events.push(...tail.events);
  const state = decoder.getState();
  return { events, diagnostics: state.diagnostics, state };
}
