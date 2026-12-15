-- Extend each private account's YouTube studio settings to support long-form videos.
-- Keep existing Shorts settings intact; mode defaults to Shorts for every existing account.
ALTER TABLE user_shorts_preferences
  ADD COLUMN video_mode TEXT NOT NULL DEFAULT 'shorts'
  CHECK (video_mode IN ('shorts','long'));
ALTER TABLE user_shorts_preferences
  ADD COLUMN long_duration_minutes INTEGER NOT NULL DEFAULT 5
  CHECK (long_duration_minutes BETWEEN 5 AND 10);
