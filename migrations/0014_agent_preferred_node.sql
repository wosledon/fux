-- 智能体首选执行节点：为空时由调度器自动选择。
ALTER TABLE agents ADD COLUMN preferred_node_id TEXT;
CREATE INDEX idx_agents_preferred_node ON agents(preferred_node_id);
