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

## Environment separation

The repository contains two explicit Worker configurations:

- Production: wrangler.toml, Worker myearning-trading-backend, audience xau-trading.
- Non-production DEMO validation: wrangler.staging.toml, Worker myearning-trading-staging, audience xau-trading-staging.

Android debug builds point only to the staging host and request an identity assertion from /v2/trading/staging/identity-token. Android release builds point only to production and use /v2/trading/identity-token. The MT5 EA defaults to staging and accepts only these two exact HTTPS hosts; no wildcard or user-defined URL is accepted.

The Agent Worker code uses `TRADING_IDENTITY_HMAC_SECRET` for both identity-token routes. The same value must be configured on the Agent Worker and the isolated staging Trading Worker; the staging route sets audience `xau-trading-staging`, which the staging Trading Worker validates. Do not create a second, different staging signing key under another Worker variable name. The staging Worker also requires its own independent `TRADING_DEVICE_ENCRYPTION_KEY`. Production rollout and its matching verifier configuration remain a separate approval gate.

**Staging resource status (updated 2026-12-28):** the isolated `myearning-trading-staging` Worker and D1 are provisioned through Cloudflare Workers Builds. The staging D1 is `myearning-trading-staging` (UUID `c236fa4f-912e-4f0c-b150-92c7f9b84315`) and the schema was applied there. The owner reran the previously failed Cloudflare build after correcting the Deploy command; the build completed successfully, and the owner confirmed that `/health` returned `{"ok":true,"service":"myearning-trading-worker","tradingExecutionEnabled":false}`. This confirms liveness only; it does **not** prove the D1 binding/schema, runtime HMAC/device-encryption secrets, authenticated identity exchange, account isolation, pairing, heartbeat, or revocation. Separately, the dedicated Agent STAGING Worker has been deployed from the reviewed integration branch, and the live Agent STAGING ↔ Trading STAGING identity integration workflow passed with synthetic users, replay rejection, owner-scoped access, and cleanup verification. This does not deploy or modify the existing production Agent Worker. Continue physical Android and real Exness MT5 DEMO validation; do not use production user sessions or data. This staging approval does not authorize production deployment, PR merge, release APK delivery, paid-plan upgrade, or live trading.

## Cloudflare Free-plan capacity and guardrails

The intended hosting target is the existing Cloudflare Workers Free plan. The Trading staging environment must remain isolated and must not consume or alter the existing Agent D1 database. Current published account-level Free limits (verify again in the Cloudflare dashboard before provisioning) include:

- Workers: 100,000 incoming Worker requests per account per UTC day across Worker scripts; 10 ms CPU time per invocation; up to 100 Worker scripts per account.
- D1: 10 databases per account; 5 million rows read/day and 100,000 rows written/day across the account; 5 GB total D1 storage across the account. A Free D1 database has a 500 MB maximum database size.
- D1 daily read/write limits are enforced: once exceeded, D1 queries fail until the UTC-day reset. Stored data is not deleted.

These are shared account limits, not separate allowances for each Worker or database. A fifth studio does not itself cause a limit issue; actual request volume, CPU time, D1 row scans/writes, and storage determine capacity. The three planned MT5 monitor heartbeats at a 35-second interval would generate approximately 7,405 heartbeat requests/day if all three terminals remain connected continuously; this is an estimate, not a measured load, and excludes app/API requests and retries.

Operational guardrails:

1. Keep Trading heartbeat interval at the existing 35-second minimum and avoid adding frequent Cron Triggers or polling loops without measuring their request/write cost.
2. Keep database queries indexed and owner-scoped; avoid unbounded table scans and write only meaningful snapshot changes. Retain the existing cleanup/retention behavior and test it before enabling any higher-volume activity.
3. Review Workers Analytics and each D1 database's Metrics → Row Metrics daily during staging tests. Treat 80% of any daily quota as a review threshold, not as a Cloudflare-enforced alert.
4. If any shared quota approaches the threshold, pause nonessential staging traffic and optimize first. Do not automatically upgrade the account or enable paid billing. Any paid-plan decision requires the owner's separate explicit approval.
5. If a Free quota is exceeded, expect affected Worker requests or D1 queries to fail until the relevant reset; this can affect the other studios sharing that account. Keep live trading execution disabled and fail closed.

