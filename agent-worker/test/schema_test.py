import sqlite3
from pathlib import Path

root = Path(__file__).resolve().parents[1]
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")
db.executescript((root / "schema.sql").read_text())
db.executescript((root / "migrations/0002_user_scoped_data.sql").read_text())

tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
required = {"users", "user_sessions", "provider_credentials", "user_agent_settings",
            "user_jobs", "user_scheduled_tasks", "user_daily_runs",
            "user_daily_limits", "user_audit_log"}
assert required <= tables, f"Missing tables: {required - tables}"

for user_id, email in (("u1", "one@example.test"), ("u2", "two@example.test")):
    db.execute(
        "INSERT INTO users(id,email,password_hash,password_salt,created_at) VALUES(?,?,?,?,?)",
        (user_id, email, "hash", "salt", "2026-12-07T00:00:00Z"),
    )

for job_id, user_id in (("j1", "u1"), ("j2", "u2")):
    db.execute(
        """INSERT INTO user_jobs(id,user_id,studio,trigger_type,status,created_at,updated_at)
           VALUES(?,?, 'shorts','daily_schedule','queued','2026-12-07','2026-12-07')""",
        (job_id, user_id),
    )

assert db.execute("SELECT COUNT(*) FROM user_jobs WHERE user_id='u1'").fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM user_jobs WHERE user_id='u2'").fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM user_jobs WHERE user_id='u1' AND id='j2'").fetchone()[0] == 0

db.execute(
    """INSERT INTO user_scheduled_tasks(id,user_id,local_date,studio,topic,status,created_at)
       VALUES('t1','u1','2026-12-07','shorts','','queued','2026-12-07')"""
)
try:
    db.execute(
        """INSERT INTO user_scheduled_tasks(id,user_id,local_date,studio,topic,status,created_at)
           VALUES('t2','u1','2026-12-07','shorts','','queued','2026-12-07')"""
    )
    raise AssertionError("Per-user task deduplication was not enforced")
except sqlite3.IntegrityError:
    pass

db.execute(
    "INSERT INTO provider_credentials(user_id,provider,encrypted_api_key,updated_at) VALUES('u1','gemini','cipher','now')"
)
try:
    db.execute(
        "INSERT INTO provider_credentials(user_id,provider,encrypted_api_key,updated_at) VALUES('u1','openai','cipher2','now')"
    )
    raise AssertionError("Only one active provider per user should be stored")
except sqlite3.IntegrityError:
    pass

print("Schema, migration, foreign keys, per-user data partitioning and constraints passed.")
