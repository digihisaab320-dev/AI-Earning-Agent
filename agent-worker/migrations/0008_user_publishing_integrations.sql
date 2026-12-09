-- Per-user publishing connections and explicit publish authorization.
-- Content approval and platform publishing approval are intentionally separate.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS user_platform_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('youtube','gumroad','amazon_kdp','google_play_books')),
  external_account_id TEXT NOT NULL DEFAULT '',
  account_label TEXT NOT NULL DEFAULT '',
  access_token_ciphertext TEXT,
  refresh_token_ciphertext TEXT,
  token_expires_at TEXT,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  connection_status TEXT NOT NULL DEFAULT 'active'
    CHECK (connection_status IN ('active','reauthorization_required','revoked')),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE(user_id, platform)
);
CREATE INDEX IF NOT EXISTS idx_user_platform_connections_owner
  ON user_platform_connections(user_id, connection_status);

-- OAuth state is one-time, short-lived, and bound to the authenticated app user.
-- Store only the SHA-256 state hash; never persist the raw state value.
CREATE TABLE IF NOT EXISTS user_oauth_states (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('youtube','gumroad')),
  state_hash TEXT NOT NULL UNIQUE,
  redirect_uri TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_user_oauth_states_expiry
  ON user_oauth_states(expires_at, consumed_at);

-- A content review is NOT a publish authorization. A publish row can only be
-- created after the owner explicitly confirms the target platform/action.
CREATE TABLE IF NOT EXISTS user_publish_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source_job_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('youtube','gumroad','amazon_kdp','google_play_books')),
  status TEXT NOT NULL CHECK (status IN ('queued','uploading','published','failed','cancelled','needs_manual_step')),
  idempotency_key TEXT NOT NULL,
  content_approved_at TEXT NOT NULL,
  publish_confirmed_at TEXT NOT NULL,
  external_item_id TEXT,
  external_url TEXT,
  request_metadata_json TEXT NOT NULL DEFAULT '{}',
  result_metadata_json TEXT NOT NULL DEFAULT '{}',
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY(source_job_id) REFERENCES user_jobs(id) ON DELETE CASCADE,
  UNIQUE(user_id, idempotency_key),
  UNIQUE(user_id, source_job_id, platform)
);
CREATE INDEX IF NOT EXISTS idx_user_publish_jobs_owner
  ON user_publish_jobs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_publish_jobs_queue
  ON user_publish_jobs(status, created_at ASC);
