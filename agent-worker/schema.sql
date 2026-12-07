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
