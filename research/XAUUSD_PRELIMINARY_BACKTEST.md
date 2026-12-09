# XAUUSD strategy — preliminary sample backtest

**Status: exploratory only — NOT a validated trading edge.**

## Dataset

- Source: GetData Finance public GitHub XAUUSD 5-minute OHLCV sample.
- File: `XAUUSD_5m.csv`
- Retrieved blob SHA: `f1496e97c406794e4a1287dfdb7d0058407c8c61`
- Rows parsed: 35,954
- UTC coverage in the retrieved file: 2026-03-26 02:30 through 2026-09-25 20:40.
- M15, H1 and H4 bars were resampled from the 5-minute series. Incomplete timeframe buckets were discarded.
- The source is not the user's Exness MT5 feed. Tick volume is not centralized exchange volume.

## Rules tested

- Scalping trigger: M5; Intraday trigger: M15.
- H1 and H4 trend alignment using EMA 50/200 and close position.
- Trigger filters: session VWAP, RSI(14), ATR(14), Wilder ADX(14), ten-bar structure break, confirmed candle.
- Stop anchor: recent six-bar swing plus 0.2 ATR.
- 2R target; at most one selected trade per UTC day; one open trade at a time.
- Signal is evaluated at the completed trigger-bar close and entered at the next M5 bar open.
- H1/H4 context uses only completed bars.

## Preliminary results

Cost adjustment is a hypothetical per-side price deduction (not an observed Exness spread or commission). It is shown only as a sensitivity check.

| Style | Trades | Wins | Losses | Win rate | Net R | Profit factor | Expectancy |
|---|---:|---:|---:|---:|---:|---:|---:|
| Scalping, no cost | 8 | 6 | 2 | 75.00% | +10.00R | 6.00 | +1.250R |
| Scalping, $0.15/side | 8 | 6 | 2 | 75.00% | +9.87R | 5.86 | +1.234R |
| Scalping, $0.25/side | 8 | 6 | 2 | 75.00% | +9.79R | 5.77 | +1.223R |
| Intraday, no cost | 2 | 1 | 1 | 50.00% | +1.00R | 2.00 | +0.500R |
| Intraday, $0.15/side | 2 | 1 | 1 | 50.00% | +0.98R | 1.97 | +0.488R |
| Intraday, $0.25/side | 2 | 1 | 1 | 50.00% | +0.96R | 1.94 | +0.481R |

## Interpretation and limitations

- Eight scalping trades and two intraday trades are far too few to estimate a dependable win rate. The observed 75% and 50% are descriptive sample outcomes, not expected future performance.
- The sample spans only about six months and is not enough for regime-diverse validation.
- No historical high-impact USD news calendar was joined; the live strategy's news gate was not tested.
- The feed is not Exness. Bid/ask spread, commission, swap, slippage, execution delay and broker-specific candle differences are not known. Cost adjustments above are hypothetical only.
- The current strategy's live quote verification and news verification gates cannot be validated from this CSV.
- The test does not establish that VWAP tick-volume weighting is equivalent to broker volume.
- The strategy did not come close to the aspirational four setups per week. This sample produced only eight scalping and two intraday trades across the period. Do not weaken filters merely to hit a quota.

## Decision

**Do not label this strategy proven and do not use these figures as a live win-rate claim.** Next validation must use several years of independent XAUUSD history, realistic broker-specific bid/ask and commissions, a historical news filter, walk-forward/out-of-sample splits, and then at least 100 demo forward trades on the intended Exness account type.
