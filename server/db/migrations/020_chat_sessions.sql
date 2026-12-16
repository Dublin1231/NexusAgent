-- 020：单角色对话的持久化会话绑定。只绑定 goal / task / adapter / session / latest run，
-- 不改变 runs 的状态或终态语义；多 turn 建模留到 CHAT-1c。
CREATE TABLE chat_sessions (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL UNIQUE REFERENCES goals (id),
  task_id TEXT NOT NULL REFERENCES tasks (id),
  adapter_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  session_ref TEXT,
  latest_run_id TEXT REFERENCES runs (id),
  status TEXT NOT NULL CHECK (status IN ('starting', 'running', 'idle', 'failed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX ix_chat_sessions_task ON chat_sessions (task_id);
CREATE INDEX ix_chat_sessions_latest_run ON chat_sessions (latest_run_id);
