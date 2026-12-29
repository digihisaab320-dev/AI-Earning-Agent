-- One-time adoption guard for the isolated Trading STAGING D1 only.
-- The four columns were provisioned before Wrangler's migration ledger was enabled.
-- Record 0003 as applied ONLY when every column is already present.
-- If any column is missing, this INSERT records nothing and the normal migration
-- remains pending (and will fail closed rather than silently skipping schema work).

CREATE TABLE IF NOT EXISTS d1_migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO d1_migrations (name)
SELECT '0003_owner_confirmed_risk_profile.sql'
WHERE (
  SELECT COUNT(*)
  FROM pragma_table_info('trading_risk_profiles')
  WHERE name IN (
    'profile_version',
    'confirmed_version',
    'confirmed_at',
    'confirmed_by_owner_user_id'
  )
) = 4
AND NOT EXISTS (
  SELECT 1
  FROM d1_migrations
  WHERE name = '0003_owner_confirmed_risk_profile.sql'
);
