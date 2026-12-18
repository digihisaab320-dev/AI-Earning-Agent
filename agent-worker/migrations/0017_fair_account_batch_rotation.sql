-- Add persistent per-account batch rotation state to the global scheduler.
-- Existing active-task lock fields remain unchanged; defaults preserve current installations.
ALTER TABLE shared_automation_state ADD COLUMN batch_user_id TEXT;
ALTER TABLE shared_automation_state ADD COLUMN batch_completed_count INTEGER NOT NULL DEFAULT 0
  CHECK (batch_completed_count BETWEEN 0 AND 3);
