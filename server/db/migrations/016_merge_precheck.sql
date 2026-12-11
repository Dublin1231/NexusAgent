-- 016：合并审批绑定目标/源 HEAD，记录回退引用与冲突处理结果。
ALTER TABLE merges ADD COLUMN source_branch TEXT;
ALTER TABLE merges ADD COLUMN expected_target_head TEXT;
ALTER TABLE merges ADD COLUMN expected_source_head TEXT;
ALTER TABLE merges ADD COLUMN pre_merge_ref TEXT;
ALTER TABLE merges ADD COLUMN reason TEXT;
ALTER TABLE merges ADD COLUMN resolved_option TEXT
  CHECK (resolved_option IS NULL OR resolved_option IN ('agent', 'manual', 'abandon'));
ALTER TABLE merges ADD COLUMN resolved_at TEXT;

CREATE INDEX ix_merges_approval ON merges (approval_id);
