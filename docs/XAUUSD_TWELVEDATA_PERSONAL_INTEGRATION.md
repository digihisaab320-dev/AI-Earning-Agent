# Personal Twelve Data XAU/USD integration

## Scope
This adapter is a personal, read-only market-context source for the owner account. It requests XAU/USD 5-minute candles from Twelve Data, keeps only completed candles, and returns a maximum of 300 bars. It does not place orders or emit BUY/SELL signals.

Every response is explicitly marked:
- `source: TWELVE_DATA_PERSONAL`
- `dataQuality: third_party_ohlc_unverified`
- `brokerVerified: false`
- `tradable: false`
- `signal: NO_TRADE`

Twelve Data OHLC must not be described as Exness MT5 broker OHLC, bid/ask, spread, or verified volume. The adapter is not a substitute for a verified broker feed and does not certify the Tokyo M5 strategy for live use.

## Access controls
The endpoint is `GET /v2/trading/personal-market`. It is behind the existing authenticated `/v2/` account session and additionally requires:

- Worker secret `XAU_PERSONAL_USER_ID`: exact owner account ID allowed to use this personal feed.
- Worker secret `TWELVE_DATA_API_KEY`: the owner's Twelve Data key.

If either value is missing, or the authenticated user ID does not match, the endpoint fails closed. The authenticated `/v2/readiness` response now includes the current account ID so the owner can copy it from the Android Account connected section. The key is never sent to Android or included in JSON responses. The existing public indicative `/v2/trading/market` route is unchanged.

## Deployment setup
The GitHub Actions secret `TWELVE_DATA_API_KEY` used by the verification workflow is **not automatically available** to the deployed Cloudflare Worker. Before enabling this endpoint in production, add both values as GitHub repository Actions secrets: `TWELVE_DATA_API_KEY` (already used by the CI verification workflow) and `XAU_PERSONAL_USER_ID` (copy the ID shown in the Android Account connected section). The approved manual deployment workflow provisions them as Cloudflare Worker secrets after deploying. If either is absent, the personal endpoint remains disabled. Do not add either value to source control, `wrangler.toml`, Android resources, or app logs.

Deployment remains manual-only through the existing workflow. Do not run it until the Worker secret values and the full PR have been reviewed.

## Quota and freshness
The adapter requests 500 five-minute candles and uses a 60-second edge cache hint. Twelve Data account limits still apply; repeated requests can exhaust the free quota. The latest fully closed candle must be no more than 10 minutes old. Missing, malformed, stale, rate-limited, or unavailable data returns `NO_TRADE`.

## Validation status
Unit tests cover valid data, incomplete-candle exclusion, stale data, provider quota errors, network errors, and missing keys. A successful unit test does not prove the deployed Worker secret is configured or that Twelve Data is suitable as a broker execution feed.

## Tokyo M5 research evaluator

The backend includes a research-only evaluator for the agreed Tokyo setup: the 30 minutes before the Tokyo 09:00 JST open plus the first 30 minutes after it, followed by the first completed M5 close outside the range. The evaluator requires all 12 range candles, chooses the first breakout of the Tokyo session, uses the next M5 bar open for the historical entry, places the stop at the opposite range boundary, and calculates a 1:2 target.

Important execution limitation: this adapter intentionally returns `signal: NO_TRADE` and `canNotify: false` even when it finds a historical candidate. With completed candles only, the next candle open is not available until that candle has already completed, so it cannot support a timely live entry. It also lacks verified Exness bid/ask and spread. The Android screen labels these values as historical research only. This is not a live signal engine and is not a substitute for broker-grade feed validation.
