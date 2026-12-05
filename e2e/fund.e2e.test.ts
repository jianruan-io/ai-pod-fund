import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Ledger } from '../src/ledger.js'

// Real server process over stdio, real public Polymarket data, temporary ledger.
// Needs network access; no keys. Run after `pnpm build` (pnpm test:e2e does both).

interface Result { ok: boolean; [k: string]: any }
const dir = mkdtempSync(join(tmpdir(), 'e2e-'))
const ledgerPath = join(dir, 'paper.jsonl')
const open: Client[] = []

async function start(role: string): Promise<Client> {
  const transport = new StdioClientTransport({
    command: 'node',
    args: [resolve('dist/server.js')],
    env: { ...getDefaultEnvironment(), ROLE: role, MODE: 'paper', LEDGER_PATH: ledgerPath },
  })
  const client = new Client({ name: 'e2e', version: '1' })
  await client.connect(transport)
  open.push(client)
  return client
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<Result> {
  const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }
  return JSON.parse(res.content[0]!.text) as Result
}

let tokenId = ''
let question = ''
let marketId = ''

afterAll(async () => {
  await Promise.all(open.map((c) => c.close()))
  rmSync(dir, { recursive: true, force: true })
})

describe('fund MCP end to end', () => {
  beforeAll(async () => {
    const sherlock = await start('sherlock')
    const listed = await call(sherlock, 'polymarket_list_markets', { limit: 20 })
    for (const m of listed.markets) {
      const book = await call(sherlock, 'polymarket_get_orderbook', { token_id: m.yes_token_id })
      if (book.best_ask && book.best_bid && book.best_bid > 0.005 && book.asks[0].size * book.best_ask > 11 && book.bids[0].size * book.best_bid > 11) {
        tokenId = m.yes_token_id; question = m.question; marketId = m.market_id
        break
      }
    }
    expect(tokenId).not.toBe('')
  })

  it('lists exactly the tools of each role', async () => {
    const expected: Record<string, number> = { tywin: 6, sherlock: 5, mike: 6 }
    for (const role of Object.keys(expected)) {
      const client = await start(role)
      expect((await client.listTools()).tools).toHaveLength(expected[role]!)
    }
  })

  it('reads a real book that is sorted best-first', async () => {
    const sherlock = await start('sherlock')
    const book = await call(sherlock, 'polymarket_get_orderbook', { token_id: tokenId })
    expect(book.best_bid).toBe(book.bids[0].price)
    expect(book.best_ask).toBe(book.asks[0].price)
    expect(book.best_bid).toBeLessThan(book.best_ask)
  })

  it('round trips a paper buy and sell with the numbers the fills imply', async () => {
    const sherlock = await start('sherlock')
    const buy = await call(sherlock, 'polymarket_place_order', { token_id: tokenId, side: 'buy', size_usd: 10 })
    expect(buy).toMatchObject({ ok: true, mode: 'paper', simulated: true, side: 'buy' })
    let positions = await call(sherlock, 'fund_get_positions', {})
    expect(positions.pods[0].cash_usd).toBeCloseTo(1000 - buy.cost_usd, 6)
    expect(positions.pods[0].positions[0]).toMatchObject({ token_id: tokenId, shares: buy.shares })

    const book = await call(sherlock, 'polymarket_get_orderbook', { token_id: tokenId })
    const sell = await call(sherlock, 'polymarket_place_order', { token_id: tokenId, side: 'sell', size_usd: buy.shares * book.best_bid })
    expect(sell).toMatchObject({ ok: true, side: 'sell' })
    positions = await call(sherlock, 'fund_get_positions', {})
    expect(positions.pods[0].positions).toEqual([])
    expect(positions.pods[0].cash_usd).toBeCloseTo(1000 - buy.cost_usd + sell.cost_usd, 6)

    const score = await call(sherlock, 'fund_get_scorecard', {})
    expect(score.trades).toBe(2)
    expect(score.net_pnl_usd).toBeCloseTo(sell.cost_usd - buy.cost_usd, 6)

    mkdirSync('e2e/proof', { recursive: true })
    writeFileSync('e2e/proof/session.json', JSON.stringify({ market_id: marketId, question, token_id: tokenId, buy_price: buy.price, sell_price: sell.price, buy_order_id: buy.order_id }, null, 2))
  })

  it('lets tywin halt a pod so its buys are vetoed while its sells still work', async () => {
    const mike = await start('sherlock')
    const tywin = await start('tywin')
    const buy = await call(mike, 'polymarket_place_order', { token_id: tokenId, side: 'buy', size_usd: 10 })
    expect(buy.ok).toBe(true)
    await call(tywin, 'fund_set_halt', { scope: 'pod_a', on: true, reason: 'e2e' })
    const blocked = await call(mike, 'polymarket_place_order', { token_id: tokenId, side: 'buy', size_usd: 10 })
    expect(blocked).toMatchObject({ ok: false, error: { code: 'VETOED' } })
    const book = await call(mike, 'polymarket_get_orderbook', { token_id: tokenId })
    const sell = await call(mike, 'polymarket_place_order', { token_id: tokenId, side: 'sell', size_usd: buy.shares * book.best_bid })
    expect(sell.ok).toBe(true)
  })

  it('denies mike setting an allocation', async () => {
    const mike = await start('mike')
    expect(await call(mike, 'fund_set_allocation', { pod: 'pod_b', amount_usd: 500 })).toMatchObject({ ok: false, error: { code: 'ROLE_DENIED' } })
  })

  it('lists real markets ending within 24 hours, inside the window and soonest first', async () => {
    const sherlock = await start('sherlock')
    const before = Date.now()
    const res = await call(sherlock, 'polymarket_list_markets', { ending_within_hours: 24, limit: 20 })
    expect(res.ok).toBe(true)
    const ends = (res.markets as Array<{ end_date: string }>).map((m) => Date.parse(m.end_date))
    for (const t of ends) {
      expect(t).toBeGreaterThanOrEqual(before - 60_000)
      expect(t).toBeLessThanOrEqual(before + 24 * 3_600_000 + 60_000)
    }
    expect(ends).toEqual([...ends].sort((a, b) => a - b))
  })

  it('lets mike read the real SaucerSwap testnet pool', async () => {
    const mike = await start('mike')
    const pool = await call(mike, 'saucerswap_get_pool_state', {})
    expect(pool).toMatchObject({ ok: true, mode: 'paper', pool_contract_id: '0.0.2661044' })
    expect(pool.reserve_usdc).toBeGreaterThan(0)
    expect(pool.reserve_hbar).toBeGreaterThan(0)
    expect(pool.hbar_price_usd).toBeGreaterThan(0)
  })

  it('leaves one ledger line per step', () => {
    // marks are posted on reads whenever prices moved, so their count is not stable; they are not steps
    const types = new Ledger(ledgerPath).readAll().map((e) => e.type).filter((t) => t !== 'mark')
    expect(types).toEqual(['fill', 'fill', 'fill', 'halt', 'veto', 'fill', 'deny'])
  })
})
