PRAGMA foreign_keys = ON;

-- User-owned operational data. Legacy single-owner tables remain untouched
-- until an explicit, tested owner migration is performed.
CREATE TABLE IF NOT EXISTS user_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  studio TEXT NOT NULL CHECK (studio IN ('shorts','book','product')),
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('manual','daily_schedule','monthly_schedule')),
  status TEXT NOT NULL CHECK (status IN ('queued','researching','generating','quality_check','ready_for_review','rejected','failed')),
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  qa_json TEXT NOT NULL DEFAULT '{}',
  artifact_json TEXT,
  artifact_mime TEXT,
  artifact_bytes INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  reviewed_at TEXT,
  review_decision TEXT CHECK (review_decision IN ('approved','rejected') OR review_decision IS NULL),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_user_jobs_owner_created ON user_jobs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_jobs_owner_status ON user_jobs(user_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS user_scheduled_tasks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  local_date TEXT NOT NULL,
  studio TEXT NOT NULL CHECK (studio IN ('shorts','book','product')),
  topic TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 50,
  status TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed')),
  job_id TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY(job_id) REFERENCES user_jobs(id) ON DELETE SET NULL,
  UNIQUE(user_id, local_date, studio, topic)
);
CREATE INDEX IF NOT EXISTS idx_user_tasks_queue ON user_scheduled_tasks(user_id, local_date, status, priority DESC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_user_tasks_running ON user_scheduled_tasks(status, started_at);

CREATE TABLE IF NOT EXISTS user_daily_runs (
  user_id TEXT NOT NULL,
  local_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('planning','planned','completed','failed')),
  planned_at TEXT,
  completed_at TEXT,
  plan_json TEXT,
  report_json TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(user_id, local_date),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_daily_limits (
  user_id TEXT NOT NULL,
  day_local TEXT NOT NULL,
  jobs_created INTEGER NOT NULL DEFAULT 0,
  model_calls INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id, day_local),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  legacy_id INTEGER UNIQUE,
  user_id TEXT NOT NULL,
  job_id TEXT,
  event TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY(job_id) REFERENCES user_jobs(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_user_audit_owner_created ON user_audit_log(user_id, created_at DESC);


CREATE TABLE IF NOT EXISTS user_migration_state (
  user_id TEXT NOT NULL,
  migration_key TEXT NOT NULL,
  migrated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, migration_key),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
