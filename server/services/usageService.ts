import { AGENT_CATALOG } from '../../src/data/agentCatalog';
import type { SqlDatabase } from '../db/driver';
import { newId, nowIso } from '../ids';
import { localDateOf } from './budgetService';

/** 007 迁移已把 CHECK 放宽到三种；budgetService 旧签名只有两种，本文件是唯一真源 */
export type UsageSource = 'gateway' | 'estimate' | 'agent_event';

export const USAGE_SOURCES: readonly UsageSource[] = ['gateway', 'estimate', 'agent_event'];

export interface PricingRow {
  id: string;
  vendor_id: string | null;
  model_pattern: string;
  input_per_mtok_rmb: number;
  cached_input_per_mtok_rmb: number | null;
  output_per_mtok_rmb: number;
  source: 'builtin' | 'user';
  updated_at: string;
}

export interface RecordUsageInput {
  id: string;
  runId?: string | null;
  projectId?: string | null;
  executorId?: string | null;
  providerId?: string | null;
  vendorId?: string | null;
  model?: string | null;
  inputTokens?: number | null;
  cachedInputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  source: UsageSource;
  at?: Date;
}

export interface RecordUsageResult {
  id: string;
  costRmb: number | null;
  priceKnown: 0 | 1;
  isSubscription: boolean;
  matchedPattern: string | null;
}

export interface UsageCostInput {
  model?: string | null;
  providerId?: string | null;
  vendorId?: string | null;
  inputTokens?: number | null;
  cachedInputTokens?: number | null;
  outputTokens?: number | null;
}

export interface UsageCostResult {
  costRmb: number | null;
  priceKnown: 0 | 1;
  isSubscription: boolean;
  matchedPattern: string | null;
}

export interface UpsertPriceInput {
  modelPattern: string;
  vendorId?: string | null;
  inputPerMtokRmb: number;
  cachedInputPerMtokRmb?: number | null;
  outputPerMtokRmb: number;
}

/**
 * 订阅制判定：AGENT_CATALOG.kind === 'subscription'（codex / claude-code 等）。
 * 这是仓库里已有的显式标记；executors.provider_id = 'custom-api' 是自定义厂商哨兵值，
 * 不是 model_vendors.id，所以无法用架构 §8.2 的 "vendor_id 为空 = 订阅" 直接反推。
 * 同时保留 vendorId 覆盖：有自定义厂商 ID 时一定按 API Key 计费。
 */
const SUBSCRIPTION_PROVIDERS = new Set<string>(
  AGENT_CATALOG.filter((item) => item.kind === 'subscription').map((item) => item.id)
);

/**
 * 内置价格种子。仓库里没有可引用的真实价格表，以下为占位数值（需要人工核实替换），
 * 只保证量级合理、可用于跑通计价链路。source='builtin'，用户可用 PUT /pricing 覆盖。
 */
const BUILTIN_PRICES: ReadonlyArray<{
  modelPattern: string;
  input: number;
  cached: number | null;
  output: number;
}> = [
  { modelPattern: 'claude-sonnet-4*', input: 20, cached: 2, output: 100 },
  { modelPattern: 'claude-opus-4*', input: 100, cached: 10, output: 500 },
  { modelPattern: 'claude-haiku-3.5*', input: 5, cached: 0.5, output: 25 },
  { modelPattern: 'gpt-5.3-codex*', input: 10, cached: 1, output: 70 },
  { modelPattern: 'o3-mini*', input: 8, cached: 0.8, output: 30 },
  { modelPattern: 'gpt-4o*', input: 18, cached: 9, output: 70 },
];

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** 精确匹配 > 通配/前缀匹配 > 未知（架构 §8.2）；同分时厂商专属 > 全局、更长 pattern 优先 */
export function matchPrice(prices: PricingRow[], model: string, vendorId: string | null): PricingRow | null {
  const target = model.trim().toLowerCase();
  if (!target) return null;
  let best: { row: PricingRow; score: number; vendorSpecific: number; length: number } | null = null;
  for (const row of prices) {
    if (row.vendor_id && row.vendor_id !== vendorId) continue;
    const pattern = row.model_pattern.trim().toLowerCase();
    if (!pattern) continue;
    const wildcard = pattern.endsWith('*');
    const bare = wildcard ? pattern.slice(0, -1) : pattern;
    let score = 0;
    if (!wildcard && pattern === target) {
      score = 3;
    } else if (bare && target.startsWith(bare)) {
      score = 2;
    }
    if (score === 0) continue;
    const candidate = { row, score, vendorSpecific: row.vendor_id ? 1 : 0, length: bare.length };
    const better =
      !best ||
      candidate.score > best.score ||
      (candidate.score === best.score &&
        (candidate.vendorSpecific > best.vendorSpecific ||
          (candidate.vendorSpecific === best.vendorSpecific && candidate.length > best.length)));
    if (better) best = candidate;
  }
  return best?.row ?? null;
}

/** cached_input_tokens 按 input_tokens 的子集处理；未配置 cached 单价时回落到普通 input 单价 */
export function computeCostRmb(row: PricingRow, inputTokens: number, cachedInputTokens: number, outputTokens: number): number {
  const cached = Math.min(cachedInputTokens, inputTokens);
  const normalInput = inputTokens - cached;
  const cachedPrice = row.cached_input_per_mtok_rmb ?? row.input_per_mtok_rmb;
  const raw =
    (normalInput * row.input_per_mtok_rmb + cached * cachedPrice + outputTokens * row.output_per_mtok_rmb) / 1_000_000;
  return Math.round(raw * 1_000_000) / 1_000_000;
}

