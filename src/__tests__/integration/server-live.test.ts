import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMock, type DeepMocked } from '@golevelup/ts-vitest'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createFundServer } from '../../server.js'
import { Ledger } from '../../ledger.js'
import type { PolymarketClient } from '../../venues/polymarket.js'
import type { PythClient } from '../../venues/pyth.js'
import type { SaucerSwapClient } from '../../venues/saucerswap.js'
import type { PolymarketLive } from '../../venues/polymarket-live.js'
import { buildBook, buildConfig } from '../__fixtures__/builders.js'

const why = 'Resolves this afternoon and the book still prices the old news, so YES is cheap.'

describe('fund server in live mode', () => {
  let dir: string
  let polymarket: DeepMocked<PolymarketClient>
  let live: DeepMocked<PolymarketLive>
  const clients: Client[] = []
  const posted: string[] = []

  let polyBalance: () => Promise<number>

  async function start() {
    const config = buildConfig({
      mode: 'live', hedera: { network: 'mainnet', accountId: '0.0.99', privateKey: 'k', topicId: '0.0.555' }, orderCapPct: 40, fundBankrollUsd: 10, podStartUsd: { pod_a: 5, pod_b: 5 }, ledgerPath: join(dir, 'live.jsonl'),
      live: { deadlineIso: '2099-12-06T16:00:00Z', maxTotalUsd: 10, maxOrderUsd: 2, minConfidence: 0.8, unwindHours: 3, settleBufferHours: 6, minEdge: 0.03, minEntryPrice: 0.3, maxEntryPrice: 0.96, minRationaleChars: 40, minBalanceUsd: 5, startAtIso: '2026-01-01T00:00:00Z' },
    })
    const ledger = new Ledger(config.ledgerPath)
    ledger.append({ role: 'tywin', mode: 'live', pod: 'pod_a', type: 'allocation', data: { amount_usd: 5, previous_usd: 0, equity_usd: 5 } })
    const server = createFundServer({
      config, ledger, polymarket, pyth: createMock<PythClient>(), saucer: createMock<SaucerSwapClient>(), polymarketLive: live,
      balances: { polymarketUsd: () => polyBalance(), hederaUsd: async () => 50 },
      mirror: { configured: true, post: async (e) => { posted.push(e.type); return '0.0.99@1796522382.911954934' }, close: () => {} },
    })
    const [a, b] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test', version: '1' })
    await Promise.all([server.connect(a), client.connect(b)])
    clients.push(client)
    return client
  }
  const call = async (c: Client, args: Record<string, unknown>) =>
    JSON.parse(((await c.callTool({ name: 'polymarket_place_order', arguments: args })) as any).content[0].text) as Record<string, any>

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'live-'))
    posted.length = 0
    polyBalance = async () => 100
    polymarket = createMock<PolymarketClient>()
    live = createMock<PolymarketLive>()
    polymarket.getOrderbook.mockResolvedValue(buildBook())
    polymarket.getMarketByToken.mockResolvedValue({ market_id: 'M1', question: 'Will it rain?', outcome: 'Yes' })
    polymarket.getMarketEnd.mockResolvedValue('2026-12-06T10:00:00Z')
    polymarket.getSettlement.mockResolvedValue({ settled: false })
    live.buy.mockResolvedValue({ orderId: '0xorder1', txHashes: ['0xabc'], usd: 0, shares: 0 })
  })
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()))
    rmSync(dir, { recursive: true, force: true })
  })

  it('sends a real order only after an intent is on the chain, and records the order id and Polygon hash', async () => {
    const c = await start()
    const res = await call(c, { token_id: '111', side: 'buy', size_usd: 2, confidence: 0.9, rationale: why })
    expect(res).toMatchObject({ ok: true, mode: 'live', simulated: false, order_id: '0xorder1' })
    expect(res.polygonscan_urls).toEqual(['https://polygonscan.com/tx/0xabc'])
    expect(posted).toEqual(['state_change', 'fill'])
    expect(live.buy).toHaveBeenCalledWith({ tokenId: '111', usd: 2, maxPrice: 0.43 })
  })

  it('gives the agent the Hedera topic link and the exact transaction link of its order, so it can show the proof', async () => {
    const c = await start()
    const res = await call(c, { token_id: '111', side: 'buy', size_usd: 2, confidence: 0.9, rationale: why })
    expect(res.hedera).toEqual({
      topic_id: '0.0.555',
      topic_url: 'https://hashscan.io/mainnet/topic/0.0.555',
      transaction_url: 'https://hashscan.io/mainnet/transaction/0.0.99-1796522382-911954934',
    })
  })

  it('gives each past trade its own exact Hedera link, read from the topic, so the agent can cite an older bet', async () => {
    const c = await start()
    await call(c, { token_id: '111', side: 'buy', size_usd: 2, confidence: 0.9, rationale: why })
    const fill = new Ledger(join(dir, 'live.jsonl')).readAll().find((e) => e.type === 'fill')!
    const body = { messages: [{ message: Buffer.from(JSON.stringify(fill)).toString('base64'), sequence_number: 7, consensus_timestamp: '1796510209.680414296' }], links: { next: null } }
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body)))
    try {
      const res = JSON.parse(((await c.callTool({ name: 'fund_get_results', arguments: {} })) as any).content[0].text) as Record<string, any>
      expect(res.pods[0].recent_trades[0].hedera_url).toBe('https://hashscan.io/mainnet/transaction/1796510209.680414296')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('records what the exchange really filled, not the pre-trade quote', async () => {
    live.buy.mockResolvedValue({ orderId: '0xorder2', txHashes: ['0xabc'], usd: 1, shares: 1.5 })
    const c = await start()
    const res = await call(c, { token_id: '111', side: 'buy', size_usd: 1, confidence: 0.9, rationale: why })
    expect(res.ok).toBe(true)
    const trade = new Ledger(join(dir, 'live.jsonl')).readAll().find((e) => e.type === 'fill')!
    const d = trade.data as Record<string, number>
    expect(d.shares).toBeCloseTo(1.5, 6)
    expect(d.cost_usd).toBeCloseTo(1, 6)
    expect(d.price).toBeCloseTo(1 / 1.5, 6)
  })

  it('books the estimated taker fee as a cost for the pod after a live fill', async () => {
    polymarket.getMarketByToken.mockResolvedValue({ market_id: 'M1', question: 'Bitcoin Up or Down', outcome: 'Yes', fee_rate: 0.05 })
    const c = await start()
    const res = await call(c, { token_id: '111', side: 'buy', size_usd: 2, confidence: 0.9, rationale: why })
    expect(res).toMatchObject({ ok: true, simulated: false })
    expect(posted).toEqual(['state_change', 'fill', 'cost'])
  })

  it('vetoes a buy with low confidence and never calls Polymarket', async () => {
    const c = await start()
    const res = await call(c, { token_id: '111', side: 'buy', size_usd: 2, confidence: 0.5, rationale: why })
    expect(res).toMatchObject({ ok: false, error: { code: 'VETOED' } })
    expect(live.buy).not.toHaveBeenCalled()
    expect(posted).toEqual(['veto'])
  })

  it('vetoes a buy that would leave the Polymarket wallet under the $5 reserve', async () => {
    polyBalance = async () => 6.5
    const c = await start()
    const res = await call(c, { token_id: '111', side: 'buy', size_usd: 2, confidence: 0.9, rationale: why })
    expect(res).toMatchObject({ ok: false, error: { code: 'VETOED' } })
    expect(res.error.message).toMatch(/must keep \$5/)
    expect(live.buy).not.toHaveBeenCalled()
  })

  it('refuses to trade when the real balance cannot be read', async () => {
    polyBalance = async () => {
      throw new Error('rpc down')
    }
    const c = await start()
    const res = await call(c, { token_id: '111', side: 'buy', size_usd: 2, confidence: 0.9, rationale: why })
    expect(res.error.message).toMatch(/could not read the real/)
    expect(live.buy).not.toHaveBeenCalled()
  })

  it('shows the real wallet balances and the reserve in fund_get_positions', async () => {
    polyBalance = async () => 13.4
    const c = await start()
    const res = JSON.parse(((await c.callTool({ name: 'fund_get_positions', arguments: {} })) as any).content[0].text)
    expect(res.wallets).toMatchObject({ polymarket_wallet_usd: 13.4, hedera_wallet_usd: 50, reserve_usd: 5 })
  })

  it('leaves a pre-launch event out of the books', async () => {
    const c = await start()
    // a mark stamped before the launch snapshot, with an invented baseline
    appendFileSync(join(dir, 'live.jsonl'), `${JSON.stringify({ id: 'old', ts: '2025-12-05T18:10:41.425Z', role: 'tywin', mode: 'live', pod: null, type: 'mark', data: { marks: {}, equity_usd: { pod_a: 14, pod_b: 8 } } })}\n`)
    const res = JSON.parse(((await c.callTool({ name: 'fund_get_positions', arguments: {} })) as any).content[0].text)
    const cash = res.pods.map((p: any) => p.cash_usd)
    expect(cash).not.toContain(14)
    expect(cash).not.toContain(8)
  })

  it('vetoes a market that resolves after the deadline', async () => {
    polymarket.getMarketEnd.mockResolvedValue('2100-01-01T00:00:00Z')
    const c = await start()
    const res = await call(c, { token_id: '111', side: 'buy', size_usd: 2, confidence: 0.95, rationale: why })
    expect(res.error.message).toMatch(/after the deadline/)
    expect(live.buy).not.toHaveBeenCalled()
  })

  it('lists only liquid, undecided markets that can still settle in time', async () => {
    const soon = new Date(Date.now() + 5 * 3_600_000).toISOString()
    const m = (id: string, yes: number, liq: number, end = soon) => ({
      market_id: id, condition_id: id, question: id, end_date: end, volume_usd: 0, liquidity_usd: liq,
      yes_token_id: '1', no_token_id: '2', yes_price: yes, tick_size: 0.01, min_order_shares: 5,
    })
    const all = [m('decided', 0.01, 90000), m('thin', 0.5, 100), m('ok', 0.6, 20000), m('too-soon', 0.5, 20000, new Date(Date.now() + 600_000).toISOString())]
    polymarket.listMarkets.mockImplementation(async (a: any) => all.filter((x) => (a.accept ? a.accept(x) : true)))
    const c = await start()
    const res = JSON.parse(((await c.callTool({ name: 'polymarket_list_markets', arguments: {} })) as any).content[0].text)
    expect(res.markets.map((x: any) => x.market_id)).toEqual(['ok'])
    expect(res.fund_deadline).toBe('2099-12-06T16:00:00Z')
  })
})
