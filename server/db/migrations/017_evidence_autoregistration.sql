-- 017：证据自动登记幂等账本。
-- 同一来源事件（运行终态 / 合并成功 / 审批 revision）与同一存证类型只允许登记一次，
-- 事件重放、Outbox 补发或 mergeService 回调与 worktree.merged 事件同时到达时都不会重复插入。
CREATE TABLE evidence_auto_registrations (
  source_type TEXT NOT NULL CHECK (source_type IN ('run_terminal', 'merge_succeeded', 'approval_decided')),
  source_id TEXT NOT NULL,
  evidence_kind TEXT NOT NULL CHECK (evidence_kind IN ('代码Diff', '运行报告', '审批记录')),
  evidence_id TEXT NOT NULL REFERENCES evidence (id),
  task_id TEXT NOT NULL REFERENCES tasks (id),
  run_id TEXT REFERENCES runs (id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (source_type, source_id, evidence_kind)
);

CREATE INDEX ix_evidence_auto_task ON evidence_auto_registrations (task_id);
CREATE INDEX ix_evidence_auto_run ON evidence_auto_registrations (run_id);
