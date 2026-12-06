-- 任务发起时选择是否创建独立 worktree；默认保持既有隔离执行行为。
ALTER TABLE tasks ADD COLUMN use_worktree INTEGER NOT NULL DEFAULT 1 CHECK (use_worktree IN (0, 1));
