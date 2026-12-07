-- AI 助理分支会话：记录来源会话与分支消息，消息本身独立复制。
ALTER TABLE assistant_sessions ADD COLUMN parent_session_id TEXT;
ALTER TABLE assistant_sessions ADD COLUMN branch_message_id INTEGER;
CREATE INDEX idx_assistant_sessions_parent ON assistant_sessions(parent_session_id);
