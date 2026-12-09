#!/usr/bin/env python3
"""Tokyo 1-hour range breakout backtest for XAUUSD using Dukascopy M5 BID bars."""
import argparse, json
from pathlib import Path
import pandas as pd

TZ="Asia/Riyadh"

def load_data(path):
    d=pd.read_csv(path)
    need={"timestamp","open","high","low","close"}
    if not need.issubset(d.columns): raise ValueError(f"Missing columns: {sorted(need-set(d.columns))}")
    ts=pd.to_numeric(d.timestamp,errors="coerce")
    unit="ms" if ts.max()>10_000_000_000 else "s"
    d["time"]=pd.to_datetime(ts,unit=unit,utc=True)
    for c in ["open","high","low","close"]: d[c]=pd.to_numeric(d[c],errors="coerce")
    d=d.dropna(subset=["time","open","high","low","close"]).sort_values("time").drop_duplicates("time").set_index("time")
    bad=(d.high<d[["open","close","low"]].max(axis=1))|(d.low>d[["open","close","high"]].min(axis=1))|(d[["open","high","low","close"]]<=0).any(axis=1)
    if bad.any(): raise ValueError(f"{bad.sum()} invalid OHLC rows")
    if len(d)<5000: raise ValueError(f"Insufficient M5 data: {len(d)} bars")
    return d

def aggregate(m, minutes):
    rule=f"{minutes}min"
    return m.resample(rule, label="right", closed="left", origin="start_day").agg(
        {"open":"first","high":"max","low":"min","close":"last"}).dropna()

def build_ranges(m):
    local=m.tz_convert(TZ)
    local_dates=local.index.strftime("%Y-%m-%d")
    ranges={}
    # KSA local wall-clock range: 02:30 inclusive through 03:30 exclusive.
    for day in sorted(set(local_dates)):
        g=local[(local_dates==day)]
        window=g[(g.index.hour==2)&(g.index.minute>=30) | (g.index.hour==3)&(g.index.minute<30)]
        if len(window)<11:  # expect 12 complete M5 candles
            continue
        ranges[day]={"high":float(window.high.max()),"low":float(window.low.min()),"bars":int(len(window))}
    return ranges

