import React, { useState, useMemo } from 'react';
import { marked } from 'marked';
import { Check, Copy, Code, Eye } from 'lucide-react';
import { safeCopyText } from '../../utils/clipboard';

interface MarkdownViewProps {
  content: string;
  className?: string;
  showToggle?: boolean;
  /** 隐藏内置预览/源码/复制工具条（用于已被外层面板接管工具栏的场景） */
  hideToolbar?: boolean;
  plain?: boolean;
  maxHeight?: string;
  /** 是否启用 AI 流式柔和渐显（模糊 6px -> 0、单字/词段 120ms、相邻错开 30ms） */
  enableStreamReveal?: boolean;
}

/**
 * 将编译后的 HTML 按语义块与内联词组注入错峰流式渐显动画（blur 6px -> 0, 120ms, 间隔 30ms），
 * 既完整保留 Markdown 语法高亮（标题、加粗、行内代码、列表），又实现柔和连续的 AI 流式输出感，
 * 同时控制动画节点上限以保障长文本性能。
 */
function injectStreamRevealAnimation(html: string): string {
  let stepIndex = 0;
  const maxAnimatedNodes = 64;

  return html.replace(
    /<(h[1-6]|p|li|blockquote|pre|tr)(\s[^>]*)?>/gi,
    (match, tag, attrs = '') => {
      if (stepIndex >= maxAnimatedNodes) {
        return match;
      }
      const delayMs = stepIndex * 30;
      stepIndex += 1;
      return `<${tag}${attrs} class="ai-stream-segment-block" style="animation-delay: ${delayMs}ms">`;
    }
  );
}

export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content,
  className = '',
  showToggle = true,
  hideToolbar = false,
  plain = false,
  maxHeight,
  enableStreamReveal = false,
}) => {
  const [viewMode, setViewMode] = useState<'rendered' | 'raw'>('rendered');
  const [copied, setCopied] = useState(false);

  const htmlContent = useMemo(() => {
    if (!content) return '';
    const rawHtml = marked.parse(content, {
      gfm: true,
      breaks: true,
    }) as string;
    return enableStreamReveal ? injectStreamRevealAnimation(rawHtml) : rawHtml;
  }, [content, enableStreamReveal]);

  const handleCopy = async () => {
    const success = await safeCopyText(content);
    if (success) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  return (
    <div
      className={
        plain
          ? `relative flex flex-col bg-transparent text-[var(--color-text)] ${className}`
          : `relative flex flex-col rounded-[12px] shadow-[inset_0_0_0_1px_var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)] ${className}`
      }
    >
      {showToggle && !hideToolbar && (
        <div className="flex items-center justify-between px-3 py-2 shadow-[inset_0_-1px_0_0_var(--color-border)] bg-[var(--color-surface-muted)]/40 text-xs rounded-t-[12px]">
          {/* 外圆角 10px = 内圆角 6px + 内边距 4px (p-1) */}
          <div className="flex items-center gap-1 p-1 rounded-[10px] bg-[var(--color-bg)]">
            <button
              type="button"
              onClick={() => setViewMode('rendered')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] transition-colors whitespace-nowrap font-medium cursor-pointer ${
                viewMode === 'rendered'
                  ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
              }`}
            >
              <Eye className="w-3.5 h-3.5 inline-icon" />
              <span>渲染预览</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('raw')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] transition-colors whitespace-nowrap font-medium cursor-pointer ${
                viewMode === 'raw'
                  ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-2xs'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
              }`}
            >
              <Code className="w-3.5 h-3.5 inline-icon" />
              <span>Markdown 源码</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] text-[var(--color-text-muted)] tabular-nums">
              {content.length} 字符 · {content.split('\n').length} 行
            </span>
            <button
              type="button"
              onClick={handleCopy}
              aria-live="polite"
              aria-label={copied ? '已复制全部内容' : '复制全部内容'}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-[6px] text-xs transition-all whitespace-nowrap cursor-pointer ${
                copied
                  ? 'bg-[var(--color-success-bg)] text-[var(--color-success)] animate-spring-pop font-medium'
                  : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]'
              }`}
              title="复制全部内容"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[var(--color-success)] inline-icon" />
                  <span>已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 inline-icon" />
                  <span>复制</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      <div
        className="p-4 overflow-y-auto leading-relaxed"
        style={{ maxHeight: maxHeight || undefined }}
      >
        {viewMode === 'rendered' ? (
          <div
            className="prose-clean max-w-none text-[13.5px] text-[var(--color-text)] space-y-3"
            dangerouslySetInnerHTML={{ __html: htmlContent }}
          />
        ) : (
          <pre className="font-mono text-xs text-[var(--color-text-secondary)] whitespace-pre-wrap break-all tabular-nums selection:bg-neutral-200 dark:selection:bg-neutral-800">
            {content}
          </pre>
        )}
      </div>
    </div>
  );
};
