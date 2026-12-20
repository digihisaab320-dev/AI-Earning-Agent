import sqlite3
from pathlib import Path

root = Path(__file__).resolve().parents[1]

# Keep the production deployment script aligned with additive D1 schema changes.
deploy_workflow = (root.parent / ".github/workflows/deploy-agent-worker.yml").read_text()
assert "migrations/0018_gumroad_draft_creation_claims.sql" in deploy_workflow
# Migration 0017 contains ALTER TABLE statements and must remain behind the
# independent column-existence guards below, not be replayed unconditionally.
assert "migrations/0017_fair_account_batch_rotation.sql" not in deploy_workflow
assert 'SELECT batch_user_id FROM shared_automation_state LIMIT 0' in deploy_workflow
assert 'SELECT batch_completed_count FROM shared_automation_state LIMIT 0' in deploy_workflow
assert "agent-worker/.deploy-production-once" in deploy_workflow
assert "inputs.source_ref || github.ref" in deploy_workflow
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")
db.executescript((root / "schema.sql").read_text())
db.executescript((root / "migrations/0002_user_scoped_data.sql").read_text())
db.executescript((root / "migrations/0003_email_verification_password_recovery.sql").read_text())
db.executescript((root / "migrations/0004_user_sales_ledger.sql").read_text())
db.executescript((root / "migrations/0005_global_content_fingerprints.sql").read_text())
db.executescript((root / "migrations/0006_passphrase_accounts.sql").read_text())
db.executescript((root / "migrations/0007_shared_continuous_sequence.sql").read_text())
db.executescript((root / "migrations/0008_user_publishing_integrations.sql").read_text())
db.executescript((root / "migrations/0009_publish_authorization_guards.sql").read_text())
db.executescript((root / "migrations/0010_user_gumroad_drafts.sql").read_text())
db.executescript((root / "migrations/0015_gumroad_draft_account_identity.sql").read_text())
db.executescript((root / "migrations/0018_gumroad_draft_creation_claims.sql").read_text())
db.executescript((root / "migrations/0011_user_shorts_preferences.sql").read_text())
db.executescript((root / "migrations/0012_youtube_long_video_preferences.sql").read_text())
# Re-applying all additive migrations is safe for repeated deployments.
for migration in ("0003_email_verification_password_recovery.sql", "0004_user_sales_ledger.sql", "0005_global_content_fingerprints.sql", "0006_passphrase_accounts.sql", "0007_shared_continuous_sequence.sql", "0008_user_publishing_integrations.sql", "0009_publish_authorization_guards.sql", "0010_user_gumroad_drafts.sql", "0015_gumroad_draft_account_identity.sql", "0018_gumroad_draft_creation_claims.sql", "0011_user_shorts_preferences.sql", "0012_youtube_long_video_preferences.sql"):
    db.executescript((root / "migrations" / migration).read_text())

tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
required = {"users", "user_sessions", "provider_credentials", "user_agent_settings",
            "user_jobs", "user_scheduled_tasks", "user_daily_runs",
            "user_daily_limits", "user_audit_log", "auth_rate_limits", "user_migration_state", "verified_emails", "email_action_tokens", "user_sales_entries", "global_content_fingerprints", "global_content_registry_state", "shared_automation_state", "user_platform_connections", "user_oauth_states", "user_publish_jobs", "user_gumroad_drafts", "user_gumroad_draft_accounts", "user_gumroad_draft_creation_claims", "user_shorts_preferences", "user_youtube_video_preferences"}
assert required <= tables, f"Missing tables: {required - tables}"

for user_id, email in (("u1", "one@example.test"), ("u2", "two@example.test")):
    db.execute(
        "INSERT INTO users(id,email,password_hash,password_salt,created_at) VALUES(?,?,?,?,?)",
        (user_id, email, "hash", "salt", "2026-12-07T00:00:00Z"),
    )

