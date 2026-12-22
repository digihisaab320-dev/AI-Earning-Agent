# Isolated Trading Worker deployment runbook

> **Release gate:** this runbook is preparation only. Do not execute deployment, create Cloudflare resources, merge the phase PR, or build/deliver an APK until the complete validation plan is finished and the owner explicitly approves one coordinated release.

> **Risk-profile note:** the schema's initial `risk_percent=0.5` and `daily_loss_limit_percent=2` values are unapproved placeholders for development/testing only. `enabled` defaults to `0`; these values are not a live-trading recommendation or authorization. Any future risk configuration must be explicitly reviewed and approved before any execution capability is even considered.

## Isolation requirements

- Create a **new** Cloudflare D1 database for this Worker. Bind it only as `TRADING_DB`.
- Never bind `myearning-agent` or reuse the existing `DB` binding.
- Deploy `trading-worker/` as its own Worker named `myearning-trading-backend`.
- The existing Agent Worker only receives the shared identity-signing secret and mints a short-lived assertion after its normal app-session authentication succeeds.
- The Trading Worker receives the same identity-signing secret, plus its own independent device-encryption key.
- Do not store Exness/MT5 broker passwords in either Worker, D1, Android, or this repository.

## Secrets (configure only at the final approved deployment)

Generate a fresh random 32-byte identity HMAC secret. Configure the **same value** as a Worker secret on both:
- existing `myearning-ai-backend`: `TRADING_IDENTITY_HMAC_SECRET`
- new `myearning-trading-backend`: `TRADING_IDENTITY_HMAC_SECRET`

Generate a second, independent random 32-byte key for device-secret encryption. Configure it only on `myearning-trading-backend` as `TRADING_DEVICE_ENCRYPTION_KEY` (64 hexadecimal characters).

Never commit secret values, paste them into chat, put them in `wrangler.toml`, or reuse `USER_CREDENTIALS_ENCRYPTION_KEY`. If either key is lost, stop and plan a controlled key-rotation/re-pairing procedure; do not silently replace it.

The issuer and audience must match on both sides:
- `TRADING_TOKEN_ISSUER=myearning-ai`
- `TRADING_TOKEN_AUDIENCE=xau-trading`

## Database preparation

After creating the separate D1 database, apply only `trading-worker/schema.sql` to that database. Verify the schema and indexes with `trading-worker/test/schema_test.py` before binding it to the Worker. Do not run the existing Agent Worker migration/deploy workflow for this database.

## Pre-deployment gates

1. All Trading Worker tests and isolated schema tests pass on the exact release commit.
2. Android Kotlin compile and existing studio regression tests pass on the exact release commit.
3. Actual MetaEditor compile succeeds; the EA HMAC self-test passes inside MT5.
4. Exness **DEMO** terminal pairing and signed heartbeat work against a non-production test Worker/D1.
5. Owner-isolation, device revocation, expired pairing, replay, stale heartbeat, and key-misconfiguration cases are verified.
6. No order execution functions or endpoints are introduced; `tradingExecutionEnabled` remains `false`.
7. Existing four-studio regression suite passes.
8. Only after all gates pass: obtain explicit approval for one coordinated Worker/D1/app release.

## Post-deployment checks (after approval only)

- `GET /health` reports the isolated Trading Worker and `tradingExecutionEnabled:false`.
- Android identity exchange succeeds using the currently authenticated MyEarning account.
- Each of the three users sees only their own Trading accounts.
- Pair a demo terminal, confirm heartbeat freshness, then revoke it and verify subsequent heartbeat rejection.
- Confirm the existing four studios, app login, saved settings, publishing, and queue behavior are unchanged.
- Do not enable real-account execution as part of this release.
