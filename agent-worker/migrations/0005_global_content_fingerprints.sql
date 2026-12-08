PRAGMA foreign_keys = ON;

-- Cross-account duplicate guard. Only one-way hashes/shingle signatures are stored;
-- raw drafts, scripts, titles, buyer data and provider credentials are never stored here.
CREATE TABLE IF NOT EXISTS global_content_fingerprints (
  fingerprint TEXT PRIMARY KEY,
  studio TEXT NOT NULL CHECK (studio IN ('shorts','book','product')),
  user_id TEXT,
  title_signature TEXT NOT NULL,
  topic_hash TEXT NOT NULL,
  content_signature TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_global_content_fingerprints_studio_date
  ON global_content_fingerprints(studio, created_at DESC);

CREATE TABLE IF NOT EXISTS global_content_registry_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Enforce the three-account ceiling atomically, including concurrent registration attempts.
CREATE TRIGGER IF NOT EXISTS enforce_three_trusted_accounts
BEFORE INSERT ON users
WHEN (SELECT COUNT(*) FROM users) >= 3
BEGIN
  SELECT RAISE(ABORT, 'TRUSTED_ACCOUNT_LIMIT_REACHED');
END;
