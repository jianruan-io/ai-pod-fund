import { ToolError } from '../errors.js'
import type { CryptoAsset } from '../updown.js'

const BASE = 'https://api.exchange.coinbase.com'
const PRODUCT: Record<CryptoAsset, string> = { BTC: 'BTC-USD', ETH: 'ETH-USD', SOL: 'SOL-USD', XRP: 'XRP-USD', DOGE: 'DOGE-USD', BNB: 'BNB-USD' }

export interface Candle {
  /** unix seconds at the start of the minute */
  t: number
  open: number
  close: number
}

/** Live price and one-minute candles from Coinbase's public market data (no key needed). */
export class CryptoPriceClient {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  private async get(path: string): Promise<unknown> {
    let res: Response
    try {
      res = await this.fetchFn(`${BASE}${path}`, { headers: { 'user-agent': 'ai-pod-fund' } })
    } catch {
      throw new ToolError('UPSTREAM_ERROR', 'coinbase price feed is unreachable')
    }
    if (!res.ok) throw new ToolError('UPSTREAM_ERROR', `coinbase price feed answered ${res.status}`)
    return res.json()
  }

  async spot(asset: CryptoAsset): Promise<number> {
    const j = (await this.get(`/products/${PRODUCT[asset]}/ticker`)) as { price?: string }
    const p = Number(j.price)
    if (!Number.isFinite(p) || p <= 0) throw new ToolError('UPSTREAM_ERROR', `no price for ${asset}`)
    return p
  }

  /** One-minute candles from `fromMs` to `toMs`, oldest first. */
  async candles(asset: CryptoAsset, fromMs: number, toMs: number): Promise<Candle[]> {
    const q = `granularity=60&start=${encodeURIComponent(new Date(fromMs).toISOString())}&end=${encodeURIComponent(new Date(toMs).toISOString())}`
    const rows = (await this.get(`/products/${PRODUCT[asset]}/candles?${q}`)) as number[][]
    if (!Array.isArray(rows)) throw new ToolError('UPSTREAM_ERROR', 'coinbase returned no candles')
    // each row is [time, low, high, open, close, volume], newest first
    return rows
      .map((r) => ({ t: Number(r[0]), open: Number(r[3]), close: Number(r[4]) }))
      .filter((c) => Number.isFinite(c.t) && c.open > 0 && c.close > 0)
      .sort((a, b) => a.t - b.t)
  }
}
