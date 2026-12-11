-- Enforce user ownership and content approval at the database boundary.
-- Publishing confirmation remains a separate required timestamp on the publish row.
CREATE TRIGGER IF NOT EXISTS trg_publish_job_requires_owned_approved_content
BEFORE INSERT ON user_publish_jobs
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM user_jobs
    WHERE id=NEW.source_job_id
      AND user_id=NEW.user_id
      AND status='ready_for_review'
      AND review_decision='approved'
  ) THEN RAISE(ABORT, 'PUBLISH_REQUIRES_OWNED_APPROVED_CONTENT') END;
END;

CREATE TRIGGER IF NOT EXISTS trg_publish_job_update_requires_owned_approved_content
BEFORE UPDATE OF user_id, source_job_id, platform, publish_confirmed_at ON user_publish_jobs
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM user_jobs
    WHERE id=NEW.source_job_id
      AND user_id=NEW.user_id
      AND status='ready_for_review'
      AND review_decision='approved'
  ) THEN RAISE(ABORT, 'PUBLISH_REQUIRES_OWNED_APPROVED_CONTENT') END;
  SELECT CASE WHEN NEW.publish_confirmed_at IS NULL OR length(trim(NEW.publish_confirmed_at))=0
    THEN RAISE(ABORT, 'PUBLISH_CONFIRMATION_REQUIRED') END;
END;
