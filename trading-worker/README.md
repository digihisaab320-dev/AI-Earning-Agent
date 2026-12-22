# MyEarning Trading Worker — isolated prototype

This directory is an isolated prototype. It is not wired into the existing Worker or Android app and is not deployed.

## Current scope
- Independent Worker entry point and Wrangler configuration.
- Short-lived HS256 identity-token verification for the server-to-server handoff.
- Existing authenticated Agent Worker route `POST /v2/trading/identity-token` issues a 60-second maximum identity assertion; the Trading Worker exchanges it once at `POST /v1/session/exchange` for a 15-minute opaque API session.
- GET /health and authenticated GET /v1/me.
- Authenticated GET /v1/accounts lists only the signed-in user's trading accounts.
- Authenticated POST /v1/accounts creates an Exness Standard Cent account profile using the signed-in token subject; client-supplied owner or broker fields are ignored.
- Account creation requires an idempotency key and creates an initial risk-profile row.
- Separate D1 schema for three-owner trading isolation.
- No broker credentials, broker connection, MT5 commands, order execution, or live trading.

## Identity and ownership boundary
- Identity tokens must be signed by a trusted MyEarning backend using a secret of at least 32 characters.
- Issuer and audience are checked.
- Token lifetime is capped at five minutes; expired and future-issued tokens are rejected.
- The token subject is the authenticated MyEarning user ID. Clients cannot select another owner ID through request parameters.
- Every account list/create query is scoped by the verified token subject.
- Account creation uses a per-owner unique idempotency key to prevent duplicate records on client retries.
- The Worker never accepts or stores Exness passwords.
- No trading command endpoint exists. Health explicitly reports execution disabled.

## Deployment intentionally blocked
Before any deployment:
1. Create a NEW Cloudflare Worker named myearning-trading-backend.
2. Create a NEW D1 database dedicated to Trading and bind it as TRADING_DB.
3. Configure the exact same random `TRADING_IDENTITY_HMAC_SECRET` as a secret on both isolated Workers; never commit it or reuse any other application secret.
4. Complete an independent security review and verify one-time exchange/replay rejection against a real isolated D1 instance.
5. Deploy only to a non-production test environment.

Never bind the existing myearning-agent D1 database or existing scene-visuals R2 bucket.

## Schema and risk notes
The schema stores owner-scoped trading metadata, snapshots and audit records only. Broker passwords and broker API secrets are intentionally absent. Risk defaults (0.5% trade risk, 2% daily loss and one open position) remain placeholders for prototype schema checks, not validated or approved live-trading settings. No live risk setting or order execution is enabled.
