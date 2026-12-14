PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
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
  review_decision TEXT CHECK (review_decision IN ('approved','rejected') OR review_decision IS NULL)
);

CREATE INDEX IF NOT EXISTS idx_jobs_studio_created ON jobs(studio, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON jobs(status, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT,
  event TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  FOREIGN KEY(job_id) REFERENCES jobs(id)
);

CREATE TABLE IF NOT EXISTS daily_limits (
  day_utc TEXT PRIMARY KEY,
  jobs_created INTEGER NOT NULL DEFAULT 0,
  model_calls INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS agent_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  automation_paused INTEGER NOT NULL DEFAULT 1,
  emergency_stop INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO agent_settings(id, automation_paused, updated_at)
VALUES(1, 1, CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id TEXT PRIMARY KEY,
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
  finished_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_task_dedupe
  ON scheduled_tasks(local_date, studio, topic);
CREATE INDEX IF NOT EXISTS idx_scheduled_task_queue
  ON scheduled_tasks(local_date, status, priority DESC, created_at ASC);

CREATE TABLE IF NOT EXISTS daily_runs (
  local_date TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('planning','planned','completed','failed')),
  planned_at TEXT,
  completed_at TEXT,
  plan_json TEXT,
  report_json TEXT,
  created_at TEXT NOT NULL
);


-- Multi-user identity and encrypted AI-provider credentials.
-- Existing single-owner tables are intentionally untouched until the owner-data migration is tested.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at TEXT NOT NULL,
  disabled_at TEXT
);
CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id, expires_at);

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_started_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS provider_credentials (
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('gemini','openai')),
  encrypted_api_key TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, provider),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS user_agent_settings (
  user_id TEXT PRIMARY KEY,
  automation_paused INTEGER NOT NULL DEFAULT 1,
  emergency_stop INTEGER NOT NULL DEFAULT 0,
  selected_provider TEXT NOT NULL DEFAULT 'gemini' CHECK(selected_provider IN ('gemini','openai')),
  fallback_provider TEXT CHECK(fallback_provider IN ('gemini','openai') OR fallback_provider IS NULL),
  updated_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);


-- Passphrase-only authentication for the three private accounts.
CREATE TABLE IF NOT EXISTS user_passphrases (
  user_id TEXT PRIMARY KEY,
  passphrase_hash TEXT NOT NULL,
  passphrase_salt TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);


-- Per-account YouTube Shorts channel preferences.
CREATE TABLE IF NOT EXISTS user_shorts_preferences (
  user_id TEXT PRIMARY KEY,
  duration_seconds INTEGER NOT NULL DEFAULT 25 CHECK(duration_seconds BETWEEN 5 AND 39),
  language TEXT NOT NULL DEFAULT 'en' CHECK(language IN ('en','hi','ur')),
  category_description TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