# Saved Shorts preferences are private per account and constrained to supported options.
db.execute(
    "INSERT INTO user_shorts_preferences(user_id,duration_seconds,category_description,language,updated_at) VALUES(?,?,?,?,?)",
    ("u1", 24, "Urdu science facts for curious learners", "Urdu", "now"),
)
db.execute(
    "INSERT INTO user_shorts_preferences(user_id,duration_seconds,category_description,language,updated_at) VALUES(?,?,?,?,?)",
    ("u2", 30, "English history explainers", "English", "now"),
)
assert db.execute("SELECT language,duration_seconds FROM user_shorts_preferences WHERE user_id='u1'").fetchone() == ("Urdu", 24)
assert db.execute("SELECT language,duration_seconds FROM user_shorts_preferences WHERE user_id='u2'").fetchone() == ("English", 30)
assert db.execute("SELECT COUNT(*) FROM user_shorts_preferences WHERE user_id='u1' AND category_description='English history explainers'").fetchone()[0] == 0
# YouTube Studio mode and long-form duration remain private per account.
db.execute("INSERT INTO user_youtube_video_preferences(user_id,video_mode,long_duration_minutes,updated_at) VALUES('u1','long',8,'now')")
db.execute("INSERT INTO user_youtube_video_preferences(user_id,video_mode,long_duration_minutes,updated_at) VALUES('u2','shorts',5,'now')")
assert db.execute("SELECT video_mode,long_duration_minutes FROM user_youtube_video_preferences WHERE user_id='u1'").fetchone() == ("long", 8)
assert db.execute("SELECT video_mode,long_duration_minutes FROM user_youtube_video_preferences WHERE user_id='u2'").fetchone() == ("shorts", 5)
for invalid_mode, invalid_minutes in (("live", 5), ("long", 11)):
    try:
        db.execute("INSERT INTO user_youtube_video_preferences(user_id,video_mode,long_duration_minutes,updated_at) VALUES(?,?,?,'now')",
                   ("invalid-" + invalid_mode + str(invalid_minutes), invalid_mode, invalid_minutes))
        raise AssertionError("Invalid YouTube video preferences were accepted")
    except sqlite3.IntegrityError:
        pass

for invalid in ((40, "Science facts", "English"), (20, "Science facts", "Arabic"), (20, "x", "Hindi")):
    try:
        db.execute(
            "INSERT INTO user_shorts_preferences(user_id,duration_seconds,category_description,language,updated_at) VALUES(?,?,?,?,?)",
            ("invalid-" + str(invalid[0]) + invalid[2], invalid[0], invalid[1], invalid[2], "now"),
        )
        raise AssertionError("Invalid Shorts preferences were accepted: " + repr(invalid))
    except sqlite3.IntegrityError:
        pass

for job_id, user_id in (("j1", "u1"), ("j2", "u2")):
    db.execute(
        """INSERT INTO user_jobs(id,user_id,studio,trigger_type,status,created_at,updated_at)
           VALUES(?,?, 'shorts','daily_schedule','queued','2026-12-07','2026-12-07')""",
        (job_id, user_id),
    )

assert db.execute("SELECT COUNT(*) FROM user_jobs WHERE user_id='u1'").fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM user_jobs WHERE user_id='u2'").fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM user_jobs WHERE user_id='u1' AND id='j2'").fetchone()[0] == 0

# Verification records and recovery tokens are account-scoped and one-time capable.
db.execute("INSERT INTO verified_emails(user_id,verified_at) VALUES('u1','2026-12-08T00:00:00Z')")
assert db.execute("SELECT COUNT(*) FROM verified_emails WHERE user_id='u1'").fetchone()[0] == 1
db.execute(
    "INSERT INTO email_action_tokens(id,user_id,purpose,token_hash,expires_at,created_at) VALUES(?,?,?,?,?,?)",
    ("verify-u2", "u2", "verify", "hash-u2", "2026-12-09T00:00:00Z", "2026-12-08T00:00:00Z"),
)
assert db.execute("SELECT user_id FROM email_action_tokens WHERE token_hash='hash-u2'").fetchone()[0] == "u2"
try:
    db.execute(
        "INSERT INTO email_action_tokens(id,user_id,purpose,token_hash,expires_at,created_at) VALUES(?,?,?,?,?,?)",
        ("bad-purpose", "u2", "login", "hash-bad", "2026-12-09T00:00:00Z", "2026-12-08T00:00:00Z"),
    )
    raise AssertionError("Unsupported email action purpose was accepted")
