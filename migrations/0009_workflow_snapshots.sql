-- 工作流实例快照：模板后续编辑/删除不得改变已发起任务的执行语义。
ALTER TABLE tasks ADD COLUMN workflow_snapshot TEXT NOT NULL DEFAULT '{}';
