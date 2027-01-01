# Owner-Confirmed Risk Profile — Implementation Plan

Status: design/readiness note only. This document does not change runtime behavior, enable trading, or authorize deployment.

## Current verified state

- The authenticated risk-profile GET/PUT routes are scoped through the signed Trading session owner.
- PUT accepts per-account riskPercent and dailyLossLimitPercent in the owner-requested 0.01–100 range, and maxOpenPositions 1–3.
- Every PUT currently forces enabled=0. The schema has placeholder defaults (0.5%, 2%, one position).
- Android currently saves the values with one tap and reports that execution remains disabled.
- There is no persisted owner-confirmation timestamp or profile version. Therefore saved values must not be treated as owner-confirmed.
- The read-only evaluator is not connected to an HTTP route.

## Required behavior

1. Keep risk configuration separate from authorization. Saving values is not confirmation and must never enable execution.
2. Each Trading account belongs to exactly one MyEarning owner. Confirmation must be authenticated by the opaque Trading session and account ownership must be checked server-side on every request.
3. Each account has an independent monotonically increasing profile version. Any accepted change to riskPercent, dailyLossLimitPercent, or maxOpenPositions increments the version and invalidates prior confirmation, even if the user later changes the values back.
4. Confirmation must be an explicit second owner action after displaying the exact three values and their safety meaning. The server records confirmed_version, confirmed_at, and confirming owner identity only when the submitted version still equals the current version.
5. A stale confirmation request must fail with a conflict response; it must not confirm a newer profile accidentally.
6. The GET response must expose configured values, profileVersion, confirmed (boolean derived from confirmed_version == profile_version and a non-null confirmed_at), confirmedAt, and executionEnabled=false.
7. No client-supplied owner ID, enabled flag, confirmation timestamp, or profile version may be trusted. The server derives owner from the authenticated session and reads the current version from D1.
8. All account/profile/confirmation changes must be owner-scoped and atomic. Audit events should record save, confirmation, and invalidation without recording credentials or session tokens.
9. The 0.01–100 per-trade and daily-loss ranges remain unchanged. The separate aggregate open-risk ceiling remains 5%. A high configured percentage cannot bypass the aggregate ceiling.
10. Existing four MyEarning studios and all existing production functionality remain untouched.

## Suggested data model

Add fields to trading_risk_profiles:
- profile_version INTEGER NOT NULL DEFAULT 1
- confirmed_version INTEGER NULL
- confirmed_at TEXT NULL
- confirmed_by_owner_user_id TEXT NULL

On a settings update, increment profile_version and clear all confirmation fields in the same SQL update. Prefer incrementing on every successful explicit save to avoid ABA/replay ambiguity. Keep enabled forced to 0.

Use a separate authenticated POST confirmation endpoint, e.g. POST /v1/accounts/:id/risk-profile/confirm, with only { profileVersion }. Validate integer bounds and compare-and-set against the current profile version and account owner. Confirmation must not set enabled=1.

## Android behavior

- Keep the existing editable fields and range validation.
- After save, show the exact persisted values and a separate explicit confirmation step.
- Confirmation UI must clearly say this only records owner acknowledgement; it does not activate trading or permit orders.
- Refresh the profile from the server after save and after confirmation. Never infer confirmation from a successful save.
- On account switch, show only the selected account's profile and confirmation state.
- If the profile changes, immediately display it as unconfirmed until the owner confirms the new version.

## Required tests before integration

- Owner A cannot read, update, or confirm Owner B's profile.
- Save increments version and clears prior confirmation atomically.
- Saving identical values still invalidates the prior confirmation (no ABA acceptance).
- Confirmation succeeds only for the current version and authenticated owner.
- Replayed/stale version confirmation returns conflict and leaves state unchanged.
- Missing/invalid version, malformed JSON, unauthenticated request, missing DB, and D1 errors fail closed.
- Client-supplied owner ID, enabled, confirmedAt, confirmedBy, or confirmation flags are ignored/rejected.
- Every path keeps enabled=0 and tradingExecutionEnabled=false.
- Three-account tests prove independent versions and confirmation states.
- Android unit/UI source tests cover save-then-confirm sequence, account switching, failed confirmation, and stale response handling.
- Existing Worker, identity, telemetry v1/v2, Android, and MT5 compile/regression suites remain green.

## Release gates

This is documentation only. Do not run migrations against remote D1, deploy either Worker, merge PR #191, generate/release an APK, connect a live account, or enable order execution without separate explicit approval. Real Exness DEMO terminal pairing remains a separate validation gate requiring desktop MT5.
