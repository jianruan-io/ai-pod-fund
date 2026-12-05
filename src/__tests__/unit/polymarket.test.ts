import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { PolymarketClient } from '../../venues/polymarket.js'
import { ToolError } from '../../errors.js'

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../__fixtures__/${name}`, import.meta.url), 'utf8'))
const markets = fixture('gamma-markets.json') as Array<Record<string, any>>
const book = fixture('clob-book.json') as { bids: Array<{ price: string; size: string }>; asks: Array<{ price: string; size: string }> }
const resolved = fixture('gamma-resolved.json') as Array<Record<string, any>>
const tokenId = readFileSync(new URL('../__fixtures__/token.txt', import.meta.url), 'utf8').trim()

function fakeFetch(routes: Array<[string, unknown, number?]>) {
  const calls: string[] = []
  const fn = async (url: string) => {
    calls.push(url)
    const hit = routes.find(([part]) => url.includes(part))
    if (!hit) return new Response('not found', { status: 404 })
    return new Response(JSON.stringify(hit[1]), { status: hit[2] ?? 200 })
  }
  return { fn: fn as unknown as typeof fetch, calls }
}

describe('PolymarketClient', () => {
  describe('listMarkets', () => {
    it('parses JSON-text fields into real values', async () => {
      const { fn, calls } = fakeFetch([['gamma-api.polymarket.com/markets', markets]])
      const result = await new PolymarketClient(fn).listMarkets({ limit: 10 })
      const first = result[0]!
      expect(first.yes_token_id).toBe(JSON.parse(markets[0]!.clobTokenIds)[0])
      expect(first.no_token_id).toBe(JSON.parse(markets[0]!.clobTokenIds)[1])
      expect(first.yes_price).toBe(Number(JSON.parse(markets[0]!.outcomePrices)[0]))
      expect(first.market_id).toBe(String(markets[0]!.id))
      expect(calls[0]).toContain('active=true')
      expect(calls[0]).toContain('closed=false')
      expect(calls[0]).toContain('order=volumeNum')
    })

    it('keeps only order-book markets that accept orders with outcomes exactly Yes and No', async () => {
      const bad = [
        { ...markets[0], id: 'x1', enableOrderBook: false },
        { ...markets[0], id: 'x2', acceptingOrders: false },
        { ...markets[0], id: 'x3', outcomes: JSON.stringify(['Up', 'Down']) },
        markets[1],
      ]
      const { fn } = fakeFetch([['gamma-api.polymarket.com/markets', bad]])
      const result = await new PolymarketClient(fn).listMarkets({ limit: 10 })
      expect(result.map((m) => m.market_id)).toEqual([String(markets[1]!.id)])
    })

    it('lists short crypto Up/Down markets only when asked, with first outcome as the yes_* side and the fee rate', async () => {
      const upDown = { ...markets[0], id: 'ud1', question: 'Bitcoin Up or Down - 5 minutes', outcomes: JSON.stringify(['Up', 'Down']), feeSchedule: { rate: 0.05 } }
      const { fn } = fakeFetch([['gamma-api.polymarket.com/markets', [upDown, markets[1]]]])
      const result = await new PolymarketClient(fn).listMarkets({ limit: 10, kind: 'up_down' })
      expect(result.map((m) => m.market_id)).toEqual(['ud1'])
      expect(result[0]).toMatchObject({ kind: 'up_down', outcome_labels: ['Up', 'Down'], fee_rate: 0.05 })
      expect(result[0]!.yes_token_id).toBe(JSON.parse(markets[0]!.clobTokenIds)[0])
    })

    it('filters by question text ignoring case', async () => {
      const { fn } = fakeFetch([['gamma-api.polymarket.com/markets', markets]])
      const word = String(markets[0]!.question).split(' ')[2]!.toUpperCase()
      const result = await new PolymarketClient(fn).listMarkets({ query: word, limit: 10 })
      expect(result.length).toBeGreaterThan(0)
      for (const m of result) expect(m.question.toLowerCase()).toContain(word.toLowerCase())
    })

    it('returns nothing when no question matches', async () => {
      const { fn } = fakeFetch([['gamma-api.polymarket.com/markets', markets]])
      expect(await new PolymarketClient(fn).listMarkets({ query: 'zzzz-no-match', limit: 10 })).toEqual([])
    })

    it('honours the limit', async () => {
      const { fn } = fakeFetch([['gamma-api.polymarket.com/markets', markets]])
      expect(await new PolymarketClient(fn).listMarkets({ limit: 1 })).toHaveLength(1)
    })

    it('fails with UPSTREAM_ERROR when the API answers 500', async () => {
      const { fn } = fakeFetch([['gamma-api.polymarket.com/markets', {}, 500]])
      await expect(new PolymarketClient(fn).listMarkets({ limit: 10 })).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' })
    })
  })

  describe('getOrderbook', () => {
    it('sorts bids highest first and asks lowest first with at most 10 levels each', async () => {
      const { fn, calls } = fakeFetch([['clob.polymarket.com/book', book]])
      const result = await new PolymarketClient(fn).getOrderbook(tokenId)
      const bestBid = Math.max(...book.bids.map((b) => Number(b.price)))
      const bestAsk = Math.min(...book.asks.map((a) => Number(a.price)))
      expect(result.best_bid).toBe(bestBid)
      expect(result.best_ask).toBe(bestAsk)
      expect(result.mid).toBeCloseTo((bestBid + bestAsk) / 2, 9)
      expect(result.bids[0]!.price).toBe(bestBid)
      expect(result.asks[0]!.price).toBe(bestAsk)
      expect(result.bids.length).toBeLessThanOrEqual(10)
      expect(result.asks.length).toBeLessThanOrEqual(10)
      expect(result.bids.map((b) => b.price)).toEqual([...result.bids.map((b) => b.price)].sort((a, b) => b - a))
      expect(result.asks.map((a) => a.price)).toEqual([...result.asks.map((a) => a.price)].sort((a, b) => a - b))
      expect(calls[0]).toContain(`token_id=${tokenId}`)
    })

    it('gives null best prices and mid when a side is empty', async () => {
      const { fn } = fakeFetch([['clob.polymarket.com/book', { ...book, asks: [] }]])
      const result = await new PolymarketClient(fn).getOrderbook(tokenId)
      expect(result.best_ask).toBeNull()
      expect(result.mid).toBeNull()
      expect(result.best_bid).not.toBeNull()
    })

    it('fails with NOT_FOUND for an unknown token', async () => {
      const { fn } = fakeFetch([['clob.polymarket.com/book', { error: 'No orderbook exists' }, 404]])
      await expect(new PolymarketClient(fn).getOrderbook('999')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    })

    it('fails with BAD_INPUT for a token with letters', async () => {
      const { fn } = fakeFetch([])
      await expect(new PolymarketClient(fn).getOrderbook('abc')).rejects.toThrow(ToolError)
      await expect(new PolymarketClient(fn).getOrderbook('abc')).rejects.toMatchObject({ code: 'BAD_INPUT' })
    })
  })

  describe('getMarketByToken', () => {
    it('finds the market and labels the outcome by token position', async () => {
      const ids = JSON.parse(markets[0]!.clobTokenIds) as string[]
      const { fn, calls } = fakeFetch([['clob_token_ids=', [markets[0]]]])
      const yes = await new PolymarketClient(fn).getMarketByToken(ids[0]!)
      const no = await new PolymarketClient(fn).getMarketByToken(ids[1]!)
      expect(yes.outcome).toBe('Yes')
      expect(no.outcome).toBe('No')
      expect(yes.market_id).toBe(String(markets[0]!.id))
      expect(calls[0]).toContain(`clob_token_ids=${ids[0]}`)
    })

    it('fails with NOT_FOUND when no market has the token', async () => {
      const { fn } = fakeFetch([['clob_token_ids=', []]])
      await expect(new PolymarketClient(fn).getMarketByToken('999')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    })
  })

  describe('getSettlement', () => {
    // Real shape: GET /markets/{id} answers with one object; a closed market has final prices and a null umaResolutionStatus.
    const closed = { ...resolved[0], closed: true, umaResolutionStatus: null, outcomePrices: '["1", "0"]' }
    const ids = JSON.parse(resolved[0]!.clobTokenIds) as string[]

    it('returns the winning token for a closed market whose prices are final', async () => {
      const { fn, calls } = fakeFetch([['/markets/253591', closed]])
      expect(await new PolymarketClient(fn).getSettlement('253591')).toEqual({ settled: true, winning_token_id: ids[0] })
      expect(calls[0]).toContain('/markets/253591')
    })

    it('returns the second token when No wins', async () => {
      const { fn } = fakeFetch([['/markets/253591', { ...closed, outcomePrices: '["0", "1"]' }]])
      expect(await new PolymarketClient(fn).getSettlement('253591')).toEqual({ settled: true, winning_token_id: ids[1] })
    })

    it('says not settled for a market that is still open', async () => {
      const { fn } = fakeFetch([['/markets/253591', { ...closed, closed: false, outcomePrices: '["0.99", "0.01"]' }]])
      expect(await new PolymarketClient(fn).getSettlement('253591')).toEqual({ settled: false })
    })

    it('says not settled for a closed market whose prices are not final', async () => {
      const { fn } = fakeFetch([['/markets/253591', { ...closed, outcomePrices: '["0.6", "0.4"]' }]])
      expect(await new PolymarketClient(fn).getSettlement('253591')).toEqual({ settled: false })
    })
  })

  describe('listMarkets with ending_within_hours', () => {
    const NOW = new Date('2026-12-05T10:00:00.000Z')
    const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString()
    const withEnd = (id: string, endDate: string) => ({ ...markets[0], id, endDate })

    it('asks for markets ending between now and the window, soonest first, and returns them in that order', async () => {
      const rows = [withEnd('b', at(5)), withEnd('a', at(2))]
      const { fn, calls } = fakeFetch([['gamma-api.polymarket.com/markets', rows]])
      const result = await new PolymarketClient(fn, () => NOW).listMarkets({ limit: 10, endingWithinHours: 6 })
      expect(calls[0]).toContain('order=endDate')
      expect(calls[0]).toContain('ascending=true')
      expect(calls[0]).toContain(`end_date_min=${encodeURIComponent(NOW.toISOString())}`)
      expect(calls[0]).toContain(`end_date_max=${encodeURIComponent(at(6))}`)
      expect(result.map((m) => m.market_id)).toEqual(['a', 'b'])
    })

    it('keeps a market ending exactly at the window edge and drops one a second later or already ended', async () => {
      const rows = [withEnd('edge', at(6)), withEnd('late', new Date(NOW.getTime() + 6 * 3_600_000 + 1000).toISOString()), withEnd('past', at(-1))]
      const { fn } = fakeFetch([['gamma-api.polymarket.com/markets', rows]])
      const result = await new PolymarketClient(fn, () => NOW).listMarkets({ limit: 10, endingWithinHours: 6 })
      expect(result.map((m) => m.market_id)).toEqual(['edge'])
    })

    it('accepts 1 and 168 hours and rejects 0 and 169 as BAD_INPUT', async () => {
      const { fn } = fakeFetch([['gamma-api.polymarket.com/markets', []]])
      const client = new PolymarketClient(fn, () => NOW)
      await expect(client.listMarkets({ limit: 5, endingWithinHours: 1 })).resolves.toEqual([])
      await expect(client.listMarkets({ limit: 5, endingWithinHours: 168 })).resolves.toEqual([])
      await expect(client.listMarkets({ limit: 5, endingWithinHours: 0 })).rejects.toMatchObject({ code: 'BAD_INPUT' })
      await expect(client.listMarkets({ limit: 5, endingWithinHours: 169 })).rejects.toMatchObject({ code: 'BAD_INPUT' })
    })

    it('still drops markets without an order book and markets that are not Yes and No', async () => {
      const rows = [
        { ...withEnd('nobook', at(1)), enableOrderBook: false },
        { ...withEnd('updown', at(2)), outcomes: JSON.stringify(['Up', 'Down']) },
        withEnd('good', at(3)),
      ]
      const { fn } = fakeFetch([['gamma-api.polymarket.com/markets', rows]])
      const result = await new PolymarketClient(fn, () => NOW).listMarkets({ limit: 10, endingWithinHours: 6 })
      expect(result.map((m) => m.market_id)).toEqual(['good'])
    })

    it('sends the same request as before when the input is absent', async () => {
      const { fn, calls } = fakeFetch([['gamma-api.polymarket.com/markets', markets]])
      await new PolymarketClient(fn, () => NOW).listMarkets({ limit: 10 })
      expect(calls[0]).toContain('order=volumeNum&ascending=false')
      expect(calls[0]).not.toContain('end_date_min')
    })
  })

  describe('listMarkets paging for a window', () => {
    it('keeps paging past pages that hold only Up and Down markets until it finds Yes and No markets', async () => {
      const NOW = new Date('2026-12-05T10:00:00.000Z')
      const soon = new Date(NOW.getTime() + 3_600_000).toISOString()
      const updown = Array.from({ length: 100 }, (_, i) => ({ ...markets[0], id: `u${i}`, endDate: soon, outcomes: JSON.stringify(['Up', 'Down']) }))
      const good = [{ ...markets[0], id: 'yn', endDate: soon }]
      const { fn, calls } = fakeFetch([['offset=0', updown], ['offset=100', updown], ['offset=200', good]])
      const result = await new PolymarketClient(fn, () => NOW).listMarkets({ limit: 5, endingWithinHours: 6 })
      expect(result.map((m) => m.market_id)).toEqual(['yn'])
      expect(calls).toHaveLength(3)
    })
  })
})
