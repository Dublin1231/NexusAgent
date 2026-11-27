-- 011：重建 goal_messages 与 runs（BE-307 / BE-324，架构 §4.2 / §7.3）：
--   a. goal_messages.sender_type 的 CHECK 增加 'system'；
--   b. runs.outcome 的 CHECK 增加 'interrupted'、'start_failed'；
--   c. runs 增加 cwd TEXT 列（可空，供 S-13 续接使用）。
-- 由 migrate.ts 在单事务中执行；需临时关闭外键检查（见下方指令），完成后在事务内做 PRAGMA foreign_key_check 并恢复。
-- nexus:foreign_keys=off

CREATE TABLE goal_messages_new (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals (id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  sender_type TEXT NOT NULL CHECK (sender_type IN ('user', 'agent', 'system')),
  message_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text',
  ref_type TEXT,
  ref_id TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  UNIQUE (goal_id, seq)
);

INSERT INTO goal_messages_new (
  id, goal_id, seq, sender_type, message_json, created_at,
  kind, ref_type, ref_id, payload_json
)
SELECT
  id, goal_id, seq, sender_type, message_json, created_at,
  kind, ref_type, ref_id, payload_json
FROM goal_messages;

DROP TABLE goal_messages;

ALTER TABLE goal_messages_new RENAME TO goal_messages;

CREATE TRIGGER trg_goal_messages_no_delete BEFORE DELETE ON goal_messages
BEGIN
  SELECT RAISE(ABORT, 'goal_messages 不能物理删除');
END;

CREATE TABLE runs_new (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks (id),
  goal_id TEXT REFERENCES goals (id),
  executor_id TEXT,
  adapter_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('运行中', '等待中', '待人工干预', '已完成', '已终止')),
  outcome TEXT CHECK (outcome IN ('succeeded', 'failed', 'cancelled', 'timeout', 'interrupted', 'start_failed')),
  failure_reason TEXT,
  commit_ref TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  pid INTEGER,
  exit_code INTEGER,
  model TEXT,
  total_tokens INTEGER,
  duration_ms INTEGER,
  queued_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  approval_mode TEXT CHECK (approval_mode IN ('on_request', 'full_access')),
  session_ref TEXT,
  timeout_class TEXT,
  last_output_at TEXT,
  paused_ms INTEGER NOT NULL DEFAULT 0,
  worktree_id TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cost_rmb REAL,
  usage_source TEXT,
  cwd TEXT
);

INSERT INTO runs_new (
  id, task_id, goal_id, executor_id, adapter_id, status, outcome, failure_reason,
  commit_ref, priority, pid, exit_code, model, total_tokens, duration_ms,
  queued_at, started_at, ended_at, version, created_at, updated_at,
  approval_mode, session_ref, timeout_class, last_output_at, paused_ms,
  worktree_id, input_tokens, output_tokens, cost_rmb, usage_source
)
SELECT
  id, task_id, goal_id, executor_id, adapter_id, status, outcome, failure_reason,
  commit_ref, priority, pid, exit_code, model, total_tokens, duration_ms,
  queued_at, started_at, ended_at, version, created_at, updated_at,
  approval_mode, session_ref, timeout_class, last_output_at, paused_ms,
  worktree_id, input_tokens, output_tokens, cost_rmb, usage_source
FROM runs;

DROP TABLE runs;

ALTER TABLE runs_new RENAME TO runs;

CREATE INDEX ix_runs_task ON runs (task_id);

CREATE TRIGGER trg_runs_no_delete BEFORE DELETE ON runs
BEGIN
  SELECT RAISE(ABORT, 'runs 不能物理删除');
END;
