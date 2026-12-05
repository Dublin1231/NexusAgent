-- 015：split_suggestions.usage_multiplier 允许 NULL，表示“暂无法估算”（FR-SPLIT-02 / BE-330）。
-- 历史行保存的是步骤数，属于假倍数；迁移时统一置 NULL，保留其余行数据与索引。
-- 由 migrate.ts 在单事务中执行；需临时关闭外键检查，完成后在事务内做 PRAGMA foreign_key_check 并恢复。
-- nexus:foreign_keys=off

CREATE TABLE split_suggestions_new (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals (id),
  plan_id TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  task_count INTEGER NOT NULL,
  executor_count INTEGER NOT NULL,
  usage_multiplier REAL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'dismissed')),
  result_json TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);

INSERT INTO split_suggestions_new (
  id, goal_id, plan_id, plan_json, reason, task_count, executor_count,
  usage_multiplier, status, result_json, created_at, decided_at
)
SELECT
  id, goal_id, plan_id, plan_json, reason, task_count, executor_count,
  NULL, status, result_json, created_at, decided_at
FROM split_suggestions;

DROP TABLE split_suggestions;

ALTER TABLE split_suggestions_new RENAME TO split_suggestions;

CREATE INDEX ix_split_suggestions_goal ON split_suggestions (goal_id);
