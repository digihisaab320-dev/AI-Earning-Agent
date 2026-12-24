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

## Remaining provisioning and validation

1. Create a new, empty D1 database named `myearning-agent-staging` and a new R2 bucket
   named `myearning-scene-visuals-staging` in the same Cloudflare account.
2. Replace the D1 placeholder in `wrangler.staging.toml` with the new database ID.
3. Initialize only that empty staging D1: apply `schema.sql` first, then apply every
   file in `migrations/` in ascending filename order (currently `0002` through
   `0018`). The base schema is not a substitute for these migrations.
4. Treat migration application as a one-time ordered operation on the fresh database.
   In particular, `0017_fair_account_batch_rotation.sql` contains non-idempotent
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
