/**
 * HTTP 基础客户端与模式判定。
 * 数据模式由服务端注入的 <meta name="nexus-data-mode"> 决定。
 * demo 下只有已迁移到 API 的 store 调用后端，未迁移 store 仍使用本地演示数据。
 */
export type DataMode = 'demo' | 'real';

export function readDataMode(): DataMode {
  if (typeof document === 'undefined') return 'demo';
  return document.querySelector('meta[name="nexus-data-mode"]')?.getAttribute('content') === 'real' ? 'real' : 'demo';
}

export function readApiBacked(): boolean {
  return true;
}

export function readLocalToken(): string {
  if (typeof document === 'undefined') return '';
  return document.querySelector('meta[name="nexus-local-token"]')?.getAttribute('content')?.trim() || '';
}

export interface RealApiError {
  status: number;
  code?: number;
  message: string;
}

export const enc = encodeURIComponent;

export async function apiCall<T>(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<T> {
  const token = readLocalToken();
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { 'x-nexus-local-token': token } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    throw { status: res.status, message: `服务响应格式异常 (HTTP ${res.status})` } as RealApiError;
  }
  if (!res.ok || payload?.code !== 0) {
    throw {
      status: res.status,
      code: payload?.code,
      message: payload?.errors?.[0]?.message || payload?.message || `请求失败 (${res.status})`,
    } as RealApiError;
  }
  return payload.data as T;
}
