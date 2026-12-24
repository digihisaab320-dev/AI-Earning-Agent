PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS trading_accounts (
 id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, broker TEXT NOT NULL CHECK (broker='exness'),
 account_type TEXT NOT NULL CHECK (account_type='standard'), display_label TEXT NOT NULL DEFAULT 'My Exness Standard',
 trading_symbol TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','demo_connected','real_locked','disabled')),
 request_key TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(owner_user_id,id), UNIQUE(owner_user_id,request_key)
);
CREATE INDEX IF NOT EXISTS idx_trading_accounts_owner ON trading_accounts(owner_user_id,created_at);
CREATE TABLE IF NOT EXISTS trading_risk_profiles (
 account_id TEXT PRIMARY KEY REFERENCES trading_accounts(id) ON DELETE CASCADE,
 risk_percent REAL NOT NULL DEFAULT 0.5 CHECK (risk_percent>=0.01 AND risk_percent<=100),
 daily_loss_limit_percent REAL NOT NULL DEFAULT 2 CHECK (daily_loss_limit_percent>=0.01 AND daily_loss_limit_percent<=100),
 max_open_positions INTEGER NOT NULL DEFAULT 1 CHECK (max_open_positions BETWEEN 1 AND 3),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)), updated_at TEXT NOT NULL,
 profile_version INTEGER NOT NULL DEFAULT 1 CHECK (profile_version>=1), confirmed_version INTEGER,
 confirmed_at TEXT, confirmed_by_owner_user_id TEXT
);
CREATE TABLE IF NOT EXISTS trading_ea_devices (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
 device_label TEXT NOT NULL DEFAULT 'MT5 terminal',
 signing_secret_ciphertext TEXT, signing_secret_iv TEXT,
 device_fingerprint_hash TEXT, public_key TEXT,
 pairing_code_hash TEXT UNIQUE, pairing_expires_at TEXT, token_hash TEXT UNIQUE,
 last_sequence INTEGER NOT NULL DEFAULT 0 CHECK (last_sequence>=0),
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','revoked')),
 last_heartbeat_at TEXT, created_at TEXT NOT NULL, revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_trading_ea_devices_account ON trading_ea_devices(account_id,status);
-- A terminal may be paired again after its prior device is revoked.
CREATE UNIQUE INDEX IF NOT EXISTS idx_trading_ea_active_fingerprint ON trading_ea_devices(device_fingerprint_hash) WHERE status = 'active' AND device_fingerprint_hash IS NOT NULL;
CREATE TABLE IF NOT EXISTS trading_account_snapshots (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
 balance REAL NOT NULL, equity REAL NOT NULL, margin REAL NOT NULL, free_margin REAL NOT NULL,
 currency TEXT NOT NULL, observed_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_trading_snapshots_one_per_account ON trading_account_snapshots(account_id);

-- Server-derived daily equity drawdown baseline. The maximum loss observed
-- during a UTC day is latched until the next UTC day, even if equity recovers.
CREATE TABLE IF NOT EXISTS trading_daily_risk_state (
 account_id TEXT NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
 trading_day_utc TEXT NOT NULL,
 starting_equity REAL NOT NULL CHECK (starting_equity>0),
 current_equity REAL NOT NULL,
 max_daily_loss_percent REAL NOT NULL DEFAULT 0 CHECK (max_daily_loss_percent>=0),
 observed_at TEXT NOT NULL,
 PRIMARY KEY(account_id,trading_day_utc)
);
CREATE INDEX IF NOT EXISTS idx_trading_daily_risk_day ON trading_daily_risk_state(trading_day_utc);

CREATE TABLE IF NOT EXISTS trading_commands (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
 command_type TEXT NOT NULL CHECK (command_type IN ('set_enabled','emergency_stop','demo_order_request')),
 payload_json TEXT NOT NULL DEFAULT '{}',
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','claimed','completed','rejected','expired')),
 expires_at TEXT NOT NULL, created_at TEXT NOT NULL, completed_at TEXT, UNIQUE(account_id,id)
);
CREATE INDEX IF NOT EXISTS idx_trading_commands_pending ON trading_commands(account_id,status,expires_at);
CREATE TABLE IF NOT EXISTS trading_positions (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
 broker_position_id TEXT NOT NULL, symbol TEXT NOT NULL, side TEXT NOT NULL CHECK (side IN ('buy','sell')),
 volume REAL NOT NULL CHECK (volume>0), stop_loss REAL, take_profit REAL,
 opened_at TEXT NOT NULL, closed_at TEXT, UNIQUE(account_id,broker_position_id)
);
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
CREATE TABLE IF NOT EXISTS trading_trade_history (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES trading_accounts(id) ON DELETE CASCADE,
 broker_deal_id TEXT NOT NULL, symbol TEXT NOT NULL, side TEXT NOT NULL CHECK (side IN ('buy','sell')),
 volume REAL NOT NULL CHECK (volume>0), realized_pnl REAL NOT NULL,
 commission REAL NOT NULL DEFAULT 0, swap REAL NOT NULL DEFAULT 0, closed_at TEXT NOT NULL,
 UNIQUE(account_id,broker_deal_id)
);
CREATE INDEX IF NOT EXISTS idx_trading_history_account_time ON trading_trade_history(account_id,closed_at DESC);
CREATE TABLE IF NOT EXISTS trading_audit_log (
 id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, account_id TEXT,
 event_type TEXT NOT NULL, details_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trading_audit_owner_time ON trading_audit_log(owner_user_id,created_at DESC);

-- A signed identity assertion can be exchanged exactly once for an opaque session.
CREATE TABLE IF NOT EXISTS trading_consumed_identity_tokens (
 jti TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, consumed_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trading_consumed_tokens_expiry ON trading_consumed_identity_tokens(expires_at);
CREATE TABLE IF NOT EXISTS trading_sessions (
 token_hash TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, created_at TEXT NOT NULL,
 expires_at TEXT NOT NULL, revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_trading_sessions_owner_expiry ON trading_sessions(owner_user_id,expires_at);

CREATE INDEX IF NOT EXISTS idx_trading_ea_pairing_expiry ON trading_ea_devices(pairing_expires_at,status);

-- Rate limits for pairing-code issuance and device claim attempts.
CREATE TABLE IF NOT EXISTS trading_rate_limits (
 rate_key TEXT PRIMARY KEY, window_started_at INTEGER NOT NULL, attempts INTEGER NOT NULL CHECK (attempts>=1)
);
CREATE INDEX IF NOT EXISTS idx_trading_rate_limits_window ON trading_rate_limits(window_started_at);
