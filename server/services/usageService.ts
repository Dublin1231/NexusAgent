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
  goalId?: string | null;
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

/**
 * 网关侧上报的单个运行用量。契约只定义「按运行 key（NEXUS_RUN_ID）关联」与
 * `source='gateway'`（ARCHITECTURE §8.1），Magpie 的具体查询端点待 402b-2 实测；
 * 本接口是运行链路唯一的网关用量入账接缝，由调用方（未来的网关用量拉取器/替身）
 * 负责把网关数据整理成该形状。
 */
export interface GatewayRunUsageInput {
  runId: string;
  model?: string | null;
  inputTokens?: number | null;
  cachedInputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  at?: Date;
}

/** 同一运行两个来源的 token 偏差（ARCHITECTURE §8.1：偏差超过 10% 写诊断） */
export interface UsageDeviation {
  gatewayTotalTokens: number;
  agentEventTotalTokens: number;
  /** |gateway - agent_event| / gateway */
  ratio: number;
}

export interface GatewayRunUsageResult {
  recorded: RecordUsageResult;
  association: {
    runId: string;
    goalId: string | null;
    projectId: string | null;
    executorId: string | null;
    providerId: string | null;
    vendorId: string | null;
  };
  deviation: UsageDeviation | null;
}

/** ARCHITECTURE §8.1 的偏差阈值：超过 10% 视为两个来源不一致 */
export const GATEWAY_USAGE_DEVIATION_RATIO = 0.1;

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

  const recordUsage = (input: RecordUsageInput): RecordUsageResult => {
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
         (id, run_id, goal_id, project_id, executor_id, provider_id, vendor_id, model, input_tokens,
          cached_input_tokens, output_tokens, total_tokens, cost_rmb, source, price_known, local_date, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      input.id,
      input.runId ?? null,
      input.goalId ?? null,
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
  };

  return {
    listPricing,

    recordUsage,

    /**
     * 网关用量入账（BE-406）：按 runId 关联 run/task/goal/executor/vendor，写 source='gateway'，
     * 同步累加 runs 的 token 与金额，并返回与同一运行 agent_event 来源的 token 偏差。
     * 偏差是否写诊断由调用方（runService）决定，保持本层为纯数据服务。
     */
    recordGatewayRunUsage(input: GatewayRunUsageInput): GatewayRunUsageResult {
      const runId = str(input.runId);
      if (!runId) throw new Error('recordGatewayRunUsage 需要 runId');
      const row = db
        .prepare(
          `SELECT r.goal_id, t.project_id, r.executor_id, e.provider_id, e.vendor_id
           FROM runs r
           LEFT JOIN tasks t ON t.id = r.task_id
           LEFT JOIN executors e ON e.id = r.executor_id
           WHERE r.id = ?`
        )
        .get<{
          goal_id: string | null;
          project_id: string | null;
          executor_id: string | null;
          provider_id: string | null;
          vendor_id: string | null;
        }>(runId);
      if (!row) throw new Error(`运行不存在：${runId}`);

      const at = input.at ?? now();
      const recorded = recordUsage({
        id: newId('usage'),
        runId,
        goalId: row.goal_id,
        projectId: row.project_id,
        executorId: row.executor_id,
        providerId: row.provider_id,
        vendorId: row.vendor_id,
        model: input.model,
        inputTokens: input.inputTokens,
        cachedInputTokens: input.cachedInputTokens,
        outputTokens: input.outputTokens,
        totalTokens: input.totalTokens,
        source: 'gateway',
        at,
      });

      const inputTokens = num(input.inputTokens);
      const outputTokens = num(input.outputTokens);
      db.prepare(
        `UPDATE runs SET
           input_tokens = COALESCE(input_tokens, 0) + ?,
           output_tokens = COALESCE(output_tokens, 0) + ?,
           cost_rmb = CASE WHEN ? IS NULL THEN cost_rmb ELSE COALESCE(cost_rmb, 0) + ? END,
           usage_source = 'gateway',
           updated_at = ?
         WHERE id = ?`
      ).run(inputTokens, outputTokens, recorded.costRmb, recorded.costRmb, nowIso(), runId);

      const sums = db
        .prepare(
          `SELECT source, COALESCE(SUM(total_tokens), 0) AS tokens, COUNT(*) AS count
           FROM usage_records
           WHERE run_id = ? AND source IN ('gateway', 'agent_event')
           GROUP BY source`
        )
        .all<{ source: string; tokens: number; count: number }>(runId);
      const gateway = sums.find((s) => s.source === 'gateway');
      const agent = sums.find((s) => s.source === 'agent_event');
      let deviation: UsageDeviation | null = null;
      if (gateway && agent && Number(gateway.tokens) > 0 && Number(agent.count) > 0) {
        const gatewayTotalTokens = Number(gateway.tokens);
        const agentEventTotalTokens = Number(agent.tokens);
        const ratio = Math.abs(gatewayTotalTokens - agentEventTotalTokens) / gatewayTotalTokens;
        deviation = { gatewayTotalTokens, agentEventTotalTokens, ratio };
      }

      return {
        recorded,
        association: {
          runId,
          goalId: row.goal_id,
          projectId: row.project_id,
          executorId: row.executor_id,
          providerId: row.provider_id,
          vendorId: row.vendor_id,
        },
        deviation,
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
