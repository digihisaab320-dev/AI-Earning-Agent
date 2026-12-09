#!/usr/bin/env python3
"""Research-only XAUUSD 1H EMA 9/20 backtest on Dukascopy BID candles."""
from __future__ import annotations
import argparse, json, math
from pathlib import Path
from typing import Any
import pandas as pd

def load_bars(path: Path) -> pd.DataFrame:
    df=pd.read_csv(path)
    required={"timestamp","open","high","low","close"}
    missing=required.difference(df.columns)
    if missing: raise ValueError(f"Missing required CSV columns: {sorted(missing)}")
    ts=pd.to_numeric(df["timestamp"],errors="coerce")
    if ts.isna().any(): raise ValueError("Invalid timestamp values")
    unit="ms" if ts.max()>10_000_000_000 else "s"
    df["time"]=pd.to_datetime(ts,unit=unit,utc=True)
    for c in ("open","high","low","close"): df[c]=pd.to_numeric(df[c],errors="coerce")
    df=df.dropna(subset=["time","open","high","low","close"]).sort_values("time").drop_duplicates("time").reset_index(drop=True)
    if len(df)<250: raise ValueError(f"Insufficient history: only {len(df)} bars")
    invalid=(df["high"]<df[["open","close","low"]].max(axis=1)) | (df["low"]>df[["open","close","high"]].min(axis=1)) | (df[["open","high","low","close"]]<=0).any(axis=1)
    if invalid.any(): raise ValueError(f"Found {int(invalid.sum())} invalid OHLC bars")
    return df

def add_indicators(df: pd.DataFrame) -> pd.DataFrame:
    x=df.copy()
    x["ema9"]=x["close"].ewm(span=9,adjust=False,min_periods=9).mean()
    x["ema20"]=x["close"].ewm(span=20,adjust=False,min_periods=20).mean()
    pc=x["close"].shift(1)
    tr=pd.concat([x["high"]-x["low"],(x["high"]-pc).abs(),(x["low"]-pc).abs()],axis=1).max(axis=1)
    x["atr14"]=tr.ewm(alpha=1/14,adjust=False,min_periods=14).mean()
    x["buy_signal"]=(x["ema9"]>x["ema20"]) & (x["ema9"].shift(1)<=x["ema20"].shift(1))
    x["sell_signal"]=(x["ema9"]<x["ema20"]) & (x["ema9"].shift(1)>=x["ema20"].shift(1))
    x["utc_day"]=x["time"].dt.strftime("%Y-%m-%d")
    return x

def close_trade(p: dict[str,Any], raw_exit: float, reason: str, spread: float, slip: float, commission: float, t: pd.Timestamp) -> dict[str,Any]:
    if p["side"]=="long":
        fill=raw_exit-slip
        pnl=fill-p["entry"]-2*commission
    else:
        fill=raw_exit+spread+slip
        pnl=p["entry"]-fill-2*commission
    r=pnl/p["risk_distance"]
    return {"entry_time":p["entry_time"].isoformat(),"exit_time":t.isoformat(),"side":p["side"],
      "entry_price":round(p["entry"],5),"exit_price":round(fill,5),"stop_price":round(p["stop"],5),
      "target_price":round(p["target"],5),"exit_reason":reason,"risk_distance":round(p["risk_distance"],5),
      "pnl_usd_per_oz":round(pnl,5),"r_multiple":round(r,5)}

