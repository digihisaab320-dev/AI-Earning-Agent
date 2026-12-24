-- Telemetry v2 open-position snapshot storage. Safe to apply repeatedly.
CREATE TABLE IF NOT EXISTS trading_open_positions (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
 broker_position_id TEXT NOT NULL, symbol TEXT NOT NULL, side TEXT NOT NULL CHECK (side IN ('buy','sell')),
 volume REAL NOT NULL CHECK (volume>0), stop_loss REAL NOT NULL CHECK (stop_loss>0),
 opened_at TEXT NOT NULL, current_price REAL NOT NULL CHECK (current_price>0),
 observed_at TEXT NOT NULL, UNIQUE(account_id,broker_position_id)
);
CREATE INDEX IF NOT EXISTS idx_trading_open_positions_account ON trading_open_positions(account_id,observed_at);
