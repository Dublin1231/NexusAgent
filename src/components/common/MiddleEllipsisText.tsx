import React from 'react';
import { formatMiddleEllipsis } from '../../utils/chatHelpers';

interface MiddleEllipsisTextProps {
  text: string;
  maxChars?: number;
  className?: string;
  title?: string;
}

/**
 * 长文件名中间用省略号，后缀完整保留。
 * 同时兼顾确定性字符截断与弹性容器布局，确保文件扩展名（如 .tsx / .md / .png）始终完整可见。
 */
function estimateVisualWidth(str: string): number {
  let width = 0;
  for (const ch of str) {
    // CJK / fullwidth characters occupy ~2 Latin character widths
    width += ch.charCodeAt(0) > 0x2e7f ? 2 : 1;
  }
  return width;
}

export const MiddleEllipsisText: React.FC<MiddleEllipsisTextProps> = ({
  text,
  maxChars = 26,
  className = '',
  title,
}) => {
  const parts = formatMiddleEllipsis(text, maxChars);

  if (!parts.isTruncated) {
    const trimmed = text.trim();
    const lastDot = trimmed.lastIndexOf('.');
    const hasExt = lastDot > 2 && lastDot < trimmed.length - 1;
    // When visual width exceeds maxChars (common with CJK filenames like "系统架构设计文档 v1.0.md"),
    // split into flex head (CSS truncate) + fixed tail (preserving extension) so it never cuts mid-word on the right.
    if (hasExt && estimateVisualWidth(trimmed) > maxChars) {
      const ext = trimmed.slice(lastDot);
      const tailStart = Math.max(2, lastDot - 4);
      const head = trimmed.slice(0, tailStart);
      const tail = trimmed.slice(tailStart);
      if (head.length >= 2 && ext.length <= 8) {
        return (
          <span
            className={`inline-flex items-baseline min-w-0 max-w-full ${className}`}
            title={title || text}
            aria-label={text}
          >
            <span className="truncate min-w-0">{head}</span>
            <span className="shrink-0 whitespace-nowrap">{tail}</span>
          </span>
        );
      }
    }

    return (
      <span
        className={`inline-flex items-baseline min-w-0 max-w-full ${className}`}
        title={title || text}
      >
        <span className="truncate">{text}</span>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-baseline min-w-0 max-w-full ${className}`}
      title={title || text}
      aria-label={text}
    >
      <span className="truncate shrink min-w-0">{parts.head}</span>
      <span className="shrink-0 opacity-75 select-none">...</span>
      <span className="shrink-0 whitespace-nowrap">{parts.tail}</span>
    </span>
  );
};
