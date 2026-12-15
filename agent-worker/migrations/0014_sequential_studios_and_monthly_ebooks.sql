-- Sequential automation: two products, one Short, one long video.
CREATE TABLE IF NOT EXISTS shared_automation_sequence (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  sequence_position INTEGER NOT NULL DEFAULT 0 CHECK (sequence_position BETWEEN 0 AND 3),
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO shared_automation_sequence(id,sequence_position,updated_at)
VALUES (1,0,datetime('now'));

-- Each private account receives two eBooks every 30 days, outside the main sequence.
CREATE TABLE IF NOT EXISTS user_ebook_monthly_state (
  user_id TEXT PRIMARY KEY,
  next_due_at TEXT NOT NULL,
  remaining_count INTEGER NOT NULL DEFAULT 0 CHECK (remaining_count BETWEEN 0 AND 2),
  cycle_number INTEGER NOT NULL DEFAULT 0,
  task_one_id TEXT,
  task_two_id TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
INSERT OR IGNORE INTO user_ebook_monthly_state(user_id,next_due_at,remaining_count,cycle_number,updated_at)
SELECT users.id, strftime('%Y-%m-%dT%H:%M:%SZ','now','+30 days'), 0, 0, datetime('now')
FROM users
JOIN user_agent_settings settings ON settings.user_id=users.id
WHERE settings.selected_provider='gemini';
CREATE INDEX IF NOT EXISTS idx_user_ebook_monthly_due
  ON user_ebook_monthly_state(next_due_at,remaining_count);

-- Prevent duplicate monthly eBook task rows if Cron invocations overlap.
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_monthly_ebook_task_dedupe
  ON user_scheduled_tasks(user_id,reason) WHERE reason LIKE 'MONTHLY_EBOOK_BATCH:%';
