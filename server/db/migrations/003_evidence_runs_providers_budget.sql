-- 003：运行 / 运行事件 / 产物 / 存证 / 核验记录 / 执行者 / 自定义模型厂商 / 密钥 / 用量 / 设置。
-- OQ-06：存证永久保留，禁止物理删除；核验记录只追加（verified_by / verified_at / note）。
-- OQ-13：runs / evidence / artifacts 从第一版起带 goal_id。

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks (id),
  goal_id TEXT REFERENCES goals (id),
  executor_id TEXT,
  adapter_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('运行中', '等待中', '待人工干预', '已完成', '已终止')),
  -- AgentRun.status 没有“失败”，失败/取消/超时用 outcome 区分；退出码非 0 不算成功
  outcome TEXT CHECK (outcome IN ('succeeded', 'failed', 'cancelled', 'timeout')),
  failure_reason TEXT,
  commit_ref TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  pid INTEGER,
  exit_code INTEGER,
  -- 未采集的 token / model / 耗时一律 NULL，不填假值
  model TEXT,
  total_tokens INTEGER,
  duration_ms INTEGER,
  queued_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ix_runs_task ON runs (task_id);

-- Agent 原始事件（运行日志，与存证/审计分开命名）
CREATE TABLE run_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs (id),
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  received_at TEXT NOT NULL,
  UNIQUE (run_id, sequence)
);

CREATE TABLE run_diagnostics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs (id),
  kind TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE run_state_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_id TEXT NOT NULL REFERENCES runs (id),
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('USER', 'AGENT', 'SYSTEM')),
  actor_id TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (aggregate_id, sequence)
);

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs (id),
  task_id TEXT NOT NULL REFERENCES tasks (id),
  goal_id TEXT REFERENCES goals (id),
  commit_ref TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE evidence (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks (id),
  goal_id TEXT REFERENCES goals (id),
  -- demo 种子存证没有运行记录，允许 NULL；新建存证由 service 强制要求 run_id
  run_id TEXT REFERENCES runs (id),
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('设计稿', '代码Diff', '测试日志', '运行报告', '截屏存证', '客户回复')),
  status TEXT NOT NULL CHECK (status IN ('已核验', '待归档', '存证中', '存证缺失', '驳回')),
  branch TEXT NOT NULL,
  commit_ref TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  size_bytes INTEGER,
  -- 只存脱敏后的正文；用于服务端重新计算哈希
  content TEXT,
  submitter_actor_type TEXT NOT NULL CHECK (submitter_actor_type IN ('USER', 'AGENT', 'SYSTEM')),
  submitter_id TEXT NOT NULL,
  submitter_name TEXT NOT NULL,
  display_json TEXT,
  chain_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ix_evidence_task ON evidence (task_id);
CREATE UNIQUE INDEX ux_evidence_run_name_type ON evidence (run_id, name, type) WHERE run_id IS NOT NULL;

CREATE TABLE evidence_verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  evidence_id TEXT NOT NULL REFERENCES evidence (id),
  from_status TEXT NOT NULL,
  to_status TEXT NOT NULL,
  verified_by TEXT NOT NULL,
  verified_at TEXT NOT NULL,
  note TEXT NOT NULL,
  sha256_at_verify TEXT NOT NULL,
  integrity_checked INTEGER NOT NULL CHECK (integrity_checked IN (0, 1))
);

CREATE TABLE evidence_state_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_id TEXT NOT NULL REFERENCES evidence (id),
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('USER', 'AGENT', 'SYSTEM')),
  actor_id TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (aggregate_id, sequence)
);

CREATE TABLE executors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  role_tag TEXT NOT NULL DEFAULT '',
  permission TEXT NOT NULL CHECK (permission IN ('只读', '可写', '需审批')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);

-- 自定义模型厂商：只存来源与状态；密钥单独存放，任何查询接口都不读取 provider_secrets
CREATE TABLE model_vendors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol IN ('openai', 'anthropic')),
  base_url TEXT NOT NULL,
  models_json TEXT NOT NULL,
  requires_key INTEGER NOT NULL CHECK (requires_key IN (0, 1)),
  api_key_last4 TEXT,
  preset INTEGER NOT NULL DEFAULT 0 CHECK (preset IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE provider_secrets (
  vendor_id TEXT PRIMARY KEY REFERENCES model_vendors (id),
  ciphertext TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 用量：由网关返回的实际 token + 价格表派生；source=estimate 只作兜底
CREATE TABLE usage_records (
  id TEXT PRIMARY KEY,
  run_id TEXT REFERENCES runs (id),
  project_id TEXT,
  provider_id TEXT,
  model TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  total_tokens INTEGER,
  cost_rmb REAL,
  source TEXT NOT NULL CHECK (source IN ('gateway', 'estimate')),
  local_date TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX ix_usage_local_date ON usage_records (local_date);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TRIGGER trg_run_events_no_update BEFORE UPDATE ON run_events BEGIN SELECT RAISE(ABORT, 'run_events 只能追加'); END;
CREATE TRIGGER trg_run_events_no_delete BEFORE DELETE ON run_events BEGIN SELECT RAISE(ABORT, 'run_events 只能追加'); END;
CREATE TRIGGER trg_run_state_events_no_update BEFORE UPDATE ON run_state_events BEGIN SELECT RAISE(ABORT, 'run_state_events 只能追加'); END;
CREATE TRIGGER trg_run_state_events_no_delete BEFORE DELETE ON run_state_events BEGIN SELECT RAISE(ABORT, 'run_state_events 只能追加'); END;
CREATE TRIGGER trg_evidence_state_events_no_update BEFORE UPDATE ON evidence_state_events BEGIN SELECT RAISE(ABORT, 'evidence_state_events 只能追加'); END;
CREATE TRIGGER trg_evidence_state_events_no_delete BEFORE DELETE ON evidence_state_events BEGIN SELECT RAISE(ABORT, 'evidence_state_events 只能追加'); END;
CREATE TRIGGER trg_evidence_verifications_no_update BEFORE UPDATE ON evidence_verifications BEGIN SELECT RAISE(ABORT, 'evidence_verifications 只能追加'); END;
CREATE TRIGGER trg_evidence_verifications_no_delete BEFORE DELETE ON evidence_verifications BEGIN SELECT RAISE(ABORT, 'evidence_verifications 只能追加'); END;
CREATE TRIGGER trg_evidence_no_delete BEFORE DELETE ON evidence BEGIN SELECT RAISE(ABORT, 'evidence 永久保留，不能物理删除'); END;
CREATE TRIGGER trg_evidence_hash_immutable BEFORE UPDATE OF sha256, content, run_id, task_id, commit_ref ON evidence
BEGIN
  SELECT RAISE(ABORT, 'evidence 的内容、哈希与绑定关系不可修改');
END;
CREATE TRIGGER trg_artifacts_no_update BEFORE UPDATE ON artifacts BEGIN SELECT RAISE(ABORT, 'artifacts 不可修改'); END;
CREATE TRIGGER trg_artifacts_no_delete BEFORE DELETE ON artifacts BEGIN SELECT RAISE(ABORT, 'artifacts 不能物理删除'); END;
CREATE TRIGGER trg_runs_no_delete BEFORE DELETE ON runs BEGIN SELECT RAISE(ABORT, 'runs 不能物理删除'); END;
