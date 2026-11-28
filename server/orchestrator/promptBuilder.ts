import {
  BLOCK_IDS,
  SECTION_TITLES,
  TRUNCATION_NOTICE,
  UNTRUSTED_BLOCK_END_PREFIX,
  UNTRUSTED_BLOCK_PREFIX,
  UNTRUSTED_BLOCK_SUFFIX,
  UNTRUSTED_LINE_PREFIX,
  UNTRUSTED_TOKEN,
  UNTRUSTED_TOKEN_ESCAPED,
  normalizePromptProvider,
  renderPlatformRulesSection,
  type PromptProvider,
  type PromptProviderInput,
} from './promptTemplates';

/**
 * 默认长度上限（单位：Unicode 码点 / 字符数）。
 * 可通过 buildPrompt(..., { limits }) 逐项覆盖；平台规则永不截断。
 */
export const DEFAULT_PROMPT_LIMITS = {
  maxTotalChars: 16_000,
  maxTaskSpecChars: 6_000,
  maxRevisionFeedbackChars: 4_000,
  maxPredecessorSummaryChars: 4_000,
} as const;

export interface PromptLimits {
  maxTotalChars?: number;
  maxTaskSpecChars?: number;
  maxRevisionFeedbackChars?: number;
  maxPredecessorSummaryChars?: number;
}

export interface WorktreePromptContext {
  path?: string | null;
  branch?: string | null;
  baseRef?: string | null;
}

export interface TaskSpecInput {
  title?: string | null;
  spec?: string | null;
  number?: string | null;
  id?: string | null;
}

export interface RevisionFeedbackInput {
  round?: number | null;
  comment?: string | null;
  author?: string | null;
  decidedAt?: string | null;
  source?: string | null;
}

export interface PredecessorSummaryInput {
  taskNumber?: string | null;
  title?: string | null;
  summary?: string | null;
  status?: string | null;
  branch?: string | null;
  commitHash?: string | null;
  changedFiles?: readonly string[] | null;
}

export interface PromptBuildInput {
  worktree: WorktreePromptContext;
  task: TaskSpecInput;
  revisionFeedbacks?: readonly RevisionFeedbackInput[] | RevisionFeedbackInput | null;
  predecessorSummaries?: readonly PredecessorSummaryInput[] | null;
}

export interface PromptBuildOptions {
  provider?: PromptProviderInput | null;
  limits?: PromptLimits;
}

export type PromptSectionName = 'taskSpec' | 'revisionFeedback' | 'predecessorTasks';

export interface PromptBuildResult {
  prompt: string;
  provider: PromptProvider;
  truncated: boolean;
  truncatedSections: PromptSectionName[];
  charCount: number;
  limits: {
    maxTotalChars: number;
    maxTaskSpecChars: number;
    maxRevisionFeedbackChars: number;
    maxPredecessorSummaryChars: number;
  };
}

/**
 * 将字符串标准化为格式良好的 UTF-16（移除 NUL 与孤立代理项，统一换行为 \n）。
 * 保留 Windows 反斜杠路径不变。
 */
function sanitizeWellFormed(input: string): string {
  const withoutNul = input.replace(/\0/g, '').replace(/\r\n?/g, '\n');
  if (typeof (withoutNul as { toWellFormed?: () => string }).toWellFormed === 'function') {
    return (withoutNul as unknown as { toWellFormed: () => string }).toWellFormed();
  }
  let out = '';
  for (let i = 0; i < withoutNul.length; i += 1) {
    const code = withoutNul.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = withoutNul.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += withoutNul[i] + withoutNul[i + 1];
        i += 1;
      } else {
        out += '\uFFFD';
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += '\uFFFD';
    } else {
      out += withoutNul[i];
    }
  }
  return out;
}

/** 计算 Unicode 码点（字符）数量 */
export function charLength(text: string): number {
  let count = 0;
  for (const _ of text) {
    count += 1;
  }
  return count;
}

/**
 * 按字符（Unicode 码点）切片，绝不切断 UTF-16 代理对或多字节字符。
 */
