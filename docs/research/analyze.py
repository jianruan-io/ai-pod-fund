import json,math,bisect,collections,sys
M=json.load(open('markets2.json')); C=json.load(open('candles.json'))
cl={a:dict((int(t),p) for t,p in rows) for a,rows in C.items()}
ts={a:sorted(cl[a]) for a in cl}
def close_at(a,T):  # close of the 1-min candle that ended at or before T
    t=(int(T)//60)*60-60
    for k in range(0,4):
        if t-60*k in cl[a]: return cl[a][t-60*k]
    return None
def closes(a,T,n=60):
    t=(int(T)//60)*60-60; out=[]
    for k in range(n):
        v=cl[a].get(t-60*(n-1-k))
        if v: out.append(v)
    return out
def ncdf(x): return 0.5*(1+math.erf(x/math.sqrt(2)))
def sigma(cs):
    r=[math.log(cs[i]/cs[i-1]) for i in range(1,len(cs))]
    if len(r)<2: return 2e-4
    m=sum(r)/len(r); v=sum((x-m)**2 for x in r)/(len(r)-1); return max(math.sqrt(v),2e-4)
def model_up(a,start,T,end):
    K=close_at(a,start); S=close_at(a,T); cs=closes(a,T)
    if not K or not S or len(cs)<20: return None
    sg=sigma(cs); tl=max(end-T,20)/60
    return min(max(ncdf(math.log(S/K)/(sg*math.sqrt(tl))),0.001),0.999)
def px(m,T,stale=180):
    h=m['hist']; 
    if not h: return None
    i=bisect.bisect_right([t for t,_ in h],T)-1
    if i<0 or T-h[i][0]>stale: return None
    return h[i][1]
FEE=float(sys.argv[1]) if len(sys.argv)>1 else 0.01
SLIP=0.01
def pnl(p,win):
    pe=min(p+SLIP,0.99); sh=1/pe; fee=sh*FEE*p*(1-p)
    return (sh-1 if win else -1)-fee
def wilson(w,n):
    if n==0: return (0,0)
    z=1.96; ph=w/n; d=1+z*z/n; c=ph+z*z/(2*n); a=z*math.sqrt(ph*(1-ph)/n+z*z/(4*n*n))
    return ((c-a)/d,(c+a)/d)
print('markets',len(M),collections.Counter(m['h'] for m in M))

# A. market calibration of the FAVORITE by horizon x time-left x price bucket
print('\n=== A. Is the market itself mispriced? buy the market favorite at tl minutes before end (fee %.3f, slip %.2f) ==='%(FEE,SLIP))
rows=collections.defaultdict(list)
for m in M:
    for tl in (2,3,5,8):
        if tl*60>=(m['end']-m['start']): continue
        T=m['end']-tl*60; p=px(m,T)
        if p is None: continue
        fav_up=p>=0.5; pf=p if fav_up else 1-p
        win=(m['up'] if fav_up else not m['up'])
        rows[(m['h'],tl)].append((pf,win))
print('horizon tl | n  winrate  avgprice  edge(win-price) | 95%CI winrate | pnl/trade')
for k in sorted(rows):
    r=rows[k]; n=len(r); w=sum(x[1] for x in r); ap=sum(x[0] for x in r)/n
    lo,hi=wilson(w,n); pp=sum(pnl(x[0],x[1]) for x in r)/n
    print(f'{k[0]:>4} {k[1]}m | {n:5d} {w/n:6.3f} {ap:8.3f} {w/n-ap:+8.3f} | {lo:.3f}-{hi:.3f} | {pp:+.4f}')
# favorite only where price in 0.80-0.96
print('\n--- same, only when the favorite costs 0.80-0.96 ---')
for k in sorted(rows):
    r=[x for x in rows[k] if 0.80<=x[0]<=0.96]; n=len(r)
    if n<20: continue
    w=sum(x[1] for x in r); ap=sum(x[0] for x in r)/n; pp=sum(pnl(x[0],x[1]) for x in r)/n
    print(f'{k[0]:>4} {k[1]}m | {n:5d} {w/n:6.3f} {ap:8.3f} {w/n-ap:+8.3f} | pnl/trade {pp:+.4f}')

# B. our model calibration (independent of market price)
print('\n=== B. Our model: stated chance vs what happened ===')
cal=collections.defaultdict(list)
for m in M:
    for tl in (3,8):
        if tl*60>=(m['end']-m['start']): continue
        T=m['end']-tl*60; q=model_up(m['asset'],m['start'],T,m['end'])
        if q is None: continue
        fav_up=q>=0.5; qf=q if fav_up else 1-q; win=(m['up'] if fav_up else not m['up'])
        b=min(int(qf*10),9)/10
        cal[(m['h'],tl,b)].append((qf,win))
for k in sorted(cal):
    r=cal[k]
    if len(r)<30: continue
    print(f'{k[0]:>4} {k[1]}m left model {k[2]:.1f}-{k[2]+.1:.1f}: n={len(r):4d} said {sum(x[0] for x in r)/len(r):.3f} actual {sum(x[1] for x in r)/len(r):.3f}')

# C. replay Sherlock's rule at cron ticks
print('\n=== C. Replay of the rule: every 5 min (+latency), one $1 trade on the best (model chance - price), 2-10 min left ===')
def replay(allowed,offset,rule='score',minz=0.0,label=''):
    t0=min(m['start'] for m in M)+3600; t1=max(m['end'] for m in M)
    byw=collections.defaultdict(list)
    for m in M:
        if m['h'] in allowed: byw[m['h']].append(m)
    T=(t0//300+1)*300+offset; trades=[]; held=set()
    allm=[m for h in allowed for m in byw[h]]
    while T<t1-600:
        cands=[]
        for m in allm:
            tl=m['end']-T
            if not (120<=tl<=600) or m['start']>T or m['slug'] in held: continue
            p=px(m,T); q=model_up(m['asset'],m['start'],T,m['end'])
            if p is None or q is None: continue
            for up in (True,False):
                price=p if up else 1-p; ch=(q if up else 1-q)-0.02
                if not (0.55<=price<=0.96): continue
                cands.append((ch-price if rule=='score' else ch,ch,price,up,m))
        if cands:
            cands.sort(key=lambda x:-x[0]); s,ch,price,up,m=cands[0]
            if rule=='edge3' and ch-price<0.03: T+=300; continue
            held.add(m['slug']); win=(m['up']==up)
            trades.append((price,ch,win,m['h'],(m['end']-T)/60))
        T+=300
    n=len(trades)
    if n==0: print(label,'no trades'); return
    w=sum(t[2] for t in trades); pp=[pnl(t[0],t[2]) for t in trades]; mean=sum(pp)/n
    sd=math.sqrt(sum((x-mean)**2 for x in pp)/max(n-1,1)); lo,hi=wilson(w,n)
    print(f'{label:<46} n={n:4d} win={w/n:.3f} (CI {lo:.2f}-{hi:.2f}) avgprice={sum(t[0] for t in trades)/n:.3f} avgmodel={sum(t[1] for t in trades)/n:.3f} pnl/trade={mean:+.4f} ±{sd/math.sqrt(n):.4f} total=${sum(pp):+.2f}')
for off in (0,90):
    print(f'--- agent reads the market {off}s after each 5-minute mark ---')
    for allowed,name in ((['5m'],'5-minute only'),(['15m'],'15-minute only'),(['5m','15m'],'5 + 15 minute'),(['1h'],'1-hour only (last 10 min)'),(['5m','15m','1h'],'all windows')):
        replay(allowed,off,'score',label=name+' | best chance-minus-price')
    replay(['5m','15m'],off,'chance',label='5 + 15 | highest chance only')
    replay(['5m','15m'],off,'edge3',label='5 + 15 | only if chance beats price by 3pts')
