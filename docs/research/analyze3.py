import json,math,bisect,collections,sys,statistics,time,os,itertools
M=json.load(open('markets3.json')); C=json.load(open('candles3.json'))
cl={a:dict((int(t),p) for t,p in rows) for a,rows in C.items()}
COINS=['btc','eth','sol','xrp','doge']
def ncdf(x): return 0.5*(1+math.erf(x/math.sqrt(2)))
def close_at(a,T):
    t=(int(T)//60)*60-60
    for k in range(4):
        if t-60*k in cl[a]: return cl[a][t-60*k]
def closes(a,T,n=60):
    t=(int(T)//60)*60-60; out=[]
    for k in range(n):
        v=cl[a].get(t-60*(n-1-k))
        if v: out.append(v)
    return out
def sigma(cs):
    r=[math.log(cs[i]/cs[i-1]) for i in range(1,len(cs))]
    if len(r)<2: return 2e-4
    m=sum(r)/len(r); v=sum((x-m)**2 for x in r)/(len(r)-1); return max(math.sqrt(v),2e-4)
def zval(m,T):
    a=m['asset']; K=close_at(a,m['start']); S=close_at(a,T); cs=closes(a,T)
    if not K or not S or len(cs)<20: return None
    tl=max(m['end']-T,20)/60
    return math.log(S/K)/(sigma(cs)*math.sqrt(tl)), sigma(cs)
def px(m,T,stale=180):
    h=m['hist']
    if not h: return None
    i=bisect.bisect_right([t for t,_ in h],T)-1
    if i<0 or T-h[i][0]>stale: return None
    return h[i][1]
FEE={'btc':0.05,'eth':0.01,'sol':0.01,'xrp':0.01,'doge':0.01}
def pnl(p,win,coin,slip):
    pe=min(p+slip,0.99); sh=1/pe; return (sh-1 if win else -1)-sh*FEE[coin]*pe*(1-pe)
def wilson(w,n):
    if n==0: return (0,0)
    z=1.96; ph=w/n; d=1+z*z/n; c=ph+z*z/(2*n); a=z*math.sqrt(ph*(1-ph)/n+z*z/(4*n*n)); return ((c-a)/d,(c+a)/d)
starts=sorted(m['start'] for m in M); split=starts[int(len(starts)*0.6)]
print('markets',len(M),'| train windows before',time.strftime('%m-%d %H:%M',time.gmtime(split)) if False else split)

# samples: every minute with 2..10 left
samples=collections.defaultdict(list)   # coin -> list of dict
for m in M:
    for tlm in range(2,11):
        T=m['end']-tlm*60
        zv=zval(m,T)
        if not zv: continue
        p=px(m,T)
        samples[m['asset']].append(dict(m=m,T=T,tl=tlm,z=zv[0],sig=zv[1],p=p,up=m['up'],train=m['start']<split))
# fit k per coin on train
def loglik(S,k):
    ll=0
    for s in S:
        q=min(max(ncdf(k*s['z']),1e-4),1-1e-4); ll+= math.log(q) if s['up'] else math.log(1-q)
    return ll
K={}
print('\n=== 1. Coin profile and model fit (train = first 60% of the week) ===')
print('coin  windows  avg 1-min vol%  k(fit)  [k>1 means the model is too cautious]  Brier model(k=1) | model(k) | market  (test set, same samples)')
for a in COINS:
    S=[s for s in samples[a] if s['train']]
    best=max((loglik(S,k/20),k/20) for k in range(8,60))[1]; K[a]=best
    T=[s for s in samples[a] if not s['train'] and s['p'] is not None]
    def brier(f): return sum((f(s)-(1 if s['up'] else 0))**2 for s in T)/len(T)
    vol=statistics.mean(s['sig'] for s in samples[a])*100
    print(f'{a:5} {len([m for m in M if m["asset"]==a]):6d} {vol:12.3f}% {best:8.2f}   {brier(lambda s:ncdf(s["z"])):.4f} | {brier(lambda s:ncdf(best*s["z"])):.4f} | {brier(lambda s:s["p"]):.4f}')

print('\n=== 2. Market calibration by coin: buy the favorite, price 0.60-0.96, 2-10 min left (all minutes pooled, one sample per window-minute) ===')
print('coin   n     winrate  avgprice  edge(pts)  95%CI(winrate)  pnl/trade@slip1c(own fee)')
for a in COINS:
    R=[]
    for s in samples[a]:
        if s['p'] is None: continue
        fav_up=s['p']>=0.5; pf=s['p'] if fav_up else 1-s['p']
        if not (0.60<=pf<=0.96): continue
        R.append((pf,(s['up'] if fav_up else not s['up'])))
    n=len(R); w=sum(x[1] for x in R); ap=sum(x[0] for x in R)/n; lo,hi=wilson(w,n)
    print(f'{a:5} {n:6d} {w/n:8.3f} {ap:9.3f} {100*(w/n-ap):+8.1f}  {lo:.3f}-{hi:.3f}   {sum(pnl(x[0],x[1],a,0.01) for x in R)/n:+.4f}')

def run(coins,slipf,mode,thresh,which,k_on=True,offsets=(0,90)):
    """one trade per 5-min tick among the given coins; test set only if which=='test'"""
    res=[]
    for off in offsets:
        for a in coins:
            pass
        t0=min(m['start'] for m in M)+3600; t1=max(m['end'] for m in M)
        T=(t0//300+1)*300+off; held=set()
        byw=[m for m in M if m['asset'] in coins]
        while T<t1-600:
            c=[]
            for m in byw:
                if which=='test' and m['start']<split: continue
                if which=='train' and m['start']>=split: continue
                tl=m['end']-T
                if not(120<=tl<=600) or m['start']>T or m['slug'] in held: continue
                p=px(m,T); zv=zval(m,T)
                if p is None or not zv: continue
                q=ncdf((K[m['asset']] if k_on else 1.0)*zv[0])-(0 if k_on else 0.02)
                for up in (True,False):
                    price=p if up else 1-p; ch=q if up else 1-q
                    if not(0.55<=price<=0.96): continue
                    c.append((ch-price,price,ch,up,m))
            if c:
                c.sort(key=lambda x:-x[0]); sc,price,ch,up,m=c[0]
                if sc>=thresh:
                    held.add(m['slug']); res.append((price,m['up']==up,m['asset'],sc))
            T+=300
    return res
def show(label,res,slipf):
    n=len(res)
    if not n: print(f'{label:<52} no trades'); return
    pp=[pnl(p,w,a,slipf(a)) for p,w,a,_ in res]; mean=sum(pp)/n
    sd=math.sqrt(sum((x-mean)**2 for x in pp)/max(n-1,1)); w=sum(r[1] for r in res)
    print(f'{label:<52} n={n:4d} win={w/n:.3f} avgprice={sum(r[0] for r in res)/n:.3f} pnl/trade={mean:+.4f} ±{sd/math.sqrt(n):.4f} total=${sum(pp):+.1f}')
print('\n=== 3. Replay, TEST WEEK-PART ONLY (last 40%), recalibrated model, both timing offsets pooled, slippage 1c ===')
for coins in (['btc'],['eth'],['sol'],['xrp'],['doge'],['btc','eth'],['sol','xrp','doge'],COINS):
    for th,name in ((-1,'act every tick'),(0.0,'only if chance>=price'),(0.03,'only if chance>=price+3pts')):
        show('+'.join(coins)+' | '+name,run(coins,None,'score',th,'test'),lambda a:0.01)
print('\n=== 4. Same, but charging the MEASURED half-spread as slippage (from live samples) ===')
import os
SP={}
if os.path.exists('spreads.jsonl'):
    rows=[json.loads(l) for l in open('spreads.jsonl')]
    by=collections.defaultdict(list)
    for r in rows:
        if r['bid'] is not None and r['ask'] is not None and 2<=r['tl']<=10 and 0.03<=float(r['bid'])<=0.97 and 0.03<=float(r['ask'])<=0.97: by[r['coin']].append(float(r['ask'])-float(r['bid']))
    for a,v in sorted(by.items()): SP[a]=statistics.median(v); print(f'{a:5} samples={len(v):4d} median spread={statistics.median(v)*100:.1f} pts  mean={statistics.mean(v)*100:.1f}  p90={sorted(v)[int(len(v)*0.9)]*100:.1f}')
slip=lambda a:max(0.005,SP.get(a,0.02)/2)
for coins in (['btc'],['eth'],['sol'],['xrp'],['doge'],['btc','eth'],COINS):
    show('+'.join(coins)+' | act every tick, spread-cost',run(coins,None,'score',-1,'test'),slip)
    show('+'.join(coins)+' | only if chance>=price+3pts, spread-cost',run(coins,None,'score',0.03,'test'),slip)
print('\n=== 5. How independent are the coins? share of 15-min windows where two coins finished the same direction ===')
byw=collections.defaultdict(dict)
for m in M: byw[m['start']][m['asset']]=m['up']
import itertools
for a,b in itertools.combinations(COINS,2):
    both=[(d[a]==d[b]) for d in byw.values() if a in d and b in d]
    print(f'{a}-{b}: {100*sum(both)/len(both):.0f}% same direction  (n={len(both)})',end=' | ')
print()
print('\nup-rate by coin:',{a:round(sum(m['up'] for m in M if m['asset']==a)/len([m for m in M if m['asset']==a]),3) for a in COINS})
