-- Telemetry v2 storage. Existing v1 heartbeat tables remain compatible.
ALTER TABLE trading_positions ADD COLUMN current_price REAL;

CREATE TABLE IF NOT EXISTS trading_symbol_metadata (
 account_id TEXT PRIMARY KEY REFERENCES trading_accounts(id) ON DELETE CASCADE,
 symbol TEXT NOT NULL,
 digits INTEGER NOT NULL CHECK (digits BETWEEN 0 AND 8),
 tick_size REAL NOT NULL CHECK (tick_size>0),
 tick_value_per_lot REAL NOT NULL CHECK (tick_value_per_lot>0),
 volume_min REAL NOT NULL CHECK (volume_min>0),
 volume_step REAL NOT NULL CHECK (volume_step>0),
 volume_max REAL NOT NULL CHECK (volume_max>0),
 bid REAL NOT NULL CHECK (bid>0),
 ask REAL NOT NULL CHECK (ask>=bid),
 spread_ticks INTEGER NOT NULL CHECK (spread_ticks>=0),
 observed_at TEXT NOT NULL
);
