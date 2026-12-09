#!/usr/bin/env python3
"""Strict out-of-sample London range breakout validation for XAUUSD."""
import argparse, json
from pathlib import Path
import pandas as pd

TZ = "Europe/London"

def load_data(path):
    d=pd.read_csv(path); need={"timestamp","open","high","low","close"}
    if not need.issubset(d.columns): raise ValueError(f"Missing columns: {sorted(need-set(d.columns))}")
    ts=pd.to_numeric(d.timestamp,errors="coerce"); unit="ms" if ts.max()>10_000_000_000 else "s"
    d["time"]=pd.to_datetime(ts,unit=unit,utc=True)
    for c in ["open","high","low","close"]: d[c]=pd.to_numeric(d[c],errors="coerce")
    d=d.dropna(subset=["time","open","high","low","close"]).sort_values("time").drop_duplicates("time").set_index("time")
    bad=(d.high<d[["open","close","low"]].max(axis=1))|(d.low>d[["open","close","high"]].min(axis=1))|(d[["open","high","low","close"]]<=0).any(axis=1)
    if bad.any(): raise ValueError(f"{bad.sum()} invalid OHLC rows")
    if len(d)<5000: raise ValueError(f"Insufficient M5 data: {len(d)} bars")
    return d

def aggregate(m,minutes):
    return m.resample(f"{minutes}min",label="right",closed="left",origin="start_day").agg({"open":"first","high":"max","low":"min","close":"last"}).dropna()

def build_ranges(m):
    local=m.tz_convert(TZ); ranges={}
    for day in sorted(set(local.index.strftime("%Y-%m-%d"))):
        g=local[local.index.strftime("%Y-%m-%d")==day]
        start=pd.Timestamp(f"{day} 07:30",tz=TZ)
        end=pd.Timestamp(f"{day} 08:30",tz=TZ)
        w=g[(g.index>=start)&(g.index<end)]
        expected=pd.date_range(start,periods=12,freq="5min")
        if len(w)!=12 or not w.index.equals(expected): continue
        ranges[day]={"high":float(w.high.max()),"low":float(w.low.min())}
    return ranges

def backtest(tf,bars,ranges,spread,slippage):
    trades=[]; used=set(); local_index=bars.index.tz_convert(TZ)
    for i,(_,signal) in enumerate(bars.iterrows()):
        st=local_index[i]; day=st.strftime("%Y-%m-%d"); rg=ranges.get(day)
        if not rg or day in used or (st.hour,st.minute)<(8,30): continue
        side="BUY" if signal.close>rg["high"] else ("SELL" if signal.close<rg["low"] else None)
        if side is None or i+1>=len(bars): continue
        entry_bar=bars.iloc[i+1]; et=bars.index[i+1].tz_convert(TZ)
        if et.strftime("%Y-%m-%d")!=day: continue
        entry=float(entry_bar.open); stop=rg["low"] if side=="BUY" else rg["high"]; risk=abs(entry-stop)
        if risk<=0: used.add(day); continue
        target=entry+2*risk if side=="BUY" else entry-2*risk
        reason="EOD"; gross=0.0; xt=None; last=i+1
        for j in range(i+1,len(bars)):
            t=local_index[j]
            if t.strftime("%Y-%m-%d")!=day: break
            last=j; q=bars.iloc[j]
            sh=q.low<=stop if side=="BUY" else q.high>=stop
            th=q.high>=target if side=="BUY" else q.low<=target
            if sh or th:
                reason="SL" if sh else "TP"; gross=-1.0 if sh else 2.0; xt=bars.index[j].isoformat(); break
        if reason=="EOD":
            close=float(bars.iloc[last].close); gross=(close-entry)/risk if side=="BUY" else (entry-close)/risk
            xt=bars.index[last].isoformat()
        cost=spread+2*slippage; net=gross-cost/risk
        trades.append({"timeframe_min":tf,"london_date":day,"side":side,"signal_close_london":st.isoformat(),
          "entry_time_london":et.isoformat(),"entry":round(entry,5),"range_high":round(rg["high"],5),
          "range_low":round(rg["low"],5),"stop":round(stop,5),"target":round(target,5),
          "exit_time_utc":xt,"exit_reason":reason,"gross_R":round(gross,5),
          "assumed_spread_usd":spread,"slippage_per_side_usd":slippage,"estimated_cost_usd":cost,"net_R":round(net,5)})
        used.add(day)
    rs=[x["net_R"] for x in trades]; wins=sum(x>0 for x in rs)
    gp=sum(x for x in rs if x>0); gl=abs(sum(x for x in rs if x<0)); total=peak=dd=0.0
    for x in rs: total+=x; peak=max(peak,total); dd=max(dd,peak-total)
    summary={"timeframe":f"M{tf}","trades":len(rs),"wins":wins,"losses":len(rs)-wins,
      "win_rate_pct":round(wins/len(rs)*100,2) if rs else 0,"profit_factor":round(gp/gl,3) if gl else None,
      "net_R":round(total,3),"expectancy_R":round(total/len(rs),4) if rs else 0,"max_drawdown_R":round(dd,3),
      "tp_count":sum(x["exit_reason"]=="TP" for x in trades),"sl_count":sum(x["exit_reason"]=="SL" for x in trades),
      "eod_count":sum(x["exit_reason"]=="EOD" for x in trades),"buy_trades":sum(x["side"]=="BUY" for x in trades),
      "sell_trades":sum(x["side"]=="SELL" for x in trades)}
    return trades,summary

