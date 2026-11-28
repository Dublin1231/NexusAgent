import type { AgentEvent } from '../types';
import {
  createAgentSdkDecoder,
  decodeAgentSdkLines,
  type AgentSdkProtocolDecoder,
} from './agentSdkProtocol';
import {
  isNonEmptyString,
  isPlainObject,
  type ClaudeDecodeDiagnostic,
  type ClaudeDecoderOptions,
  type ClaudeDecoderState,
  type ClaudeProtocolKind,
} from './claudeProtocolTypes';
import {
  createStreamJsonDecoder,
  decodeStreamJsonLines,
  type StreamJsonProtocolDecoder,
} from './streamJsonProtocol';

export * from './claudeProtocolTypes';
export * from './agentSdkProtocol';
export * from './streamJsonProtocol';

export type ClaudeProtocolDecoder = AgentSdkProtocolDecoder | StreamJsonProtocolDecoder;

export interface ClaudeDecodeStreamOptions extends ClaudeDecoderOptions {
  protocol?: ClaudeProtocolKind;
}

const SDK_WRAPPER_KINDS = new Set([
  'spawn_hook',
  'sdk_message',
  'canUseTool_request',
  'canUseTool_response',
  'canUseTool',
  'steer_pushed',
  'interrupt_called',
  'error',
]);

const RAW_CLAUDE_MESSAGE_TYPES = new Set([
  'system',
  'stream_event',
  'assistant',
  'user',
  'result',
]);

export function createClaudeProtocolDecoder(
  protocol: ClaudeProtocolKind,
  options: ClaudeDecoderOptions = {}
): ClaudeProtocolDecoder {
  return protocol === 'agent-sdk'
    ? createAgentSdkDecoder(options)
    : createStreamJsonDecoder(options);
}

/**
 * 自动识别文本流所属 Claude 协议（agent-sdk 首选，stream-json 回退）。
 * 对非协议测试日志（如 p2b-vr212-claude.jsonl 的 { event: ... } 汇总格式）fail-closed 返回 null。
 */
export function detectClaudeProtocolFromText(text: string): ClaudeProtocolKind | null {
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isPlainObject(parsed)) continue;
    if (isNonEmptyString(parsed.kind) && SDK_WRAPPER_KINDS.has(parsed.kind)) {
      return 'agent-sdk';
    }
    if (isNonEmptyString(parsed.type) && RAW_CLAUDE_MESSAGE_TYPES.has(parsed.type)) {
      return 'stream-json';
    }
  }
  return null;
}

export function decodeClaudeJsonl(
  jsonlText: string,
  options: ClaudeDecodeStreamOptions = {}
): {
  protocol: ClaudeProtocolKind | null;
  events: AgentEvent[];
  diagnostics: ClaudeDecodeDiagnostic[];
  state: ClaudeDecoderState | null;
} {
  const protocol = options.protocol ?? detectClaudeProtocolFromText(jsonlText);
  if (!protocol) {
    return {
      protocol: null,
      events: [],
      diagnostics: [
        {
          kind: 'invalid_record',
          protocol: 'agent-sdk',
          reason: '无法从输入流识别 Claude agent-sdk 或 stream-json 协议格式',
        },
      ],
      state: null,
    };
  }
  const lines = jsonlText.split(/\r?\n/);
  if (protocol === 'agent-sdk') {
    const res = decodeAgentSdkLines(lines, options);
    return { protocol, ...res };
  }
  const res = decodeStreamJsonLines(lines, options);
  return { protocol, ...res };
}

/**
 * 异步行流解码器：供 BE-316 ClaudeCodeAdapter 回退路径消费 claude -p --output-format stream-json stdout。
 */
export async function* decodeClaudeAsyncStream(
  lines: AsyncIterable<string>,
  protocol: ClaudeProtocolKind,
  options: ClaudeDecoderOptions = {}
): AsyncIterable<AgentEvent> {
  const decoder = createClaudeProtocolDecoder(protocol, options);
  for await (const line of lines) {
    const { events } = decoder.pushLine(line);
    for (const ev of events) {
      yield ev;
    }
  }
  const tail = decoder.finish(options.processExitCode);
  for (const ev of tail.events) {
    yield ev;
  }
}

/**
 * 异步原生消息流解码器：供 BE-316 ClaudeCodeAdapter 首选路径消费 Agent SDK query() 产出的 SDKMessage 流。
 */
export async function* decodeClaudeSdkMessages(
  messages: AsyncIterable<unknown>,
  options: ClaudeDecoderOptions & { decoder?: AgentSdkProtocolDecoder } = {}
): AsyncIterable<AgentEvent> {
  const decoder = options.decoder ?? createAgentSdkDecoder(options);
  try {
    for await (const msg of messages) {
      const { events } = decoder.push(msg);
      for (const ev of events) {
        yield ev;
      }
    }
    const tail = decoder.finish(options.processExitCode);
    for (const ev of tail.events) {
      yield ev;
    }
  } catch (err) {
    const { events } = decoder.pushError(err);
    for (const ev of events) {
      yield ev;
    }
  }
}
