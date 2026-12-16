-- Bind each unpublished Gumroad product draft to the exact seller account that created it.
-- Existing rows remain NULL because their historical seller identity cannot be safely inferred.
ALTER TABLE user_gumroad_drafts ADD COLUMN gumroad_account_id TEXT;
