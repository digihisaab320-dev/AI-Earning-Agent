-- Per-user Gumroad unpublished drafts. Publishing a draft requires a second explicit confirmation.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS user_gumroad_drafts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source_job_id TEXT NOT NULL,
  external_product_id TEXT NOT NULL,
  external_url TEXT NOT NULL DEFAULT '',
  product_name TEXT NOT NULL,
  price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL CHECK (status IN ('draft','published','failed')),
  publish_confirmed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY(source_job_id) REFERENCES user_jobs(id) ON DELETE CASCADE,
  UNIQUE(user_id, source_job_id)
);
CREATE INDEX IF NOT EXISTS idx_user_gumroad_drafts_owner
  ON user_gumroad_drafts(user_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS trg_gumroad_draft_requires_owned_approved_content
BEFORE INSERT ON user_gumroad_drafts
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM user_jobs
    WHERE id=NEW.source_job_id AND user_id=NEW.user_id
      AND status='ready_for_review' AND review_decision='approved'
  ) THEN RAISE(ABORT, 'GUMROAD_DRAFT_REQUIRES_OWNED_APPROVED_CONTENT') END;
END;

CREATE TRIGGER IF NOT EXISTS trg_gumroad_publish_requires_explicit_confirmation
BEFORE UPDATE OF status, publish_confirmed_at ON user_gumroad_drafts
WHEN NEW.status='published'
BEGIN
  SELECT CASE WHEN NEW.publish_confirmed_at IS NULL OR length(trim(NEW.publish_confirmed_at))=0
    THEN RAISE(ABORT, 'GUMROAD_PUBLISH_CONFIRMATION_REQUIRED') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM user_jobs
    WHERE id=NEW.source_job_id AND user_id=NEW.user_id
      AND status='ready_for_review' AND review_decision='approved'
  ) THEN RAISE(ABORT, 'GUMROAD_PUBLISH_REQUIRES_OWNED_APPROVED_CONTENT') END;
END;
