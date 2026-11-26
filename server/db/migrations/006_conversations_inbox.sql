-- 006：goal_messages 卡片字段、goals/runs 的 approval_mode 等字段、notifications、approvals 运行关联、tasks 阻塞原因（架构 §4.2）。
-- 注：goals.pinned / goals.archived_at 与 approvals.impacts_json 已在 002 中存在，此处统一复用已有列，不再新增同义列。

ALTER TABLE goal_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text';
ALTER TABLE goal_messages ADD COLUMN ref_type TEXT;
ALTER TABLE goal_messages ADD COLUMN ref_id TEXT;
ALTER TABLE goal_messages ADD COLUMN payload_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE goals ADD COLUMN last_activity_at TEXT;
ALTER TABLE goals ADD COLUMN approval_mode TEXT NOT NULL DEFAULT 'on_request' CHECK (approval_mode IN ('on_request', 'full_access'));

ALTER TABLE runs ADD COLUMN approval_mode TEXT CHECK (approval_mode IN ('on_request', 'full_access'));

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  ref_type TEXT,
  ref_id TEXT,
  goal_id TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX ix_notifications_unread ON notifications (read_at, created_at);

ALTER TABLE approvals ADD COLUMN run_id TEXT REFERENCES runs (id);
ALTER TABLE approvals ADD COLUMN pending_call_id TEXT;
ALTER TABLE approvals ADD COLUMN action_kind TEXT;
ALTER TABLE approvals ADD COLUMN command_text TEXT;
CREATE INDEX ix_approvals_run ON approvals (run_id);

ALTER TABLE tasks ADD COLUMN block_kind TEXT;
ALTER TABLE tasks ADD COLUMN block_detail TEXT;
