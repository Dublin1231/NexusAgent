-- 010：事件 Outbox（架构 §3.3）。
-- sse_log.published：0 = 已随业务事务提交但还没推给订阅者；1 = 已发布。历史行一律视为已发布。
-- outbox_effects：提交后才执行的副作用队列；category 只能是 replayable / process_bound。

ALTER TABLE sse_log ADD COLUMN published INTEGER NOT NULL DEFAULT 1 CHECK (published IN (0, 1));
CREATE INDEX ix_sse_log_unpublished ON sse_log (published, id);

CREATE TABLE outbox_effects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  effect_type TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('replayable', 'process_bound')),
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'cancelled')),
  cancel_reason TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  settled_at TEXT
);
CREATE INDEX ix_outbox_effects_status ON outbox_effects (status, id);
