import unittest
import pandas as pd
from run_backtest import add_indicators, run_backtest

class BacktestTests(unittest.TestCase):
    def sample(self,n=400):
        times=pd.date_range("2025-01-01",periods=n,freq="h",tz="UTC")
        close=[2000+i*.15+(8 if i%80<40 else -8) for i in range(n)]
        return pd.DataFrame([{"time":times[i],"open":p-.1,"high":p+1,"low":p-1,"close":p} for i,p in enumerate(close)])
    def test_indicators(self):
        x=add_indicators(self.sample())
        self.assertTrue({"ema9","ema20","atr14","buy_signal","sell_signal"}.issubset(x.columns))
        self.assertTrue(x["atr14"].dropna().gt(0).all())
    def test_negative_cost_rejected(self):
        with self.assertRaises(ValueError): run_backtest(self.sample(),spread_usd=-.1)
    def test_risk_cap(self):
        with self.assertRaises(ValueError): run_backtest(self.sample(),risk_pct=10)
    def test_summary_shape(self):
        trades,s=run_backtest(self.sample())
        self.assertGreaterEqual(s["trades"],0)
        self.assertIn("profit_factor",s)
        self.assertIn("max_drawdown_pct",s)
        self.assertTrue(all("r_multiple" in t for t in trades))
if __name__=="__main__": unittest.main()
