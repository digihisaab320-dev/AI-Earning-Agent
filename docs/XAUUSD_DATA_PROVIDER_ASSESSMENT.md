# XAUUSD Data Provider Assessment (2026-12-07)

## Recommended first-stage source: XAUS
Documentation: https://xaus.com/api/

Why it is a reasonable zero-budget prototype candidate:
- Public API, no API key or account required.
- XAU/USD indicative spot endpoint refreshed continuously but cached at approximately 60 seconds.
- Intraday endpoint retains up to 48 hours of observations sampled every 5 minutes.
- Daily history endpoint provides daily gold history.
- The API documents explicit fresh / stale / unavailable states, timestamps, fair-use limits and stale-price handling.
- Fair use asks clients to cache spot for at least 60 seconds; intraday is sampled every five minutes.
- Attribution/link to xaus.com is appreciated.

Critical limitations:
- XAUS spot is an indicative mid-market reference, NOT an Exness MT5 tradable bid/ask quote.
- The intraday endpoint is a sampled price series, not broker-grade OHLC candles or tick data.
- Five-minute sampling can miss intra-interval highs/lows and fast moves. Aggregated candles must be labelled approximate and must not be used to claim precise stop-loss/entry fills.
- No verified SLA or guaranteed availability is established here.
- Do not use this feed alone for a live trade call. Cross-check with the user's Exness MT5 quote and spread.
- Reject stale data. For spot/intraday, compare source timestamps to current time; if data age exceeds the configured freshness limit or data_state is stale/unavailable, suppress signals and show NO TRADE / DATA UNAVAILABLE.
- Respect API limits and cache responses; no aggressive polling.

## Alternative assessed: Twelve Data Basic
Documentation:
- https://twelvedata.com/pricing
- https://support.twelvedata.com/en/articles/5332349-commercial-and-personal-usage
- https://support.twelvedata.com/en/articles/5656039-how-to-get-historical-prices

Basic is $0 for personal/internal evaluation, with 8 API credits/minute and 800/day. It includes real-time forex data and historical time-series endpoints, but free Basic is not licensed for commercial use and is not suitable for redistributing market data through a public app. Exact XAU/USD symbol access, endpoint entitlement and freshness must be verified using the user's own free account before selection. Therefore do not hard-code it as the production source.

## Proposed architecture
- Implement a provider-neutral interface: fetch spot, fetch recent sampled observations, normalize timestamp/price/source/freshness.
- First adapter candidate: XAUS public endpoint.
- Store source identity, exact as-of timestamp, received-at timestamp, freshness state and data quality.
- Derive approximate M15/H1/H4 context only from sufficiently complete sampled observations; mark candle OHLC as approximate and expose sample count/coverage.
- Never fabricate missing bars. If a timeframe lacks sufficient coverage, suppress analysis.
- Cross-check indicative spot against Exness MT5 manually before any decision.
- Do not display a BUY/SELL recommendation until the data adapter, time aggregation, strategy, backtest and risk checks have been implemented and validated.

## Monitoring reality on Android
- Android periodic WorkManager jobs have a minimum repeat interval of 15 minutes and are not a guaranteed continuous 5-minute market watcher.
- A 5-minute sampling source plus Android-only background polling cannot guarantee continuous monitoring or instant alerts.
- A dependable always-on monitor needs a continuously available backend/worker. Free hosting and scheduled-job limits must be verified before relying on it; GitHub Actions cron is best-effort and not a trading-grade real-time scheduler.
- For the current zero-budget phase, provide on-demand refresh and conservative periodic refresh only; label it clearly. Do not claim 24/7 continuous monitoring.

## Safety gates before any setup
1. Data source is fresh and sufficiently complete.
2. Exness MT5 bid/ask and spread are checked by the user.
3. H4/H1 context and M15/M5 trigger are aligned on confirmed bars.
4. High-impact USD news and abnormal volatility are filtered.
5. Stop/invalidation and targets are defined; position size uses user-configured risk, never an assumed lot size.
6. Backtest includes spread, slippage, commission, out-of-sample testing, drawdown, expectancy and sample size.
7. Otherwise output NO TRADE.

No broker login, MT5 order execution, modification, closure or withdrawal is implemented or planned.
