-- Telemetry v2 per-account symbol metadata and complete open-position snapshots.
-- Safe to apply repeatedly to an existing isolated Trading D1 database.
CREATE TABLE IF NOT EXISTS trading_symbol_metadata (
 account_id TEXT PRIMARY KEY REFERENCES trading_accounts(id) ON DELETE CASCADE,
 symbol TEXT NOT NULL, digits INTEGER NOT NULL CHECK (digits BETWEEN 0 AND 8),
 tick_size REAL NOT NULL CHECK (tick_size>0),
 tick_value_per_lot REAL NOT NULL CHECK (tick_value_per_lot>0),
 volume_min REAL NOT NULL CHECK (volume_min>0),
 volume_step REAL NOT NULL CHECK (volume_step>0),
 volume_max REAL NOT NULL CHECK (volume_max>0),
 bid REAL NOT NULL CHECK (bid>0), ask REAL NOT NULL CHECK (ask>=bid),
 spread_ticks INTEGER NOT NULL CHECK (spread_ticks>=0), observed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trading_open_positions (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
 broker_position_id TEXT NOT NULL, symbol TEXT NOT NULL, side TEXT NOT NULL CHECK (side IN ('buy','sell')),
 volume REAL NOT NULL CHECK (volume>0), open_price REAL NOT NULL CHECK (open_price>0),
 stop_loss REAL CHECK (stop_loss IS NULL OR stop_loss>0), opened_at TEXT NOT NULL, current_price REAL NOT NULL CHECK (current_price>0),
 observed_at TEXT NOT NULL, UNIQUE(account_id,broker_position_id)
);
CREATE INDEX IF NOT EXISTS idx_trading_open_positions_account ON trading_open_positions(account_id,observed_at);
