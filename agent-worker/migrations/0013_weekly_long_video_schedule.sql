PRAGMA foreign_keys = ON;
-- One weekly long-video run per account and Saudi local date.
-- A unique primary key prevents duplicate videos even if Cron overlaps or retries.
CREATE TABLE IF NOT EXISTS user_long_video_schedule (
  user_id TEXT NOT NULL,
  local_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','running','completed','deferred','failed')),
  task_id TEXT,
  job_id TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, local_date),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_user_long_video_schedule_day_status
  ON user_long_video_schedule(local_date, status, created_at);