except sqlite3.IntegrityError:
    pass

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
db.execute(
    "INSERT INTO provider_credentials(user_id,provider,encrypted_api_key,updated_at) VALUES('u1','openai','cipher2','now')"
)
try:
    db.execute(
        "INSERT INTO provider_credentials(user_id,provider,encrypted_api_key,updated_at) VALUES('u1','gemini','duplicate','later')"
    )
    raise AssertionError("A user should have only one key per provider")
except sqlite3.IntegrityError:
    pass
assert db.execute("SELECT COUNT(*) FROM provider_credentials WHERE user_id='u1'").fetchone()[0] == 2

print("Schema, migration, foreign keys, per-user data partitioning and constraints passed.")


# Owner migration is intentionally additive and repeatable: legacy rows remain
# intact while a copy is made into the owner's user-scoped tables.
owner_id = "owner-1"
db.execute(
    "INSERT INTO users(id,email,password_hash,password_salt,created_at) VALUES(?,?,?,?,?)",
    (owner_id, "owner@example.test", "hash", "salt", "2026-12-07T00:00:00Z"),
)
db.execute(
    """INSERT INTO jobs(id,studio,trigger_type,status,created_at,updated_at)
       VALUES('legacy-job','shorts','daily_schedule','ready_for_review','2026-12-07','2026-12-07')"""
)
db.execute(
    """INSERT INTO scheduled_tasks(id,local_date,studio,topic,reason,priority,status,job_id,created_at)
       VALUES('legacy-task','2026-12-07','shorts','','daily',60,'completed','legacy-job','2026-12-07')"""
)
db.execute(
    """INSERT INTO daily_runs(local_date,status,created_at)
       VALUES('2026-12-07','planned','2026-12-07')"""
)
db.execute(
    "INSERT INTO daily_limits(day_utc,jobs_created,model_calls) VALUES('2026-12-07',1,2)"
)
db.execute(
    "INSERT INTO audit_log(job_id,event,detail_json,created_at) VALUES('legacy-job','created','{}','2026-12-07')"
)
db.execute("INSERT INTO user_agent_settings(user_id,automation_paused,emergency_stop,updated_at) VALUES(?,1,0,'now')", (owner_id,))

migration_statements = [
    ("INSERT OR IGNORE INTO user_jobs(id,user_id,studio,trigger_type,status,title,summary,evidence_json,qa_json,artifact_json,artifact_mime,artifact_bytes,error_code,created_at,updated_at,reviewed_at,review_decision) SELECT id,?,studio,trigger_type,status,title,summary,evidence_json,qa_json,artifact_json,artifact_mime,artifact_bytes,error_code,created_at,updated_at,reviewed_at,review_decision FROM jobs", (owner_id,)),
    ("INSERT OR IGNORE INTO user_scheduled_tasks(id,user_id,local_date,studio,topic,reason,priority,status,job_id,error_code,created_at,started_at,finished_at) SELECT id,?,local_date,studio,topic,reason,priority,status,job_id,error_code,created_at,started_at,finished_at FROM scheduled_tasks", (owner_id,)),
    ("INSERT OR IGNORE INTO user_daily_runs(user_id,local_date,status,planned_at,completed_at,plan_json,report_json,created_at) SELECT ?,local_date,status,planned_at,completed_at,plan_json,report_json,created_at FROM daily_runs", (owner_id,)),
    ("INSERT OR IGNORE INTO user_daily_limits(user_id,day_local,jobs_created,model_calls) SELECT ?,day_utc,jobs_created,model_calls FROM daily_limits", (owner_id,)),
    ("INSERT OR IGNORE INTO user_audit_log(legacy_id,user_id,job_id,event,detail_json,created_at) SELECT id,?,job_id,event,detail_json,created_at FROM audit_log", (owner_id,)),
]
for sql, values in migration_statements:
    db.execute(sql, values)
for sql, values in migration_statements:
    db.execute(sql, values)

