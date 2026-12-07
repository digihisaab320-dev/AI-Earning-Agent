PRAGMA foreign_keys = ON;

-- Repeat-safe email ownership verification and one-time password recovery.
CREATE TABLE IF NOT EXISTS verified_emails (
  user_id TEXT PRIMARY KEY,
  verified_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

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
