-- Per-account saved YouTube Shorts generation preferences.
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS user_shorts_preferences (
  user_id TEXT PRIMARY KEY,
  duration_seconds INTEGER NOT NULL DEFAULT 30 CHECK (duration_seconds BETWEEN 5 AND 39),
  category_description TEXT NOT NULL DEFAULT 'Educational facts, science, history and technology explained simply.'
    CHECK (length(trim(category_description)) BETWEEN 5 AND 1000),
  language TEXT NOT NULL DEFAULT 'English' CHECK (language IN ('Urdu','English','Hindi')),
  updated_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
