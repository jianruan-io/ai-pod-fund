import urllib.request,json,time,concurrent.futures as cf
def get(u,retries=4):
    for i in range(retries):
        try: return json.load(urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':'r/1'}),timeout=30))
        except Exception: time.sleep(1+i)
    return None
now=int(time.time()); HOURS=168; assets=['btc','eth','sol','xrp','doge']
first=((now-HOURS*3600)//900)*900; slugs=[]
t=first
while t+900<now-300:
    for a in assets: slugs.append(f"{a}-updown-15m-{t}")
    t+=900
chunks=[slugs[i:i+40] for i in range(0,len(slugs),40)]
mk={}
def batch(c): return get('https://gamma-api.polymarket.com/markets?closed=true&limit=100&'+'&'.join('slug='+s for s in c)) or []
with cf.ThreadPoolExecutor(8) as ex:
    for res in ex.map(batch,chunks):
        for m in res: mk[m['slug']]=m
print('slugs',len(slugs),'found',len(mk),flush=True)
def hist(m):
    toks=json.loads(m['clobTokenIds']); parts=m['slug'].split('-'); start=int(parts[-1]); op=json.loads(m['outcomePrices'])
    if op[0] not in('0','1'): return None
    r=get(f"https://clob.polymarket.com/prices-history?market={toks[0]}&startTs={start-60}&endTs={start+900+120}&fidelity=1")
    return dict(slug=m['slug'],asset=parts[0],h='15m',start=start,end=start+900,up=(op[0]=='1'),hist=[(x['t'],x['p']) for x in (r or {}).get('history',[])],fee=(m.get('feeSchedule') or {}).get('rate'))
out=[]
with cf.ThreadPoolExecutor(12) as ex:
    for i,r in enumerate(ex.map(hist,list(mk.values()))):
        if r: out.append(r)
        if i%800==0: print(i,flush=True)
json.dump(out,open('markets3.json','w')); print('saved',len(out),flush=True)
prods={'btc':'BTC-USD','eth':'ETH-USD','sol':'SOL-USD','xrp':'XRP-USD','doge':'DOGE-USD'}
iso=lambda t: time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime(t))
c={}
for a,p in prods.items():
    rows=[]; s=now-3600*(HOURS+3)
    while s<now:
        e=min(s+300*60,now); r=get(f"https://api.exchange.coinbase.com/products/{p}/candles?granularity=60&start={iso(s)}&end={iso(e)}"); rows+=r or []; s=e
    c[a]=sorted({int(x[0]):float(x[4]) for x in rows}.items()); print(a,len(c[a]),flush=True)
json.dump(c,open('candles3.json','w')); print('done',flush=True)
