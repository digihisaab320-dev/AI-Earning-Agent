import pathlib, sqlite3
schema=pathlib.Path(__file__).resolve().parents[1]/"schema.sql"
db=sqlite3.connect(":memory:")
db.executescript(schema.read_text(encoding="utf-8"))
expected={"trading_accounts","trading_risk_profiles","trading_ea_devices","trading_account_snapshots","trading_commands","trading_positions","trading_trade_history","trading_audit_log"}
found={r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
assert expected<=found, f"Missing tables: {expected-found}"
columns={r[1] for r in db.execute("PRAGMA table_info(trading_accounts)")}
assert "owner_user_id" in columns and "request_key" in columns
assert "broker_password" not in columns and "password" not in columns
db.execute("INSERT INTO trading_accounts(id,owner_user_id,broker,account_type,request_key,created_at,updated_at) VALUES('a1','u1','exness','standard_cent','request-u1-00000001','now','now')")
db.execute("INSERT INTO trading_risk_profiles(account_id,updated_at) VALUES('a1','now')")
db.execute("INSERT INTO trading_accounts(id,owner_user_id,broker,account_type,request_key,created_at,updated_at) VALUES('a2','u2','exness','standard_cent','request-u2-00000001','now','now')")
assert db.execute("SELECT id FROM trading_accounts WHERE owner_user_id='u1'").fetchall()==[('a1',)]
assert db.execute("SELECT id FROM trading_accounts WHERE owner_user_id='u2'").fetchall()==[('a2',)]
try:
 db.execute("INSERT INTO trading_accounts(id,owner_user_id,broker,account_type,request_key,created_at,updated_at) VALUES('a3','u1','exness','standard_cent','request-u1-00000001','now','now')")
 raise AssertionError("Duplicate request key for same owner should be rejected")
except sqlite3.IntegrityError: pass
try:
 db.execute("INSERT INTO trading_risk_profiles(account_id,risk_percent,updated_at) VALUES('a1',3,'now')")
 raise AssertionError("Risk percentage above schema cap should be rejected")
except sqlite3.IntegrityError: pass
print("Trading schema checks passed")