def backtest(tf, bars, ranges, spread, slippage):
    local=bars.tz_convert(TZ)
    trades=[]; used=set()
    # Resampled index is candle close time; only fully closed candles after 03:30 KSA.
    for i,(utc,r) in enumerate(bars.iterrows()):
        lt=utc.tz_convert(TZ); day=lt.strftime("%Y-%m-%d")
        rg=ranges.get(day)
        if not rg or day in used: continue
        if (lt.hour,lt.minute)<(3,30): continue
        side=None
        if r.close>rg["high"]: side="BUY"
        elif r.close<rg["low"]: side="SELL"
        if side is None: continue
        entry=float(r.close)
        stop=rg["low"] if side=="BUY" else rg["high"]
        risk=abs(entry-stop)
        if risk<=0: used.add(day); continue
        target=entry+2*risk if side=="BUY" else entry-2*risk
        exit_reason="EOD"; gross_r=0.0; exit_time=None
        # Evaluate subsequent completed timeframe candles through the KSA calendar day.
        for j in range(i+1,len(bars)):
            t2=bars.index[j]; l2=t2.tz_convert(TZ)
            if l2.strftime("%Y-%m-%d")!=day: break
            q=bars.iloc[j]
            sh=(q.low<=stop) if side=="BUY" else (q.high>=stop)
            th=(q.high>=target) if side=="BUY" else (q.low<=target)
            if sh or th:
                # Conservative when SL and TP are both touched in one candle.
                exit_reason="SL" if sh else "TP"
                gross_r=-1.0 if sh else 2.0
                exit_time=t2.isoformat()
                break
        # If neither target nor stop was reached, close at final available candle of the KSA day.
        if exit_reason=="EOD":
            same=[k for k in range(i+1,len(bars)) if bars.index[k].tz_convert(TZ).strftime("%Y-%m-%d")==day]
            if same:
                k=same[-1]; close=float(bars.iloc[k].close); exit_time=bars.index[k].isoformat()
                gross_r=((close-entry)/risk) if side=="BUY" else ((entry-close)/risk)
            else:
                gross_r=0.0; exit_time=utc.isoformat()
        cost=spread+2*slippage
        net_r=gross_r-cost/risk
        trades.append({"timeframe_min":tf,"ksa_date":day,"signal_close_ksa":lt.isoformat(),
            "side":side,"range_high":round(rg["high"],5),"range_low":round(rg["low"],5),
            "entry":round(entry,5),"stop":round(stop,5),"target":round(target,5),
            "exit_time_utc":exit_time,"exit_reason":exit_reason,"gross_R":round(gross_r,5),
            "cost_usd":cost,"net_R":round(net_r,5)})
        used.add(day)
    rs=[x["net_R"] for x in trades]
    wins=sum(x>0 for x in rs); gp=sum(x for x in rs if x>0); gl=abs(sum(x for x in rs if x<0))
    equity=[]; peak=0.0; dd=0.0; total=0.0
    for x in rs:
        total+=x; peak=max(peak,total); dd=max(dd,peak-total)
    summary={"timeframe":f"M{tf}","trades":len(rs),"wins":wins,"losses":len(rs)-wins,
        "win_rate_pct":round(wins/len(rs)*100,2) if rs else 0,
        "profit_factor":round(gp/gl,3) if gl else None,"net_R":round(total,3),
        "expectancy_R":round(total/len(rs),4) if rs else 0,"max_drawdown_R":round(dd,3),
        "tp_count":sum(x["exit_reason"]=="TP" for x in trades),
        "sl_count":sum(x["exit_reason"]=="SL" for x in trades),
        "eod_count":sum(x["exit_reason"]=="EOD" for x in trades)}
    return trades,summary

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--data-file",required=True); p.add_argument("--spread-usd",type=float,default=.30)
    p.add_argument("--slippage-usd-per-side",type=float,default=.05); p.add_argument("--output-dir",default="tokyo-range-results")
    a=p.parse_args()
    if a.spread_usd<0 or a.slippage_usd_per_side<0: raise ValueError("Costs cannot be negative")
    raw=load_data(Path(a.data_file)); ranges=build_ranges(raw)
    all_trades=[]; summaries=[]
    for tf in (5,15,30):
        bars=aggregate(raw,tf)
        trades,summary=backtest(tf,bars,ranges,a.spread_usd,a.slippage_usd_per_side)
        all_trades.extend(trades); summaries.append(summary)
    out=Path(a.output_dir); out.mkdir(parents=True,exist_ok=True)
    pd.DataFrame(all_trades).to_csv(out/"trades.csv",index=False)
    pd.DataFrame(summaries).to_csv(out/"comparison.csv",index=False)
    meta={"strategy":"KSA 02:30-03:30 range; after 03:30 KSA, first completed M5/M15/M30 candle close outside range enters in breakout direction; SL opposite range boundary; TP 2R; one trade per KSA date and timeframe; unresolved position closed at KSA day end.",
        "data_source":"Dukascopy XAUUSD M5 BID OHLC; M15/M30 aggregated from M5",
        "bars_m5":len(raw),"first_bar_utc":raw.index[0].isoformat(),"last_bar_utc":raw.index[-1].isoformat(),
        "range_days":len(ranges),"range_window_ksa":"02:30 inclusive to 03:30 exclusive",
        "range_candle_count_expected":12,"spread_usd_full":a.spread_usd,
        "slippage_usd_per_side":a.slippage_usd_per_side,"commission":"not included",
        "comparisons":summaries,
        "limitations":["Dukascopy BID OHLC, not Exness historical bid/ask ticks.",
        "Fixed spread and slippage are assumptions, not verified historical costs; commission excluded.",
        "M15/M30 candles are aggregated from M5 data; all signals use completed candles only.",
        "If SL and TP are both touched in the same candle, SL is assumed first.",
        "A position still open at KSA day end is closed at the last available candle close.",
        "One first breakout trade per KSA date per timeframe; no compounding or position sizing.",
        "Research only; not a live trading recommendation."]}
    (out/"summary.json").write_text(json.dumps(meta,indent=2))
    print(json.dumps(meta,indent=2))
if __name__=="__main__": main()
