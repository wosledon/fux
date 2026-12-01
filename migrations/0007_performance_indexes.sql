-- 调度、事件回放与质量阀的高频查询索引。
CREATE INDEX IF NOT EXISTS idx_tasks_ready_priority
  ON tasks(status, priority DESC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_runs_agent_status
  ON runs(agent_id, status);

CREATE INDEX IF NOT EXISTS idx_runs_expiring
  ON runs(status, stage_key, lease_expires_at);

CREATE INDEX IF NOT EXISTS idx_task_events_run_kind_seq
  ON task_events(run_id, kind, seq DESC);

CREATE INDEX IF NOT EXISTS idx_task_events_task_kind_seq
  ON task_events(task_id, kind, seq);

CREATE INDEX IF NOT EXISTS idx_nodes_online
  ON nodes(approved, conn_status, last_heartbeat DESC);