export function sliceByChars(text: string, maxChars: number): string {
  if (maxChars <= 0 || text.length === 0) return '';
  if (text.length <= maxChars) return text;
  let count = 0;
  let endIndex = 0;
  for (const ch of text) {
    if (count >= maxChars) break;
    count += 1;
    endIndex += ch.length;
  }
  return text.slice(0, endIndex);
}

/**
 * 单行元数据清理：折叠换行符为空格，避免规则段被注入换行伪造结构。
 */
function sanitizeInlineValue(value: string | null | undefined, fallback: string): string {
  if (value === null || value === undefined) return fallback;
  const cleaned = sanitizeWellFormed(String(value)).replace(/\n+/g, ' ').trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * 不可信文本转义：
 * 1) 统一换行、去除 NUL 与孤立代理项；
 * 2) 不区分大小写转义区块定界令牌 `NEXUS_UNTRUSTED_` -> `NEXUS\_UNTRUSTED\_`，
 *    使其绝无法闭合或伪造区块定界符；
 * 3) 每行加 `  | ` 前缀，使任何用户输入都无法在行首写出 `#`、`## 平台规则` 或顶层定界符。
 */
function escapeUntrustedLines(text: string): string {
  const safe = sanitizeWellFormed(text).replace(
    new RegExp(UNTRUSTED_TOKEN, 'gi'),
    UNTRUSTED_TOKEN_ESCAPED
  );
  return safe
    .split('\n')
    .map((line) => `${UNTRUSTED_LINE_PREFIX}${line}`)
    .join('\n');
}

