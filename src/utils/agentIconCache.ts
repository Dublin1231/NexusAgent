import { AGENT_CATALOG, getAgentCatalogItem } from '../data/agentCatalog';

export type AgentIconTheme = 'light' | 'dark';

export interface AgentIconCandidate {
  url: string;
  isDarkVariant: boolean;
}

export interface ResolvedAgentIcon {
  url: string;
  isDarkVariant: boolean;
}

/**
 * 构建某 Agent ID 在指定主题下的有序候选图标列表：
 * - 浅色模式：仅使用 <id>.svg / <id>.png，绝不使用 -dark 文件。
 * - 深色模式：优先 <id>-dark.svg / <id>-dark.png，其次回退到 <id>.svg / <id>.png。
 */
export function getAgentIconCandidateEntries(
  id?: string,
  theme: AgentIconTheme = 'light'
): AgentIconCandidate[] {
  const item = getAgentCatalogItem(id);
  if (!item?.icon) return [];

  const primary = item.icon;
  const hasKnownExt = /\.(png|svg)$/i.test(primary);
  const baseNoExt = hasKnownExt ? primary.replace(/\.(png|svg)$/i, '') : primary;

  const defaultCandidates: AgentIconCandidate[] = hasKnownExt
    ? [
        { url: `${baseNoExt}.svg`, isDarkVariant: false },
        { url: `${baseNoExt}.png`, isDarkVariant: false },
      ]
    : [{ url: primary, isDarkVariant: false }];

  if (theme === 'dark' && hasKnownExt) {
    const darkCandidates: AgentIconCandidate[] = [
      { url: `${baseNoExt}-dark.svg`, isDarkVariant: true },
      { url: `${baseNoExt}-dark.png`, isDarkVariant: true },
    ];
    return [...darkCandidates, ...defaultCandidates];
  }

  return defaultCandidates;
}

/**
 * 返回候选图标 URL 字符串列表（按优先级排序）。
 */
export function getAgentIconCandidates(
  id?: string,
  theme: AgentIconTheme = 'light'
): string[] {
  return getAgentIconCandidateEntries(id, theme).map((entry) => entry.url);
}

/**
 * 判断在当前主题下是否需要为已加载的图标垫浅色圆角底板：
 * - 仅在深色模式下回退到常规图标（未命中 -dark 变体）时垫浅色底板；
 * - 深色模式命中 -dark 变体、或浅色模式下均直接展示原图，不垫浅色底板。
 */
export function shouldUseLightBackingPlate(
  isDark: boolean,
  resolved: ResolvedAgentIcon | null | undefined
): boolean {
  return Boolean(isDark && resolved && !resolved.isDarkVariant);
}

export type IconProbeLoader = (url: string) => Promise<boolean>;

/**
 * 并行探测有序候选列表，但严格按候选顺序返回首个可用项：
 * - 若高优先级候选已成功，则无需等待低优先级候选即可立刻返回；
 * - 若低优先级候选先于高优先级候选返回成功，会等待高优先级候选落定，确保 -dark 永远优先于常规图标；
 * - 全部失败返回 null。
 */
export async function resolveFirstAvailableCandidate<T extends string | AgentIconCandidate>(
  candidates: T[],
  loader: IconProbeLoader
): Promise<T | null> {
  if (candidates.length === 0) return null;

  return new Promise<T | null>((resolve) => {
    let settled = false;
    const states: Array<'pending' | 'ok' | 'fail'> = candidates.map(() => 'pending');

    const trySettle = () => {
      if (settled) return;
      for (let i = 0; i < candidates.length; i += 1) {
        if (states[i] === 'pending') {
          return;
        }
        if (states[i] === 'ok') {
          settled = true;
          resolve(candidates[i]);
          return;
        }
      }
      settled = true;
      resolve(null);
    };

    candidates.forEach((candidate, index) => {
      const url = typeof candidate === 'string' ? candidate : candidate.url;
      loader(url)
        .then((ok) => {
          states[index] = ok ? 'ok' : 'fail';
          trySettle();
        })
        .catch(() => {
          states[index] = 'fail';
          trySettle();
        });
    });
  });
}

export async function resolveFirstAvailableIcon(
  candidates: string[],
  loader: IconProbeLoader
): Promise<string | null> {
  return resolveFirstAvailableCandidate(candidates, loader);
}

