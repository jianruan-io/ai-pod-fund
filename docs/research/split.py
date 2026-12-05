import json,sys
exec(open('analyze.py').read().split("print('markets'")[0])
import collections,math
allM=sorted(M,key=lambda m:m['start']); mid=allM[len(allM)//2]['start']
def run(sub,allowed,offset,rule):
    global M
    old=M; 
    res=[]
    # reuse replay logic quickly
    t0=min(m['start'] for m in sub)+3600; t1=max(m['end'] for m in sub)
    allm=[m for m in sub if m['h'] in allowed]; T=(t0//300+1)*300+offset; held=set(); tr=[]
    while T<t1-600:
        c=[]
        for m in allm:
            tl=m['end']-T
            if not(120<=tl<=600) or m['start']>T or m['slug'] in held: continue
            p=px(m,T); q=model_up(m['asset'],m['start'],T,m['end'])
            if p is None or q is None: continue
            for up in (True,False):
                price=p if up else 1-p; ch=(q if up else 1-q)-0.02
                if 0.55<=price<=0.96: c.append((ch-price,ch,price,up,m))
        if c:
            c.sort(key=lambda x:-x[0]); s,ch,price,up,m=c[0]
            if rule=='edge3' and s<0.03: T+=300; continue
            held.add(m['slug']); tr.append((price,m['up']==up,m['asset']))
        T+=300
    return tr
def show(label,tr):
    n=len(tr)
    if not n: print(label,'none'); return
    pp=[pnl(p,w) for p,w,_ in tr]; mean=sum(pp)/n; sd=math.sqrt(sum((x-mean)**2 for x in pp)/max(n-1,1))
    print(f'{label:<44} n={n:4d} win={sum(w for _,w,_ in tr)/n:.3f} pnl/trade={mean:+.4f} ±{sd/math.sqrt(n):.4f}')
for off in (0,90):
  for rule in ('score','edge3'):
    for al in (['15m'],['5m','15m']):
        a=[m for m in M if m['start']<mid]; b=[m for m in M if m['start']>=mid]
        show(f'{"+".join(al)} {rule} off{off} FIRST half',run(a,al,off,rule))
        show(f'{"+".join(al)} {rule} off{off} SECOND half',run(b,al,off,rule))
tr=run(M,['5m','15m'],90,'score'); by=collections.defaultdict(list)
for t in tr: by[t[2]].append(t)
print('--- by coin (5+15, best score, +90s) ---')
for a,v in sorted(by.items()): show(a,v)
# market regime: did the coins mostly fall in this period?
for a in ('btc','eth','sol'):
    s=sorted(cl[a]); print(a,'start',round(cl[a][s[0]],2),'end',round(cl[a][s[-1]],2))
