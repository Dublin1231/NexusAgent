-- 007：重建 usage_records（放宽 source CHECK 至 gateway/estimate/agent_event 并合入扩展列）、pricing、run_steps、runs 用量与计时字段（架构 §4.2）。
-- 注：由 migrate.ts 在单事务中执行；需临时关闭外键检查（见下方指令），完成后在事务内做 PRAGMA foreign_key_check 并恢复。
-- 注：usage_records.local_date 已在 003 中存在，不再新增 local_day；保留 vendor_id（对应自定义厂商 ID，与 provider_id 语义不同）。
-- nexus:foreign_keys=off

CREATE TABLE usage_records_new (
  id TEXT PRIMARY KEY,
  run_id TEXT REFERENCES runs (id),
  goal_id TEXT,
  project_id TEXT,
  executor_id TEXT,
  provider_id TEXT,
  vendor_id TEXT,
  model TEXT,
  input_tokens INTEGER,
  cached_input_tokens INTEGER,
  output_tokens INTEGER,
  total_tokens INTEGER,
  cost_rmb REAL,
  source TEXT NOT NULL CHECK (source IN ('gateway', 'estimate', 'agent_event')),
  price_known INTEGER NOT NULL DEFAULT 1 CHECK (price_known IN (0, 1)),
  local_date TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);

INSERT INTO usage_records_new (
  id, run_id, project_id, provider_id, model,
  input_tokens, output_tokens, total_tokens, cost_rmb,
  source, local_date, recorded_at
)
SELECT
  id, run_id, project_id, provider_id, model,
  input_tokens, output_tokens, total_tokens, cost_rmb,
  source, local_date, recorded_at
FROM usage_records;

DROP TABLE usage_records;

ALTER TABLE usage_records_new RENAME TO usage_records;

CREATE INDEX ix_usage_local_date ON usage_records (local_date);
CREATE INDEX ix_usage_run ON usage_records (run_id);

CREATE TABLE pricing (
  id TEXT PRIMARY KEY,
  vendor_id TEXT,
  model_pattern TEXT NOT NULL,
  input_per_mtok_rmb REAL NOT NULL,
  cached_input_per_mtok_rmb REAL,
  output_per_mtok_rmb REAL NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('builtin', 'user')),
  updated_at TEXT NOT NULL
);

CREATE TABLE run_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs (id),
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  started_at TEXT NOT NULL,
  ended_at TEXT,
  UNIQUE (run_id, seq)
);

ALTER TABLE runs ADD COLUMN session_ref TEXT;
ALTER TABLE runs ADD COLUMN timeout_class TEXT;
ALTER TABLE runs ADD COLUMN last_output_at TEXT;
ALTER TABLE runs ADD COLUMN paused_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN worktree_id TEXT;
ALTER TABLE runs ADD COLUMN input_tokens INTEGER;
ALTER TABLE runs ADD COLUMN output_tokens INTEGER;
ALTER TABLE runs ADD COLUMN cost_rmb REAL;
ALTER TABLE runs ADD COLUMN usage_source TEXT;
