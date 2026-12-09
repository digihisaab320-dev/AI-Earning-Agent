# XAUUSD automatic historical backtest

Research-only runner for a reproducible XAUUSD 1-hour EMA 9/20 strategy. GitHub Actions downloads Dukascopy BID candles, runs the Python backtest, and publishes a JSON summary and trade CSV as an artifact.

## Rules
- XAUUSD, H1.
- BUY/SELL when EMA 9 crosses EMA 20 on a completed candle.
- Entry at next H1 candle open.
- Stop = 1.5 x ATR(14); target = 2R.
- One open position at a time; no overnight positions (close on last available UTC candle).
- Equity model risks 0.5% per trade, expressed in R.

## Run it
In GitHub open Actions -> XAUUSD Historical Backtest -> Run workflow. Choose dates and cost assumptions. Default history starts 2021-01-01 and end date defaults to current UTC date. Reports and downloaded data are saved as a workflow artifact. If the workflow runs automatically on a branch push, it uses the default start date (2021-01-01), current UTC end date, and documented cost assumptions.

No phone Pine Editor, broker login, API key or paid market-data subscription is needed.

## Cost assumptions and limitations
Dukascopy BID candles are not Exness MT5 candles. Default full spread ($0.30), slippage ($0.05 per side), and zero commission are scenario assumptions, not measured historical broker costs. The fixed spread is an approximation, not true historical bid/ask tick execution. If stop and target are both touched within one H1 candle, stop is assumed first. Missing candles are not filled or fabricated. Results are not proof of future profitability or a live signal; assess trade count, profit factor, expectancy, drawdown, yearly consistency and higher-cost sensitivity.
