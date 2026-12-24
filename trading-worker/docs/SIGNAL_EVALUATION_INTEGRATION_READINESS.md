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