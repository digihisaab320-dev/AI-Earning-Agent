-- Per-account YouTube Studio mode and long-form duration.
-- CREATE IF NOT EXISTS is intentional: the deployment workflow reapplies migrations.
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS user_youtube_video_preferences (
  user_id TEXT PRIMARY KEY,
  video_mode TEXT NOT NULL DEFAULT 'shorts' CHECK (video_mode IN ('shorts','long')),
  long_duration_minutes INTEGER NOT NULL DEFAULT 5 CHECK (long_duration_minutes BETWEEN 5 AND 10),
  updated_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
