-- Persistent async AI Horde image requests and shared daily usage reservations.
CREATE TABLE IF NOT EXISTS horde_image_daily_usage (
  day_utc TEXT NOT NULL,
  user_id TEXT NOT NULL,
  requests_reserved INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(day_utc,user_id),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS horde_image_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  horde_request_id TEXT NOT NULL UNIQUE,
  prompt TEXT NOT NULL,
  scene_index INTEGER NOT NULL,
  model_name TEXT NOT NULL,
  license_expression TEXT NOT NULL,
  license_url TEXT NOT NULL,
  status TEXT NOT NULL,
  next_poll_at TEXT NOT NULL,
  asset_key TEXT,
  error_code TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_horde_image_jobs_poll ON horde_image_jobs(status,next_poll_at);
