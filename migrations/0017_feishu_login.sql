-- 飞书登录：绑定飞书身份，并用一次性登录码把 OAuth 回调结果交给前端。
ALTER TABLE users ADD COLUMN feishu_open_id TEXT;
ALTER TABLE users ADD COLUMN avatar_url TEXT;
CREATE UNIQUE INDEX idx_users_feishu_open_id ON users(feishu_open_id);

CREATE TABLE auth_codes (
  code TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_auth_codes_expires ON auth_codes(expires_at);
