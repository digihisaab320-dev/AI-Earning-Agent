-- Per-account YouTube Shorts channel preferences.
CREATE TABLE IF NOT EXISTS user_shorts_preferences (
  user_id TEXT PRIMARY KEY,
  duration_seconds INTEGER NOT NULL DEFAULT 25 CHECK(duration_seconds BETWEEN 5 AND 39),
  language TEXT NOT NULL DEFAULT 'en' CHECK(language IN ('en','hi','ur')),
  category_description TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
