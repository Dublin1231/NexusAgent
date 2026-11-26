import type express from 'express';
import type { ValidationFieldError } from '../src/shared/apiContracts';
import { validationFailed } from './errors';

/** 路由入口的一次性请求校验（手写，沿用 apiContracts 风格）；service 层信任类型，不重复防御 */
export class Checker {
  readonly errors: ValidationFieldError[] = [];
  constructor(private readonly src: Record<string, unknown>) {}

  private fail(field: string, rule: string, message: string) {
    this.errors.push({ field, rule, message });
    return undefined;
  }

  str(field: string, opts: { required?: boolean; min?: number; max?: number; pattern?: RegExp; label?: string } = {}) {
    const raw = this.src[field];
    const label = opts.label || field;
    if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
      return opts.required ? this.fail(field, 'required', `${label}不能为空`) : undefined;
    }
    if (typeof raw !== 'string') return this.fail(field, 'type:string', `${label}必须是字符串`);
    const v = raw.trim();
    if (opts.min !== undefined && v.length < opts.min) return this.fail(field, `min:${opts.min}`, `${label}至少 ${opts.min} 个字符`);
    if (opts.max !== undefined && v.length > opts.max) return this.fail(field, `max:${opts.max}`, `${label}最多 ${opts.max} 个字符`);
    if (opts.pattern && !opts.pattern.test(v)) return this.fail(field, 'pattern', `${label}格式不合法`);
    return v;
  }

  oneOf<T extends string>(field: string, values: readonly T[], opts: { required?: boolean } = {}): T | undefined {
    const raw = this.src[field];
    if (raw === undefined || raw === null || raw === '') {
      return opts.required ? this.fail(field, 'required', `${field}不能为空`) : undefined;
    }
    if (!values.includes(raw as T)) return this.fail(field, `enum:${values.join('|')}`, `${field}必须是 ${values.join(' / ')} 之一`);
    return raw as T;
  }

  bool(field: string): boolean | undefined {
    const raw = this.src[field];
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'boolean') return this.fail(field, 'type:boolean', `${field}必须是布尔值`);
    return raw;
  }

  strArray(field: string, opts: { pattern?: RegExp; max?: number } = {}): string[] | undefined {
    const raw = this.src[field];
    if (raw === undefined || raw === null) return undefined;
    if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string' || !x.trim() || (opts.pattern && !opts.pattern.test(x)))) {
      return this.fail(field, 'type:string[]', `${field}必须是非空字符串数组`);
    }
    if (opts.max !== undefined && raw.length > opts.max) return this.fail(field, `max:${opts.max}`, `${field}最多 ${opts.max} 项`);
    return raw.map((x: string) => x.trim());
  }

  objArray<T>(field: string, isItem: (x: any) => boolean, message: string): T[] | undefined {
    const raw = this.src[field];
    if (raw === undefined || raw === null) return undefined;
    if (!Array.isArray(raw) || raw.length > 50 || !raw.every(isItem)) return this.fail(field, 'shape', message);
    return raw as T[];
  }

  /** 抛出 40002（若有错误） */
  done() {
    if (this.errors.length) throw validationFailed(this.errors);
  }
}

export function body(req: express.Request): Record<string, unknown> {
  return req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
}

/** 乐观锁版本：`If-Match` 请求头或 body.expectedVersion，二者必须给一个 */
export function readExpectedVersion(req: express.Request): number {
  const header = req.get('if-match');
  const raw = header !== undefined ? header.replace(/^W\//, '').replace(/"/g, '').trim() : body(req).expectedVersion;
  const n = typeof raw === 'string' && raw !== '' ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) {
    throw validationFailed([
      { field: 'expectedVersion', rule: 'required', message: '更新必须携带当前版本（If-Match 或 expectedVersion）' },
    ]);
  }
  return n;
}

export interface PageQuery {
  page: number;
  pageSize: number;
  order: 'ASC' | 'DESC';
  sortColumn: string;
}

export function readPageQuery(req: express.Request, sortColumns: Record<string, string>, defaultSort: string): PageQuery {
  const q = req.query as Record<string, unknown>;
  const errors: ValidationFieldError[] = [];
  const page = q.page === undefined ? 1 : Number(q.page);
  const pageSize = q.pageSize === undefined ? 20 : Number(q.pageSize);
  if (!Number.isInteger(page) || page < 1) errors.push({ field: 'page', rule: 'min:1', message: 'page 必须是 >= 1 的整数' });
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100)
    errors.push({ field: 'pageSize', rule: 'range:1..100', message: 'pageSize 必须在 1..100 之间' });
  const order = q.order === undefined ? 'desc' : q.order;
  if (order !== 'asc' && order !== 'desc') errors.push({ field: 'order', rule: 'enum:asc|desc', message: 'order 只能是 asc 或 desc' });
  const sort = q.sort === undefined ? defaultSort : String(q.sort);
  if (!sortColumns[sort]) errors.push({ field: 'sort', rule: `enum:${Object.keys(sortColumns).join('|')}`, message: 'sort 字段不支持' });
  if (errors.length) throw validationFailed(errors);
  return { page, pageSize, order: order === 'asc' ? 'ASC' : 'DESC', sortColumn: sortColumns[sort] };
}

export function queryStr(req: express.Request, name: string): string | undefined {
  const v = (req.query as Record<string, unknown>)[name];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}
