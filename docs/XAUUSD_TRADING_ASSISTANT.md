# XAUUSD Trading Assistant — Integration Notes

## Owner-confirmed use case
- Platform: Exness MT5 on Android.
- Charting preference: TradingView Basic/Free.
- Instrument: XAUUSD.
- The user makes every trading decision and executes trades manually.
- No order placement, modification, closing, account login, or broker credentials are permitted.

## Important TradingView Basic limitation
TradingView's current plan comparison lists Basic with 3 active price alerts, while active technical alerts and webhook notifications are not included on Basic. Therefore TradingView Free cannot be treated as an unattended event pipe into MyEarning AI. TradingView mobile push alerts can still be useful for the price alerts the user configures. Plan limits can change; re-check the official pricing page before implementation decisions.

Official references:
- https://www.tradingview.com/pricing/
- https://www.tradingview.com/support/solutions/43000520149-introduction-to-tradingview-alerts/
- https://www.tradingview.com/support/solutions/43000529348-how-to-configure-webhook-alerts/

## Implemented in the integration branch
- Android navigation entry and read-only XAUUSD Trading Assistant.
- XAUS indicative spot/intraday adapter with strict freshness checks; it never creates a BUY/SELL call.
- Fail-closed dual-style strategy evaluator in `agent-worker/src/xauStrategy.js`:
  - Scalping: H1/H4 directional alignment, M5 trigger.
  - Intraday: H1/H4 directional alignment, M15 trigger.
  - EMA 20/50/200, session VWAP from actual positive volume, RSI 14, ATR 14, ADX-style trend-strength filter, structure break, confirmed candle and risk checks.
  - Minimum quality score 80/100; 1:2 target risk/reward; maximum one selected setup/day.
  - Four setups/week is an aspirational target only. The evaluator never relaxes rules or forces a trade to meet a quota.
- The evaluator requires fresh Exness MT5 broker bid/ask, broker OHLCV with volume and a recent clear high-impact-news check. Indicative XAUS sampled prices cannot satisfy these requirements.
- Android WorkManager checks for a new setup on its existing 15-minute schedule. It only posts an alert when the API explicitly certifies broker-verified data, fresh quote, news clearance, score >=80 and an unexpired setup. Duplicate setup IDs are suppressed.
- Tapping a verified XAUUSD notification opens the Trading screen. No broker login or order execution is implemented.
- TradingView Pine v6 context helper now plots session VWAP and ADX alongside trend, EMA, RSI and ATR context.

## Indicator prototype
Designed as a visual context helper, not a profitable strategy claim:
- H1 EMA 50/200 directional context.
- Chart-timeframe EMA 20/50.
- RSI(14) momentum filter.
- ATR(14) volatility context.
- Confirmed-bar-only visual markers.
- Optional alertcondition declarations for future use on a plan that supports technical alerts.
- Suggested chart timeframe: M15; inspect H1/H4 context separately.
- It does not calculate a verified win rate, guarantee an entry, or replace broker quote/spread checks.

The indicator uses the selected TradingView symbol's feed. TradingView's XAUUSD quote can differ from Exness MT5 due to provider, spread, and session differences. Compare quotes before acting.

## Next engineering phases
1. Validate Pine Script syntax and visually test on multiple XAUUSD feeds/timeframes.
2. Build a provider-agnostic, read-only market-data adapter using a source whose licensing explicitly permits automated use and whose free quota is adequate. Do not scrape TradingView charts or assume a free API provides real-time spot gold.
3. Persist timestamped OHLCV, source/provider, symbol, timeframe, spread/quote caveats, and data freshness.
4. Backtest the rule set with realistic spread, slippage, commission, session filters, and out-of-sample periods. Publish sample size, drawdown, expectancy, and limitations; never optimize solely for win rate.
5. Implement scheduled monitoring and Android notifications only after a reliable permitted data feed exists. Mobile background execution alone is not continuous monitoring.
6. Setup output must include BUY/SELL/NO TRADE, source timestamp, entry zone, invalidation/SL, targets, risk/reward, rationale, and stale-data warning. Default to NO TRADE when data or conditions are inadequate.

## Risk and safety requirements
- Start in research/paper mode; no live execution API.
- Do not promise a "high winning" or guaranteed setup.
- One candidate setup per day maximum; NO TRADE is an acceptable result.
- Never risk a fixed cash amount or position size without user-configured account risk parameters. Do not assume leverage or lot size.
- User independently checks the quote, spread, margin, contract size, and order settings in Exness MT5.
- Any future trade journal is user-entered or imported read-only with explicit consent.
- No credentials, passwords, OTPs, investor/master passwords, or trading API secrets in the repository.
- The app must label live, delayed, simulated, and manually entered data distinctly.

## Current status truth
This PR adds the Android screen and indicator prototype only. It does not connect to a live feed, run a background monitor, produce trade calls, send push notifications, or verify any strategy performance.