assert db.execute("SELECT COUNT(*) FROM user_jobs WHERE user_id=? AND id='legacy-job'", (owner_id,)).fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM user_scheduled_tasks WHERE user_id=? AND id='legacy-task'", (owner_id,)).fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM user_daily_runs WHERE user_id=? AND local_date='2026-12-07'", (owner_id,)).fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM user_daily_limits WHERE user_id=? AND day_local='2026-12-07'", (owner_id,)).fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM user_audit_log WHERE user_id=? AND legacy_id=1", (owner_id,)).fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM jobs WHERE id='legacy-job'").fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0] == 1

# The private account ceiling is enforced atomically by the database trigger.
try:
    db.execute(
        "INSERT INTO users(id,email,password_hash,password_salt,created_at) VALUES(?,?,?,?,?)",
        ("u4", "fourth@example.test", "hash", "salt", "2026-12-07T00:00:00Z"),
    )
    raise AssertionError("A fourth trusted account was accepted")
except sqlite3.IntegrityError as error:
    assert "TRUSTED_ACCOUNT_LIMIT_REACHED" in str(error)

# The shared registry stores opaque signatures, not generated text, and the
# fingerprint primary key is global across account IDs.
db.execute(
    "INSERT INTO global_content_fingerprints(fingerprint,studio,user_id,title_signature,topic_hash,content_signature,created_at) VALUES(?,?,?,?,?,?,?)",
    ("fp-one", "shorts", "u1", "[]", "topic-hash", "[]", "2026-12-09"),
)
try:
    db.execute(
        "INSERT INTO global_content_fingerprints(fingerprint,studio,user_id,title_signature,topic_hash,content_signature,created_at) VALUES(?,?,?,?,?,?,?)",
        ("fp-one", "shorts", "u2", "[]", "topic-hash", "[]", "2026-12-09"),
    )
    raise AssertionError("A global duplicate fingerprint was accepted")
except sqlite3.IntegrityError:
    pass


# Re-running the owner migration must not reset automation settings changed
# by the owner after the first migration.
db.execute(
    "INSERT OR IGNORE INTO user_migration_state(user_id,migration_key,migrated_at) VALUES(?,'legacy_owner_v1','first')",
    (owner_id,),
)
db.execute("UPDATE user_agent_settings SET automation_paused=0 WHERE user_id=?", (owner_id,))
db.execute(
    """UPDATE user_agent_settings SET automation_paused=COALESCE((SELECT automation_paused FROM agent_settings WHERE id=1),1),
       emergency_stop=COALESCE((SELECT emergency_stop FROM agent_settings WHERE id=1),0),updated_at='second'
       WHERE user_id=? AND NOT EXISTS(
         SELECT 1 FROM user_migration_state WHERE user_id=? AND migration_key='legacy_owner_v1'
       )""",
    (owner_id, owner_id),
)
assert db.execute("SELECT automation_paused FROM user_agent_settings WHERE user_id=?", (owner_id,)).fetchone()[0] == 0


# Publishing connections and publish authorization are strictly account-scoped.
db.execute(
    """INSERT INTO user_platform_connections
       (id,user_id,platform,external_account_id,account_label,access_token_ciphertext,created_at,updated_at)
       VALUES('yt-u1','u1','youtube','channel-u1','Owner channel','cipher-u1','now','now')"""
)
db.execute(
    """INSERT INTO user_platform_connections
       (id,user_id,platform,external_account_id,account_label,access_token_ciphertext,created_at,updated_at)
       VALUES('yt-u2','u2','youtube','channel-u2','Friend channel','cipher-u2','now','now')"""
)
assert db.execute("SELECT access_token_ciphertext FROM user_platform_connections WHERE user_id='u1'").fetchone()[0] == "cipher-u1"
assert db.execute("SELECT COUNT(*) FROM user_platform_connections WHERE user_id='u1' AND id='yt-u2'").fetchone()[0] == 0
try:
    db.execute(
        """INSERT INTO user_platform_connections
           (id,user_id,platform,created_at,updated_at)
           VALUES('yt-u1-duplicate','u1','youtube','now','now')"""
    )
    raise AssertionError("A user must not have duplicate active platform connection rows")
