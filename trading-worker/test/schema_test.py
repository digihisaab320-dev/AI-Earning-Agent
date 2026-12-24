import pathlib, sqlite3
schema_dir=pathlib.Path(__file__).resolve().parents[1]
schema=schema_dir/"schema.sql"
migration=schema_dir/"migrations"/"0002_telemetry_v2.sql"
risk_migration=schema_dir/"migrations"/"0003_owner_confirmed_risk_profile.sql"
db=sqlite3.connect(":memory:")
db.executescript(schema.read_text(encoding="utf-8"))
db.executescript(migration.read_text(encoding="utf-8"))
db.executescript(risk_migration.read_text(encoding="utf-8"))
expected={"trading_accounts","trading_risk_profiles","trading_ea_devices","trading_account_snapshots","trading_daily_risk_state","trading_commands","trading_positions","trading_open_positions","trading_symbol_metadata","trading_trade_history","trading_audit_log","trading_rate_limits"}
found={r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
assert expected<=found, f"Missing tables: {expected-found}"
columns={r[1] for r in db.execute("PRAGMA table_info(trading_accounts)")}
assert "owner_user_id" in columns and "request_key" in columns
risk_columns={r[1] for r in db.execute("PRAGMA table_info(trading_risk_profiles)")}
assert {"profile_version","confirmed_version","confirmed_at","confirmed_by_owner_user_id"} <= risk_columns
assert "broker_password" not in columns and "password" not in columns
db.execute("INSERT INTO trading_accounts(id,owner_user_id,broker,account_type,request_key,created_at,updated_at) VALUES('a1','u1','exness','standard','request-u1-00000001','now','now')")
db.execute("INSERT INTO trading_risk_profiles(account_id,updated_at) VALUES('a1','now')")
db.execute("INSERT INTO trading_accounts(id,owner_user_id,broker,account_type,request_key,created_at,updated_at) VALUES('a2','u2','exness','standard','request-u2-00000001','now','now')")
assert db.execute("SELECT id FROM trading_accounts WHERE owner_user_id='u1'").fetchall()==[('a1',)]
assert db.execute("SELECT id FROM trading_accounts WHERE owner_user_id='u2'").fetchall()==[('a2',)]
try:
 db.execute("INSERT INTO trading_accounts(id,owner_user_id,broker,account_type,request_key,created_at,updated_at) VALUES('a3','u1','exness','standard','request-u1-00000001','now','now')")
 raise AssertionError("Duplicate request key for same owner should be rejected")
except sqlite3.IntegrityError: pass
db.execute("UPDATE trading_risk_profiles SET risk_percent=100,daily_loss_limit_percent=100 WHERE account_id='a1'")
try:
 db.execute("UPDATE trading_risk_profiles SET risk_percent=100.01 WHERE account_id='a1'")
 raise AssertionError("Risk percentage above 100 should be rejected")
except sqlite3.IntegrityError: pass
try:
 db.execute("UPDATE trading_risk_profiles SET daily_loss_limit_percent=0.009 WHERE account_id='a1'")
 raise AssertionError("Daily loss limit below 0.01 should be rejected")
except sqlite3.IntegrityError: pass

# A terminal fingerprint is unique while active, but becomes reusable after revocation.
db.execute("""INSERT INTO trading_ea_devices(id,account_id,device_fingerprint_hash,status,created_at)
 VALUES('device-old','a1','fingerprint-1','active','now')""")
try:
 db.execute("""INSERT INTO trading_ea_devices(id,account_id,device_fingerprint_hash,status,created_at)
  VALUES('device-duplicate','a2','fingerprint-1','active','now')""")
 raise AssertionError("An active terminal fingerprint must not be paired twice")
except sqlite3.IntegrityError: pass
db.execute("UPDATE trading_ea_devices SET status='revoked', revoked_at='now', token_hash=NULL WHERE id='device-old'")
db.execute("""INSERT INTO trading_ea_devices(id,account_id,device_fingerprint_hash,status,created_at)
 VALUES('device-new','a1','fingerprint-1','active','later')""")
assert db.execute("SELECT COUNT(*) FROM trading_ea_devices WHERE device_fingerprint_hash='fingerprint-1' AND status='active'").fetchone()==(1,)
print("Trading schema checks passed")

# Each account retains only its latest heartbeat snapshot, preventing unbounded row growth.
db.execute("""INSERT INTO trading_account_snapshots(id,account_id,balance,equity,margin,free_margin,currency,observed_at)
 VALUES('snap-1','a1',500,500,0,500,'USC','2026-12-22T00:00:00Z')""")
db.execute("""INSERT INTO trading_account_snapshots(id,account_id,balance,equity,margin,free_margin,currency,observed_at)
 VALUES('snap-2','a1',510,512,2,510,'USC','2026-12-22T00:00:35Z')
 ON CONFLICT(account_id) DO UPDATE SET balance=excluded.balance,equity=excluded.equity,
 margin=excluded.margin,free_margin=excluded.free_margin,currency=excluded.currency,observed_at=excluded.observed_at""")
assert db.execute("SELECT COUNT(*) FROM trading_account_snapshots WHERE account_id='a1'").fetchone()==(1,)
assert db.execute("SELECT balance FROM trading_account_snapshots WHERE account_id='a1'").fetchone()==(510.0,)

# Daily drawdown is derived from server-recorded equity; max loss stays latched until the UTC day changes.
db.execute("""INSERT INTO trading_daily_risk_state(account_id,trading_day_utc,starting_equity,current_equity,max_daily_loss_percent,observed_at)
 VALUES('a1','2026-12-22',500,500,0,'2026-12-22T00:00:00Z')""")
def update_daily_equity(day,equity,observed):
 db.execute("""INSERT INTO trading_daily_risk_state(account_id,trading_day_utc,starting_equity,current_equity,max_daily_loss_percent,observed_at)
 VALUES('a1',?, ?, ?, 0, ?)
 ON CONFLICT(account_id,trading_day_utc) DO UPDATE SET current_equity=excluded.current_equity,
 max_daily_loss_percent=MAX(trading_daily_risk_state.max_daily_loss_percent,
 MAX(0,(trading_daily_risk_state.starting_equity-excluded.current_equity)*100.0/trading_daily_risk_state.starting_equity)),
 observed_at=excluded.observed_at""",(day,equity,equity,observed))
update_daily_equity('2026-12-22',480,'2026-12-22T01:00:00Z')
assert db.execute("SELECT max_daily_loss_percent FROM trading_daily_risk_state WHERE account_id='a1' AND trading_day_utc='2026-12-22'").fetchone()[0]==4
update_daily_equity('2026-12-22',510,'2026-12-22T02:00:00Z')
assert db.execute("SELECT max_daily_loss_percent FROM trading_daily_risk_state WHERE account_id='a1' AND trading_day_utc='2026-12-22'").fetchone()[0]==4
update_daily_equity('2026-12-23',490,'2026-12-23T00:00:00Z')
assert db.execute("SELECT starting_equity,max_daily_loss_percent FROM trading_daily_risk_state WHERE account_id='a1' AND trading_day_utc='2026-12-23'").fetchone()==(490.0,0.0)

# Telemetry v2 stores the complete per-account exposure snapshot separately.
db.execute("""INSERT INTO trading_symbol_metadata(account_id,symbol,digits,tick_size,tick_value_per_lot,volume_min,volume_step,volume_max,bid,ask,spread_ticks,observed_at)
 VALUES('a1','XAUUSDc',2,0.01,1,0.01,0.01,100,2500,2500.03,3,'now')""")
db.execute("""INSERT INTO trading_open_positions(id,account_id,broker_position_id,symbol,side,volume,open_price,stop_loss,opened_at,current_price,observed_at)
 VALUES('pos-a1','a1','90001','XAUUSDc','buy',0.02,2499.5,2498.5,'2026-12-24T10:00:00Z',2500,'now')""")
assert db.execute("SELECT COUNT(*) FROM trading_open_positions WHERE account_id='a2'").fetchone()==(0,)
assert db.execute("SELECT open_price,stop_loss,current_price FROM trading_open_positions WHERE account_id='a1'").fetchone()==(2499.5,2498.5,2500.0)
# The telemetry migration is intentionally idempotent; the additive ALTER TABLE risk migration is applied once.
db.executescript(migration.read_text(encoding="utf-8"))
