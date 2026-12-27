# Daily Risk Baseline Verification — Design Gate

Status: **design only; not implemented; trading remains fail-closed**.

## Purpose

The current first heartbeat of a UTC date is an observation, not proof of opening equity. It may arrive after losses, floating P/L changes, swaps, commissions, deposits, withdrawals, credits, or a reconnect. The current API correctly reports `NO_TRADE` with `DAILY_RISK_BASELINE_UNVERIFIED`. This document defines the evidence required before that gate may ever be reconsidered.

## Non-negotiable safety invariants

1. A first heartbeat, terminal timer event, local PC clock, `TimeGMT()`, `TimeCurrent()`, or `TimeTradeServer()` alone must never certify day-opening equity.
2. Missing, late, stale, contradictory, incomplete, replayed, or unverifiable evidence means `NO_TRADE`.
3. No client-provided owner ID, account ID, UTC day, equity baseline, or risk decision is trusted. Identity comes from the paired device and server-side owner mapping.
4. No code path in this phase may submit, modify, close, or queue broker orders. Execution remains disabled.
5. A UTC day rollover invalidates the prior day's baseline for the new day. Never carry yesterday's baseline forward as today's opening value.
6. A successful risk-profile save or owner confirmation does not certify the broker baseline or enable execution.

## Evidence model required for a future design

A candidate baseline record must bind all of the following in one server-validated record:

- Server-resolved owner and trading account; paired device identity and device-key version.
- Explicit UTC day key, plus broker server identifier and broker-server timestamp with documented timezone/offset semantics.
- Account currency, balance, equity, credit, margin, free margin, and the complete open-position snapshot at capture.
- Position identifiers, symbols, direction, volume, open price, current mark price, stop-loss, and any available accrued swap/commission fields.
- Source capture timestamp distinct from Worker receipt timestamp.
- Monotonic sequence/event version and a cryptographic signature/MAC over a canonical payload.
- A defined maximum capture age and delivery delay. Late delivery must not backdate a baseline.
- A completeness indicator for positions and account-level operations; an empty history response is not proof of no activity unless the broker source confirms completeness.

## Why deal-history reconstruction is insufficient by itself

MT5 history APIs expose orders and deals for a requested period in server time. Deal properties include execution time, profit, commission, swap, and fee. These are useful for reconciliation, but they do not reproduce the mark-to-market value of every open position at an arbitrary past instant. Current `ACCOUNT_EQUITY` is a current account property, not a historical equity series. Therefore, summing closed deals or replaying deal cashflows cannot independently prove midnight equity when positions were open.

## Required treatment of account events

A future evaluator must explicitly account for:
- Realized profit/loss and partial closes.
- Floating profit/loss on every open position at the exact capture instant.
- Swaps, commissions, fees, and broker adjustments.
- Deposits, withdrawals, credits, and balance corrections.
- Position opens, closes, reversals, and symbol contract-specification changes.
- Currency changes or conversion-rate dependencies, if supported by the broker.
- Missing or archived history and broker reconnect gaps.

Any unsupported event type or unexplained equity/balance reconciliation delta must invalidate the baseline.

## Candidate verification flow (not yet approved for implementation)

1. A trusted source captures an opening-equity snapshot with broker-time semantics and complete account exposure.
2. The payload is signed by a device key established during secure pairing; the Worker verifies signature, device status, monotonic sequence, source timestamp, account ownership, and day mapping.
3. The Worker records the raw evidence immutably and separately records its own receipt time. It does not overwrite the first evidence silently.
4. An independent reconciliation process compares the snapshot against broker-provided account statements/history and all account operations around the boundary.
5. Only an explicit, versioned verification result with no unresolved discrepancy may be labelled verified. This design document does not authorize such a transition.
6. Any missing heartbeat, disconnect spanning the boundary, stale source clock, DST/server-time ambiguity, sequence gap, duplicate, late delivery, or incomplete positions leaves the day unverified.

A terminal-generated signature proves possession of the paired device key; it does **not** prove that the broker itself attested the values or the capture time. If broker-attested data is unavailable, the system must remain fail-closed rather than treating the EA as an independent broker authority.

## Test matrix required before any implementation approval

- UTC midnight with open profitable and losing positions.
- Terminal offline across midnight, then reconnects late.
- No quote around midnight; stale last-known price.
- Local PC clock drift, wrong timezone, DST transition, and broker-server offset change.
- Timer backlog/coalescing and delayed network delivery.
- Sequence replay, sequence gap, duplicate payload, revoked device, and account switch.
- Open/close/partial close/reversal around the boundary.
- Deposit, withdrawal, credit, swap, commission, fee, and broker adjustment around the boundary.
- Archived or incomplete deal history and history API failure.
- Empty positions list with a genuinely flat account versus an incomplete snapshot.
- Multiple accounts with strict owner isolation.
- Day rollover without a new verified baseline.
- Any reconciliation delta, unsupported event, invalid signature, or missing source timestamp.

Every negative case must assert `decision === "NO_TRADE"` and must not change the baseline to verified.

## Current implementation status

- Current heartbeat stores an observation using server UTC date; it is explicitly labelled first-heartbeat/unverified.
- The daily-risk endpoint always returns `NO_TRADE` while the baseline is unverified.
- Stale heartbeat and missing baseline also fail closed.
- Trading execution is disabled; order/execution routes are absent.
- No verified broker-attested midnight equity source has been established.
- Desktop MT5 DEMO end-to-end pairing and telemetry validation remain pending.

## Release gate

Do not merge this design into a production release, enable execution, or produce a release APK on the strength of this document. Any future implementation requires a separately reviewed source-of-truth decision, tests for the full matrix above, staging verification, desktop MT5 DEMO validation, and explicit owner approval.