def main():
    p=argparse.ArgumentParser(); p.add_argument("--data-file",required=True); p.add_argument("--output-dir",default="london-oos-results"); a=p.parse_args()
    raw=load_data(Path(a.data_file)); ranges=build_ranges(raw)
    scenarios=[(0.30,0.05,"base"),(0.50,0.10,"medium_cost"),(0.80,0.15,"high_cost")]
    all_rows=[]; all_trades=[]
    for spread,slip,label in scenarios:
        for tf in (5,15,30):
            trades,summary=backtest(tf,aggregate(raw,tf),ranges,spread,slip)
            summary.update({"scenario":label,"spread_usd":spread,"slippage_per_side_usd":slip}); all_rows.append(summary)
            for trade in trades: trade["scenario"]=label; all_trades.append(trade)
    out=Path(a.output_dir); out.mkdir(parents=True,exist_ok=True)
    pd.DataFrame(all_rows).to_csv(out/"comparison.csv",index=False); pd.DataFrame(all_trades).to_csv(out/"trades.csv",index=False)
    meta={"validation_type":"out-of-sample; independent historical year",
      "strategy":"Europe/London 07:30-08:30 local range (30 minutes before and first 30 minutes after 08:00 London open); first completed M5/M15/M30 candle close outside range; enter next timeframe candle open; SL opposite range boundary; TP 2R; max one trade per London date per timeframe; unresolved position closed at last available candle of London day.",
      "data_source":"Dukascopy XAUUSD M5 BID OHLC; M15/M30 aggregated from M5","bars_m5":len(raw),
      "first_bar_utc":raw.index[0].isoformat(),"last_bar_utc":raw.index[-1].isoformat(),"complete_range_days":len(ranges),
      "range_window_london":"07:30 inclusive to 08:30 exclusive; Europe/London timezone with automatic GMT/BST daylight-saving adjustment",
      "range_candles_required":12,"entry_fill":"next timeframe candle open",
      "scenarios":[{"name":n,"spread_usd":s,"slippage_per_side_usd":l} for s,l,n in scenarios],"commission":"not included",
      "limitations":["Dukascopy BID OHLC, not Exness historical bid/ask ticks.","Spread and slippage are fixed assumptions; actual broker costs may differ; commission excluded.",
      "M15/M30 are aggregated from M5 data.","If SL and TP are both touched in one candle, SL is assumed first.",
      "Day-end exit uses last available candle close.","One first breakout trade per London date per timeframe; no compounding or position sizing.",
      "Research only; not a live trading recommendation."],"comparisons":all_rows}
    (out/"summary.json").write_text(json.dumps(meta,indent=2)); print(json.dumps(meta,indent=2))

if __name__=="__main__": main()
