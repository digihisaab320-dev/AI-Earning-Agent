PRAGMA foreign_keys = ON;

-- Passphrase-only sign-in for the three private workspaces. Hashes are
-- PBKDF2-SHA256 with per-account random salts; plaintext is never persisted.
CREATE TABLE IF NOT EXISTS user_passphrases (
  user_id TEXT PRIMARY KEY,
  passphrase_hash TEXT NOT NULL,
  passphrase_salt TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
