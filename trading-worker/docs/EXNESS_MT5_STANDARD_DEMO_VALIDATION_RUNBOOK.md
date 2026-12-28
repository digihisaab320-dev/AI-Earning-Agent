# Exness MT5 Standard DEMO Validation Runbook

Status: **prepared; not executed**  
Scope: isolated Trading Studio staging validation only. This document is a test procedure, not evidence that a broker connection or device test has passed.

## Safety rules

- Use an Exness **Standard DEMO** account only. Never enter a live-account password or connect a real account.
- Keep Trading Worker execution disabled. The expected health response must continue to report `tradingExecutionEnabled: false`.
- The MT5 Expert Advisor is a monitoring/heartbeat client only. Do not add or enable order placement, modification, deletion, or closing during this validation.
- Use synthetic test users/accounts where possible. Never share passwords, access tokens, HMAC secrets, account numbers, or private keys in screenshots, logs, GitHub issues, or chat.
- Stop immediately if the account is not explicitly DEMO, the symbol is not XAUUSD, the Worker reports execution enabled, or any unexpected order appears.
- A green CI result is not a substitute for these manual tests.

## Preconditions

1. The Android QA build is a **debug/staging** build and points to the isolated Agent STAGING and Trading STAGING endpoints.
2. Agent STAGING and Trading STAGING health checks are green; Trading health explicitly reports execution disabled.
3. A Windows computer with the official Exness MT5 desktop terminal is available. Android MT5 alone cannot install or run this desktop EA workflow.
4. Three separate staging identities are available, one for each intended account owner. Use non-production test identities.
5. The EA source used for compilation is the reviewed repository version. Record its Git commit SHA and the EA file hash before compiling.
6. The Exness DEMO account is configured for XAUUSD and the user has confirmed it is a DEMO account in the terminal.
7. No real funds, live account credentials, production database, or production Worker are involved.

## Test record template

For every test, record: date/time in UTC, source commit SHA, Android build identifier, EA file hash, test identity label (A/B/C, not email), DEMO confirmation, result (PASS/FAIL/BLOCKED), and redacted evidence. Do not record secrets or full broker account identifiers.

## Test cases

### A. Environment and fail-closed checks

| ID | Action | Expected result |
|---|---|---|
| A1 | Open the Trading STAGING health endpoint. | `ok=true`; `tradingExecutionEnabled=false`. |
| A2 | Inspect the Android debug build's connection/environment screen. | Agent and Trading endpoints are both staging hosts; no production host is selected. |
| A3 | Inspect the release configuration without installing/releasing it. | Release endpoints are production URLs, but no release build is distributed and no production deployment is performed. |
| A4 | Confirm the test terminal account type in MT5. | Account is visibly DEMO before attaching the EA. |
| A5 | Check the chart symbol. | EA accepts only XAUUSD; a different symbol is rejected or remains inactive. |
| A6 | Review the account's daily-risk readiness state. | If the baseline is missing, stale, or unverified, the server-side decision remains `NO_TRADE`; do not override it manually. |

### B. Pairing and ownership isolation

| ID | Action | Expected result |
|---|---|---|
| B1 | Sign in as test identity A in the staging app and initiate the supported Trading identity handoff. | A staging Trading session is issued for A only. |
| B2 | Repeat independently for B and C. | Each identity receives a distinct subject/session; no shared owner identity. |
| B3 | Open each account's own Trading view. | Each owner can read only their own account/risk/position state. |
| B4 | Attempt to access another synthetic owner's resource using the first owner's session. | Request is denied (expected not-found/authorization denial); no foreign data is returned. |
| B5 | Sign out/revoke A's Trading session and retry an authenticated request with the old session. | Old session is rejected; B and C remain unaffected. |

### C. MT5 EA heartbeat and telemetry

| ID | Action | Expected result |
|---|---|---|
| C1 | Attach the reviewed monitoring EA to an XAUUSD DEMO chart with the approved staging configuration. | EA initializes without placing or modifying an order. |
| C2 | Observe several heartbeat intervals. | Staging service records fresh heartbeat/last-seen data for the correct paired device/account. |
| C3 | Temporarily disconnect the terminal network, then restore it. | Heartbeat becomes stale while disconnected and recovers after reconnection; no duplicate device ownership or order action. |
| C4 | Close/reopen MT5 and reattach/restart the EA as specified by the reviewed setup instructions. | Device resumes or requires safe re-pairing; no stale session is silently treated as healthy. |
| C5 | Stop the EA. | Heartbeat ages and device status becomes stale/offline according to the implemented timeout; no trading occurs. |
| C6 | Attach to a non-XAUUSD chart in DEMO. | EA refuses/does not monitor the unsupported symbol. |

### D. Replay, expiry, and failure behavior

| ID | Action | Expected result |
|---|---|---|
| D1 | Replay a previously consumed identity token using the approved test harness, not by exposing a real token in logs. | Replay is rejected. |
| D2 | Use an expired/revoked Trading session. | Authenticated requests are rejected. |
| D3 | Simulate an unavailable staging Worker. | App/EA shows a connection failure or stale status; it must not report a healthy heartbeat. |
| D4 | Restart the app and terminal after a successful pairing. | Ownership remains bound to the correct test identity; no cross-account session reuse. |

### E. Risk controls and no-order invariant

| ID | Action | Expected result |
|---|---|---|
| E1 | Read the persisted risk profile for each test owner. | Each owner has an independent risk profile; values are within the configured allowed range (0.01–100). |
| E2 | Test an invalid/out-of-range risk update through the supported staging UI/API. | Server rejects it; stored value remains unchanged. |
| E3 | Inspect daily-loss baseline readiness and calculation inputs with a reviewer. | Baseline definition, timezone/day boundary, equity/balance basis, closed/open P&L treatment, fees/swaps, and reset behavior are documented and independently reconciled before this gate can pass. |
| E4 | If baseline readiness is not verified, request a trade decision. | Result remains `NO_TRADE`; no override or order execution is possible. |
| E5 | Inspect MT5 trade/history tabs before and after all tests. | No orders, positions, modifications, or closures were generated by the EA or test workflow. |

## Stop conditions

Mark the run **FAIL** and stop if any of these occurs:

- Any live account or live credential is used.
- Trading health reports execution enabled.
- Any order/position is created or changed by the monitoring workflow.
- A user can read or mutate another owner's data.
- A replayed, expired, or revoked token is accepted.
- The UI/EA reports healthy while the heartbeat is stale or absent.
- A non-XAUUSD chart is monitored as if supported.
- Daily-risk readiness is treated as verified without documented independent reconciliation.

## Release gate and evidence

This runbook is complete only when all applicable tests have dated, redacted evidence and an independent review. A blocked test is not a pass. Android physical-device QA, Windows MT5 DEMO pairing, and daily-loss baseline reconciliation remain separate release gates.

**No production merge, production migration, live execution enablement, or final APK release is authorized by completing this runbook.** Those actions still require a separate final review and the owner's explicit approval.
