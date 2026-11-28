import type { AgentEvent } from '../types';
import {
  createAppServerDecoder,
  decodeAppServerLines,
  type AppServerProtocolDecoder,
} from './appServerProtocol';
import {
  createExecJsonDecoder,
  decodeExecJsonLines,
  type ExecJsonProtocolDecoder,
} from './execJsonProtocol';
import {
  isNonEmptyString,
  isPlainObject,
  type AppServerDecoderState,
  type CodexDecodeDiagnostic,
  type CodexDecoderOptions,
  type CodexProtocolKind,
  type ExecJsonDecoderState,
} from './codexProtocolTypes';

export * from './codexProtocolTypes';
export * from './appServerProtocol';
export * from './execJsonProtocol';

export type CodexProtocolDecoder = AppServerProtocolDecoder | ExecJsonProtocolDecoder;
export type CodexDecoderState = AppServerDecoderState | ExecJsonDecoderState;

export interface CodexDecodeStreamOptions extends CodexDecoderOptions {
  protocol?: CodexProtocolKind;
}

export function createCodexProtocolDecoder(
  protocol: CodexProtocolKind,
  options: CodexDecoderOptions = {}
): CodexProtocolDecoder {
  return protocol === 'app-server'
    ? createAppServerDecoder(options)
    : createExecJsonDecoder(options);
}

/**
 * 自动识别文本流所属协议（app-server 首选，exec-json 回退）并迭代产出行列表。
 * 对无法识别的格式 fail-closed，返回空事件与明确的协议诊断，不抛出中断异常。
 */
export function detectCodexProtocolFromText(text: string): CodexProtocolKind | null {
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
    if ('dir' in parsed && 'message' in parsed) {
      return 'app-server';
    }
    if (isNonEmptyString(parsed.method) || ('id' in parsed && ('result' in parsed || 'error' in parsed))) {
      return 'app-server';
    }
    if (isNonEmptyString(parsed.type)) {
      return 'exec-json';
    }
  }
  return null;
}

export function decodeCodexJsonl(
  jsonlText: string,
  options: CodexDecodeStreamOptions = {}
): {
  protocol: CodexProtocolKind | null;
  events: AgentEvent[];
  diagnostics: CodexDecodeDiagnostic[];
  state: CodexDecoderState | null;
} {
  const protocol = options.protocol ?? detectCodexProtocolFromText(jsonlText);
  if (!protocol) {
    return {
      protocol: null,
      events: [],
      diagnostics: [
        {
          kind: 'invalid_record',
          protocol: 'app-server',
          reason: '无法从输入流识别 Codex app-server 或 exec-json 协议格式',
        },
      ],
      state: null,
    };
  }
  const lines = jsonlText.split(/\r?\n/);
  if (protocol === 'app-server') {
    const res = decodeAppServerLines(lines, options);
    return { protocol, ...res };
  }
  const res = decodeExecJsonLines(lines, options);
  return { protocol, ...res };
}

/**
 * 异步行流解码器：供 BE-314 CodexCliAdapter 逐块/逐行消费子进程 stdout。
 */
export async function* decodeCodexAsyncStream(
  lines: AsyncIterable<string>,
  protocol: CodexProtocolKind,
  options: CodexDecoderOptions = {}
): AsyncIterable<AgentEvent> {
  const decoder = createCodexProtocolDecoder(protocol, options);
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
