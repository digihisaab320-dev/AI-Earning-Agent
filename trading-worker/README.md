# MyEarning Trading Worker — Phase 1 foundation

This directory is an isolated prototype. It is not wired into the existing Worker or Android app.

## Current scope
- Independent Worker entry point and Wrangler configuration.
- Short-lived HS256 identity-token verification for a future server-to-server handoff.
- GET /health and authenticated GET /v1/me only.
- Separate initial D1 schema for three-owner trading isolation.
- No broker credentials, order execution, MT5 commands, or live trading.

## Security boundary
- Identity tokens must be signed by a trusted MyEarning backend using a secret of at least 32 characters.
- Issuer and audience are checked.
- Token lifetime is capped at five minutes; expired and future-issued tokens are rejected.
- The token subject is the authenticated MyEarning user ID. Clients cannot select another owner ID through request parameters.
- The Worker never accepts or stores Exness passwords.
- No trading command endpoint exists in this phase. Health explicitly reports execution disabled.

## Deployment intentionally blocked
Before any deployment:
1. Create a NEW Cloudflare Worker named myearning-trading-backend.
2. Create a NEW D1 database dedicated to Trading and bind it as TRADING_DB.
3. Configure TRADING_IDENTITY_HMAC_SECRET as a Worker secret; never commit it.
4. Complete a reviewed identity-token issuer design and security review.
5. Deploy only to a non-production test environment.

Never bind the existing myearning-agent D1 database or existing scene-visuals R2 bucket.

## Schema notes
The schema stores owner-scoped trading metadata, snapshots and audit records only. Broker passwords and broker API secrets are intentionally absent. Risk defaults are placeholders for test design, not validated live-trading settings.
