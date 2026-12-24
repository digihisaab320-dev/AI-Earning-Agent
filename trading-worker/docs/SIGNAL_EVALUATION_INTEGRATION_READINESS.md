# Signal Evaluator Integration Readiness — Verified Gaps

Status: implementation readiness audit; no live signal route is enabled.

## Verified current behavior

- `TradingMonitorDemo.mq5` sends only account mode, chart symbol, account currency, balance, equity, margin and free margin in its signed heartbeat.
- It does not transmit open positions, per-position stop loss, position volume, position side, broker position identifier, symbol tick size/value, volume limits, or spread.
- The heartbeat Worker stores one account snapshot and daily equity state. It does not persist open-position rows or broker contract metadata.
- The risk profile schema has placeholder defaults (0.5% per-trade and 2% daily loss) and `enabled=0`.
- The risk-profile GET response deliberately returns `enabled:false`; the update endpoint also forces `enabled=0`. There is no owner-confirmation timestamp/version in the current schema.
- The new `evaluateDemoSignal()` function is pure and read-only. Its boolean freshness/confirmation flags are expected from a future trusted server-side adapter; clients must never be allowed to assert them.
- There is no signal-ingestion or signal-evaluation HTTP route. Order/execution routes remain absent.

## Why a server route must not be wired yet

A valid position-size calculation requires trustworthy, account-scoped open exposure and broker contract metadata. With no open-position telemetry, the server cannot calculate existing stop-loss risk or open-position count. Guessing zero exposure would understate risk. With no tick-value/contract metadata, sizing would be fabricated. The evaluator therefore must remain disconnected and any missing values must yield `NO_TRADE`.

## Required MT5 telemetry extension (future, read-only)

The signed heartbeat protocol should be versioned before adding fields. A future version must report, for the same account and sequence:

1. Broker symbol metadata: exact symbol, digits, point, trade tick size, trade tick value in deposit currency, volume minimum/step/maximum, and current bid/ask.
2. A bounded open-position list: broker position ticket, symbol, side, volume, open price, current stop loss, take profit, open timestamp, and current price.
3. A complete-snapshot marker and position count, with a strict maximum list size. Truncated or unsupported snapshots must be marked incomplete and rejected for evaluation.
4. Explicit zero-position snapshots (distinguish zero positions from missing telemetry).
5. The account currency and DEMO mode already transmitted.

Server validation must enforce XAUUSD-only, positive finite metadata, broker-step consistency, unique position IDs, stop-loss validity, bounded payload size, heartbeat signature/sequence/freshness, and atomic replacement of the account's prior position snapshot. Position and metadata records must be keyed by account ID resolved from the paired device, never by client-supplied owner/account identifiers.

## Required owner risk-profile confirmation

The owner must deliberately save and confirm their own per-trade risk, daily-loss limit and max-position values in the Android UI. A changed value invalidates prior confirmation. Existing defaults are not consent. Until the confirmation flow, persisted confirmation timestamp/version, and tests exist, the evaluator must receive no trusted confirmation and return `NO_TRADE`.

## Safe next implementation order

1. Add versioned, signed MT5 telemetry and tests; keep monitor-only (no MQL5 trade APIs).
2. Persist complete position and symbol snapshots per account, transactionally, with stale/incomplete states failing closed.
3. Add explicit Android risk-profile confirmation and server persistence; keep `enabled=0`.
4. Build an authenticated, owner-scoped signal evaluation route that reads only those server records and emits an idempotent recommendation/audit record.
5. Verify all account-isolation, replay, stale-data, concurrency, no-execution and Android regression tests.
6. Only after separate owner approval: coordinated staging validation/deployment. Production, APK release and live trading remain separately gated.

No merge, deployment, APK release, or trade execution is authorized by this readiness document.

## Telemetry v2 implementation status — code only, not deployed

The next implementation slice now exists on the PR branch:

- The existing `POST /v1/device/heartbeat` route remains registered and unchanged.
- A separate `POST /v2/device/heartbeat` route verifies the paired device bearer, timestamp, and HMAC over the exact raw request body and v2 path.
- The v2 request is bounded to 32 KiB and must declare `telemetryVersion: 2`, DEMO mode, XAUUSD, and `positionsComplete: true`.
- The validator requires broker tick/volume metadata and a complete bounded position list. It rejects unsupported symbols, invalid stop-loss direction, duplicate IDs, stale/replayed sequence, invalid broker volume increments, and malformed timestamps. A position without a stop-loss is retained as unknown exposure and explicitly marks the complete snapshot `riskEvaluable: false`; it must never be treated as zero risk.
- Account snapshot, symbol metadata, and replacement of the per-account open-position snapshot are submitted as one D1 batch. All follow-up writes are gated on the paired device's accepted account/sequence/timestamp. The dedicated `trading_open_positions` table preserves entry price, stop-loss, current price, volume, side, and position identifier.
- The MT5 monitor now builds a v2 body from terminal symbol metadata and open positions and signs `/v2/device/heartbeat`. It remains DEMO-only and contains no order execution APIs. If another symbol is open, the snapshot is incomplete, or broker metadata is unavailable, the EA refuses to send the heartbeat rather than under-report exposure. A position without a stop-loss is retained in the snapshot with `riskEvaluable: false`.
- Position open timestamps are sent as broker terminal epoch seconds (not mislabeled as UTC).

### Remaining validation gates

1. The Windows MetaEditor CI compile must report zero errors and zero warnings for the modified EA.
2. Worker tests, signed v2 heartbeat integration tests, and SQLite schema/migration tests must pass on the same final commit.
3. Apply the idempotent v2 migration only to the isolated staging Trading D1, then verify the resulting tables.
4. Deploy only through the already-approved staging workflow after the tests pass; then run authenticated pairing, v2 heartbeat, explicit empty-position snapshot, non-empty snapshot, replay rejection, cross-account isolation, and device revocation checks.
5. Until those checks pass, the signal evaluator remains disconnected, owner risk profiles remain unconfirmed/disabled, and all execution remains disabled.

This section records implementation intent, not proof of a deployed or runtime-validated endpoint.
