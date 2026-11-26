-- 007：usage_records 扩展、pricing、run_steps、runs 用量与计时字段（架构 §4.2）。
-- 注：usage_records 的 run_id / model / input_tokens / output_tokens / source 已在 003 中存在，此处跳过以免重复添加。

ALTER TABLE usage_records ADD COLUMN goal_id TEXT;
ALTER TABLE usage_records ADD COLUMN executor_id TEXT;
ALTER TABLE usage_records ADD COLUMN vendor_id TEXT;
ALTER TABLE usage_records ADD COLUMN cached_input_tokens INTEGER;
ALTER TABLE usage_records ADD COLUMN price_known INTEGER NOT NULL DEFAULT 1 CHECK (price_known IN (0, 1));
ALTER TABLE usage_records ADD COLUMN local_day TEXT;
CREATE INDEX ix_usage_local_day ON usage_records (local_day);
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