Official references: https://developers.cloudflare.com/workers/platform/limits/ ; https://developers.cloudflare.com/d1/platform/pricing/ ; https://developers.cloudflare.com/d1/platform/limits/ .

## Manual staging deployment workflow (isolated only)

A GitHub Actions workflow has been prepared at `.github/workflows/deploy-trading-staging.yml`. It is **manual-dispatch only** and requires the operator to type `STAGING`. It never deploys the Agent Worker or production Trading Worker. Before it can run successfully, an authorized operator must:

1. Use the already-provisioned, dedicated staging D1 named exactly `myearning-trading-staging` (UUID recorded in the staging resource inventory below). Do **not** create a second database with the same name and do not select or reuse `myearning-agent`. If the existing staging D1 was deleted or its identity cannot be confirmed in Cloudflare, stop and provision a replacement only after checking the resource inventory.
2. Create a Cloudflare API token with only the account-level permissions required for D1 read/write and Workers script deployment. Keep the token private.
3. In GitHub repository Settings → Secrets and variables → Actions, add these repository secrets (never commit or paste values into chat):
   - `CLOUDFLARE_API_TOKEN`: the restricted Cloudflare API token.
   - `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account ID.
   - `TRADING_STAGING_D1_DATABASE_ID`: UUID of the already-provisioned dedicated `myearning-trading-staging` D1 database; verify it against Cloudflare before saving the secret.
   - `TRADING_STAGING_IDENTITY_HMAC_SECRET`: for this optional manual workflow only, store the same value as `TRADING_IDENTITY_HMAC_SECRET` already configured on the Agent Worker and staging Trading Worker. This GitHub secret name is a workflow input label; it is not a second signing key.
   - `TRADING_STAGING_DEVICE_ENCRYPTION_KEY`: a different random 32-byte key encoded as exactly 64 hexadecimal characters.
4. Review the latest workflow file and PR diff. Then use GitHub Actions → Deploy isolated Trading STAGING Worker → Run workflow, type exactly `STAGING`, and run it only after confirming the D1 name/UUID and all secrets.
5. The workflow independently queries Cloudflare's D1 API and refuses to proceed unless the supplied UUID is named exactly `myearning-trading-staging`. It applies `trading-worker/schema.sql`, applies all unapplied tracked SQL files from `trading-worker/migrations/` to the same staging D1 with Wrangler migration tracking (including `0003_owner_confirmed_risk_profile.sql`), deploys only Worker `myearning-trading-staging`, configures its two staging-only secrets, and verifies `/health` reports `tradingExecutionEnabled:false`.

The workflow does not create the D1 database, does not change the existing Agent Worker, does not configure any production secret, does not deploy a release APK, and does not enable order execution. Do not run it until the Cloudflare D1 resource and GitHub Actions secrets have been independently checked. If the exact D1 identity check fails, stop; do not weaken or bypass that check.

### Pre-merge staging deployment path through Cloudflare Workers Builds

The GitHub Actions manual-dispatch workflow above is prepared for later use, but GitHub only accepts `workflow_dispatch` for workflows present on the repository's default branch. This PR is intentionally still a draft, so **do not merge it just to unlock that workflow**. For pre-merge staging, Cloudflare Workers Builds can connect the isolated staging Worker directly to this feature branch:

1. Reuse the already-provisioned dedicated `myearning-trading-staging` D1 database and confirm its UUID; do not create a duplicate.
2. In Cloudflare Dashboard → Workers & Pages → Create application → GitHub, create a new Worker named exactly `myearning-trading-staging` and connect repository `digihisaab320-dev/AI-Earning-Agent`.
3. Set the project root directory to `trading-worker`. Set the production branch for this **new staging Worker only** to `feature/trading-isolated-phase1`; do not connect or change the existing Agent Worker project.
4. Set the Workers Builds build command to:

   ```sh
   node scripts/prepare-staging.mjs && npx wrangler@4 d1 execute myearning-trading-staging --config wrangler.staging.toml --remote --file=schema.sql && npx wrangler@4 d1 migrations apply myearning-trading-staging --config wrangler.staging.toml --remote --force
   ```

   Set the deploy command to:

   ```sh
   npx wrangler@4 deploy --config wrangler.staging.toml
   ```

5. Add build variable `TRADING_STAGING_D1_DATABASE_ID` with the verified existing staging D1 UUID, `CLOUDFLARE_ACCOUNT_ID` with the account ID, and build secret `CLOUDFLARE_API_TOKEN` with a restricted token that has D1 Read/Edit and Workers Scripts Edit. The checked-in `scripts/prepare-staging.mjs` calls Cloudflare's D1 API and refuses to continue unless the UUID is actually named `myearning-trading-staging`; it then replaces exactly one placeholder. The same token is used by Wrangler in the build. Do not use a broad Global API Key. Limit build triggers to `trading-worker/**` if the dashboard offers path filters. Keep preview builds disabled for this isolated staging project unless separately reviewed.
6. Before saving the first deployment, verify the Worker name, branch, root directory, D1 UUID, and exact commands. Saving may immediately build/deploy to the staging Worker. This is within the owner's staging-only approval; it does not authorize any production Worker change.
7. The staging Worker runtime secrets are `TRADING_IDENTITY_HMAC_SECRET` (the same staging-only value configured on the dedicated Agent STAGING Worker) and `TRADING_DEVICE_ENCRYPTION_KEY` (staging-only). Never place these in build variables, repository files, or chat. The identity route is deployed to the dedicated Agent STAGING Worker; the existing production Agent Worker remains unchanged.
8. Verify `https://myearning-trading-staging.digitalhisaab-app.workers.dev/health` returns `ok:true`, service `myearning-trading-worker`, and `tradingExecutionEnabled:false`. Verify the D1 binding in the Worker configuration is `TRADING_DB` and references only the newly created staging database. Treat `/health` as a **liveness-only** check: it returns a static response and does not prove that the D1 binding, schema, HMAC secret, or device-encryption key is usable. After liveness passes, separately verify authenticated identity exchange, owner-scoped D1 access, pairing, signed heartbeat, replay rejection, and revocation. Do not mark staging end-to-end ready from `/health` alone.

Cloudflare documents the Git connection, branch selection, root directory, build/deploy commands, and preview separation in its Workers Builds guides: https://developers.cloudflare.com/workers/ci-cd/builds/ and https://developers.cloudflare.com/workers/ci-cd/builds/configuration/ . The dashboard labels may change; stop if any selected Worker or database name differs from the staging names above.

## Daily-loss monitor limitation

The current MT5 heartbeat does **not** provide a broker-certified UTC-day opening-equity value. The Worker currently records the first positive-equity heartbeat received during each UTC date as its baseline. That can miss losses incurred before the first heartbeat of the day, so it must never be represented as a verified day-start baseline or used to authorize trading.

The API labels this state `first_heartbeat_unverified`, reports the observed drawdown separately, and keeps the daily-risk decision at `NO_TRADE` with reason `DAILY_RISK_BASELINE_UNVERIFIED` while the baseline is unverified. A future implementation must obtain a trustworthy broker-side day-opening equity value or an independently validated day-start snapshot before this gate can be considered complete. Deposits, withdrawals, fees, and terminal outages also need explicit treatment.

## Staging identity handoff status — production remains isolated

The additive `/v2/trading/staging/identity-token` route is deployed to the dedicated Agent STAGING Worker, and the matching Trading STAGING Worker validates its issuer/audience-bound, one-time assertions. The live integration workflow passed with three synthetic owners, successful exchanges, replay rejection, correct `/v1/me` owner identity, cross-owner denial, and cleanup verification. The Android debug build is configured to use the dedicated Agent STAGING and Trading STAGING hosts. This validates the backend handoff; it does **not** replace physical Android testing or a real Windows Exness MT5 DEMO terminal test.

The existing production Agent Worker and production Trading Worker remain unchanged. Do not deploy the integration branch to either production Worker or merge this PR merely to complete staging validation. Any production rollout still requires separate explicit owner approval after reviewing the exact diff, migration plan, and rollback plan.

## Database preparation

After the separate staging D1 is confirmed, apply `trading-worker/schema.sql` and then all unapplied tracked migrations with `wrangler d1 migrations apply ... --remote --force`. The `0003_owner_confirmed_risk_profile.sql` migration adds the versioned owner-confirmation columns used by the current Worker API; applying only `schema.sql` is insufficient for those endpoints. Verify the schema and indexes with `trading-worker/test/schema_test.py` before binding it to the Worker. Never share a D1 database between staging and production, and do not run the existing Agent Worker migration/deploy workflow for either Trading database.

## Pre-deployment gates

1. All Trading Worker tests and isolated schema tests pass on the exact release commit.
2. Android Kotlin compile and existing studio regression tests pass on the exact release commit.
3. Actual MetaEditor compile succeeds; the EA HMAC self-test passes inside MT5.
4. A normal Exness **Standard DEMO** terminal pairing and signed heartbeat work against the non-production staging Worker/D1 using the shared `TRADING_IDENTITY_HMAC_SECRET` and staging audience `xau-trading-staging`. This is the accepted account type for protocol and monitoring validation.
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

## Accepted DEMO account type

The project test target is a normal Exness Standard DEMO account. No Standard Cent account or Cent-specific contract/currency validation is required for this phase. The Android account record and isolated Trading D1 schema now identify the account type as `standard`. The MT5 EA remains DEMO-only and checks the gold-symbol prefix; during the real terminal test, record the account type shown by Exness, server/company, exact symbol, and account currency. Do not attach the demo-only EA to a live account.

## Day-start equity baseline: current research and release decision

The current first-heartbeat baseline is not acceptable as a daily-loss authorization source. Research of the available official documentation found:

- MQL5 `TimeGMT()` is calculated from the local computer clock and its timezone/DST configuration, so it is not by itself a trusted broker clock: https://www.mql5.com/en/docs/dateandtime/timegmt
- MQL5 `OnTimer` is a periodic terminal event and may be delayed/coalesced while an event is queued or the terminal/program is stopped; it cannot guarantee a sample at the exact UTC-day boundary: https://www.mql5.com/en/docs/event_handlers/ontimer and https://www.mql5.com/en/docs/eventfunctions/eventsettimer
- Exness's API help article contains an eligibility ambiguity: it says “Standard MetaTrader accounts cannot connect”, but its FAQ also says a standard Exness trading account may be used. Any future API integration must have its eligibility checked directly with Exness for the exact account/platform before relying on it: https://get.exness.help/hc/en-us/articles/27866287512476-Exness-API
- Exness defines equity as balance plus/minus floating P/L and swap charges; balance includes completed transactions such as deposits and withdrawals. Therefore, a simple equity delta can be affected by external cash movements and charges, not just trading loss: https://get.exness.help/hc/en-us/articles/360014740179-Common-trading-terms

**Decision:** do not replace the current fail-closed gate with a guessed midnight value, the first reconnect heartbeat, a local-PC timestamp alone, or a presumed Exness API. A future DEMO-only candidate may capture a terminal equity sample in a narrow UTC-boundary window and label it explicitly as a terminal-observed snapshot, but it must also use a server-validated timestamp, prove the terminal clock is acceptably synchronized, reject missed-boundary days, and define how deposits/withdrawals, commissions, swaps, and terminal outages are handled. It must remain informational / NO_TRADE until those properties are validated against the normal Exness Standard DEMO terminal. It is not a broker-certified daily-loss ledger.

No implementation change in this phase authorizes trading. `tradingExecutionEnabled` remains `false`, and the daily-risk gate remains `NO_TRADE` while the day-start baseline is unverified.

## Trading session logout limitation

The isolated Trading Worker exposes `POST /v1/session/revoke`. It accepts only the caller's active opaque bearer, hashes it server-side, and conditionally revokes that exact token; it does not accept an owner ID or account ID from the caller. Worker tests cover successful revocation, missing-bearer rejection, idempotent retries for already-inactive tokens, method restrictions, and denial of `/v1/me` after revocation. Android now attempts this revoke before clearing the local Trading session on sign-out and when switching to a different MyEarning account. The sign-out screen and passphrase sign-in flow warn when the server-side Trading revoke cannot be confirmed; local credentials are still cleared and the remaining copied-token window is bounded by the 15-minute expiry. Before production rollout, validate success, Worker offline/timeout failure, account-switch races, and replay of a revoked bearer against a separate staging Worker/D1. Do not change existing MyEarning authentication or the four studios.
