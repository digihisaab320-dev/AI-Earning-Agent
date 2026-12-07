PRAGMA foreign_keys = ON;

-- Email ownership verification and one-time password recovery actions.
ALTER TABLE users ADD COLUMN email_verified_at TEXT;

CREATE TABLE IF NOT EXISTS email_action_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify','reset')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  used_at TEXT,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_email_action_user_purpose
  ON email_action_tokens(user_id, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_action_expiry
  ON email_action_tokens(expires_at);
