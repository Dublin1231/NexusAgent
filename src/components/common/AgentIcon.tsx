import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { getAgentCatalogItem } from '../../data/agentCatalog';
import {
  AgentIconTheme,
  ResolvedAgentIcon,
  ensureAgentIconResolved,
  getCachedAgentIcon,
  shouldUseLightBackingPlate,
} from '../../utils/agentIconCache';

// 共享的 <html> .dark 类监听，确保整个应用仅维护一个 MutationObserver 且实时响应主题切换
const darkThemeListeners = new Set<() => void>();
let darkThemeObserver: MutationObserver | null = null;

function subscribeDarkTheme(listener: () => void): () => void {
  darkThemeListeners.add(listener);
  if (typeof document !== 'undefined' && !darkThemeObserver) {
    darkThemeObserver = new MutationObserver(() => {
      darkThemeListeners.forEach((cb) => cb());
    });
    darkThemeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }
  return () => {
    darkThemeListeners.delete(listener);
    if (darkThemeListeners.size === 0 && darkThemeObserver) {
      darkThemeObserver.disconnect();
      darkThemeObserver = null;
    }
  };
}

function getIsDarkThemeSnapshot(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('dark');
}

function useIsDarkTheme(): boolean {
  return useSyncExternalStore(subscribeDarkTheme, getIsDarkThemeSnapshot, () => false);
}

export interface AgentIconProps {
  /** Agent / 来源 ID，如 codex、claude-code、custom-api */
  id?: string;
  /** 可选显示名称（用于 alt / 无目录匹配时的首字母回退） */
  name?: string;
  /** 图标尺寸（像素），建议 20–24 */
  size?: number;
  className?: string;
}

/**
 * 统一 Agent 图标组件：
 * - 自定义模型（custom-api）：使用 lucide-react 通用图标
 * - 浅色模式：始终加载 /assets/agents/<id>.svg（或 .png），不使用 -dark 文件，不垫浅色底板
 * - 深色模式：优先加载 /assets/agents/<id>-dark.svg（或 .png）；存在则直接渲染原图，不垫浅色底板；
 *   找不到 -dark 文件时回退到 <id>.svg / .png 并垫浅色圆角底板；均不存在时回退为首字母圆形占位。
 */
export const AgentIcon: React.FC<AgentIconProps> = ({
  id,
  name,
  size = 20,
  className = '',
}) => {
  const catalogItem = getAgentCatalogItem(id);
  const isCustom = id === 'custom-api' || catalogItem?.kind === 'custom';
  const isDark = useIsDarkTheme();
  const iconTheme: AgentIconTheme = isDark ? 'dark' : 'light';

  const [resolvedIcon, setResolvedIcon] = useState<ResolvedAgentIcon | null | undefined>(() => {
    if (isCustom || !id || !catalogItem?.icon) return null;
    const cached = getCachedAgentIcon(id, iconTheme);
    if (cached !== undefined) return cached;
    return iconTheme === 'dark' ? getCachedAgentIcon(id, 'light') : undefined;
  });
  const [imgBroken, setImgBroken] = useState(false);

  useEffect(() => {
    setImgBroken(false);
    if (isCustom || !id || !catalogItem?.icon) {
      setResolvedIcon(null);
      return;
    }

    const cached = getCachedAgentIcon(id, iconTheme);
    if (cached !== undefined) {
      setResolvedIcon(cached);
      return;
    }

    // 切入浅色模式时绝不短暂残留深色 -dark 变体；切入深色模式时可先沿用已解码常规图标避免首字母闪烁
    if (iconTheme === 'light') {
      setResolvedIcon((prev) => (prev && !prev.isDarkVariant ? prev : undefined));
    } else {
      const lightFallback = getCachedAgentIcon(id, 'light');
      if (lightFallback) {
        setResolvedIcon(lightFallback);
      }
    }

    let cancelled = false;
    ensureAgentIconResolved(id, iconTheme).then((resolved) => {
      if (!cancelled) {
        setResolvedIcon(resolved);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [id, isCustom, catalogItem?.icon, iconTheme]);

  // 自定义模型：使用通用图标
  if (isCustom) {
    const iconPx = Math.max(12, Math.round(size * 0.6));
    return (
      <span
        data-testid={`agent-icon-${id || 'custom-api'}`}
        data-icon-mode="lucide"
        style={{ width: size, height: size }}
        className={`inline-flex items-center justify-center rounded-[6px] border border-[var(--color-border-strong)] bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] shrink-0 ${className}`}
        aria-hidden="true"
      >
        <SlidersHorizontal style={{ width: iconPx, height: iconPx }} />
      </span>
    );
  }

  // 防御：浅色模式下绝不渲染 -dark 变体
  const activeResolved =
    !imgBroken && resolvedIcon && (isDark || !resolvedIcon.isDarkVariant)
      ? resolvedIcon
      : null;

  if (activeResolved) {
    const useLightPlate = shouldUseLightBackingPlate(isDark, activeResolved);

    if (useLightPlate) {
      return (
        <span
          data-testid={`agent-icon-${id || 'unknown'}`}
          data-icon-mode="image"
          data-icon-variant="default"
          data-icon-plate="light"
          style={{ width: size, height: size }}
          className={`inline-flex items-center justify-center rounded-[6px] overflow-hidden shrink-0 bg-[#F5F5F7] p-[2px] ${className}`}
        >
          <img
            src={activeResolved.url}
            alt={name || catalogItem?.name || id || 'Agent'}
            width={size}
            height={size}
            loading="eager"
            decoding="sync"
            onError={() => setImgBroken(true)}
            className="w-full h-full object-contain block select-none"
          />
        </span>
      );
    }

    return (
      <img
        data-testid={`agent-icon-${id || 'unknown'}`}
        data-icon-mode="image"
        data-icon-variant={activeResolved.isDarkVariant ? 'dark' : 'default'}
        data-icon-plate="none"
        src={activeResolved.url}
        alt={name || catalogItem?.name || id || 'Agent'}
        width={size}
        height={size}
        loading="eager"
        decoding="sync"
        onError={() => setImgBroken(true)}
        style={{ width: size, height: size }}
        className={`inline-block object-contain shrink-0 select-none ${className}`}
      />
    );
  }

  // 加载尚未完成或文件不存在：稳定展示首字母圆形占位（绝不出现空白闪屏）
  const fallbackLabel =
    catalogItem?.shortBadge ||
    (name ? name.trim().slice(0, 2).toUpperCase() : '?');
  const isTwoChars = fallbackLabel.length >= 2;
  const fontSize = Math.max(9, Math.round(size * (isTwoChars ? 0.44 : 0.52)));

  return (
    <span
      data-testid={`agent-icon-${id || 'unknown'}`}
      data-icon-mode="fallback"
      style={{ width: size, height: size, fontSize }}
      className={`inline-flex items-center justify-center rounded-full border border-[var(--color-border-strong)] bg-[var(--color-surface-muted)] text-[var(--color-text)] font-semibold leading-none tracking-tight select-none shrink-0 ${className}`}
      aria-hidden="true"
    >
      {fallbackLabel}
    </span>
  );
};