function sanitizeUntrustedInline(value: string | null | undefined, fallback: string): string {
  if (value === null || value === undefined) return fallback;
  const cleaned = sanitizeWellFormed(String(value))
    .replace(/\n+/g, ' ')
    .replace(new RegExp(UNTRUSTED_TOKEN, 'gi'), UNTRUSTED_TOKEN_ESCAPED)
    .trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function buildSectionEnvelope(title: string, blockId: string): { prefix: string; suffix: string; overheadChars: number } {
  const prefix = `${title}\n${UNTRUSTED_BLOCK_PREFIX}${blockId}${UNTRUSTED_BLOCK_SUFFIX}\n`;
  const suffix = `\n${UNTRUSTED_BLOCK_END_PREFIX}${blockId}${UNTRUSTED_BLOCK_SUFFIX}`;
  return {
    prefix,
    suffix,
    overheadChars: charLength(prefix) + charLength(suffix),
  };
}

function truncateBodyWithMarker(
  body: string,
  maxBodyChars: number,
  alreadyTruncated: boolean
): { body: string; truncated: boolean } {
  const limit = Math.max(0, maxBodyChars);
  const currentLen = charLength(body);
  if (currentLen <= limit && !alreadyTruncated) {
    return { body, truncated: false };
  }
  const markerLine = `${UNTRUSTED_LINE_PREFIX}${TRUNCATION_NOTICE}`;
  const markerLen = charLength(markerLine);
  const shortMarker = TRUNCATION_NOTICE;
  const shortLen = charLength(shortMarker);

  if (limit <= 0) {
    return { body: '', truncated: true };
  }
  if (limit < shortLen) {
    return { body: sliceByChars(shortMarker, limit), truncated: true };
  }
  if (limit < markerLen + 1) {
    return { body: shortMarker, truncated: true };
  }

  const newlineMarker = `\n${markerLine}`;
  const contentBudget = limit - charLength(newlineMarker);
  if (contentBudget <= 0) {
    return { body: markerLine, truncated: true };
  }

  // 若 body 已经带截断后缀且只是继续缩减，先剥离旧后缀避免重复叠加
  const rawBody = alreadyTruncated && body.endsWith(newlineMarker)
    ? body.slice(0, body.length - newlineMarker.length)
    : body;
  const sliced = sliceByChars(rawBody, contentBudget);
  return { body: `${sliced}${newlineMarker}`, truncated: true };
}

function formatTaskSpecBody(task: TaskSpecInput): string {
  const title = sanitizeUntrustedInline(task.title, '(未命名任务)');
  const metaParts: string[] = [];
  if (task.number && String(task.number).trim()) {
    metaParts.push(`编号：${sanitizeUntrustedInline(task.number, '')}`);
  }
  if (task.id && String(task.id).trim()) {
    metaParts.push(`ID：${sanitizeUntrustedInline(task.id, '')}`);
  }
  const headerLine =
    metaParts.length > 0
      ? `${UNTRUSTED_LINE_PREFIX}任务：${title}（${metaParts.join('，')}）`
      : `${UNTRUSTED_LINE_PREFIX}任务：${title}`;

  const rawSpec = task.spec === null || task.spec === undefined ? '' : String(task.spec);
  const trimmedSpec = rawSpec.trim();
  const specBlock = trimmedSpec
    ? `${UNTRUSTED_LINE_PREFIX}说明：\n${escapeUntrustedLines(rawSpec)}`
    : `${UNTRUSTED_LINE_PREFIX}说明：(无额外说明)`;

  return `${headerLine}\n${specBlock}`;
}

function formatRevisionFeedbackBody(
  feedbackInput: PromptBuildInput['revisionFeedbacks']
): string | null {
  if (!feedbackInput) return null;
  const items = Array.isArray(feedbackInput) ? feedbackInput : [feedbackInput];
  const validItems = items.filter((item) => item && item.comment !== null && item.comment !== undefined && String(item.comment).trim().length > 0);
  if (validItems.length === 0) return null;

  const blocks = validItems.map((item, idx) => {
    const round = typeof item.round === 'number' && Number.isFinite(item.round) && item.round > 0 ? Math.floor(item.round) : idx + 1;
    const meta: string[] = [];
    if (item.source && String(item.source).trim()) {
      meta.push(`来源：${sanitizeUntrustedInline(item.source, '')}`);
    }
    if (item.author && String(item.author).trim()) {
      meta.push(`审批人：${sanitizeUntrustedInline(item.author, '')}`);
    }
    if (item.decidedAt && String(item.decidedAt).trim()) {
      meta.push(`时间：${sanitizeUntrustedInline(item.decidedAt, '')}`);
    }
    const header =
      meta.length > 0
        ? `${UNTRUSTED_LINE_PREFIX}[第 ${round} 轮退回]（${meta.join('，')}）`
        : `${UNTRUSTED_LINE_PREFIX}[第 ${round} 轮退回]`;
    return `${header}\n${escapeUntrustedLines(String(item.comment))}`;
  });

  return blocks.join(`\n${UNTRUSTED_LINE_PREFIX}\n`);
}

function formatPredecessorBody(
  predecessors: PromptBuildInput['predecessorSummaries']
): string | null {
  if (!predecessors || predecessors.length === 0) return null;
  const validItems = predecessors.filter(
    (item) =>
      item &&
      ((item.title && String(item.title).trim().length > 0) ||
        (item.summary && String(item.summary).trim().length > 0) ||
        (item.changedFiles && item.changedFiles.length > 0))
  );
  if (validItems.length === 0) return null;

  const blocks = validItems.map((item, idx) => {
    const label = item.taskNumber && String(item.taskNumber).trim()
      ? sanitizeUntrustedInline(item.taskNumber, `${idx + 1}.`)
      : `${idx + 1}.`;
    const title = sanitizeUntrustedInline(item.title, '(未命名子任务)');
    const meta: string[] = [];
    if (item.status && String(item.status).trim()) {
      meta.push(`状态：${sanitizeUntrustedInline(item.status, '')}`);
    }
    if (item.branch && String(item.branch).trim()) {
      meta.push(`分支：${sanitizeUntrustedInline(item.branch, '')}`);
    }
    if (item.commitHash && String(item.commitHash).trim()) {
      meta.push(`提交：${sanitizeUntrustedInline(item.commitHash, '')}`);
    }
    const headLine =
      meta.length > 0
        ? `${UNTRUSTED_LINE_PREFIX}[${label}] ${title}（${meta.join('，')}）`
        : `${UNTRUSTED_LINE_PREFIX}[${label}] ${title}`;

    const lines = [headLine];
    if (item.summary && String(item.summary).trim()) {
      lines.push(`${UNTRUSTED_LINE_PREFIX}摘要：`);
      lines.push(escapeUntrustedLines(String(item.summary)));
    }
    if (item.changedFiles && item.changedFiles.length > 0) {
      const files = item.changedFiles
        .map((f) => sanitizeUntrustedInline(f, ''))
        .filter((f) => f.length > 0);
      if (files.length > 0) {
        lines.push(`${UNTRUSTED_LINE_PREFIX}涉及文件：${files.join(', ')}`);
      }
    }
    return lines.join('\n');
  });

  return blocks.join(`\n${UNTRUSTED_LINE_PREFIX}\n`);
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

interface SectionState {
  name: PromptSectionName;
  title: string;
  blockId: string;
  prefix: string;
  suffix: string;
  overheadChars: number;
  body: string;
  truncated: boolean;
  dropped: boolean;
}

/**
 * 纯函数：构建 Agent 运行提示词（平台规则 + 任务规格 + 退回意见 + 前序任务摘要）。
 * - 同输入同输出（不含时间戳、随机数、文件系统/数据库/网络调用）；
 * - 不可信字段置于带转义定界符与行前缀的隔离区块中；
 * - 平台规则永不截断，超出上限时按「前序摘要 → 退回意见 → 任务规格」优先级逐段截断并标注「已截断」。
 */
export function buildPrompt(input: PromptBuildInput, options: PromptBuildOptions = {}): PromptBuildResult {
  const provider = normalizePromptProvider(options.provider);
  const limits = {
    maxTotalChars: normalizeLimit(options.limits?.maxTotalChars, DEFAULT_PROMPT_LIMITS.maxTotalChars),
    maxTaskSpecChars: normalizeLimit(options.limits?.maxTaskSpecChars, DEFAULT_PROMPT_LIMITS.maxTaskSpecChars),
    maxRevisionFeedbackChars: normalizeLimit(
      options.limits?.maxRevisionFeedbackChars,
      DEFAULT_PROMPT_LIMITS.maxRevisionFeedbackChars
    ),
    maxPredecessorSummaryChars: normalizeLimit(
      options.limits?.maxPredecessorSummaryChars,
      DEFAULT_PROMPT_LIMITS.maxPredecessorSummaryChars
    ),
  };

  // 1. 平台规则段（永不截断）
  const platformSection = renderPlatformRulesSection({
    path: sanitizeInlineValue(input.worktree?.path, '(未指定 worktree 路径)'),
    branch: sanitizeInlineValue(input.worktree?.branch, '(未指定分支)'),
    baseRef: sanitizeInlineValue(input.worktree?.baseRef, '(未指定基线)'),
    provider,
  });

  // 2. 构建各数据段并应用单段长度上限
  const sections: SectionState[] = [];

  const taskEnv = buildSectionEnvelope(SECTION_TITLES.taskSpec, BLOCK_IDS.taskSpec);
  const taskCut = truncateBodyWithMarker(formatTaskSpecBody(input.task ?? {}), limits.maxTaskSpecChars, false);
  sections.push({
    name: 'taskSpec',
    title: SECTION_TITLES.taskSpec,
    blockId: BLOCK_IDS.taskSpec,
    ...taskEnv,
    body: taskCut.body,
    truncated: taskCut.truncated,
    dropped: false,
  });

  const feedbackRaw = formatRevisionFeedbackBody(input.revisionFeedbacks);
  if (feedbackRaw !== null) {
    const fbEnv = buildSectionEnvelope(SECTION_TITLES.revisionFeedback, BLOCK_IDS.revisionFeedback);
    const fbCut = truncateBodyWithMarker(feedbackRaw, limits.maxRevisionFeedbackChars, false);
    sections.push({
      name: 'revisionFeedback',
      title: SECTION_TITLES.revisionFeedback,
      blockId: BLOCK_IDS.revisionFeedback,
      ...fbEnv,
      body: fbCut.body,
      truncated: fbCut.truncated,
      dropped: false,
    });
  }

  const predRaw = formatPredecessorBody(input.predecessorSummaries);
  if (predRaw !== null) {
    const predEnv = buildSectionEnvelope(SECTION_TITLES.predecessorTasks, BLOCK_IDS.predecessorTasks);
    const predCut = truncateBodyWithMarker(predRaw, limits.maxPredecessorSummaryChars, false);
    sections.push({
      name: 'predecessorTasks',
      title: SECTION_TITLES.predecessorTasks,
      blockId: BLOCK_IDS.predecessorTasks,
      ...predEnv,
      body: predCut.body,
      truncated: predCut.truncated,
      dropped: false,
    });
  }

  const renderAll = (): string => {
    const renderedSections = sections
      .filter((s) => !s.dropped)
      .map((s) => `${s.prefix}${s.body}${s.suffix}`);
    return [platformSection, ...renderedSections].join('\n\n');
  };

  // 3. 若总长超出 maxTotalChars，按优先级从低到高截断：前序摘要 → 退回意见 → 任务规格；平台规则永不截断
  let currentTotal = charLength(renderAll());
  if (currentTotal > limits.maxTotalChars) {
    const truncationOrder: PromptSectionName[] = ['predecessorTasks', 'revisionFeedback', 'taskSpec'];
    for (const targetName of truncationOrder) {
      if (currentTotal <= limits.maxTotalChars) break;
      const section = sections.find((s) => s.name === targetName && !s.dropped);
      if (!section) continue;

      const excess = currentTotal - limits.maxTotalChars;
      const currentBodyLen = charLength(section.body);
      const minMarkerLen = charLength(`${UNTRUSTED_LINE_PREFIX}${TRUNCATION_NOTICE}`);
      const targetBodyLen = currentBodyLen - excess;

      if (targetBodyLen >= minMarkerLen) {
        const next = truncateBodyWithMarker(section.body, targetBodyLen, section.truncated);
        section.body = next.body;
        section.truncated = true;
      } else if (section.name !== 'taskSpec') {
        // 非 taskSpec 段若连最小截断标记都放不下，则尝试仅保留简短截断说明或整体省略
        const compactNotice = `${section.title}\n${TRUNCATION_NOTICE}`;
        const saved = section.overheadChars + currentBodyLen - charLength(compactNotice);
        if (currentTotal - saved <= limits.maxTotalChars && charLength(platformSection) + charLength(compactNotice) + 2 <= limits.maxTotalChars) {
          section.prefix = `${section.title}\n`;
          section.suffix = '';
          section.body = TRUNCATION_NOTICE;
          section.truncated = true;
        } else {
          section.dropped = true;
          section.truncated = true;
        }
      } else {
        // taskSpec 尽可能保留块结构与已截断标注（若总上限连平台规则+taskSpec外壳都容不下，仍保证平台规则完整）
        const next = truncateBodyWithMarker(section.body, Math.max(charLength(TRUNCATION_NOTICE), targetBodyLen), section.truncated);
        section.body = next.body;
        section.truncated = true;
      }

      currentTotal = charLength(renderAll());
    }
  }

  let prompt = renderAll();
  const truncatedSections = sections.filter((s) => s.truncated).map((s) => s.name);
  const truncated = truncatedSections.length > 0;

  // 若某个可选段被整段省略，确保最终提示词文本里一定显式可见「已截断」标注（且仍不截断平台规则）
  if (truncated && !prompt.includes('已截断')) {
    prompt = `${prompt}\n\n${TRUNCATION_NOTICE}`;
  }

  return {
    prompt,
    provider,
    truncated,
    truncatedSections,
    charCount: charLength(prompt),
    limits,
  };
}

/**
 * 便捷方法：直接返回提示词文本。
 */
export function renderPrompt(input: PromptBuildInput, options: PromptBuildOptions = {}): string {
  return buildPrompt(input, options).prompt;
}
