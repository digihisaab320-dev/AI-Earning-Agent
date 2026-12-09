-- Shared cross-account automation sequence state.
-- One row coordinates all registered accounts and preserves the active task across worker runs.
CREATE TABLE IF NOT EXISTS shared_automation_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  next_studio TEXT NOT NULL DEFAULT 'product'
    CHECK (next_studio IN ('product', 'shorts', 'book')),
  last_user_id TEXT,
  active_task_id TEXT,
  active_user_id TEXT,
  active_studio TEXT CHECK (active_studio IS NULL OR active_studio IN ('product', 'shorts', 'book')),
  active_topic TEXT,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO shared_automation_state
  (id, next_studio, updated_at)
VALUES
  (1, 'product', datetime('now'));
