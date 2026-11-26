-- 008：app_state、projects 扩展、evidence 归档与文件路径字段（架构 §4.2）。
-- 注：projects.is_git 已在 001 中存在，此处跳过以免重复添加。

CREATE TABLE app_state (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE projects ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1));
ALTER TABLE projects ADD COLUMN last_opened_at TEXT;
ALTER TABLE projects ADD COLUMN head_branch TEXT;
ALTER TABLE projects ADD COLUMN head_commit TEXT;
ALTER TABLE projects ADD COLUMN dirty INTEGER;

ALTER TABLE evidence ADD COLUMN archived_at TEXT;
ALTER TABLE evidence ADD COLUMN file_path TEXT;
