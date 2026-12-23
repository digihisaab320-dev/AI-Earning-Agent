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

The Agent Worker requires a separate TRADING_STAGING_IDENTITY_HMAC_SECRET secret for the staging route. Set it to the same random 32-byte value as TRADING_IDENTITY_HMAC_SECRET on the staging Trading Worker. Production continues to use TRADING_IDENTITY_HMAC_SECRET on both production Workers. Staging and production therefore use different signing secrets and audiences; a staging assertion cannot be exchanged by production. The staging Worker also requires its own independent TRADING_DEVICE_ENCRYPTION_KEY.

Creating or deploying the staging Worker/D1 is a separate non-production setup action and is not authorized by this runbook. Obtain explicit owner approval before creating any Cloudflare resource, even for staging.

## Daily-loss monitor limitation

The current MT5 heartbeat does **not** provide a broker-certified UTC-day opening-equity value. The Worker currently records the first positive-equity heartbeat received during each UTC date as its baseline. That can miss losses incurred before the first heartbeat of the day, so it must never be represented as a verified day-start baseline or used to authorize trading.

The API labels this state `first_heartbeat_unverified`, reports the observed drawdown separately, and keeps the daily-risk decision at `NO_TRADE` with reason `DAILY_RISK_BASELINE_UNVERIFIED` while the baseline is unverified. A future implementation must obtain a trustworthy broker-side day-opening equity value or an independently validated day-start snapshot before this gate can be considered complete. Deposits, withdrawals, fees, and terminal outages also need explicit treatment.

## Database preparation

After approval and creation of the separate D1 database for the selected environment, apply only trading-worker/schema.sql to that database. Verify the schema and indexes with trading-worker/test/schema_test.py before binding it to the Worker. Never share a D1 database between staging and production, and do not run the existing Agent Worker migration/deploy workflow for either Trading database.

## Pre-deployment gates

1. All Trading Worker tests and isolated schema tests pass on the exact release commit.
2. Android Kotlin compile and existing studio regression tests pass on the exact release commit.
3. Actual MetaEditor compile succeeds; the EA HMAC self-test passes inside MT5.
4. A supported Exness **DEMO** terminal pairing and signed heartbeat work against the non-production staging Worker/D1 using the staging-only identity secret and audience. This validates protocol behavior only; Exness states Standard Cent demo accounts are unavailable, so it does not validate the exact Standard Cent account or cent-lot/currency calculations.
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

## Exness Standard Cent demo availability constraint

Exness's current help documentation states that demo accounts are not available for Standard Cent. The current MT5 EA is deliberately DEMO-only, so the exact Standard Cent account cannot be used in the current staging terminal test. A regular Exness DEMO account can validate the secure pairing/heartbeat protocol, but it cannot validate Standard Cent lot sizing, account-currency denomination, or the target account's contract specifications. Do not connect a live Standard Cent account to bypass the DEMO guard. A broker-supported test path for the exact Standard Cent account must be established before claiming Cent-specific validation. Exness also documents Standard Cent's `-c` symbol suffix and cent currencies; see https://get.exness.help/hc/en-us/articles/4408633634322-How-to-create-trading-accounts, https://get.exness.help/hc/en-us/articles/17537782786588-Standard-Cent-account/, and https://get.exness.help/hc/en-us/articles/360014560220-Account-type-suffixes.

## Day-start equity baseline: current research and release decision

The current first-heartbeat baseline is not acceptable as a daily-loss authorization source. Research of the available official documentation found:

- MQL5 `TimeGMT()` is calculated from the local computer clock and its timezone/DST configuration, so it is not by itself a trusted broker clock: https://www.mql5.com/en/docs/dateandtime/timegmt
- MQL5 `OnTimer` is a periodic terminal event and may be delayed/coalesced while an event is queued or the terminal/program is stopped; it cannot guarantee a sample at the exact UTC-day boundary: https://www.mql5.com/en/docs/event_handlers/ontimer and https://www.mql5.com/en/docs/eventfunctions/eventsettimer
- Exness's API help article contains an eligibility ambiguity: it says “Standard MetaTrader accounts cannot connect”, but its FAQ also says a standard Exness trading account may be used. The target is an Exness Standard Cent MT5 account, so eligibility is **unconfirmed** and must be checked directly with Exness for this exact account/platform before any API design relies on it: https://get.exness.help/hc/en-us/articles/27866287512476-Exness-API
- Exness defines equity as balance plus/minus floating P/L and swap charges; balance includes completed transactions such as deposits and withdrawals. Therefore, a simple equity delta can be affected by external cash movements and charges, not just trading loss: https://get.exness.help/hc/en-us/articles/360014740179-Common-trading-terms

**Decision:** do not replace the current fail-closed gate with a guessed midnight value, the first reconnect heartbeat, a local-PC timestamp alone, or a presumed Exness API. A future DEMO-only candidate may capture a terminal equity sample in a narrow UTC-boundary window and label it explicitly as a terminal-observed snapshot, but it must also use a server-validated timestamp, prove the terminal clock is acceptably synchronized, reject missed-boundary days, and define how deposits/withdrawals, commissions, swaps, and terminal outages are handled. It must remain informational / NO_TRADE until those properties are tested against the exact Exness Standard Cent account and terminal. It is not a broker-certified daily-loss ledger.

No implementation change in this phase authorizes trading. `tradingExecutionEnabled` remains `false`, and the daily-risk gate remains `NO_TRADE` while the day-start baseline is unverified.

## Trading session logout limitation

The Android app clears its locally encrypted Trading session token and Android Keystore entry on logout or account switch. The current isolated Trading Worker does not yet expose a server-side session-revocation endpoint, so a previously copied/stolen opaque bearer token could remain usable until its fixed 15-minute expiry. This is bounded exposure, not immediate server-side revocation. Do not describe local logout as server-side token revocation. Before a production rollout, either implement and test an authenticated owner-scoped revoke flow end-to-end (including account-switch races and failure handling) or explicitly accept this 15-minute residual session window. Existing MyEarning authentication and the four studios must remain unchanged.
