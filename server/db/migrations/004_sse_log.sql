-- 004：SSE 重放日志（OQ-07）。与 *_state_events（永久保留）分开：本表只保留 7 天，可清理。
-- id 即对外的 revision（SSE id 字段），全局单调递增。
CREATE TABLE sse_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  goal_id TEXT,
  event_type TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  actor_type TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX ix_sse_log_created ON sse_log (created_at);
CREATE INDEX ix_sse_log_goal ON sse_log (goal_id, id);
