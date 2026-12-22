import pathlib, sqlite3
schema=pathlib.Path(__file__).resolve().parents[1]/"schema.sql"
db=sqlite3.connect(":memory:")
db.executescript(schema.read_text(encoding="utf-8"))
expected={"trading_accounts","trading_risk_profiles","trading_ea_devices","trading_account_snapshots","trading_commands","trading_positions","trading_trade_history","trading_audit_log"}
found={r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
assert expected<=found, f"Missing tables: {expected-found}"
columns={r[1] for r in db.execute("PRAGMA table_info(trading_accounts)")}
assert "owner_user_id" in columns and "broker_password" not in columns and "password" not in columns
db.execute("INSERT INTO trading_accounts(id,owner_user_id,broker,account_type,created_at,updated_at) VALUES('a1','u1','exness','standard_cent','now','now')")
db.execute("INSERT INTO trading_risk_profiles(account_id,updated_at) VALUES('a1','now')")
try:
 db.execute("INSERT INTO trading_risk_profiles(account_id,risk_percent,updated_at) VALUES('a1',3,'now')")
 raise AssertionError("Risk percentage above schema cap should be rejected")
except sqlite3.IntegrityError: pass
print("Trading schema checks passed")
