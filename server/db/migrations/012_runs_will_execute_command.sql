-- 012：runs 增加 will_execute_command 列（BE-327）。
--   Dispatcher 派发前推断 willExecuteCommand 并用于能力门禁；该值必须随运行持久化，
--   供 runService.execute()（含进程重启后 requeue 恢复）原样传给 adapter.createSession()。
--   NULL = 非 Dispatcher 创建（派发时未提供，不据此判定命令执行门禁）；
--   0 / 1 为 Dispatcher 推断出的明确结论。
ALTER TABLE runs ADD COLUMN will_execute_command INTEGER CHECK (will_execute_command IN (0, 1));
