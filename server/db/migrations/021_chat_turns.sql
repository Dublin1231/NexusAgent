-- 021：单角色对话的多 turn 归属。每个 chat turn 对应一个独立 run，
-- chat_turns 取代 chat_sessions.latest_run_id 成为「是否 chat run」的唯一判据。
CREATE TABLE chat_turns (
  run_id TEXT PRIMARY KEY REFERENCES runs (id),
  chat_session_id TEXT NOT NULL REFERENCES chat_sessions (id),
  turn_no INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (chat_session_id, turn_no)
);

CREATE INDEX ix_chat_turns_session ON chat_turns (chat_session_id, turn_no);

-- 已有单 turn 会话回填为第 1 个 turn，保证升级后旧 chat run 仍被识别。
INSERT INTO chat_turns (run_id, chat_session_id, turn_no, created_at)
SELECT latest_run_id, id, 1, updated_at
  FROM chat_sessions
 WHERE latest_run_id IS NOT NULL;