except sqlite3.IntegrityError:
    pass

db.execute(
    """INSERT INTO user_oauth_states(id,user_id,platform,state_hash,redirect_uri,expires_at,created_at)
       VALUES('oauth-u1','u1','youtube','state-hash-u1','https://agent.example/oauth/youtube/callback','later','now')"""
)
assert db.execute("SELECT user_id FROM user_oauth_states WHERE state_hash='state-hash-u1'").fetchone()[0] == "u1"
try:
    db.execute(
        """INSERT INTO user_oauth_states(id,user_id,platform,state_hash,redirect_uri,expires_at,created_at)
           VALUES('oauth-u1-replay','u2','youtube','state-hash-u1','https://agent.example/oauth/youtube/callback','later','now')"""
    )
    raise AssertionError("OAuth state hashes must be globally unique and non-replayable")
except sqlite3.IntegrityError:
    pass

# Publishing requires an already-owned user job; a separate explicit
# publish_confirmed_at timestamp is mandatory in addition to content approval.
try:
    db.execute(
        """INSERT INTO user_publish_jobs
           (id,user_id,source_job_id,platform,status,idempotency_key,content_approved_at,created_at,updated_at)
           VALUES('pub-no-confirm','u1','j1','youtube','queued','key-no-confirm','now','now','now')"""
    )
    raise AssertionError("Publishing without a second explicit confirmation was accepted")
except sqlite3.IntegrityError:
    pass

db.execute(
    """UPDATE user_jobs SET status='ready_for_review',review_decision='approved',reviewed_at='now' WHERE id='j1' AND user_id='u1'"""
)
db.execute(
    """INSERT INTO user_publish_jobs
       (id,user_id,source_job_id,platform,status,idempotency_key,content_approved_at,publish_confirmed_at,created_at,updated_at)
       VALUES('pub-u1','u1','j1','youtube','queued','key-u1','now','now','now','now')"""
)
assert db.execute("SELECT COUNT(*) FROM user_publish_jobs WHERE user_id='u1' AND source_job_id='j1'").fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM user_publish_jobs WHERE user_id='u2' AND id='pub-u1'").fetchone()[0] == 0
try:
    db.execute(
        """INSERT INTO user_publish_jobs
           (id,user_id,source_job_id,platform,status,idempotency_key,content_approved_at,publish_confirmed_at,created_at,updated_at)
           VALUES('pub-u1-duplicate','u1','j1','youtube','queued','key-u1-duplicate','now','now','now','now')"""
    )
    raise AssertionError("Duplicate publish to the same platform was accepted")
except sqlite3.IntegrityError:
    pass

print("Publishing integration tables, per-account isolation, OAuth state uniqueness, and explicit publish confirmation passed.")

# Gumroad draft creation requires approved content and public sale requires
# a second explicit publish confirmation timestamp.
db.execute("INSERT INTO user_gumroad_drafts(id,user_id,source_job_id,external_product_id,product_name,price_minor,status,created_at,updated_at) VALUES('gd-u1','u1','j1','gum-product-1','Approved digital kit',900,'draft','now','now')")
assert db.execute("SELECT status FROM user_gumroad_drafts WHERE user_id='u1' AND id='gd-u1'").fetchone()[0] == "draft"
try:
    db.execute("UPDATE user_gumroad_drafts SET status='published' WHERE id='gd-u1'")
    raise AssertionError("Gumroad draft was published without separate confirmation")
except sqlite3.IntegrityError:
    pass
db.execute("UPDATE user_gumroad_drafts SET status='published',publish_confirmed_at='explicit-now' WHERE id='gd-u1'")
assert db.execute("SELECT status FROM user_gumroad_drafts WHERE user_id='u1' AND id='gd-u1'").fetchone()[0] == "published"

# Reapplying the new preference migration must be safe on every manual deploy.
db.executescript((root / "migrations/0012_youtube_long_video_preferences.sql").read_text())

# Deployment trigger is one-time and only activated by the explicit marker file on main.
