/**
 * Pure, deterministic helpers for Chat UI interactions, split-pane math,
 * middle-ellipsis file truncation, and IME composition guard.
 */

export interface ImeKeyCheckInput {
  isComposing?: boolean;
  keyCode?: number;
  shiftKey?: boolean;
}

export const IME_POST_COMPOSITION_GRACE_MS = 500;
export const AUTO_FOLLOW_THRESHOLD_PX = 40;
export const JUMP_TO_LATEST_THRESHOLD_PX = 120;
export const SPLIT_COLLAPSE_THRESHOLD_PCT = 82;
export const SPLIT_DEFAULT_PCT = 50;
export const SPLIT_MIN_LEFT_PCT = 35;

/**
 * 1. 中文输入法还在选字时（isComposing 或 keyCode 229），按回车不发送；
 *    选字结束后 500ms 内的回车也拦掉。
 */
export function shouldBlockEnterSend(
  event: ImeKeyCheckInput,
  lastCompositionEndAt: number,
  now: number,
  graceMs: number = IME_POST_COMPOSITION_GRACE_MS
): boolean {
  if (event.shiftKey) return true;
  if (event.isComposing || event.keyCode === 229) return true;
  if (lastCompositionEndAt > 0 && now - lastCompositionEndAt < graceMs) return true;
  return false;
}

/**
 * 2. 离底部 40px 以内才自动跟随新消息；离底部超过 120px 时显示「跳至最新」按钮。
 */
export interface ScrollMetricsResult {
  distanceToBottom: number;
  isNearBottom: boolean;
  showJumpToLatest: boolean;
}

export function evaluateScrollPosition(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number
): ScrollMetricsResult {
  const distanceToBottom = Math.max(0, scrollHeight - scrollTop - clientHeight);
  return {
    distanceToBottom,
    isNearBottom: distanceToBottom <= AUTO_FOLLOW_THRESHOLD_PX,
    showJumpToLatest: distanceToBottom > JUMP_TO_LATEST_THRESHOLD_PX,
  };
}

/**
 * 4. 外圆角 = 内圆角 + 内边距
 */
export function computeOuterRadius(innerRadiusPx: number, paddingPx: number): number {
  return innerRadiusPx + paddingPx;
}

/**
 * 5. 拖动分栏：左栏超过 82% 时自动收起右栏，否则限制在合理区间内。
 */
export interface SplitRatioResolution {
  shouldCollapseRight: boolean;
  leftPercent: number;
}

export function resolveSplitRatio(rawLeftPercent: number): SplitRatioResolution {
  if (rawLeftPercent > SPLIT_COLLAPSE_THRESHOLD_PCT) {
    return {
      shouldCollapseRight: true,
      leftPercent: 100,
    };
  }
  const clamped = Math.min(
    SPLIT_COLLAPSE_THRESHOLD_PCT,
    Math.max(SPLIT_MIN_LEFT_PCT, Math.round(rawLeftPercent * 10) / 10)
  );
  return {
    shouldCollapseRight: false,
    leftPercent: clamped,
  };
}

/**
 * 6. 长文件名中间用省略号，后缀完整保留。
 */
export interface MiddleEllipsisParts {
  display: string;
  head: string;
  tail: string;
  isTruncated: boolean;
}

export function formatMiddleEllipsis(fileName: string, maxChars: number = 24): MiddleEllipsisParts {
  const trimmed = fileName.trim();
  if (trimmed.length <= maxChars) {
    return {
      display: trimmed,
      head: trimmed,
      tail: '',
      isTruncated: false,
    };
  }

  const lastDotIndex = trimmed.lastIndexOf('.');
  const hasExtension = lastDotIndex > 0 && lastDotIndex < trimmed.length - 1;
  const ext = hasExtension ? trimmed.slice(lastDotIndex) : '';
  const baseName = hasExtension ? trimmed.slice(0, lastDotIndex) : trimmed;

  // Always preserve full extension + at least 4 trailing chars of the basename
  const preservedTailChars = Math.min(Math.max(4, Math.floor((maxChars - ext.length - 3) * 0.4)), baseName.length);
  const tail = baseName.slice(baseName.length - preservedTailChars) + ext;
  const availableHeadChars = Math.max(4, maxChars - tail.length - 3);
  const head = baseName.slice(0, availableHeadChars);

  return {
    display: `${head}...${tail}`,
    head,
    tail,
    isTruncated: true,
  };
}

/**
 * Tokenize AI streaming text into smooth visual segments (words / CJK clusters)
 * while bounding total animated node count on long text for zero performance overhead.
 */
export function segmentStreamingText(text: string, maxAnimatedSegments: number = 90): string[] {
  if (!text) return [];
  const rawTokens = text.match(/[\u4e00-\u9fa5]{1,2}|[^\u4e00-\u9fa5\s]+|\s+/g) || [text];
  if (rawTokens.length <= maxAnimatedSegments) {
    return rawTokens;
  }
  const headTokens = rawTokens.slice(0, maxAnimatedSegments - 1);
  const restCombined = rawTokens.slice(maxAnimatedSegments - 1).join('');
  return [...headTokens, restCombined];
}
