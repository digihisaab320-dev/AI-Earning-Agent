# MyEarning Trading Worker — isolated prototype

This directory contains a separate Trading Worker prototype. The Android app has a monitoring-only Trading Studio screen, but the backend is not deployed and no production resources are configured.

## Current scope

- Independent Worker entry point and Wrangler configuration.
- Short-lived HS256 identity-token verification for the server-to-server handoff.
- Existing authenticated Agent Worker route `POST /v2/trading/identity-token` issues a maximum 60-second identity assertion; the Trading Worker exchanges it once at `POST /v1/session/exchange` for a 15-minute opaque API session.
- Owner-scoped account listing and idempotent account creation. Account row and default risk profile are inserted in one D1 transaction.
- Owner-scoped risk-profile read/update. Server hard bounds are 0–2% trade risk, 0–5% daily loss and 1–3 max positions; values are configuration only and the API forces `enabled=0`.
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

## Deployment intentionally blocked

Before any deployment:

1. Create a NEW Cloudflare Worker named `myearning-trading-backend`.
2. Create a NEW D1 database dedicated to Trading and bind it as `TRADING_DB`.
3. Configure a unique random `TRADING_IDENTITY_HMAC_SECRET` with the exact same value on both isolated Workers.
4. Configure a separate random 32-byte `TRADING_DEVICE_ENCRYPTION_KEY` on the Trading Worker.
5. Never commit secrets or reuse any existing application encryption key.
6. Complete an independent security review and verify identity replay rejection, owner isolation, account creation transaction, pairing and heartbeat against a real isolated D1 instance.
7. Compile the EA in MetaEditor and pass both HMAC vectors, then test only against an Exness demo terminal.
8. Deploy only to a non-production test environment after explicit approval.

Never bind the existing `myearning-agent` D1 database or existing scene-visuals R2 bucket. No Cloudflare resource creation, secret configuration, deployment, PR merge or APK release has been performed.

## Schema and risk notes

The schema stores owner-scoped trading metadata, snapshots and audit records only. Broker passwords and broker API secrets are intentionally absent. Risk defaults (0.5% trade risk, 2% daily loss and one open position) are prototype placeholders, not validated or approved live-trading settings. The risk calculator is not connected to an execution path.

## Validation gates

- JavaScript syntax, Worker security tests, D1 schema checks, Android Kotlin compilation and existing Android regression checks run in GitHub Actions.
- Static EA checks and cross-language HMAC source vectors are included in CI.
- CI does not prove MetaEditor compilation or real MT5 terminal connectivity. This environment has no MetaEditor or Exness terminal, so the EA remains **not MetaEditor-compile-verified and not terminal-tested**.
- A successful CI run does not replace real isolated D1, staging Worker, three-account isolation, demo-terminal, and device QA gates.
