-- 002：目标 / 任务 / 审批 + 各自的状态事件 + 幂等键。
-- OQ-13：goals 与会话 1:1，主键即会话 ID（conv-*）；tasks 从第一版起带 goal_id。
-- 所有 *_state_events 只追加；聚合表不允许物理删除（逻辑上用状态/归档表达）。

CREATE TABLE goals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  division_mode TEXT NOT NULL CHECK (division_mode IN ('auto', 'single', 'collab')),
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('router', 'single', 'multi')),
  primary_agent_id TEXT NOT NULL,
  thread_status TEXT NOT NULL CHECK (thread_status IN ('idle', 'running', 'pending_approval')),
  goal_kind TEXT NOT NULL CHECK (goal_kind IN ('single', 'collab')),
  goal_auto_classified INTEGER NOT NULL DEFAULT 0 CHECK (goal_auto_classified IN (0, 1)),
  split_suggestion_dismissed INTEGER NOT NULL DEFAULT 0 CHECK (split_suggestion_dismissed IN (0, 1)),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);
CREATE INDEX ix_goals_project ON goals (project_id, updated_at);

CREATE TABLE goal_messages (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals (id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  sender_type TEXT NOT NULL CHECK (sender_type IN ('user', 'agent')),
  message_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (goal_id, seq)
);

CREATE TABLE split_suggestions (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals (id),
  plan_id TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  task_count INTEGER NOT NULL,
  executor_count INTEGER NOT NULL,
  usage_multiplier REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'dismissed')),
  result_json TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX ix_split_suggestions_goal ON split_suggestions (goal_id);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  goal_id TEXT REFERENCES goals (id),
  project_id TEXT REFERENCES projects (id),
  number TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('已完成', '进行中', '待审批', '已阻塞', '待开始')),
  owner_id TEXT NOT NULL DEFAULT '',
  owner_name TEXT NOT NULL DEFAULT '',
  upstream_name TEXT,
  branch TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  dependencies_json TEXT NOT NULL DEFAULT '[]',
  parallel_group TEXT,
  latest_commit_hash TEXT,
  latest_commit_msg TEXT,
  latest_commit_time TEXT,
  next_step TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  -- demo 种子数据保留原展示字段；real 模式写 NULL，不填假值
  display_json TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  started_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ix_tasks_goal ON tasks (goal_id);
CREATE INDEX ix_tasks_status ON tasks (status);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  goal_id TEXT REFERENCES goals (id),
  task_id TEXT REFERENCES tasks (id),
  title TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('敏感发布', '批量删除', '外部通知', '高危脚本')),
  requester_actor_type TEXT NOT NULL CHECK (requester_actor_type IN ('USER', 'AGENT', 'SYSTEM')),
  requester_id TEXT NOT NULL,
  requester_name TEXT NOT NULL,
  project_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('待审批', '已批准', '已拒绝', '已驳回')),
  action_summary TEXT NOT NULL,
  impacts_json TEXT NOT NULL DEFAULT '[]',
  evidence_summary_json TEXT NOT NULL DEFAULT '[]',
  reason TEXT NOT NULL DEFAULT '',
  validity_note TEXT NOT NULL DEFAULT '',
  commit_hash TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  decision_comment TEXT,
  decided_by TEXT,
  decided_at TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ix_approvals_goal ON approvals (goal_id);
CREATE INDEX ix_approvals_task ON approvals (task_id);

-- 审批单历史版本：重新提交时追加一行，旧版本永不改写
CREATE TABLE approval_revisions (
  approval_id TEXT NOT NULL REFERENCES approvals (id),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (approval_id, revision)
);

CREATE TABLE goal_state_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_id TEXT NOT NULL REFERENCES goals (id),
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('USER', 'AGENT', 'SYSTEM')),
  actor_id TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (aggregate_id, sequence)
);

CREATE TABLE task_state_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_id TEXT NOT NULL REFERENCES tasks (id),
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('USER', 'AGENT', 'SYSTEM')),
  actor_id TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (aggregate_id, sequence)
);

CREATE TABLE approval_state_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_id TEXT NOT NULL REFERENCES approvals (id),
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('USER', 'AGENT', 'SYSTEM')),
  actor_id TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (aggregate_id, sequence)
);

CREATE TABLE idempotency_keys (
  scope TEXT NOT NULL,
  idem_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (scope, idem_key)
);

-- 只追加 / 禁止物理删除
CREATE TRIGGER trg_goal_state_events_no_update BEFORE UPDATE ON goal_state_events BEGIN SELECT RAISE(ABORT, 'goal_state_events 只能追加'); END;
CREATE TRIGGER trg_goal_state_events_no_delete BEFORE DELETE ON goal_state_events BEGIN SELECT RAISE(ABORT, 'goal_state_events 只能追加'); END;
CREATE TRIGGER trg_task_state_events_no_update BEFORE UPDATE ON task_state_events BEGIN SELECT RAISE(ABORT, 'task_state_events 只能追加'); END;
CREATE TRIGGER trg_task_state_events_no_delete BEFORE DELETE ON task_state_events BEGIN SELECT RAISE(ABORT, 'task_state_events 只能追加'); END;
CREATE TRIGGER trg_approval_state_events_no_update BEFORE UPDATE ON approval_state_events BEGIN SELECT RAISE(ABORT, 'approval_state_events 只能追加'); END;
CREATE TRIGGER trg_approval_state_events_no_delete BEFORE DELETE ON approval_state_events BEGIN SELECT RAISE(ABORT, 'approval_state_events 只能追加'); END;
CREATE TRIGGER trg_approval_revisions_no_update BEFORE UPDATE ON approval_revisions BEGIN SELECT RAISE(ABORT, 'approval_revisions 只能追加'); END;
CREATE TRIGGER trg_approval_revisions_no_delete BEFORE DELETE ON approval_revisions BEGIN SELECT RAISE(ABORT, 'approval_revisions 只能追加'); END;
CREATE TRIGGER trg_goal_messages_no_delete BEFORE DELETE ON goal_messages BEGIN SELECT RAISE(ABORT, 'goal_messages 不能物理删除'); END;
CREATE TRIGGER trg_goals_no_delete BEFORE DELETE ON goals BEGIN SELECT RAISE(ABORT, 'goals 只能归档，不能物理删除'); END;
CREATE TRIGGER trg_tasks_no_delete BEFORE DELETE ON tasks BEGIN SELECT RAISE(ABORT, 'tasks 不能物理删除'); END;
CREATE TRIGGER trg_approvals_no_delete BEFORE DELETE ON approvals BEGIN SELECT RAISE(ABORT, 'approvals 不能物理删除'); END;