function makeCacheKey(id: string, theme: AgentIconTheme): string {
  return `${theme}:${id}`;
}

// 模块级已解析图标缓存（按 theme:id 隔离；ResolvedAgentIcon = 已就绪且已解码；null = 确认缺失）
const resolvedIconCache = new Map<string, ResolvedAgentIcon | null>();
// 进行中的探测 Promise 去重
const inFlightProbes = new Map<string, Promise<ResolvedAgentIcon | null>>();
// 保留已解码的 Image 实例引用，防止浏览器在弹窗关闭后释放内存缓存导致再次打开闪烁
const pinnedDecodedImages = new Map<string, HTMLImageElement>();

function defaultBrowserImageLoader(url: string): Promise<boolean> {
  if (typeof window === 'undefined' || typeof Image === 'undefined') {
    return Promise.resolve(false);
  }
  if (pinnedDecodedImages.has(url)) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const img = new Image();
    img.decoding = 'async';

    const finishSuccess = () => {
      pinnedDecodedImages.set(url, img);
      resolve(true);
    };

    img.onload = () => {
      if (img.naturalWidth === 0 && img.naturalHeight === 0) {
        resolve(false);
        return;
      }
      if (typeof img.decode === 'function') {
        img.decode().then(finishSuccess, finishSuccess);
      } else {
        finishSuccess();
      }
    };
    img.onerror = () => resolve(false);
    img.src = url;
  });
}

export function getCachedAgentIcon(
  id?: string,
  theme: AgentIconTheme = 'light'
): ResolvedAgentIcon | null | undefined {
  if (!id) return null;
  const key = makeCacheKey(id, theme);
  if (!resolvedIconCache.has(key)) return undefined;
  return resolvedIconCache.get(key);
}

export function getCachedAgentIconUrl(
  id?: string,
  theme: AgentIconTheme = 'light'
): string | null | undefined {
  const cached = getCachedAgentIcon(id, theme);
  if (cached === undefined) return undefined;
  return cached ? cached.url : null;
}

export function ensureAgentIconResolved(
  id?: string,
  themeOrLoader: AgentIconTheme | IconProbeLoader = 'light',
  maybeLoader?: IconProbeLoader
): Promise<ResolvedAgentIcon | null> {
  const theme: AgentIconTheme = typeof themeOrLoader === 'string' ? themeOrLoader : 'light';
  const loader: IconProbeLoader =
    typeof themeOrLoader === 'function'
      ? themeOrLoader
      : maybeLoader ?? defaultBrowserImageLoader;

  if (!id) return Promise.resolve(null);
  const key = makeCacheKey(id, theme);
  if (resolvedIconCache.has(key)) {
    return Promise.resolve(resolvedIconCache.get(key) ?? null);
  }
  const existing = inFlightProbes.get(key);
  if (existing) return existing;

  const candidates = getAgentIconCandidateEntries(id, theme);
  if (candidates.length === 0) {
    resolvedIconCache.set(key, null);
    return Promise.resolve(null);
  }

  const probe = resolveFirstAvailableCandidate(candidates, loader).then((winner) => {
    const resolved: ResolvedAgentIcon | null = winner
      ? { url: winner.url, isDarkVariant: winner.isDarkVariant }
      : null;
    resolvedIconCache.set(key, resolved);
    inFlightProbes.delete(key);
    return resolved;
  });

  inFlightProbes.set(key, probe);
  return probe;
}

const preloadedThemes = new Set<AgentIconTheme>();

/**
 * 在应用启动或切换主题时静默预加载并解码当前主题对应的所有目录 Agent 图标：
 * - 浅色模式仅预加载 <id>.svg / .png；
 * - 深色模式预加载 <id>-dark.svg / .png 及回退图标；
 * 确保首次打开下拉菜单、设置「模型来源」或「执行者」页时首帧即完整呈现，不出现白屏/空白闪烁。
 */
export function preloadAllAgentIcons(theme: AgentIconTheme = 'light'): void {
  if (typeof window === 'undefined' || preloadedThemes.has(theme)) return;
  preloadedThemes.add(theme);
  for (const item of AGENT_CATALOG) {
    if (item.icon) {
      void ensureAgentIconResolved(item.id, theme);
    }
  }
}

export function clearAgentIconCacheForTest(): void {
  resolvedIconCache.clear();
  inFlightProbes.clear();
  pinnedDecodedImages.clear();
  preloadedThemes.clear();
}
