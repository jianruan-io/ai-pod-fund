import urllib.request,json,time,concurrent.futures as cf
def get(u,retries=4):
    for i in range(retries):
        try: return json.load(urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':'research/1.0'}),timeout=30))
        except Exception: time.sleep(1+i)
    return None
now=int(time.time()); HOURS=72
assets=['btc','eth','sol','xrp','doge']
slugs=[]
for h,mins in (('5m',5),('15m',15),('1h',60)):
    step=mins*60
    first=((now-HOURS*3600)//step)*step
    t=first
    while t+step<now-300:
        for a in assets: slugs.append((a,h,t,mins))
        t+=step
print('slugs',len(slugs),flush=True)
def batch(chunk):
    q='&'.join('slug=%s-updown-%s-%d'%(a,h,t) for a,h,t,_ in chunk)
    return get('https://gamma-api.polymarket.com/markets?closed=true&limit=100&'+q) or []
chunks=[slugs[i:i+40] for i in range(0,len(slugs),40)]
mk={}
with cf.ThreadPoolExecutor(8) as ex:
    for res in ex.map(batch,chunks):
        for m in res: mk[m['slug']]=m
print('found',len(mk),flush=True)
def hist(m):
    toks=json.loads(m['clobTokenIds']); parts=m['slug'].split('-'); h=parts[2]; start=int(parts[-1]); mins={'5m':5,'15m':15,'1h':60}[h]
    op=json.loads(m['outcomePrices'])
    if op[0] not in ('0','1'): return None
    r=get(f"https://clob.polymarket.com/prices-history?market={toks[0]}&startTs={start-60}&endTs={start+mins*60+120}&fidelity=1")
    return dict(slug=m['slug'],asset=parts[0],h=h,start=start,end=start+mins*60,up=(op[0]=='1'),hist=[(x['t'],x['p']) for x in (r or {}).get('history',[])])
out=[]
with cf.ThreadPoolExecutor(12) as ex:
    for i,r in enumerate(ex.map(hist,list(mk.values()))):
        if r: out.append(r)
        if i%1000==0: print(i,flush=True)
json.dump(out,open('markets2.json','w'))
print('saved',len(out),flush=True)
