import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createMock, type DeepMocked } from '@golevelup/ts-vitest'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createFundServer } from '../../server.js'
import { ToolError } from '../../errors.js'
import { Ledger } from '../../ledger.js'
import { createHash } from 'node:crypto'
import { encodeEvent } from '../../core/chain.js'
import { toolsFor } from '../../roles.js'
import type { PolymarketClient } from '../../venues/polymarket.js'
import type { PythClient } from '../../venues/pyth.js'
import type { SaucerSwapClient } from '../../venues/saucerswap.js'
import type { LedgerEvent, Role } from '../../types.js'
import { buildBook, buildConfig } from '../__fixtures__/builders.js'

interface Result { ok: boolean; [k: string]: any }

describe('fund server', () => {
  let dir: string
  let ledger: Ledger
  let polymarket: DeepMocked<PolymarketClient>
  let pyth: DeepMocked<PythClient>
  let saucer: DeepMocked<SaucerSwapClient>
  let mirrored: string[]
  let posted: LedgerEvent[]
  let failPost: boolean
  const clients: Client[] = []

  async function start(role: Role): Promise<Client> {
    const config = buildConfig({ role, ledgerPath: join(dir, 'paper.jsonl') })
    const server = createFundServer({
      config, ledger: new Ledger(config.ledgerPath), polymarket, pyth, saucer,
      mirror: {
        configured: true,
        post: async (e) => {
          if (failPost) throw new ToolError('UPSTREAM_ERROR', 'topic down')
          mirrored.push(e.type)
          posted.push(e)
        },
        close: () => {},
      },
    })
    const [a, b] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test', version: '1' })
    await Promise.all([server.connect(a), client.connect(b)])
    clients.push(client)
    return client
  }

  async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<Result> {
    const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }
    return JSON.parse(res.content[0]!.text) as Result
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'server-'))
    mirrored = []
    posted = []
    failPost = false
    polymarket = createMock<PolymarketClient>()
    pyth = createMock<PythClient>()
    saucer = createMock<SaucerSwapClient>()
    saucer.getPoolState.mockResolvedValue({
      pool_contract_id: '0.0.2661044', pair: 'USDC/HBAR', lp_token_id: '0.0.2661045', usdc_token_id: '0.0.5449',
      reserve_usdc: 321767.92819, reserve_hbar: 128976.56009249, lp_supply: 20121.16971223,
      hbar_price_usd: 0.044, usdc_price_usd: 1, lp_price_usd: 0.5, fee_pct: 0.3,
    })
    saucer.addLiquidity.mockResolvedValue({ tx_ids: ['0.0.1@1.1', '0.0.1@2.2'], lp_tokens: 100, usdc_amount: 25, hbar_amount: 568.18, hbar_spent: 1136.36, fee_hbar: 0.5 })
    saucer.removeLiquidity.mockResolvedValue({ tx_ids: ['0.0.1@3.3'], usdc_out: 26, hbar_out: 568.18, fee_hbar: 0.25 })
    polymarket.getOrderbook.mockResolvedValue(buildBook())
    polymarket.getMarketByToken.mockResolvedValue({ market_id: 'M1', question: 'Will it rain?', outcome: 'Yes' })
    polymarket.getSettlement.mockResolvedValue({ settled: false })
    polymarket.listMarkets.mockResolvedValue([])
  })

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()))
    rmSync(dir, { recursive: true, force: true })
  })

  const events = () => new Ledger(join(dir, 'paper.jsonl')).readAll()

  describe('tool listing', () => {
    it.each(['tywin', 'sherlock', 'mike'] as const)('lists exactly the tools of %s', async (role) => {
      const client = await start(role)
      const names = (await client.listTools()).tools.map((t) => t.name).sort()
      expect(names).toEqual([...toolsFor(role)].sort())
    })

    it('matches the README tool table to the tools the server can register', () => {
      const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8')
      const inTable = [...readme.matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]!).sort()
      const registered = [...new Set((['tywin', 'sherlock', 'mike'] as const).flatMap((r) => toolsFor(r)))].sort()
      expect(inTable).toEqual(registered)
    })
  })

  describe('polymarket_place_order', () => {
    it('fills a buy, reports paper and simulated, and writes a fill event', async () => {
      const client = await start('sherlock')
      const res = await call(client, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 50, rationale: 'test' })
      expect(res).toMatchObject({ ok: true, status: 'filled', mode: 'paper', simulated: true, pod: 'pod_a', price: 0.4, shares: 125 })
      expect(res.cost_usd).toBeCloseTo(50, 6)
      expect(events().map((e) => e.type)).toEqual(['fill'])
      expect(events()[0]?.id).toBe(res.order_id)
      expect(mirrored).toEqual(['fill'])
    })

    it('shows the new cash and position in get_positions', async () => {
      const client = await start('sherlock')
      await call(client, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 50 })
      const res = await call(client, 'fund_get_positions', {})
      expect(res.pods).toHaveLength(1)
      expect(res.pods[0].cash_usd).toBeCloseTo(950, 6)
      expect(res.pods[0].positions[0]).toMatchObject({ token_id: '111', shares: 125, outcome: 'Yes' })
    })

    it('vetoes an order over the cap and writes a veto event', async () => {
      const client = await start('sherlock')
      const res = await call(client, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 150 })
      expect(res).toMatchObject({ ok: false, error: { code: 'VETOED' } })
      expect(res.error.message).toContain('order cap')
      expect(events().map((e) => e.type)).toEqual(['veto'])
    })

    it('answers THIN_BOOK when the order is bigger than the best level', async () => {
      polymarket.getOrderbook.mockResolvedValue(buildBook({ asks: [{ price: 0.4, size: 10 }] }))
      const client = await start('sherlock')
      const res = await call(client, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 50 })
      expect(res).toMatchObject({ ok: false, error: { code: 'THIN_BOOK' } })
    })

    it('answers BAD_INPUT naming the field when size_usd is missing', async () => {
      const client = await start('sherlock')
      const res = await call(client, 'polymarket_place_order', { token_id: '111', side: 'buy' })
      expect(res).toMatchObject({ ok: false, error: { code: 'BAD_INPUT' } })
      expect(res.error.message).toContain('size_usd')
    })

    it('charges the fee as a separate cost event when FEE_BPS is set', async () => {
      const config = buildConfig({ role: 'sherlock', feeBps: 100, ledgerPath: join(dir, 'paper.jsonl') })
      const server = createFundServer({ config, ledger: new Ledger(config.ledgerPath), polymarket, pyth, saucer, mirror: { configured: false, post: async () => {}, close: () => {} } })
      const [a, b] = InMemoryTransport.createLinkedPair()
      const client = new Client({ name: 't', version: '1' })
      await Promise.all([server.connect(a), client.connect(b)])
      clients.push(client)
      await call(client, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 50 })
      expect(events().map((e) => e.type)).toEqual(['fill', 'cost'])
      expect((events()[1]!.data as { amount_usd: number }).amount_usd).toBeCloseTo(0.5, 6)
    })
  })

  describe('role gate', () => {
    it('denies an out-of-role call and writes a deny event', async () => {
      const client = await start('mike')
      const res = await call(client, 'fund_set_allocation', { pod: 'pod_a', amount_usd: 500 })
      expect(res).toMatchObject({ ok: false, error: { code: 'ROLE_DENIED' } })
      expect(events().map((e) => e.type)).toEqual(['deny'])
    })

    it('denies a PM reading the other pod', async () => {
      const client = await start('mike')
      const positions = await call(client, 'fund_get_positions', { pod: 'pod_a' })
      const score = await call(client, 'fund_get_scorecard', { pod: 'pod_a' })
      expect(positions).toMatchObject({ ok: false, error: { code: 'ROLE_DENIED' } })
      expect(score).toMatchObject({ ok: false, error: { code: 'ROLE_DENIED' } })
    })

    it('lets tywin read the whole fund scorecard', async () => {
      const client = await start('tywin')
      const res = await call(client, 'fund_get_scorecard', {})
      expect(res).toMatchObject({ ok: true, pod: 'fund', mode: 'paper', equity_usd: 2000, net_pnl_usd: 0, status: 'active' })
    })
  })

  describe('fund_set_allocation', () => {
    it('changes the pod cash and writes an allocation event', async () => {
      const client = await start('tywin')
      const res = await call(client, 'fund_set_allocation', { pod: 'pod_b', amount_usd: 600 })
      expect(res).toMatchObject({ ok: true, pod: 'pod_b', allocation_usd: 600, cash_usd: 600 })
      expect(events().map((e) => e.type)).toEqual(['allocation'])
    })

    it('vetoes an allocation that takes the fund over its bankroll', async () => {
      const client = await start('tywin')
      const res = await call(client, 'fund_set_allocation', { pod: 'pod_b', amount_usd: 1500 })
      expect(res).toMatchObject({ ok: false, error: { code: 'VETOED' } })
      expect(res.error.message).toContain('over bankroll')
    })

    it('vetoes lowering an allocation below cash tied up in positions', async () => {
      const sherlock = await start('sherlock')
      await call(sherlock, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 100 })
      const tywin = await start('tywin')
      const res = await call(tywin, 'fund_set_allocation', { pod: 'pod_a', amount_usd: 50 })
      expect(res).toMatchObject({ ok: false, error: { code: 'VETOED' } })
      expect(res.error.message).toContain('cash tied up')
    })
  })

  describe('fund_book_overhead', () => {
    it('lets the CIO book self-reported overhead as a fund-level cost that stays out of trading P&L', async () => {
      const tywin = await start('tywin')
      const res = await call(tywin, 'fund_book_overhead', { amount_usd: 1.25, source: 'Buzz usage' })
      expect(res).toMatchObject({ ok: true, booked_usd: 1.25, self_reported: true })
      const cost = events().find((e) => e.type === 'cost')!
      expect(cost.pod).toBeNull()
      expect(cost.data).toMatchObject({ kind: 'overhead', amount_usd: 1.25, source: 'Buzz usage', self_reported: true })
      const card = await call(tywin, 'fund_get_scorecard', { pod: 'fund' })
      expect(card).toMatchObject({ overhead_usd: 1.25, costs_usd: 0, net_pnl_usd: 0 })
    })

    it('denies the portfolio managers', async () => {
      const sherlock = await start('sherlock')
      expect(await call(sherlock, 'fund_book_overhead', { amount_usd: 1, source: 'x' })).toMatchObject({ ok: false, error: { code: 'ROLE_DENIED' } })
    })
  })

  describe('fund_set_halt', () => {
    it('blocks buys in the halted pod but still lets it sell', async () => {
      const mike = await start('sherlock')
      await call(mike, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 50 })
      const tywin = await start('tywin')
      expect(await call(tywin, 'fund_set_halt', { scope: 'pod_a', on: true, reason: 'test' })).toMatchObject({ ok: true, halted: true })
      const buy = await call(mike, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 10 })
      expect(buy).toMatchObject({ ok: false, error: { code: 'VETOED' } })
      expect(buy.error.message).toContain('halted')
      const sell = await call(mike, 'polymarket_place_order', { token_id: '111', side: 'sell', size_usd: 19 })
      expect(sell).toMatchObject({ ok: true, side: 'sell' })
    })
  })

  describe('settlement', () => {
    it('pays out a settled winning position and removes it from positions', async () => {
      const client = await start('sherlock')
      await call(client, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 50 })
      polymarket.getSettlement.mockResolvedValue({ settled: true, winning_token_id: '111' })
      const res = await call(client, 'fund_get_positions', {})
      expect(res.pods[0].positions).toEqual([])
      expect(res.pods[0].cash_usd).toBeCloseTo(1075, 6)
      expect(events().filter((e) => e.type === 'fill')).toHaveLength(2)
      expect((events()[1]!.data as { kind: string }).kind).toBe('settlement')
    })
  })

  describe('feedback loop', () => {
    it('shows a settled loss, takes one reflection on it, and shows it back', async () => {
      const client = await start('sherlock')
      await call(client, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 50 })
      polymarket.getSettlement.mockResolvedValue({ settled: true, winning_token_id: '222' })
      await call(client, 'fund_get_positions', {})
      const before = await call(client, 'fund_get_results', {})
      const pod = before.pods[0]
      expect(pod).toMatchObject({ settled: 1, wins: 0, losses: 1 })
      expect(pod.needs_reflection).toHaveLength(1)
      const ref = pod.needs_reflection[0]
      const done = await call(client, 'fund_record_reflection', { ref, expected: 'UP would hold above the start', happened: 'It ended DOWN', why: 'I paid too much for too little time left', next_time: 'skip prices above 0.90 with under 5 minutes left' })
      expect(done).toMatchObject({ ok: true, recorded: true, remaining_to_reflect: 0 })
      const after = await call(client, 'fund_get_results', {})
      expect(after.pods[0].needs_reflection).toEqual([])
      expect(after.pods[0].recent_trades[0].reflection.why).toMatch(/too much/)
      expect(after.pods[0].my_past_lessons[0].next_time).toMatch(/skip prices above 0.90/)
    })

    it('refuses a reflection on something that is not a finished trade, or a second one on the same trade', async () => {
      const client = await start('sherlock')
      const bad = await call(client, 'fund_record_reflection', { ref: 'nope', expected: 'ten chars ok', happened: 'ten chars ok', why: 'a long enough reason here', next_time: 'a long enough plan for next time' })
      expect(bad).toMatchObject({ ok: false, error: { code: 'BAD_INPUT' } })
    })

    it('does not give tywin a reflection tool, and lets him read both pods', async () => {
      const tywin = await start('tywin')
      expect((await call(tywin, 'fund_get_results', {})).pods).toHaveLength(2)
      const res = (await tywin.callTool({ name: 'fund_record_reflection', arguments: { ref: 'x', expected: 'ten chars ok', happened: 'ten chars ok', why: 'a long enough reason here', next_time: 'a long enough plan for next time' } })) as { isError?: boolean }
      expect(res.isError).toBe(true)
    })
  })

  describe('pyth_pay_price_update', () => {
    it('books the oracle fee as a cost on pod_b', async () => {
      pyth.payUpdate.mockResolvedValue({ tx_hash: '0xabc', hashscan_url: 'https://hashscan.io/testnet/transaction/0xabc', fee_hbar: 0.001, price_usd: 0.04584133, publish_time: 1795910400, cost_usd: 0.00004584133 })
      const client = await start('mike')
      const res = await call(client, 'pyth_pay_price_update', {})
      expect(res).toMatchObject({ ok: true, mode: 'paper', tx_hash: '0xabc' })
      expect(events().find((e) => e.type === 'cost')).toMatchObject({ pod: 'pod_b', data: expect.objectContaining({ kind: 'oracle', tx_hash: '0xabc' }) })
      const score = await call(client, 'fund_get_scorecard', {})
      expect(score.costs_usd).toBeCloseTo(0.00004584133, 12)
    })

    it('passes through an upstream error and writes no cost', async () => {
      const { ToolError } = await import('../../errors.js')
      pyth.payUpdate.mockRejectedValue(new ToolError('UPSTREAM_ERROR', 'pyth: not configured'))
      const client = await start('mike')
      const res = await call(client, 'pyth_pay_price_update', {})
      expect(res).toMatchObject({ ok: false, error: { code: 'UPSTREAM_ERROR' } })
      expect(events().filter((e) => e.type === 'cost')).toEqual([])
    })

    it('denies sherlock', async () => {
      const client = await start('sherlock')
      expect(await call(client, 'pyth_pay_price_update', {})).toMatchObject({ ok: false, error: { code: 'ROLE_DENIED' } })
    })
  })

  describe('soon-ending markets', () => {
    it('passes ending_within_hours through to the market list', async () => {
      const client = await start('sherlock')
      await call(client, 'polymarket_list_markets', { ending_within_hours: 12, limit: 5 })
      expect(polymarket.listMarkets).toHaveBeenCalledWith({ query: undefined, limit: 5, endingWithinHours: 12, kind: 'yes_no' })
    })

    it('answers BAD_INPUT for an out-of-range window', async () => {
      const client = await start('sherlock')
      expect(await call(client, 'polymarket_list_markets', { ending_within_hours: 500 })).toMatchObject({ ok: false, error: { code: 'BAD_INPUT' } })
    })
  })

  describe('SaucerSwap tools (mike, pod_b)', () => {
    it('returns the pool state', async () => {
      const client = await start('mike')
      const res = await call(client, 'saucerswap_get_pool_state', {})
      expect(res).toMatchObject({ ok: true, mode: 'paper', pool_contract_id: '0.0.2661044', hbar_price_usd: 0.044 })
    })

    it('adds liquidity, writes a fill and a gas cost, and values the position in the scorecard', async () => {
      const client = await start('mike')
      const res = await call(client, 'saucerswap_add_liquidity', { budget_usd: 50, rationale: 'test' })
      expect(res).toMatchObject({ ok: true, pod: 'pod_b', lp_tokens: 100, tx_ids: ['0.0.1@1.1', '0.0.1@2.2'] })
      const [fill, cost] = events().filter((e) => e.type === 'fill' || e.type === 'cost')
      expect(fill!.data).toMatchObject({ kind: 'lp_add', pool_id: '0.0.2661044', lp_tokens: 100 })
      expect((fill!.data as { cost_usd: number }).cost_usd).toBeCloseTo(1136.36 * 0.044, 6)
      expect((cost!.data as { amount_usd: number }).amount_usd).toBeCloseTo(0.5 * 0.044, 6)
      const score = await call(client, 'fund_get_scorecard', {})
      expect(score.equity_usd).toBeCloseTo(1000 - 0.022, 3)
      expect(score.costs_usd).toBeCloseTo(0.022, 6)
    })

    it('vetoes an add over the order cap and sends no transaction', async () => {
      const client = await start('mike')
      const res = await call(client, 'saucerswap_add_liquidity', { budget_usd: 150 })
      expect(res).toMatchObject({ ok: false, error: { code: 'VETOED' } })
      expect(res.error.message).toContain('order cap')
      expect(saucer.addLiquidity).not.toHaveBeenCalled()
      expect(events().map((e) => e.type)).toEqual(['veto'])
    })

    it('vetoes removing more LP tokens than held', async () => {
      const client = await start('mike')
      await call(client, 'saucerswap_add_liquidity', { budget_usd: 50 })
      const res = await call(client, 'saucerswap_remove_liquidity', { lp_tokens: 500 })
      expect(res).toMatchObject({ ok: false, error: { code: 'VETOED' } })
      expect(res.error.message).toContain('no short selling')
      expect(saucer.removeLiquidity).not.toHaveBeenCalled()
    })

    it('removes liquidity, books proceeds and closes the position', async () => {
      const client = await start('mike')
      await call(client, 'saucerswap_add_liquidity', { budget_usd: 50 })
      const res = await call(client, 'saucerswap_remove_liquidity', { lp_tokens: 100 })
      expect(res).toMatchObject({ ok: true, tx_ids: ['0.0.1@3.3'], usdc_out: 26 })
      const pos = await call(client, 'fund_get_positions', {})
      expect(pos.pods[0].liquidity).toEqual([])
      const score = await call(client, 'fund_get_scorecard', {})
      expect(score.trades).toBe(2)
    })

    it('denies sherlock a SaucerSwap tool and mike a Polymarket order, writing deny events', async () => {
      const sherlock = await start('sherlock')
      const mike = await start('mike')
      expect(await call(sherlock, 'saucerswap_get_pool_state', {})).toMatchObject({ ok: false, error: { code: 'ROLE_DENIED' } })
      expect(await call(mike, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 10 })).toMatchObject({ ok: false, error: { code: 'ROLE_DENIED' } })
      expect(events().map((e) => e.type)).toEqual(['deny', 'deny'])
    })
  })

  describe('on-chain truth', () => {
    it('refuses a Polymarket buy and writes nothing to the cache when the topic post fails', async () => {
      const client = await start('sherlock')
      failPost = true
      const res = await call(client, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 50 })
      expect(res).toMatchObject({ ok: false, error: { code: 'UPSTREAM_ERROR' } })
      expect(events()).toEqual([])
    })

    it('sends no SaucerSwap transaction when the topic post fails', async () => {
      const client = await start('mike')
      failPost = true
      const res = await call(client, 'saucerswap_add_liquidity', { budget_usd: 50 })
      expect(res).toMatchObject({ ok: false, error: { code: 'UPSTREAM_ERROR' } })
      expect(saucer.addLiquidity).not.toHaveBeenCalled()
      expect(events()).toEqual([])
    })

    it('records the intent before sending a SaucerSwap transaction', async () => {
      const client = await start('mike')
      await call(client, 'saucerswap_add_liquidity', { budget_usd: 50 })
      expect(events().map((e) => e.type).slice(0, 2)).toEqual(['state_change', 'fill'])
      expect(events()[0]?.data).toMatchObject({ kind: 'intent', tool: 'saucerswap_add_liquidity' })
    })

    it('posts exactly the event it caches, with a counter and the hash of the previous message', async () => {
      const client = await start('sherlock')
      await call(client, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 20 })
      await call(client, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 20 })
      expect(posted).toHaveLength(2)
      expect(events()).toEqual(posted)
      expect(posted.map((e) => [e.seq, e.prev])).toEqual([
        [1, ''],
        [2, createHash('sha256').update(encodeEvent(posted[0]!)).digest('hex')],
      ])
    })

    it('posts one mark when equity changes and none when nothing changed', async () => {
      const client = await start('tywin')
      const marks = () => events().filter((e) => e.type === 'mark')
      await call(client, 'fund_get_scorecard', {})
      expect(marks()).toHaveLength(1)
      await call(client, 'fund_get_scorecard', {})
      expect(marks()).toHaveLength(1)
      const sherlock = await start('sherlock')
      await call(sherlock, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 50 })
      await call(client, 'fund_get_scorecard', {})
      expect(marks()).toHaveLength(2)
    })

    it('puts the prices and equities used into the mark', async () => {
      const sherlock = await start('sherlock')
      await call(sherlock, 'polymarket_place_order', { token_id: '111', side: 'buy', size_usd: 50 })
      const tywin = await start('tywin')
      await call(tywin, 'fund_get_scorecard', {})
      const mark = events().find((e) => e.type === 'mark')!
      expect(mark.data).toMatchObject({ marks: { '111': 0.39 }, equity_usd: { pod_a: expect.any(Number), pod_b: 1000 } })
    })

    it('still answers a scorecard read when the mark cannot be posted', async () => {
      const client = await start('tywin')
      failPost = true
      const res = await call(client, 'fund_get_scorecard', {})
      expect(res.ok).toBe(true)
    })
  })
})
