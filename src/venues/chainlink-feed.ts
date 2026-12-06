import { createSecureClient, forkEnvironmentConfig } from '@polymarket/client'
import { privateKey } from '@polymarket/client/viem'
import type { PolymarketLiveSettings } from './polymarket-live.js'
import type { CryptoAsset } from '../updown.js'

/**
 * Chainlink prices as Polymarket serves them (free, through the same login the fund already uses).
 * Polymarket settles each Up/Down market on Chainlink's 60-second time-weighted price, end of window against start,
 * so the start price and the live price should come from that source, not from an exchange.
 */
export interface ChainlinkFeed {
  /** latest raw Chainlink price, or undefined when none is fresh */
  spot(asset: CryptoAsset): number | undefined
  /** the 60-second time-weighted price at (or just before) a moment: the number the market's start line is set from */
  twapAt(asset: CryptoAsset, atMs: number): number | undefined
  /** wait (up to timeoutMs) for the first fresh price of a coin: a freshly started server has no price for a few seconds */
  ready?(asset: CryptoAsset, timeoutMs: number): Promise<void>
  close(): void
}

/**
 * Polymarket's own start line for a 15-minute window ("price to beat"): the Chainlink price the market is settled against.
 * It is published on the event as soon as the window opens, so a server that just started can still know it.
 */
export async function fetchPriceToBeat(asset: CryptoAsset, startMs: number, fetchFn: typeof fetch = fetch): Promise<number | undefined> {
  try {
    const slug = `${asset.toLowerCase()}-updown-15m-${Math.round(startMs / 1000)}`
    const res = await fetchFn(`https://gamma-api.polymarket.com/events?slug=${slug}&_=${Date.now()}`)
    if (!res.ok) return undefined
    const body = (await res.json()) as Array<{ eventMetadata?: { priceToBeat?: number } }>
    const v = body?.[0]?.eventMetadata?.priceToBeat
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined
  } catch {
    return undefined
  }
}

type Point = { t: number; v: number }
const SYMBOL: Partial<Record<CryptoAsset, string>> = { BTC: 'btcusd', ETH: 'ethusd', SOL: 'solusd', XRP: 'xrpusd' }
const KEEP_MS = 40 * 60_000
const FRESH_MS = 15_000

const hexKey = (raw: string) => `0x${raw.trim().replace(/^["']|["']$/g, '').replace(/^0x/i, '')}` as `0x${string}`

/** Keeps a rolling buffer of one-second Chainlink prices, so the price at the start of a window that opened minutes ago is known. */
export function startChainlinkFeed(settings: PolymarketLiveSettings, assets: CryptoAsset[] = ['BTC', 'ETH', 'SOL', 'XRP'], log: (m: string) => void = () => {}): ChainlinkFeed {
  const spots = new Map<string, Point[]>()
  const twaps = new Map<string, Point[]>()
  let closed = false
  const symbols = assets.map((a) => SYMBOL[a]).filter((s): s is string => !!s)
  const push = (m: Map<string, Point[]>, sym: string, pts: Point[]) => {
    const arr = m.get(sym) ?? []
    for (const p of pts) if (Number.isFinite(p.t) && Number.isFinite(p.v) && p.v > 0 && (arr.length === 0 || p.t > arr[arr.length - 1]!.t)) arr.push(p)
    const cutoff = Date.now() - KEEP_MS
    while (arr.length && arr[0]!.t < cutoff) arr.shift()
    m.set(sym, arr)
  }
  const run = async () => {
    while (!closed) {
      try {
        const client = await createSecureClient({
          wallet: settings.walletAddress.trim() as `0x${string}`,
          signer: privateKey(hexKey(settings.privateKey)),
          environment: forkEnvironmentConfig({ name: 'production-rpc', rpc: process.env.POLYGON_RPC_URL ?? 'https://polygon-bor-rpc.publicnode.com' }),
        })
        const handle = await client.subscribe([
          { topic: 'prices.crypto', symbols } as never,
          { topic: 'prices.crypto.twap', symbols } as never,
        ])
        for await (const ev of handle as AsyncIterable<any>) {
          if (closed) break
          const target = ev.topic === 'prices.crypto.twap' ? twaps : spots
          const p = ev.payload
          if (ev.type === 'update' && p?.symbol) push(target, p.symbol, [{ t: Number(p.timestamp), v: Number(p.value) }])
          else if (p?.symbol && Array.isArray(p.data)) push(target, p.symbol, p.data.map((d: any) => ({ t: Number(d.timestamp), v: Number(d.value) })))
          else if (Array.isArray(p?.data)) {
            // a snapshot for several symbols arrives per symbol in `symbol`; fall back to the event's own symbol field
            const sym = ev.symbol ?? p.symbol
            if (sym) push(target, sym, p.data.map((d: any) => ({ t: Number(d.timestamp), v: Number(d.value) })))
          }
        }
        await handle.close()
      } catch (err) {
        log(`chainlink feed: ${(err as Error).message}; retrying in 5 s`)
      }
      if (!closed) await new Promise((r) => setTimeout(r, 5000))
    }
  }
  void run()
  const last = (arr: Point[] | undefined) => (arr && arr.length ? arr[arr.length - 1] : undefined)
  return {
    async ready(asset, timeoutMs) {
      const until = Date.now() + timeoutMs
      while (Date.now() < until) {
        const p = last(spots.get(SYMBOL[asset] ?? ''))
        if (p && Date.now() - p.t <= FRESH_MS) return
        await new Promise((r) => setTimeout(r, 200))
      }
    },
    spot(asset) {
      const p = last(spots.get(SYMBOL[asset] ?? ''))
      return p && Date.now() - p.t <= FRESH_MS ? p.v : undefined
    },
    twapAt(asset, atMs) {
      const arr = twaps.get(SYMBOL[asset] ?? '')
      if (!arr || arr.length === 0 || arr[0]!.t > atMs + 2000) return undefined
      let best: Point | undefined
      for (const p of arr) {
        if (p.t <= atMs + 1000) best = p
        else break
      }
      return best && atMs - best.t <= 5000 ? best.v : undefined
    },
    close() {
      closed = true
    },
  }
}