/** 计价唯一真源：recordUsage 与 run.usage 都从这里取 costRmb。 */
export function computeUsageCost(prices: PricingRow[], input: UsageCostInput): UsageCostResult {
  const model = str(input.model) ?? '';
  const vendorId = str(input.vendorId);
  const providerId = str(input.providerId);
  const inputTokens = num(input.inputTokens);
  const cachedInputTokens = num(input.cachedInputTokens);
  const outputTokens = num(input.outputTokens);
  const isSubscription = vendorId === null && providerId !== null && SUBSCRIPTION_PROVIDERS.has(providerId);
  if (isSubscription) {
    return { costRmb: 0, priceKnown: 1, isSubscription: true, matchedPattern: null };
  }
  const matched = matchPrice(prices, model, vendorId);
  if (!matched) {
    return { costRmb: null, priceKnown: 0, isSubscription: false, matchedPattern: null };
  }
  return {
    costRmb: computeCostRmb(matched, inputTokens, cachedInputTokens, outputTokens),
    priceKnown: 1,
    isSubscription: false,
    matchedPattern: matched.model_pattern,
  };
}

export function seedBuiltinPricing(db: SqlDatabase): number {
  return db.transaction(() => {
    let inserted = 0;
    for (const p of BUILTIN_PRICES) {
      const exists = db.prepare('SELECT 1 AS x FROM pricing WHERE model_pattern = ? LIMIT 1').get(p.modelPattern);
      if (exists) continue;
      db.prepare(
        `INSERT INTO pricing (id, vendor_id, model_pattern, input_per_mtok_rmb, cached_input_per_mtok_rmb, output_per_mtok_rmb, source, updated_at)
         VALUES (?, NULL, ?, ?, ?, ?, 'builtin', ?)`
      ).run(newId('price'), p.modelPattern, p.input, p.cached, p.output, nowIso());
      inserted += 1;
    }
    return inserted;
  });
}

export function createUsageService(
  db: SqlDatabase,
  opts: { timeZone?: string; now?: () => Date } = {}
) {
  const now = opts.now ?? (() => new Date());

  const listPricing = (): PricingRow[] =>
    db.prepare('SELECT * FROM pricing ORDER BY model_pattern, id').all<PricingRow>();

  return {
    listPricing,

    recordUsage(input: RecordUsageInput): RecordUsageResult {
      const at = input.at ?? now();
      const model = str(input.model) ?? '';
      const vendorId = str(input.vendorId);
      const providerId = str(input.providerId);
      const inputTokens = num(input.inputTokens);
      const cachedInputTokens = num(input.cachedInputTokens);
      const outputTokens = num(input.outputTokens);
      const totalTokens = input.totalTokens != null ? num(input.totalTokens) : inputTokens + outputTokens;
      const priced = computeUsageCost(listPricing(), {
        model,
        providerId,
        vendorId,
        inputTokens,
        cachedInputTokens,
        outputTokens,
      });

      db.prepare(
        `INSERT INTO usage_records
           (id, run_id, project_id, executor_id, provider_id, vendor_id, model, input_tokens, cached_input_tokens,
            output_tokens, total_tokens, cost_rmb, source, price_known, local_date, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        input.id,
        input.runId ?? null,
        input.projectId ?? null,
        input.executorId ?? null,
        providerId,
        vendorId,
        model || null,
        inputTokens,
        cachedInputTokens,
        outputTokens,
        totalTokens,
        priced.costRmb,
        input.source,
        priced.priceKnown,
        localDateOf(at, opts.timeZone),
        at.toISOString()
      );

      return {
        id: input.id,
        costRmb: priced.costRmb,
        priceKnown: priced.priceKnown,
        isSubscription: priced.isSubscription,
        matchedPattern: priced.matchedPattern,
      };
    },

    /** 用户覆盖价格：同 model_pattern + vendor_id 上覆盖为 source='user' */
    upsertUserPrice(input: UpsertPriceInput): PricingRow {
      const vendorId = str(input.vendorId);
      const existing = db
        .prepare(
          `SELECT * FROM pricing
           WHERE model_pattern = ? AND ((vendor_id IS NULL AND ? IS NULL) OR vendor_id = ?)
           ORDER BY CASE WHEN source = 'user' THEN 0 ELSE 1 END, updated_at DESC
           LIMIT 1`
        )
        .get<PricingRow>(input.modelPattern, vendorId, vendorId);
      const at = nowIso();
      const cached = input.cachedInputPerMtokRmb ?? null;
      if (existing) {
        db.prepare(
          `UPDATE pricing SET vendor_id = ?, input_per_mtok_rmb = ?, cached_input_per_mtok_rmb = ?,
             output_per_mtok_rmb = ?, source = 'user', updated_at = ? WHERE id = ?`
        ).run(vendorId, input.inputPerMtokRmb, cached, input.outputPerMtokRmb, at, existing.id);
        return db.prepare('SELECT * FROM pricing WHERE id = ?').get<PricingRow>(existing.id)!;
      }
      const id = newId('price');
      db.prepare(
        `INSERT INTO pricing (id, vendor_id, model_pattern, input_per_mtok_rmb, cached_input_per_mtok_rmb, output_per_mtok_rmb, source, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'user', ?)`
      ).run(id, vendorId, input.modelPattern, input.inputPerMtokRmb, cached, input.outputPerMtokRmb, at);
      return db.prepare('SELECT * FROM pricing WHERE id = ?').get<PricingRow>(id)!;
    },
  };
}

export type UsageService = ReturnType<typeof createUsageService>;
