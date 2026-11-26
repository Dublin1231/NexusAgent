-- 001：项目与项目状态事件。项目只能归档（archived_at），不能物理删除。
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  directory_path TEXT NOT NULL,
  is_git INTEGER NOT NULL DEFAULT 0 CHECK (is_git IN (0, 1)),
  branch TEXT NOT NULL,
  commit_ref TEXT NOT NULL,
  candidate_branch TEXT NOT NULL,
  candidate_commit TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT '正常运行' CHECK (status IN ('正常运行', '构建中', '需关注')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE UNIQUE INDEX ux_projects_active_directory ON projects (directory_path) WHERE archived_at IS NULL;

CREATE TRIGGER trg_projects_no_delete BEFORE DELETE ON projects
BEGIN
  SELECT RAISE(ABORT, 'projects 只能归档，不能物理删除');
END;

CREATE TABLE project_state_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_id TEXT NOT NULL REFERENCES projects (id),
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('USER', 'AGENT', 'SYSTEM')),
  actor_id TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (aggregate_id, sequence)
);

CREATE TRIGGER trg_project_state_events_no_update BEFORE UPDATE ON project_state_events
BEGIN
  SELECT RAISE(ABORT, 'project_state_events 只能追加');
END;

CREATE TRIGGER trg_project_state_events_no_delete BEFORE DELETE ON project_state_events
BEGIN
  SELECT RAISE(ABORT, 'project_state_events 只能追加');
END;
