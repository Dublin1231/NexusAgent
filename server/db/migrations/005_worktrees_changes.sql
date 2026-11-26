-- 005：worktrees / worktree_state_events / changes / merges（架构 §4.2）。
CREATE TABLE worktrees (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks (id),
  goal_id TEXT REFERENCES goals (id),
  project_id TEXT NOT NULL REFERENCES projects (id),
  path TEXT NOT NULL UNIQUE,
  branch TEXT NOT NULL,
  base_ref TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  head_commit TEXT,
  status TEXT NOT NULL CHECK (status IN ('creating', 'ready', 'in_use', 'merged', 'removing', 'removed', 'orphaned', 'failed')),
  dirty INTEGER NOT NULL DEFAULT 0 CHECK (dirty IN (0, 1)),
  removal_attempts INTEGER NOT NULL DEFAULT 0 CHECK (removal_attempts >= 0),
  last_error TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ix_worktrees_project ON worktrees (project_id);
CREATE INDEX ix_worktrees_status ON worktrees (status);

CREATE TABLE worktree_state_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_id TEXT NOT NULL REFERENCES worktrees (id),
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('USER', 'AGENT', 'SYSTEM')),
  actor_id TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (aggregate_id, sequence)
);

CREATE TRIGGER trg_worktree_state_events_no_update BEFORE UPDATE ON worktree_state_events
BEGIN
  SELECT RAISE(ABORT, 'worktree_state_events 只能追加');
END;

CREATE TRIGGER trg_worktree_state_events_no_delete BEFORE DELETE ON worktree_state_events
BEGIN
  SELECT RAISE(ABORT, 'worktree_state_events 只能追加');
END;

CREATE TABLE changes (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks (id),
  goal_id TEXT REFERENCES goals (id),
  run_id TEXT REFERENCES runs (id),
  base_commit TEXT NOT NULL,
  head_commit TEXT NOT NULL,
  file_path TEXT NOT NULL,
  old_path TEXT,
  change_type TEXT NOT NULL CHECK (change_type IN ('added', 'modified', 'deleted', 'renamed', 'binary')),
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER,
  is_large INTEGER NOT NULL DEFAULT 0 CHECK (is_large IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('pending', 'merged', 'reverted')),
  created_at TEXT NOT NULL
);
CREATE INDEX ix_changes_task ON changes (task_id, status);

CREATE TABLE merges (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks (id),
  approval_id TEXT REFERENCES approvals (id),
  target_branch TEXT NOT NULL,
  strategy TEXT NOT NULL CHECK (strategy IN ('merge', 'squash')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'conflict', 'failed')),
  merge_commit TEXT,
  conflicts_json TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX ix_merges_task ON merges (task_id);
