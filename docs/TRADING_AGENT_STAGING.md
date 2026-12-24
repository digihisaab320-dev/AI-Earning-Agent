# Agent Worker staging isolation

The file `wrangler.staging.toml` is a separate deployment target for the identity
issuer used by the isolated XAUUSD Trading Studio.

## Hard isolation rules

- Worker name: `myearning-ai-backend-staging`.
- D1 name: `myearning-agent-staging`; its ID must be a newly created staging database.
- R2 bucket: `myearning-scene-visuals-staging`; never reuse production media storage.
- No cron trigger is configured, so staging cannot start scheduled generation.
- The staging identity route is `POST /v2/trading/staging/identity-token` and mints
  audience `xau-trading-staging` only.
- Staging Agent Worker and `myearning-trading-staging` must share the staging-only
  `TRADING_IDENTITY_HMAC_SECRET`. Do not reuse a production secret.
- Staging requires its own `USER_CREDENTIALS_ENCRYPTION_KEY`; never copy the
  production encryption key or production D1 data into staging.

## Migration inventory (verified against this branch)

Apply the base `schema.sql` first, then these 17 migration files in the exact
ascending order shown:

1. `0002_user_scoped_data.sql`
2. `0003_email_verification_password_recovery.sql`
3. `0004_user_sales_ledger.sql`
4. `0005_global_content_fingerprints.sql`
5. `0006_passphrase_accounts.sql`
6. `0007_shared_continuous_sequence.sql`
7. `0008_user_publishing_integrations.sql`
8. `0009_publish_authorization_guards.sql`
9. `0010_user_gumroad_drafts.sql`
10. `0011_user_shorts_preferences.sql`
11. `0012_youtube_long_video_preferences.sql`
12. `0013_weekly_long_video_schedule.sql`
13. `0014_sequential_studios_and_monthly_ebooks.sql`
14. `0015_gumroad_draft_account_identity.sql`
15. `0016_horde_image_generation.sql`
16. `0017_fair_account_batch_rotation.sql`
17. `0018_gumroad_draft_creation_claims.sql`

The base schema creates the `users` and passphrase/session foundations. Migration
0007 creates `shared_automation_state`, which migration 0017 alters. This ordering
is therefore required; do not reorder or skip migrations.

## Remaining provisioning and validation

1. Create a new, empty D1 database named `myearning-agent-staging` and a new R2 bucket
   named `myearning-scene-visuals-staging` in the same Cloudflare account.
2. Replace the D1 placeholder in `wrangler.staging.toml` with the new database ID.
3. Initialize only that empty staging D1: apply `schema.sql` first, then the 17
   migrations above in order. The base schema is not a substitute for these migrations.
4. Treat migration application as a one-time ordered operation on the fresh database.
   Migration `0017_fair_account_batch_rotation.sql` contains two non-idempotent
   `ALTER TABLE ... ADD COLUMN` statements. If any schema or migration command
   partially fails, stop and inspect the actual staging schema before retrying;
   never blindly replay the entire sequence and never point it at production D1.
5. Add the staging HMAC and encryption secrets to the staging Worker.
6. Provision a synthetic test login in staging only; never copy real user rows,
   passphrase hashes, provider credentials, OAuth tokens, or production content.
7. Before deploy, verify the Worker name, D1 UUID/name, R2 bucket, APP_ENV, audience,
   secret names, and migration state against the staging-only resource inventory.
8. Deploy using `wrangler deploy --config wrangler.staging.toml` only after all
   preflight checks pass.
9. Test authenticated token issuance, audience rejection by production Trading
   verifier, audience acceptance by staging Trading verifier, and replay rejection.

This configuration is preparation only. It does not deploy, create Cloudflare
resources, apply migrations, or change production. Production deployment remains
manual and separately authorized. Trading execution remains disabled.

## Issuer route environment guards

The runtime also enforces environment-specific route availability using `APP_ENV`:

- `POST /v2/trading/staging/identity-token` is available only when `APP_ENV=staging`.
- `POST /v2/trading/identity-token` is unavailable when `APP_ENV=staging`.
- The staging route returns 404 in production, even if the staging route code is
  present in the deployed bundle.
- Route-level tests cover both cross-environment denials and successful staging-only
  issuance.
