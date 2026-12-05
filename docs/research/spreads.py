import urllib.request,json,time
def get(u):
    try: return json.load(urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':'r/1'}),timeout=20))
    except Exception: return []
coins=['btc','eth','sol','xrp','doge','bnb','hype','zec']
out=open('spreads.jsonl','a'); end_at=time.time()+28*60
while time.time()<end_at:
    now=time.time(); cur=int(now)//900*900
    for st in (cur,cur+900):
        r=get("https://gamma-api.polymarket.com/markets?"+"&".join(f"slug={a}-updown-15m-{st}" for a in coins))
        for m in r:
            out.write(json.dumps(dict(t=now,coin=m['slug'].split('-')[0],start=st,end=st+900,tl=(st+900-now)/60,bid=m.get('bestBid'),ask=m.get('bestAsk'),liq=m.get('liquidityNum')))+'\n')
    out.flush(); time.sleep(30)
