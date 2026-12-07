-- 执行节点归属：本地节点为系统节点，远程节点归属于创建配对码的用户。
ALTER TABLE nodes ADD COLUMN user_id TEXT REFERENCES users(id) ON DELETE CASCADE;
UPDATE nodes
SET user_id = (
  SELECT created_by FROM pairing_tokens WHERE used_by_node = nodes.id
)
WHERE user_id IS NULL;
CREATE INDEX idx_nodes_user ON nodes(user_id);
