import { assetFromQuestion, windowStartIso } from '../updown.js'
import { ToolError } from '../errors.js'
import type { MarketSummary, Orderbook } from '../types.js'

const GAMMA = 'https://gamma-api.polymarket.com'
const CLOB = 'https://clob.polymarket.com'

const PAGE_SIZE = 100

/** The coin and window start of an Up/Down market, so a price-context lookup needs no guessing. */
function upDownFields(question: string, endDate: unknown): { asset?: string; window_start?: string } {
  const asset = assetFromQuestion(question)
  const start = windowStartIso(typeof endDate === 'string' ? endDate : null, question)
  return { ...(asset ? { asset } : {}), ...(start ? { window_start: start } : {}) }
}
const MAX_WINDOW_PAGES = 8

type Fetch = typeof fetch
type Raw = Record<string, any>

export class PolymarketClient {
  constructor(
    private readonly fetchFn: Fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async get(url: string, notFoundIs404 = false): Promise<unknown> {
    let res: Response
    try {
      res = await this.fetchFn(url)
    } catch (err) {
      throw new ToolError('UPSTREAM_ERROR', `polymarket request failed: ${(err as Error).message}`)
    }
    if (res.status === 404 && notFoundIs404) throw new ToolError('NOT_FOUND', 'polymarket has no order book for this token')
    if (!res.ok) throw new ToolError('UPSTREAM_ERROR', `polymarket answered ${res.status}`)
    return res.json()
  }

  async listMarkets(args: { query?: string; limit: number; endingWithinHours?: number; kind?: 'yes_no' | 'up_down'; accept?: (m: MarketSummary) => boolean }): Promise<MarketSummary[]> {
    const wantUpDown = args.kind === 'up_down'
    const hours = args.endingWithinHours
    let window: { min: number; max: number } | undefined
    let url = `${GAMMA}/markets?active=true&closed=false&order=volumeNum&ascending=false&limit=100`
    if (hours !== undefined) {
      if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw new ToolError('BAD_INPUT', 'ending_within_hours must be a whole number from 1 to 168')
      const min = this.now().getTime()
      window = { min, max: min + hours * 3_600_000 }
      url =
        `${GAMMA}/markets?active=true&closed=false&order=endDate&ascending=true&limit=100` +
        `&end_date_min=${encodeURIComponent(new Date(window.min).toISOString())}&end_date_max=${encodeURIComponent(new Date(window.max).toISOString())}`
    }
    const needle = args.query?.toLowerCase()
    const out: MarketSummary[] = []
    // Short crypto Up/Down markets crowd the soonest-ending list, so a window may need several pages to reach Yes/No markets (or the reverse).
    const pages = window ? MAX_WINDOW_PAGES : 1
    for (let page = 0; page < pages && out.length < args.limit; page++) {
      const raw = (await this.get(window ? `${url}&offset=${page * PAGE_SIZE}` : url)) as Raw[]
      if (window) raw.sort((a, b) => Date.parse(String(a.endDate)) - Date.parse(String(b.endDate)))
      for (const m of raw) {
        if (!m.enableOrderBook || !m.acceptingOrders) continue
        if (window) {
          const end = Date.parse(String(m.endDate))
          if (!Number.isFinite(end) || end < window.min || end > window.max) continue
        }
        const outcomes = JSON.parse(m.outcomes ?? '[]') as string[]
        const isYesNo = outcomes[0] === 'Yes' && outcomes[1] === 'No'
        const isUpDown = outcomes[0] === 'Up' && outcomes[1] === 'Down'
        if (outcomes.length !== 2 || (wantUpDown ? !isUpDown : !isYesNo)) continue
        if (needle && !String(m.question).toLowerCase().includes(needle)) continue
        const tokens = JSON.parse(m.clobTokenIds ?? '[]') as string[]
        const prices = JSON.parse(m.outcomePrices ?? '[]') as string[]
        const summary: MarketSummary = {
          market_id: String(m.id),
          condition_id: m.conditionId,
          question: m.question,
          end_date: m.endDate ?? null,
          volume_usd: Number(m.volumeNum ?? 0),
          liquidity_usd: Number(m.liquidityNum ?? 0),
          yes_token_id: tokens[0] as string,
          no_token_id: tokens[1] as string,
          yes_price: Number(prices[0]),
          tick_size: Number(m.orderPriceMinTickSize),
          min_order_shares: Number(m.orderMinSize),
          ...(isUpDown ? { kind: 'up_down' as const, outcome_labels: ['Up', 'Down'] as [string, string], fee_rate: Number(m.feeSchedule?.rate ?? 0), ...upDownFields(String(m.question), m.endDate) } : {}),
        }
        // the caller's own filter runs before the limit counts, so junk that ends soonest cannot crowd out the markets worth trading
        if (args.accept && !args.accept(summary)) continue
        out.push(summary)
        if (out.length >= args.limit) break
      }
      if (raw.length < PAGE_SIZE) break
    }
    return out
  }

  async getOrderbook(tokenId: string): Promise<Orderbook> {
    if (!/^\d{1,100}$/.test(tokenId)) throw new ToolError('BAD_INPUT', 'token_id must be 1 to 100 digits')
    const raw = (await this.get(`${CLOB}/book?token_id=${tokenId}`, true)) as Raw
    const level = (l: Raw) => ({ price: Number(l.price), size: Number(l.size) })
    const bids = ((raw.bids ?? []) as Raw[]).map(level).sort((a, b) => b.price - a.price)
    const asks = ((raw.asks ?? []) as Raw[]).map(level).sort((a, b) => a.price - b.price)
    const best_bid = bids[0]?.price ?? null
    const best_ask = asks[0]?.price ?? null
    return {
      token_id: tokenId,
      best_bid,
      best_ask,
      mid: best_bid !== null && best_ask !== null ? (best_bid + best_ask) / 2 : null,
      tick_size: Number(raw.tick_size),
      min_order_shares: Number(raw.min_order_size),
      bids: bids.slice(0, 10),
      asks: asks.slice(0, 10),
    }
  }

  async getMarketByToken(tokenId: string): Promise<{ market_id: string; question: string; outcome: 'Yes' | 'No'; fee_rate?: number }> {
    const raw = (await this.get(`${GAMMA}/markets?clob_token_ids=${tokenId}`)) as Raw[]
    const m = raw[0]
    if (!m) throw new ToolError('NOT_FOUND', 'no polymarket market has this token')
    const tokens = JSON.parse(m.clobTokenIds ?? '[]') as string[]
    const feeRate = Number(m.feeSchedule?.rate)
    return { market_id: String(m.id), question: m.question, outcome: tokens.indexOf(tokenId) === 1 ? 'No' : 'Yes', ...(Number.isFinite(feeRate) ? { fee_rate: feeRate } : {}) }
  }

  /** When the market for this token ends, as the venue publishes it; null when it gives none. */
  async getMarketEnd(tokenId: string): Promise<string | null> {
    const raw = (await this.get(`${GAMMA}/markets?clob_token_ids=${tokenId}`)) as Raw[]
    const end = raw[0]?.endDate
    return typeof end === 'string' && Number.isFinite(Date.parse(end)) ? end : null
  }

  async getSettlement(marketId: string): Promise<{ settled: false } | { settled: true; winning_token_id: string }> {
    // The list query hides closed markets, so ask for this one market directly.
    // Polymarket's API caches this URL for minutes after a market resolves; a changing query string returns the fresh copy.
    const m = (await this.get(`${GAMMA}/markets/${marketId}?_=${Date.now()}`)) as Raw | null
    if (!m || m.closed !== true) return { settled: false }
    const prices = JSON.parse(m.outcomePrices ?? '[]') as string[]
    const tokens = JSON.parse(m.clobTokenIds ?? '[]') as string[]
    const winner = prices.findIndex((p) => Number(p) === 1)
    const token = tokens[winner]
    return winner >= 0 && token ? { settled: true, winning_token_id: token } : { settled: false }
  }
}