def run_backtest(df: pd.DataFrame, spread_usd: float=.30, slippage_usd_per_side: float=.05,
                 commission_usd_per_oz_per_side: float=0.0, risk_pct: float=.5):
    if min(spread_usd,slippage_usd_per_side,commission_usd_per_oz_per_side)<0: raise ValueError("Trading costs cannot be negative")
    if not 0<risk_pct<=5: raise ValueError("risk_pct must be >0 and <=5")
    b=add_indicators(df); trades=[]; pos=None; equity=1.0; peak=1.0; maxdd=0.0
    for i in range(1,len(b)):
        row=b.iloc[i]; prev=b.iloc[i-1]
        day_last=i==len(b)-1 or b.iloc[i+1]["utc_day"]!=row["utc_day"]
        was_open=pos is not None
        if pos is not None:
            if pos["side"]=="long":
                stop_hit=row["low"]<=pos["stop"]; target_hit=row["high"]>=pos["target"]
                if stop_hit:
                    raw=min(float(row["open"]),pos["stop"])
                    tr=close_trade(pos,raw,"stop",spread_usd,slippage_usd_per_side,commission_usd_per_oz_per_side,row["time"])
                elif target_hit:
                    tr=close_trade(pos,pos["target"],"target",spread_usd,slippage_usd_per_side,commission_usd_per_oz_per_side,row["time"])
                else: tr=None
            else:
                ah=float(row["high"])+spread_usd; al=float(row["low"])+spread_usd
                stop_hit=ah>=pos["stop"]; target_hit=al<=pos["target"]
                if stop_hit:
                    raw=max(float(row["open"])+spread_usd,pos["stop"])
                    tr=close_trade(pos,raw,"stop",spread_usd,slippage_usd_per_side,commission_usd_per_oz_per_side,row["time"])
                elif target_hit:
                    tr=close_trade(pos,pos["target"],"target",spread_usd,slippage_usd_per_side,commission_usd_per_oz_per_side,row["time"])
                else: tr=None
            if tr is not None:
                trades.append(tr); equity*=max(0.0,1+(risk_pct/100)*tr["r_multiple"]); pos=None
        if pos is not None and day_last:
            tr=close_trade(pos,float(row["close"]),"utc_day_close",spread_usd,slippage_usd_per_side,commission_usd_per_oz_per_side,row["time"])
            trades.append(tr); equity*=max(0.0,1+(risk_pct/100)*tr["r_multiple"]); pos=None
        peak=max(peak,equity)
        if peak>0: maxdd=max(maxdd,(peak-equity)/peak)
        # Enter only after a completed signal bar, on the next bar open.
        # Skip last available bar because it cannot be simulated to an exit.
        if not was_open and pos is None and i<len(b)-1 and prev["utc_day"]==row["utc_day"]:
            atr=float(prev["atr14"]) if pd.notna(prev["atr14"]) else math.nan
            if math.isfinite(atr) and atr>0:
                dist=1.5*atr
                if bool(prev["buy_signal"]):
                    entry=float(row["open"])+spread_usd+slippage_usd_per_side
                    pos={"side":"long","entry":entry,"entry_time":row["time"],"risk_distance":dist,"stop":entry-dist,"target":entry+2*dist}
                elif bool(prev["sell_signal"]):
                    entry=float(row["open"])-slippage_usd_per_side
                    pos={"side":"short","entry":entry,"entry_time":row["time"],"risk_distance":dist,"stop":entry+dist,"target":entry-2*dist}
    rs=[float(t["r_multiple"]) for t in trades]
    gp=sum(r for r in rs if r>0); gl=abs(sum(r for r in rs if r<0))
    summary={"trades":len(rs),"wins":sum(r>0 for r in rs),"losses":sum(r<=0 for r in rs),
      "win_rate_pct":round(100*sum(r>0 for r in rs)/len(rs),2) if rs else 0.0,
      "profit_factor":round(gp/gl,3) if gl else (None if not gp else "infinite"),
      "net_r":round(sum(rs),3),"expectancy_r":round(sum(rs)/len(rs),4) if rs else 0.0,
      "max_drawdown_pct":round(maxdd*100,3),"ending_equity_pct":round((equity-1)*100,3)}
    return trades,summary

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--data-file",required=True); ap.add_argument("--spread-usd",type=float,default=.30)
    ap.add_argument("--slippage-usd-per-side",type=float,default=.05)
    ap.add_argument("--commission-usd-per-oz-per-side",type=float,default=0.0)
    ap.add_argument("--risk-pct",type=float,default=.5); ap.add_argument("--output-dir",default="backtest-results")
    a=ap.parse_args(); path=Path(a.data_file); df=load_bars(path)
    trades,summary=run_backtest(df,a.spread_usd,a.slippage_usd_per_side,a.commission_usd_per_oz_per_side,a.risk_pct)
    out=Path(a.output_dir); out.mkdir(parents=True,exist_ok=True)
    pd.DataFrame(trades).to_csv(out/"trades.csv",index=False)
    period_summary=[]
    if trades:
        tf=pd.DataFrame(trades)
        tf["entry_dt"]=pd.to_datetime(tf["entry_time"],utc=True)
        for label, keys in (("year",tf["entry_dt"].dt.strftime("%Y")),("month",tf["entry_dt"].dt.strftime("%Y-%m"))):
            for period, group in tf.groupby(keys):
                vals=group["r_multiple"].astype(float).tolist()
                wins=sum(v>0 for v in vals); gp=sum(v for v in vals if v>0); gl=abs(sum(v for v in vals if v<0))
                period_summary.append({"period_type":label,"period":period,"trades":len(vals),
                    "win_rate_pct":round(100*wins/len(vals),2),"net_r":round(sum(vals),3),
                    "profit_factor":round(gp/gl,3) if gl else (None if not gp else "infinite")})
    pd.DataFrame(period_summary).to_csv(out/"period_summary.csv",index=False)
    meta={"strategy":"XAUUSD H1 EMA9/EMA20 crossover; ATR14 stop 1.5x; target 2R",
      "data_source":"Dukascopy historical BID OHLC via dukascopy-node","data_file":str(path),"bars":len(df),
      "first_bar_utc":df["time"].iloc[0].isoformat(),"last_bar_utc":df["time"].iloc[-1].isoformat(),
      "spread_usd_full":a.spread_usd,"slippage_usd_per_side":a.slippage_usd_per_side,
      "commission_usd_per_oz_per_side":a.commission_usd_per_oz_per_side,"risk_pct_per_trade":a.risk_pct,
      "period_summary":period_summary,"execution_notes":["Confirmed H1 signal; entry at next candle open.","No overnight positions; close on last available UTC candle of day.",
      "If stop and target are both touched in one candle, stop is assumed first.","BID feed is not Exness MT5.",
      "Spread/slippage/commission are scenario assumptions, not verified historical broker costs.",
      "No missing candles are fabricated; research only, not a live signal."],"summary":summary}
    (out/"summary.json").write_text(json.dumps(meta,indent=2),encoding="utf-8")
    print(json.dumps(meta,indent=2)); print(f"Saved reports to {out}")

if __name__=="__main__": main()
