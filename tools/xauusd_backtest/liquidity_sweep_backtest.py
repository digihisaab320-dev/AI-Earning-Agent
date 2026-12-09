#!/usr/bin/env python3
"""Research-only XAUUSD liquidity-sweep reversal backtest on M5 Dukascopy BID bars."""
import argparse, json, math
from pathlib import Path
import pandas as pd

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

def prepare(d):
    m=d.copy()
    m["day"]=m.index.strftime("%Y-%m-%d")
    tr=pd.concat([m.high-m.low,(m.high-m.close.shift()).abs(),(m.low-m.close.shift()).abs()],axis=1).max(axis=1)
    m["atr5"]=tr.ewm(alpha=1/14,adjust=False,min_periods=14).mean()
    h1=m[["open","high","low","close"]].resample("1h",label="right",closed="left").agg({"open":"first","high":"max","low":"min","close":"last"}).dropna()
    h1["ema200"]=h1.close.ewm(span=200,adjust=False,min_periods=200).mean()
    # At M5 time t, use only the last completed H1 bar.
    m["ema200_h1"]=h1.ema200.reindex(m.index,method="ffill")
    m15=m[["open","high","low","close"]].resample("15min",label="right",closed="left").agg({"open":"first","high":"max","low":"min","close":"last"}).dropna()
    # Previous UTC day's completed range and same-day Asia (00:00-07:00 UTC).
    daily=m.resample("1D",label="left",closed="left").agg({"high":"max","low":"min"}).dropna()
    daily["pdh"]=daily.high.shift(1); daily["pdl"]=daily.low.shift(1)
    m["pdh"]=m["day"].map({idx.strftime("%Y-%m-%d"):v for idx,v in daily.pdh.items()})
    m["pdl"]=m["day"].map({idx.strftime("%Y-%m-%d"):v for idx,v in daily.pdl.items()})
    asia={}
    for day,g in m.groupby("day"):
        a=g[(g.index.hour>=0)&(g.index.hour<7)]
        if len(a): asia[day]=(float(a.high.max()),float(a.low.min()))
    m["asia_high"]=m["day"].map({k:v[0] for k,v in asia.items()})
    m["asia_low"]=m["day"].map({k:v[1] for k,v in asia.items()})
    return m,m15

def candidates(m,m15):
    out=[]
    # Only completed M15 bars during London 07:00-10:00 UTC.
    for t,r in m15.iterrows():
        if not (7<=t.hour<10): continue
        day=t.strftime("%Y-%m-%d")
        hist=m[m.index<t]
        if hist.empty: continue
        # Values known by this M15 close; levels are previous day and Asia range.
        row=hist.iloc[-1]
        levels=[("PDH","short",row.pdh),("PDL","long",row.pdl),("ASIA_HIGH","short",row.asia_high),("ASIA_LOW","long",row.asia_low)]
        for source,side,level in levels:
            if pd.isna(level): continue
            swept=(r.high>level and r.close<level) if side=="short" else (r.low<level and r.close>level)
            if not swept: continue
            # A sweep is valid only when candle body closes back inside the reference level.
            out.append({"time":t,"day":day,"source":source,"side":side,"level":float(level),
                        "sweep_extreme":float(r.high if side=="short" else r.low)})
    # Avoid repeated signals from the same level on the same day; keep first.
    seen=set(); unique=[]
    for c in out:
        k=(c["day"],c["source"],c["side"])
        if k not in seen: seen.add(k); unique.append(c)
    return unique

def find_setup(m,c,ema_filter):
    # M5 MSS within 12 bars after M15 rejection, then a fresh 3-candle FVG.
    start=m.index.searchsorted(c["time"],side="left")
    end=min(start+14,len(m))
    for i in range(start+2,end):
        r=m.iloc[i]
        if r.name.strftime("%Y-%m-%d")!=c["day"] or not (7<=r.name.hour<10): break
        if ema_filter:
            e=r.ema200_h1
            if pd.isna(e) or (c["side"]=="long" and r.close<e) or (c["side"]=="short" and r.close>e): continue
        prev=m.iloc[i-3:i]
        # MSS: close breaks the prior three completed M5 bars' structure.
        mss=(r.close>prev.high.max()) if c["side"]=="long" else (r.close<prev.low.min())
        if not mss: continue
        # FVG on MSS candle: bullish low above high two bars back; bearish high below low two bars back.
        two=m.iloc[i-2]
        if c["side"]=="long" and r.low>two.high:
            lo=float(two.high); hi=float(r.low)
        elif c["side"]=="short" and r.high<two.low:
            lo=float(r.high); hi=float(two.low)
        else: continue
        mid=(lo+hi)/2
        # Limit order at FVG midpoint, valid for next 12 bars, London session only.
        for j in range(i+1,min(i+13,len(m))):
            q=m.iloc[j]
            if q.name.strftime("%Y-%m-%d")!=c["day"] or not (7<=q.name.hour<10): break
            if q.low<=mid<=q.high:
                atr=float(q.atr5)
                if not math.isfinite(atr) or atr<=0: return None
                stop=c["sweep_extreme"]+(0.1*atr if c["side"]=="short" else -0.1*atr)
                risk=abs(mid-stop)
                if risk<=0: return None
                return {"entry_time":q.name,"entry":mid,"stop":stop,"risk":risk,"source":c["source"],"side":c["side"],
                        "sweep_time":c["time"],"sweep_extreme":c["sweep_extreme"],"ema_filter":ema_filter}
    return None

