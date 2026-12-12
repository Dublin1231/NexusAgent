-- 019：同一任务同一时刻最多一张待审批的合并审批；显式与自动建单共用该约束兜底。
CREATE UNIQUE INDEX ux_approvals_pending_merge_task
  ON approvals (task_id)
  WHERE action_kind = 'merge' AND status = '待审批' AND task_id IS NOT NULL;
