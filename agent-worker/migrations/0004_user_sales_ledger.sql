PRAGMA foreign_keys = ON;

-- Account-scoped actual sales, refunds, fees and expenses. Amounts are positive
-- minor currency units; the API calculates net as sales minus all outflows.
-- No buyer personal data or payment credentials are stored.
CREATE TABLE IF NOT EXISTS user_sales_entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('sale','refund','fee','expense')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  channel TEXT NOT NULL,
  external_ref TEXT,
  source TEXT NOT NULL CHECK (source IN ('manual','imported')),
  occurred_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_sales_external_ref
  ON user_sales_entries(user_id, channel, external_ref)
  WHERE external_ref IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_user_sales_date
  ON user_sales_entries(user_id, occurred_at DESC);
