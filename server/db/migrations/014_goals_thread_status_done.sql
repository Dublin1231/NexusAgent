-- 014：goals.thread_status 的 CHECK 增加 'done'（BE-329）。
--   目标所有任务完成时由 GoalProjector 投影为 done；前端 UnifiedStatusIcon 已支持。
-- 由 migrate.ts 在单事务中执行；需临时关闭外键检查，完成后在事务内做 PRAGMA foreign_key_check 并恢复。
-- nexus:foreign_keys=off

CREATE TABLE goals_new (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  division_mode TEXT NOT NULL CHECK (division_mode IN ('auto', 'single', 'collab')),
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('router', 'single', 'multi')),
  primary_agent_id TEXT NOT NULL,
  thread_status TEXT NOT NULL CHECK (thread_status IN ('idle', 'running', 'pending_approval', 'done')),
  goal_kind TEXT NOT NULL CHECK (goal_kind IN ('single', 'collab')),
  goal_auto_classified INTEGER NOT NULL DEFAULT 0 CHECK (goal_auto_classified IN (0, 1)),
  split_suggestion_dismissed INTEGER NOT NULL DEFAULT 0 CHECK (split_suggestion_dismissed IN (0, 1)),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  last_activity_at TEXT,
  approval_mode TEXT NOT NULL DEFAULT 'on_request' CHECK (approval_mode IN ('on_request', 'full_access'))
);

INSERT INTO goals_new (
  id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status,
  goal_kind, goal_auto_classified, split_suggestion_dismissed, pinned, version, created_at, updated_at,
  archived_at, last_activity_at, approval_mode
)
SELECT
  id, project_id, title, prompt, division_mode, provider_id, model, mode, primary_agent_id, thread_status,
  goal_kind, goal_auto_classified, split_suggestion_dismissed, pinned, version, created_at, updated_at,
  archived_at, last_activity_at, approval_mode
FROM goals;

DROP TABLE goals;

ALTER TABLE goals_new RENAME TO goals;

CREATE INDEX ix_goals_project ON goals (project_id, updated_at);

CREATE TRIGGER trg_goals_no_delete BEFORE DELETE ON goals
BEGIN
  SELECT RAISE(ABORT, 'goals 只能归档，不能物理删除');
END;
