import React, { useSyncExternalStore } from 'react';
import {
  BRAND_LOGO_DARK_DATA_URI,
  BRAND_LOGO_LIGHT_DATA_URI,
} from '../../assets/brand/brandLogoData';

// 模块加载时立即预解码亮/暗两版内联 Data URI，确保首帧及主题切换 0ms 渲染、无白屏/空白闪烁
const decodedBrandImages: HTMLImageElement[] = [];
if (typeof window !== 'undefined' && typeof Image !== 'undefined') {
  for (const uri of [BRAND_LOGO_LIGHT_DATA_URI, BRAND_LOGO_DARK_DATA_URI]) {
    const img = new Image();
    img.decoding = 'sync';
    img.src = uri;
    if (typeof img.decode === 'function') {
      void img.decode().catch(() => {});
    }
    decodedBrandImages.push(img);
  }
}

const brandThemeListeners = new Set<() => void>();
let brandThemeObserver: MutationObserver | null = null;

function subscribeDarkClass(listener: () => void): () => void {
  brandThemeListeners.add(listener);
  if (typeof document !== 'undefined' && !brandThemeObserver) {
    brandThemeObserver = new MutationObserver(() => {
      brandThemeListeners.forEach((cb) => cb());
    });
    brandThemeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }
  return () => {
    brandThemeListeners.delete(listener);
    if (brandThemeListeners.size === 0 && brandThemeObserver) {
      brandThemeObserver.disconnect();
      brandThemeObserver = null;
    }
  };
}

function getDarkClassSnapshot(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('dark');
}

export interface BrandLogoProps {
  /** 可选显式指定主题；省略时自动跟随全局亮/暗主题 */
  theme?: 'light' | 'dark';
  /** 像素尺寸（同时设置 width/height 属性避免布局抖动） */
  size?: number;
  alt?: string;
  className?: string;
}

/**
 * 项目品牌 Logo 组件（NexusAgent）：
 * 直接使用内联预解码的 Retina PNG Data URI，无需等待外部图片网络请求，
 * 消除首次加载与亮暗主题切换时 Logo 区域长达数秒的空白/白屏状态。
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  theme,
  size = 32,
  alt = 'NexusAgent',
  className = '',
}) => {
  const htmlIsDark = useSyncExternalStore(
    subscribeDarkClass,
    getDarkClassSnapshot,
    () => false
  );
  const isDark = theme ? theme === 'dark' : htmlIsDark;
  const src = isDark ? BRAND_LOGO_DARK_DATA_URI : BRAND_LOGO_LIGHT_DATA_URI;

  return (
    <img
      data-testid="brand-logo"
      data-brand-theme={isDark ? 'dark' : 'light'}
      src={src}
      alt={alt}
      width={size}
      height={size}
      loading="eager"
      decoding="sync"
      draggable={false}
      className={`object-contain shrink-0 select-none ${className}`}
    />
  );
};
