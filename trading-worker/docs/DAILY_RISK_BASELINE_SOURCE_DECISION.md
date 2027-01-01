# Daily-Risk Baseline Source Decision

Date: 2026-12-27
Scope: isolated Trading Studio staging only. Documentation decision; no runtime, schema, D1, Worker, Android, or execution changes.

## Decision

Do not mark the current first-heartbeat equity as a verified UTC daily opening-equity baseline. Keep the daily-risk endpoint fail-closed (NO_TRADE) until a broker-authoritative and testable source proves the account's equity at the exact UTC day boundary.

## Source assessment

### Exness Trading API

The current Exness Help Center description says the Trading API does not support standard MetaTrader accounts; it requires an Exness trading account and lists account details, market data, and trading operations. This means it is not currently a usable authoritative API source for the project's normal Exness MT5 DEMO account.

Official source: https://get.exness.help/hc/en-us/articles/27866287512476-Exness-API

Reassess only if Exness explicitly confirms in writing that the target MT5 account type can use a read-only API and that the API exposes an authoritative, timestamped account-equity history or exact UTC-boundary snapshot.

### MT5 terminal history

MQL5 HistorySelect(from,to) retrieves orders and deals for a requested period in server time. Deal history can help reconstruct realized transactions, but it does not by itself prove floating P/L and open-position valuation at the exact UTC boundary. Therefore, deal history alone cannot reconstruct exact opening equity.

Official sources:
- https://www.mql5.com/en/docs/trading/historyselect
- https://www.mql5.com/en/docs/trading/historydealgetdouble

### MT5 clock functions and UTC rollover

The official MQL5 reference states that TimeGMT() is calculated from the local computer clock and its time-zone/DST settings; it is not a broker-origin UTC timestamp. TimeCurrent() is formed on the trade server but represents the last quote time and can stop advancing when quotes are not arriving. TimeTradeServer() is calculated in the client terminal and depends on the computer's time settings.

Official sources:
- https://www.mql5.com/en/docs/dateandtime/timegmt
- https://www.mql5.com/en/docs/dateandtime/timecurrent
- https://www.mql5.com/en/docs/dateandtime/timetradeserver

The existing EA signs TimeGMT() and the Worker rejects timestamps more than 60 seconds from its own clock. That is a useful freshness/drift guard, but it does not turn the EA timestamp into a broker timestamp or prove that the equity sample was taken exactly at 00:00:00 UTC. The current 35-second minimum heartbeat interval also cannot guarantee a sample at the exact boundary. Do not infer UTC midnight from broker-server offset or terminal-local time.

### MT5 timer scheduling and receipt-time semantics

MQL5 OnTimer() is a terminal-generated periodic event, not a broker-side scheduled snapshot. The official reference says a new Timer event is not added while a Timer event is already queued or being processed. Therefore, a configured timer interval is not proof that a callback ran at the exact UTC boundary, and slow work or a busy event queue can delay or coalesce timer handling.

Official source: https://www.mql5.com/en/docs/event_handlers/ontimer

The current EA builds the account equity payload when SendHeartbeat() runs. The Worker records its own receive/processing time as observed_at; the signed TimeGMT() header is only a freshness-checked client timestamp. The payload does not currently carry a separately attested account-snapshot capture timestamp. Consequently, Worker observed_at proves when the Worker processed the message, not when the terminal sampled equity. A delayed request must not be re-labelled as a midnight observation.

A future terminal-based candidate would need a separately specified capture event, a trusted clock/attestation strategy, server-side boundary validation, immutable source metadata, and explicit missing-window behavior. Even then, it must be reconciled against the broker's records over multiple DEMO rollovers before it can be considered verified. If the terminal is offline or the sample misses the accepted boundary window, that day's baseline must remain unavailable/unverified.

### Periodic EA heartbeat

The current EA sends current balance/equity and signs the heartbeat with TimeGMT(). The heartbeat interval is at least 35 seconds. This authenticates a current observation; it does not prove the equity at 00:00:00 UTC. A terminal may be offline, disconnected, or delayed at rollover. A first heartbeat after reconnect may therefore miss losses, deposits, withdrawals, commissions, swaps, or floating-P/L changes.

A periodic heartbeat or a sample merely near midnight is not accepted as a verified baseline.

## Required evidence contract before implementation

Any future candidate must prove all of the following:

1. Exact account identity resolved server-side from the paired device and owner-scoped account.
2. Explicit UTC trading-day key and authoritative timestamp/time-zone semantics.
3. Exact opening equity in deposit currency, including open-position floating P/L.
4. Complete handling of realized P/L, commissions, swaps, deposits, withdrawals, credits, and position changes around rollover.
5. Monotonic source version/event identity, replay protection, and provenance.
6. Completeness/freshness proof; missing, delayed, ambiguous, or offline-at-rollover evidence must remain unverified.
7. Reconciliation against the broker's own account statement/history for multiple UTC rollovers on a real DEMO account.
8. Tests for offline-at-rollover, reconnect after a loss, server-time/UTC mismatch, PC clock drift, DST, timer delay/event-queue backlog, delayed network delivery, open positions, deposits/withdrawals, fees/swaps, stale data, replay, and all three account-owner boundaries.

## Safe next action

Before adding a migration or endpoint, obtain written Exness confirmation for a read-only source that supports the target MT5 account type and exact equity history. If unavailable, the system must continue returning NO_TRADE / DAILY_RISK_BASELINE_UNVERIFIED. Do not weaken the gate or infer a baseline from balance, first heartbeat, local midnight, approximate timestamps, or Worker receipt time.

## Release boundary

This is a research/design record only. It does not authorize schema changes, remote D1 migrations, Worker deployment, PR merge, APK generation/release, recommendations, commands, or live trading. Existing MyEarning studios and production resources remain untouched. Trading execution remains disabled.
