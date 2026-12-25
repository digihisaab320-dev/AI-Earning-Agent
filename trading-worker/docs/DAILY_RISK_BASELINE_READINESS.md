# Broker-Trustworthy UTC Daily-Risk Baseline — Readiness Audit

Status: audit/design only. No runtime behavior, database schema, deployment, or execution setting is changed by this document.

## Verified current implementation

- Both signed heartbeat paths store account equity and maintain `trading_daily_risk_state`.
- The daily row is initialized from the first accepted heartbeat received on a UTC calendar day. Subsequent heartbeats update current equity and latch the maximum observed drawdown for that row.
- The `GET /v1/accounts/:id/daily-risk` response explicitly reports `baselineStatus: first_heartbeat_unverified` and always returns `decision: NO_TRADE` with `DAILY_RISK_BASELINE_UNVERIFIED` when a row exists.
- If the row is absent or its observation is stale, the endpoint returns `NO_TRADE` with the corresponding unavailable/stale reason.
- The pure evaluator independently requires `dailyRiskBaselineVerified === true`; it is not connected to an HTTP route.
- The heartbeat's signed timestamp authenticates the observation time and paired device, but it does not prove that the first heartbeat equals the broker's equity at UTC midnight.
- A terminal may be offline at rollover. A first post-rollover heartbeat can therefore miss losses or other account changes that happened before it reconnected.

## Why the current baseline must remain unverified

The current first-heartbeat value is a useful monitoring reference, not a trustworthy daily opening equity. It can be captured after the UTC day has started and after an unobserved drawdown. Using it as the denominator for a daily-loss limit can understate the day's loss. Account balance is not a substitute for equity because it omits floating P/L. Terminal-local midnight is not a substitute for UTC midnight, and an assumed broker/server offset is not sufficient evidence.

Do not flip a verification boolean, rename the first heartbeat as a broker baseline, or authorize recommendations based on this row.

## Acceptable evidence required before verification

A future implementation must obtain a broker-authoritative opening-equity observation for the account's UTC trading day, or a formally specified broker history/API source from which that exact opening equity can be reconstructed and independently validated.

The evidence contract must include:

1. Account identity resolved from the paired device and owner-scoped account record; never accept a client-supplied owner/account ID.
2. Explicit UTC trading-day key and an authoritative broker timestamp/time-zone interpretation.
3. Opening equity in the account deposit currency, with a documented broker source and provenance identifier.
4. Monotonic observation/version identity, replay protection, and a freshness/completeness status.
5. A defined policy for deposits, withdrawals, credit, commissions, swaps, realized P/L, floating P/L, and open positions across rollover.
6. Fail-closed handling when the broker source is unavailable, delayed, ambiguous, or cannot prove the exact UTC day boundary.
7. Tests for offline-at-rollover, reconnect after a loss, timezone/DST changes, broker-day versus UTC-day mismatch, deposits/withdrawals, open positions, stale evidence, replay, and account isolation.

A periodic MT5 heartbeat alone is not proof of the opening value. A sample taken merely "near" midnight or a value reconstructed from balance without complete broker-authoritative P/L history is also insufficient unless the reconstruction contract is proven exact.

## Recommendation API audit

No signal/recommendation HTTP route is currently registered. The existing `evaluateDemoSignal()` function is pure and read-only, but it is not wired to the request handler. This is intentional.

Before a route can be added, the service must have all of the following trusted server-side inputs for the same owner-scoped DEMO account:

- Fresh signed telemetry v2 and a complete position snapshot.
- Valid broker symbol metadata and spread.
- Explicitly owner-confirmed risk profile version.
- Verified and fresh UTC daily-risk baseline.
- Complete open-position exposure, with every position's protective stop known; unknown exposure must block evaluation.
- A validated, fresh, idempotent signal observation.

The route must derive owner identity from the authenticated Trading session, reject client-supplied freshness/confirmation/risk flags, persist an idempotent recommendation audit record, and return only a reviewable recommendation. It must not create commands, poll/claim commands, or call MT5 order APIs.

## Safe next sequence

1. Keep the current first-heartbeat daily-risk row informational and unverified.
2. Identify and document a broker-authoritative source for UTC opening equity before implementing any verification field or migration.
3. Validate that source against real Exness DEMO account history across UTC rollover, including offline/reconnect cases.
4. Only after evidence passes, add versioned provenance fields and tests in isolated staging.
5. Separately implement the authenticated recommendation endpoint, with server-loaded owner/account/risk/telemetry/daily-risk inputs and idempotent audit persistence.
6. Run three-owner isolation, stale/replay, unknown-exposure, no-execution, Android regression, and real DEMO terminal tests.

## Release and safety gates

This document does not authorize schema changes, remote D1 migrations, Worker deployment, PR merge, APK generation/release, or live trading. Trading execution remains disabled. Existing MyEarning studios and production resources must remain untouched.
