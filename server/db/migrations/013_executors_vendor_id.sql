-- 013：executors 增加 vendor_id（BE-332），可空外键指向 model_vendors.id。
--   provider_id 只是模型来源枚举（codex / claude-code / custom-api），
--   厂商专属计价需要具体是哪一家自定义厂商，因此单独挂一列；仅 custom-api 执行者允许非空。
ALTER TABLE executors ADD COLUMN vendor_id TEXT REFERENCES model_vendors (id);
