# Read-only DEMO Signal Evaluation — Implementation Contract

Status: design contract only. This document does not enable trading or authorize deployment.

## Goal

Add a deterministic, read-only XAUUSD DEMO signal evaluator. It may return a recommendation for review, but it must never submit, queue, claim, or execute a broker order. Until the evaluator is implemented and validated, the Trading Worker remains a monitoring/risk-configuration service and no signal decision is implied.

## Required inputs

1. Authenticated Trading session; owner identity comes only from the verified session, never from request JSON.
2. Owner-scoped account ID, with account mode exactly `demo` and symbol exactly `XAUUSD`.
3. Latest signed MT5 heartbeat and snapshot for that same account/device, within a strict freshness window. Reject missing, stale, future-dated, replayed, or out-of-order observations.
4. Explicit signal fields: side, entry, protective stop-loss, observation timestamp, and a stable client signal ID. Reject malformed values and signals outside the accepted time window.
5. Broker contract metadata supplied by a trusted/validated DEMO snapshot or explicitly configured per broker symbol: tick size, tick value per lot, min/step/max volume, spread, and currency. Never guess contract specifications.
6. Owner's saved risk profile, including per-trade risk %, daily loss limit %, and max positions. Treat placeholder defaults as unapproved until the owner has explicitly saved their own settings.
7. Existing open-position exposure and position count for the same account. If reliable exposure data is unavailable, fail closed.

## Deterministic evaluation order

1. Authenticate session and resolve owner from server-side session.
2. Verify account ownership, DEMO mode, XAUUSD symbol, active device, signed heartbeat, freshness and monotonic sequence.
3. Validate signal schema, timestamps, price direction and protective stop.
4. Load the owner's persisted risk profile; reject absent, disabled, invalid or never-owner-confirmed configuration.
5. Evaluate daily-loss gate. Any missing, stale, or unverified UTC day-opening baseline returns `NO_TRADE`.
6. Validate spread and broker metadata; reject unknown, stale, inconsistent or unsupported contract specifications.
7. Load open-position count and aggregate open risk; reject unavailable or stale exposure.
8. Call the existing `calculatePositionSize()` helper with only validated values and the independent aggregate risk cap (maximum 5%).
9. Return a recommendation with decision, stable reason code, bounded sizing details, input observation IDs/timestamps, risk-profile version and evaluator version. Do not return credentials or signing material.

## Fail-closed reasons

At minimum: `SESSION_INVALID`, `ACCOUNT_NOT_OWNED`, `DEMO_ONLY`, `SYMBOL_NOT_SUPPORTED`, `HEARTBEAT_MISSING`, `HEARTBEAT_STALE`, `HEARTBEAT_REPLAYED`, `SIGNAL_INVALID`, `SIGNAL_STALE`, `RISK_PROFILE_NOT_OWNER_CONFIRMED`, `DAILY_RISK_BASELINE_UNVERIFIED`, `DAILY_RISK_DATA_STALE`, `BROKER_METADATA_MISSING`, `BROKER_METADATA_STALE`, `SPREAD_LIMIT_EXCEEDED`, `OPEN_EXPOSURE_UNAVAILABLE`, `AGGREGATE_RISK_LIMIT`, and the existing sizing helper's reason codes.

## Persistence and audit

Persist only an append-only evaluation record: owner/account IDs, signal ID, decision/reason, evaluator version, risk-profile version, observation references, created timestamp and a hash of normalized inputs. Enforce unique (owner, account, signal ID, evaluator version) idempotency. Never persist broker passwords, raw session tokens, device signing secrets, or unnecessary full account payloads. Do not let clients choose owner IDs.

## Mandatory tests

- Three-account isolation, including attempts to supply another owner's account ID.
- DEMO-only and XAUUSD-only enforcement.
- Missing/stale/future heartbeat, invalid signature, replayed sequence and revoked device.
- Missing/placeholder/unconfirmed/disabled risk profile.
- Daily risk baseline unavailable, unverified, stale, and limit reached.
- Missing/incorrect tick metadata, spread boundary, stop direction and malformed prices.
- Unknown open positions/exposure and aggregate risk >5%.
- Minimum lot exceeding risk budget returns `NO_TRADE`.
- Duplicate signal idempotency and concurrent duplicate requests.
- Audit record contains no credentials or secrets.
- Assert all order/execution/command-claim endpoints remain absent (404); no MT5 trade APIs or order-placement calls are introduced.

## Release gates

All tests and Android regression checks pass; staging Agent Worker identity route and dedicated staging resources are deployed and verified; remote D1 owner-isolation and token replay/revocation tests pass; real Exness Standard DEMO MT5 pairing/heartbeat/replay/revocation passes; physical Android install-over-existing-app and account-switch tests pass. A separate explicit owner approval is required for merge, coordinated deployment and APK release. Live trading is outside this phase and remains disabled.
