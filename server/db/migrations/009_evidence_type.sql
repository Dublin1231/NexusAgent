-- 009：重建 evidence 表，为 evidence.type 新增「审批记录」类型（Q-B 已决，架构 §4.2）。
-- 由 migrate.ts 在单事务中执行；需临时关闭外键检查（见下方指令），完成后在事务内做 PRAGMA foreign_key_check 并恢复。
-- nexus:foreign_keys=off

CREATE TABLE evidence_new (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks (id),
  goal_id TEXT REFERENCES goals (id),
  run_id TEXT REFERENCES runs (id),
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('设计稿', '代码Diff', '测试日志', '运行报告', '截屏存证', '客户回复', '审批记录')),
  status TEXT NOT NULL CHECK (status IN ('已核验', '待归档', '存证中', '存证缺失', '驳回')),
  branch TEXT NOT NULL,
  commit_ref TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  size_bytes INTEGER,
  content TEXT,
  submitter_actor_type TEXT NOT NULL CHECK (submitter_actor_type IN ('USER', 'AGENT', 'SYSTEM')),
  submitter_id TEXT NOT NULL,
  submitter_name TEXT NOT NULL,
  display_json TEXT,
  chain_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  file_path TEXT
);

INSERT INTO evidence_new (
  id, task_id, goal_id, run_id, name, type, status, branch, commit_ref, sha256,
  size_bytes, content, submitter_actor_type, submitter_id, submitter_name,
  display_json, chain_json, version, created_at, updated_at, archived_at, file_path
)
SELECT
  id, task_id, goal_id, run_id, name, type, status, branch, commit_ref, sha256,
  size_bytes, content, submitter_actor_type, submitter_id, submitter_name,
  display_json, chain_json, version, created_at, updated_at, archived_at, file_path
FROM evidence;

DROP TABLE evidence;

ALTER TABLE evidence_new RENAME TO evidence;

CREATE INDEX ix_evidence_task ON evidence (task_id);
CREATE UNIQUE INDEX ux_evidence_run_name_type ON evidence (run_id, name, type) WHERE run_id IS NOT NULL;

CREATE TRIGGER trg_evidence_no_delete BEFORE DELETE ON evidence
BEGIN
  SELECT RAISE(ABORT, 'evidence 永久保留，不能物理删除');
END;

CREATE TRIGGER trg_evidence_hash_immutable BEFORE UPDATE OF sha256, content, run_id, task_id, commit_ref ON evidence
BEGIN
  SELECT RAISE(ABORT, 'evidence 的内容、哈希与绑定关系不可修改');
END;