def simulate(m,s,rr,spread,slip):
    i=m.index.searchsorted(s["entry_time"])
    for j in range(i+1,len(m)):
        r=m.iloc[j]
        if r.name.strftime("%Y-%m-%d")!=s["entry_time"].strftime("%Y-%m-%d"): break
        if s["side"]=="long":
            sh=r.low<=s["stop"]; th=r.high>=s["entry"]+rr*s["risk"]
        else:
            sh=r.high>=s["stop"]; th=r.low<=s["entry"]-rr*s["risk"]
        if sh or th:
            # Conservative same-bar ordering: stop first. Costs deducted as price units per round trip.
            gross=(-s["risk"] if sh else rr*s["risk"])
            cost=spread+2*slip
            net=gross-cost
            return {"entry_time":s["entry_time"].isoformat(),"side":s["side"],"source":s["source"],
                    "entry":round(s["entry"],5),"stop":round(s["stop"],5),"rr_target":rr,
                    "exit_reason":"stop" if sh else "target","r_multiple":round(net/s["risk"],5),
                    "gross_r":round(gross/s["risk"],5),"cost_usd":cost}
    return None

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--data-file",required=True); p.add_argument("--spread-usd",type=float,default=.30)
    p.add_argument("--slippage-usd-per-side",type=float,default=.05); p.add_argument("--output-dir",default="liquidity-sweep-results")
    a=p.parse_args()
    if a.spread_usd<0 or a.slippage_usd_per_side<0: raise ValueError("Costs cannot be negative")
    raw=load_data(Path(a.data_file)); m,m15=prepare(raw); cs=candidates(m,m15)
    trades=[]; summaries=[]
    for filt in [False,True]:
      for rr in [2.0,2.5]:
       for source in ["PDH","PDL","ASIA_HIGH","ASIA_LOW"]:
        for side in ["long","short"]:
         subset=[c for c in cs if c["source"]==source and c["side"]==side]
         results=[]
         for c in subset:
            s=find_setup(m,c,filt)
            if s:
                t=simulate(m,s,rr,a.spread_usd,a.slippage_usd_per_side)
                if t: results.append(t)
         rs=[x["r_multiple"] for x in results]; wins=sum(x>0 for x in rs)
         gp=sum(x for x in rs if x>0); gl=abs(sum(x for x in rs if x<0))
         label={"ema200_filter":"ON" if filt else "OFF","target_R":rr,"liquidity":source,"side":side}
         summaries.append({**label,"setups":len(subset),"trades":len(rs),"wins":wins,
             "win_rate_pct":round(100*wins/len(rs),2) if rs else 0,
             "profit_factor":round(gp/gl,3) if gl else None,"net_R":round(sum(rs),3),
             "expectancy_R":round(sum(rs)/len(rs),4) if rs else 0})
         for x in results: trades.append({**label,**x})
    out=Path(a.output_dir); out.mkdir(parents=True,exist_ok=True)
    pd.DataFrame(trades).to_csv(out/"trades.csv",index=False)
    pd.DataFrame(summaries).to_csv(out/"comparison.csv",index=False)
    meta={"strategy":"PDH/PDL or Asia 00:00-07:00 UTC liquidity sweep; M15 close back inside; M5 3-bar MSS; M5 FVG midpoint retrace; London 07:00-10:00 UTC",
          "data_source":"Dukascopy XAUUSD M5 BID OHLC","bars":len(raw),"first_bar_utc":raw.index[0].isoformat(),
          "last_bar_utc":raw.index[-1].isoformat(),"spread_usd_full":a.spread_usd,
          "slippage_usd_per_side":a.slippage_usd_per_side,"commission":"not included; Dukascopy public data is not broker-specific",
          "sweep_candidates":len(cs),"comparisons":summaries,
          "limitations":["M5 BID candles, not Exness MT5 bid/ask ticks.","Fixed spread/slippage are scenario assumptions, not verified historical costs.",
          "MSS is defined as close beyond previous 3 M5 bars; FVG is 3-candle imbalance; entry is midpoint limit.",
          "Only first daily sweep per level is tested. No look-ahead: only completed candles are used.",
          "If stop and target are both touched in a candle, stop is assumed first.","Research only, not a live trading signal."]}
    (out/"summary.json").write_text(json.dumps(meta,indent=2))
    print(json.dumps(meta,indent=2))
if __name__=="__main__": main()
