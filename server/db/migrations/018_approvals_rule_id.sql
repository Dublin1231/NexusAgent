-- 018：审批单记录 PolicyEngine 命中的规则 ID；历史数据与非政策来源保持 NULL。
ALTER TABLE approvals ADD COLUMN rule_id TEXT;
