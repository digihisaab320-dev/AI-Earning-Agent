-- Bind each unpublished Gumroad product draft to the exact seller account that created it.
-- A separate additive table keeps this migration repeatable on every deployment.
CREATE TABLE IF NOT EXISTS user_gumroad_draft_accounts (
  draft_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source_job_id TEXT NOT NULL,
  gumroad_account_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(draft_id) REFERENCES user_gumroad_drafts(id) ON DELETE CASCADE,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY(source_job_id) REFERENCES user_jobs(id) ON DELETE CASCADE,
  UNIQUE(user_id, source_job_id)
);
CREATE INDEX IF NOT EXISTS idx_user_gumroad_draft_accounts_owner
  ON user_gumroad_draft_accounts(user_id, created_at DESC);
