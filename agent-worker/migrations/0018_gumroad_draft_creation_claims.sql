-- Durable per-user claim for Gumroad draft creation.
-- If the create request may have reached Gumroad but its product ID could not
-- be durably stored, keep the claim in 'creating' and block another create call.
CREATE TABLE IF NOT EXISTS user_gumroad_draft_creation_claims (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source_job_id TEXT NOT NULL,
  gumroad_account_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('creating','completed','failed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY(source_job_id) REFERENCES user_jobs(id) ON DELETE CASCADE,
  UNIQUE(user_id, source_job_id)
);
CREATE INDEX IF NOT EXISTS idx_user_gumroad_draft_creation_claims_owner
  ON user_gumroad_draft_creation_claims(user_id, status, updated_at DESC);
