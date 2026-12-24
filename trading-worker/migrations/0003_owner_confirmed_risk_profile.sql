-- Versioned owner confirmation for per-account risk settings.
-- Existing profiles intentionally start unconfirmed; execution remains disabled.
ALTER TABLE trading_risk_profiles ADD COLUMN profile_version INTEGER NOT NULL DEFAULT 1 CHECK (profile_version >= 1);
ALTER TABLE trading_risk_profiles ADD COLUMN confirmed_version INTEGER;
ALTER TABLE trading_risk_profiles ADD COLUMN confirmed_at TEXT;
ALTER TABLE trading_risk_profiles ADD COLUMN confirmed_by_owner_user_id TEXT;
