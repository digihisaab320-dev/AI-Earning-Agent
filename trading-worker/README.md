# MyEarning Trading Worker — isolated prototype

This directory contains a separate, isolated Trading Worker prototype. The Android app has a monitoring-only Trading Studio screen. A dedicated `myearning-trading-staging` Worker and D1 database have been provisioned for DEMO validation; the production Trading Worker has not been deployed. Cross-worker CI validates that an Agent-issued staging JWT is accepted by the Trading staging verifier and rejected for a mismatched audience or HMAC secret. This is an in-process cryptographic integration test; it is **not** a live call to the deployed Agent staging Worker or Trading staging D1, and it does not prove runtime session exchange, replay persistence, owner isolation, device pairing, heartbeat, or revocation. The Agent staging route's deployed status must be independently confirmed before Android staging authentication is considered ready. PR #197 remains draft and unmerged.

## Current scope

- Independent Worker entry point and Wrangler configuration.
- Short-lived HS256 identity-token verification for the server-to-server handoff.
- Authenticated Agent Worker routes issue maximum 60-second identity assertions: `POST /v2/trading/staging/identity-token` for the staging audience and `POST /v2/trading/identity-token` for production. The Trading Worker exchanges an assertion once at `POST /v1/session/exchange` for a 15-minute opaque API session. The staging issuer route is not deployed yet.
- Owner-scoped account listing and idempotent account creation. Account row and default risk profile are inserted in one D1 transaction.
- Owner-scoped risk-profile read/update. Server hard bounds are 0.01–100% for both per-trade risk and daily-loss limit, and 1–3 maximum open positions, as configured by the account owner. Values are configuration only and the API forces `enabled=0`; no values authorize trading execution.
- Five-minute one-time MT5 device pairing, owner-scoped device revocation and safe re-pairing after revocation, encrypted device signing-secret storage, and signed demo-only account heartbeat.
- Android screen for secure connection, account profiles, risk configuration, one-time pairing code and device heartbeat status.
- Deterministic risk calculator with broker-spec inputs and fail-closed `NO_TRADE` behavior when volume or risk constraints cannot be met.
- No command polling, BUY/SELL, order placement, modification, close, or automatic execution endpoint. Every health/session/account response explicitly reports execution disabled.

## Identity and ownership boundary

- Identity tokens must be signed by a trusted MyEarning backend using a dedicated secret of at least 32 characters.
- Issuer, audience, subject, expiry, signature and unique token ID are checked.
- Identity assertions are one-time; the consumed token ID and opaque session are created in one D1 transaction.
- Client-supplied owner IDs and broker fields are ignored. Owner identity comes only from the authenticated MyEarning session assertion.
- Every account, risk-profile, pairing, device-list and revoke query is scoped to the authenticated owner.
- The Worker never accepts or stores Exness passwords.
- MT5 device tokens are stored as hashes; device signing secrets are encrypted with a separate AES-256-GCM key.
- MT5 credentials remain memory-only in the demo EA. A terminal restart requires revoking the old device and creating a new pairing. A terminal fingerprint is unique only while active, so the same terminal can be safely paired again after revocation.

## Deployment and release gates

- The isolated `myearning-trading-staging` Worker and its dedicated D1 database are provisioned. The staging Worker health endpoint has previously returned `ok: true` with `tradingExecutionEnabled: false`; this is a health check only, not proof of authenticated identity exchange or real terminal connectivity.
- Staging identity signing/verifying secrets are configured on the existing Agent Worker and the isolated staging Trading Worker. Secret values are never stored in this repository.
- The staging issuer route is present on this feature branch but is not deployed to the running Agent Worker. The production Trading Worker has not been deployed and no production D1 binding is configured.
- Before any coordinated release, independently verify the deployed Agent Worker source baseline, deploy the additive identity route only with explicit approval, and test authenticated identity exchange, replay rejection, remote D1 owner isolation, pairing, revocation and heartbeat.
- Never bind the existing `myearning-agent` D1 database or existing scene-visuals R2 bucket. No PR merge, production deployment, release APK or live trading is authorized by this draft.

## Schema and risk notes

The schema stores owner-scoped trading metadata, snapshots and audit records only. Broker passwords and broker API secrets are intentionally absent. Risk defaults (0.5% trade risk, 2% daily loss and one open position) are prototype placeholders, not validated or approved live-trading settings. The risk calculator is not connected to an execution path.

## Validation gates

- JavaScript syntax, Worker security tests, D1 schema checks, Android Kotlin compilation and existing Android regression checks run in GitHub Actions.
- Static EA checks and cross-language HMAC source vectors are included in CI.
- The latest Trading Worker CI run successfully compiled the EA with MetaEditor and reported zero errors/warnings. This validates compilation only; real Exness DEMO terminal pairing and heartbeat remain **not terminal-tested**.
- A successful CI run does not replace real isolated D1, staging Worker, three-account isolation, demo-terminal, and device QA gates.
