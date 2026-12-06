import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { loadConfig, ConfigError, type Config } from './config.js'
import { ToolError } from './errors.js'
import { createHcsMirror, type HcsMirror } from './hcs.js'
import { fetchTopicMessages } from './core/mirror.js'
import { Ledger, replay } from './ledger.js'
import { assertDepth, feeUsd, quoteOrder } from './paper-broker.js'
import { PolymarketClient } from './venues/polymarket.js'
import { CryptoPriceClient } from './venues/crypto-price.js'
import { startChainlinkFeed, fetchPriceToBeat, type ChainlinkFeed } from './venues/chainlink-feed.js'
import { upDownOdds } from './updown-model.js'
import { CRYPTO_ASSETS, updownWindowMinutes } from './updown.js'
import { createPolymarketLive, type LiveFill, type PolymarketLive } from './venues/polymarket-live.js'
import { checkBalanceFloor, checkLiveGate } from './live.js'
import { hederaBalanceUsd, polymarketBalanceUsd } from './balances.js'
import { PythClient } from './venues/pyth.js'
import { createHederaSaucerExecutor, SaucerSwapClient } from './venues/saucerswap.js'
import { checkOrder, drawdownPct } from './risk.js'
import { canSeePod, ownPod, toolsFor } from './roles.js'
import { buildResults } from './results.js'
import { buildPositions, buildScorecard, podEquity, podStatus, type Marks } from './scorecard.js'
import type { LedgerEvent, MarketSummary, NewEvent, Pod, ToolName } from './types.js'
import { nextLink, type Sha256 } from './core/chain.js'
import { sha256Node } from './hash.js'
import { rebuildCacheIfEmpty } from './sync.js'

export interface ServerDeps {
  config: Config
  ledger: Ledger
  polymarket: PolymarketClient
  pyth: PythClient
  saucer: SaucerSwapClient
  mirror: HcsMirror
  /** sends real Polymarket orders; only used in live mode */
  polymarketLive?: PolymarketLive
  /** real wallet balances in dollars, read from the chains; live mode refuses to trade without them */
  balances?: { polymarketUsd(): Promise<number>; hederaUsd(): Promise<number> }
  sha256?: Sha256
  /** live crypto prices for crypto_price_context; defaults to Coinbase's public feed */
  cryptoPrice?: CryptoPriceClient
  /** Chainlink prices, the source Polymarket settles on; when present they replace the exchange price for the live price and the start line */
  chainlink?: ChainlinkFeed
  /** Polymarket's published start line for a 15-minute window; used when the live feed has no start price yet */
  priceToBeat?: (asset: (typeof CRYPTO_ASSETS)[number], startMs: number) => Promise<number | undefined>
  now?: () => number
}

export { updownWindowMinutes }

/** An operator-directed order says so in its recorded reason, so the public record never passes it off as the agent's own call. */
const labelled = (rationale: string | undefined, note: string | undefined): string | undefined => (note ? `OPERATOR-DIRECTED ("${note}"). ${rationale ?? ''}`.trim() : rationale)

const podEnum = z.enum(['pod_a', 'pod_b'])
const SCHEMAS = {
  polymarket_list_markets: z.object({
    query: z.string().min(1).max(100).optional(),
    limit: z.number().int().min(1).max(20).default(10),
    ending_within_hours: z.number().int().min(1).max(168).optional(),
    market_type: z.enum(['yes_no', 'up_down']).default('yes_no'),
  }),
  crypto_price_context: z.object({
    asset: z.enum(CRYPTO_ASSETS as [string, ...string[]]),
    window_start: z.string().min(10).max(40),
    window_end: z.string().min(10).max(40),
  }),
  polymarket_get_orderbook: z.object({ token_id: z.string().regex(/^\d{1,100}$/, 'digits only, 1 to 100 characters') }),
  polymarket_place_order: z.object({
    token_id: z.string().regex(/^\d{1,100}$/, 'digits only, 1 to 100 characters'),
    side: z.enum(['buy', 'sell']),
    size_usd: z.number().positive(),
    rationale: z.string().max(500).optional(),
    confidence: z.number().min(0).max(1).optional(),
    operator_note: z.string().max(300).optional(),
    fallback: z.boolean().optional(),
  }),
  saucerswap_get_pool_state: z.object({}),
  saucerswap_add_liquidity: z.object({ budget_usd: z.number().positive(), rationale: z.string().max(500).optional(), confidence: z.number().min(0).max(1).optional(), operator_note: z.string().max(300).optional() }),
  saucerswap_remove_liquidity: z.object({ lp_tokens: z.number().positive(), rationale: z.string().max(500).optional() }),
  pyth_pay_price_update: z.object({ rationale: z.string().max(500).optional() }),
  fund_get_positions: z.object({ pod: podEnum.optional() }),
  fund_get_scorecard: z.object({ pod: z.enum(['pod_a', 'pod_b', 'fund']).optional() }),
  fund_get_results: z.object({ pod: podEnum.optional(), limit: z.number().int().min(1).max(30).optional() }),
  fund_record_reflection: z.object({
    ref: z.string().min(1).max(100),
    expected: z.string().min(10).max(300),
    happened: z.string().min(10).max(300),
    why: z.string().min(20).max(400),
    next_time: z.string().min(20).max(300),
  }),
  fund_set_allocation: z.object({ pod: podEnum, amount_usd: z.number().min(0) }),
  fund_set_halt: z.object({ scope: z.enum(['fund', 'pod_a', 'pod_b']), on: z.boolean(), reason: z.string().min(1).max(200) }),
  fund_book_overhead: z.object({ amount_usd: z.number().positive().max(10000), source: z.string().min(1).max(100), note: z.string().max(300).optional() }),
} satisfies Record<ToolName, z.ZodType>

const DESCRIPTIONS: Record<ToolName, string> = {
  polymarket_list_markets: 'List active Polymarket Yes/No markets, highest volume first. Optional text filter on the question. Set ending_within_hours (1 to 168) to list only markets that end in that window, soonest first. Set market_type to up_down for the short crypto Up or Down markets (5 minutes to 1 hour, settled by a Chainlink price): then yes_token_id is Up and no_token_id is Down, and fee_rate is the taker fee rate.',
  crypto_price_context: 'For one short crypto Up/Down market, read the live coin price from Chainlink (the price Polymarket settles on; the reply says in `source` if it had to use Coinbase instead), the price at the start of its window, the minutes left and the recent volatility, and get the model chance that it ends Up or Down plus the number to pass as `confidence`. Use the `asset` and `window_start` fields from polymarket_list_markets and the market end_date as window_end. Read-only and free.',
  polymarket_get_orderbook: 'Read the live order book for one outcome token: best bid, best ask, mid and the best 10 levels per side.',
  polymarket_place_order: 'Buy or sell shares of one outcome token at the best live price. size_usd is the dollar size. Paper mode fills are simulated. In live mode this spends real money: you must pass confidence (0 to 1, your honest probability the trade wins) and a rationale of at least 40 characters, and the market must resolve before the fund deadline. Only when the operator has told you in this conversation to place a specific trade, pass operator_note with their words (20 to 300 characters); that one order then skips the confidence, edge and price-range rules, is labelled operator-directed in the record, and still obeys every cap, the reserve and the deadline. Pass fallback: true only on the last look of a window in which you have not bet: one buy may then skip the 3-point edge (your chance must still be at least the price, priced 0.60 to 0.90); the fund refuses it if you already bet in the last 14 minutes or the market has more than 6.5 or less than 2 minutes left.',
  saucerswap_get_pool_state: 'Read the SaucerSwap USDC/HBAR pool: reserves, LP supply, HBAR price and the value of one LP token in USD.',
  saucerswap_add_liquidity: 'Add liquidity to the SaucerSwap USDC/HBAR pool with a USD budget: swaps half to USDC, then deposits both sides. Sends real Hedera transactions. In live mode pass confidence (0 to 1) and a rationale of at least 40 characters. Only when the operator told you to add liquidity, pass operator_note with their words instead of confidence.',
  saucerswap_remove_liquidity: 'Remove liquidity from the SaucerSwap USDC/HBAR pool by burning lp_tokens. Sends a real Hedera transaction.',
  pyth_pay_price_update: 'Pay the Pyth update fee in HBAR on Hedera testnet to post the HBAR/USD price. Booked as a cost.',
  fund_get_positions: "Show a pod's cash and open positions.",
  fund_record_reflection: "Write a short reflection on ONE finished trade (a settled bet, or a liquidity exit), using its `ref` from fund_get_results `needs_reflection`. Say what you expected, what really happened, WHY it went that way (name the cause: the price move, the time left, the price you paid, a wrong assumption), and what you will do differently next time. It is posted on the public record and shown back to you in fund_get_results, so be honest: a loss with a clear reason is more useful than a vague win.",
  fund_get_results: "Your feedback loop: how your past trades turned out. Shows wins and losses, net profit, win rate by the price you paid, your stated confidence against what really happened, recent trades, liquidity added and removed with gas, and plain-English lessons computed from those numbers. Read it BEFORE choosing a new trade, and change what you do when the lessons say a price range or habit is losing. Your own pod only (Tywin may read both).",
  fund_get_scorecard: 'Show net P&L, return, drawdown, win rate, trades, costs and status for a pod or the whole fund.',
  fund_set_allocation: 'Set how much of the fund bankroll a pod may use (CIO only).',
  fund_set_halt: 'Stop one pod or the whole fund from buying, or clear a halt (CIO only).',
  fund_book_overhead: 'Book shared overhead such as inference and agent hosting as one cost entry on the fund ledger (CIO only). The amount is self-reported by the operator, is labelled so, and is kept out of net trading P&L. Do this once, at the end, with the figure the operator gives you. Never invent the amount.',
}

const reply = (payload: Record<string, unknown>) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  isError: payload.ok === false,
})
const failure = (code: string, message: string) => reply({ ok: false, error: { code, message } })

export function createFundServer(deps: ServerDeps): Server {
  const { config, ledger, polymarket, pyth, saucer, mirror } = deps
  const network = config.hedera?.network === 'mainnet' ? 'mainnet' : 'testnet'
  const mode = config.mode
  const role = config.role
  const allowed = new Set<ToolName>(toolsFor(role))

  const sha256 = deps.sha256 ?? sha256Node
  const cryptoPrice = deps.cryptoPrice ?? new CryptoPriceClient()
  const chainlink = deps.chainlink

  // The topic is the truth. Every event is posted and confirmed before it is cached, so no action
  // runs on an event the chain does not have. One at a time, so counters never repeat.
  let chainQueue: Promise<unknown> = Promise.resolve()
  const hederaTx = new Map<string, string>()
  /** where a reader can check an event on Hedera: the topic, and the exact transaction when it was just posted */
  const hederaRef = (event?: LedgerEvent) => {
    const topic = config.hedera?.topicId
    if (!topic) return undefined
    const net = config.hedera?.network === 'mainnet' ? 'mainnet' : 'testnet'
    const tx = event ? hederaTx.get(event.id) : undefined
    const txUrl = tx ? `https://hashscan.io/${net}/transaction/${tx.replace('@', '-').replace(/\.(\d+)$/, '-$1')}` : undefined
    return { topic_id: topic, topic_url: `https://hashscan.io/${net}/topic/${topic}`, ...(txUrl ? { transaction_url: txUrl } : {}) }
  }
  /** The exact HashScan link for each past event, read from the topic on the mirror node (the same way the P&L page does). */
  const hederaLinksFor = async (refs: string[]): Promise<Map<string, string>> => {
    const out = new Map<string, string>()
    const topic = config.hedera?.topicId
    if (!topic || refs.length === 0) return out
    const net = config.hedera?.network === 'mainnet' ? 'mainnet' : 'testnet'
    const want = new Set(refs)
    try {
      for (const m of await fetchTopicMessages(config.mirrorUrl, topic)) {
        try {
          const id = (JSON.parse(m.text) as { id?: unknown }).id
          if (typeof id === 'string' && want.has(id)) out.set(id, `https://hashscan.io/${net}/transaction/${m.consensus_timestamp}`)
        } catch {
          // not an event of ours
        }
      }
    } catch {
      // mirror node down: fall back to the transactions this process posted
    }
    for (const r of refs) {
      if (out.has(r)) continue
      const tx = hederaTx.get(r)
      if (tx) out.set(r, `https://hashscan.io/${net}/transaction/${tx.replace('@', '-').replace(/\.(\d+)$/, '-$1')}`)
    }
    return out
  }
  const record = (e: Omit<NewEvent, 'role' | 'mode'>): Promise<LedgerEvent> => {
    const run = chainQueue.then(async () => {
      const link = await nextLink(ledger.readAll(), role, sha256)
      const event = ledger.stamp({ role, mode, ...e }, link)
      const txId = await mirror.post(event)
      if (typeof txId === 'string') hederaTx.set(event.id, txId)
      ledger.store(event)
      return event
    })
    chainQueue = run.catch(() => undefined)
    return run
  }

  /** Before a real transaction: put the intent on the chain first, so a down topic means no transaction. */
  const intent = (pod: Pod, tool: string, data: Record<string, unknown>) => record({ pod, type: 'state_change', data: { kind: 'intent', tool, ...data } })

  /** The events the books are built from: in live mode, only those after the launch snapshot. The chain itself keeps everything. */
  const bookEvents = () => {
    const all = ledger.readAll()
    const since = config.live?.startAtIso
    return since ? all.filter((e) => e.ts >= since) : all
  }

  let lastPool: Record<string, number> | undefined
  const round = (n: number) => Number(n.toFixed(8))

  /** Post a mark (prices and equities used) when they changed since the last one. Best effort: a read never fails because of it. */
  async function postMarkIfChanged(events: LedgerEvent[], books: ReturnType<typeof replay>, marks: Marks): Promise<void> {
    const equity = { pod_a: round(podEquity(books.pods.pod_a, marks)), pod_b: round(podEquity(books.pods.pod_b, marks)) }
    const markObj: Record<string, number | null> = {}
    for (const [k, v] of marks) markObj[k] = v === null ? null : round(v)
    const last = [...events].reverse().find((x) => x.type === 'mark')
    const lastData = last?.data as { marks?: unknown; equity_usd?: unknown } | undefined
    if (lastData && JSON.stringify(lastData.marks) === JSON.stringify(markObj) && JSON.stringify(lastData.equity_usd) === JSON.stringify(equity)) return
    try {
      await record({ pod: null, type: 'mark', data: { marks: markObj, equity_usd: equity, ...(lastPool ? { pool: lastPool } : {}) } })
    } catch (err) {
      process.stderr.write(`mark not posted: ${(err as Error).message}\n`)
    }
  }

  async function marksFor(tokens: string[]): Promise<Marks> {
    const marks: Marks = new Map()
    await Promise.all(
      [...new Set(tokens)].map(async (t) => {
        try {
          marks.set(t, (await polymarket.getOrderbook(t)).mid)
        } catch {
          marks.set(t, null)
        }
      }),
    )
    return marks
  }

  const openTokens = (books: ReturnType<typeof replay>) =>
    (['pod_a', 'pod_b'] as Pod[]).flatMap((p) => books.pods[p].positions.map((x) => x.token_id))

  /** Marks for every open Polymarket position and every liquidity position. */
  async function allMarks(books: ReturnType<typeof replay>): Promise<Marks> {
    const marks = await marksFor(openTokens(books))
    const hasLp = (['pod_a', 'pod_b'] as Pod[]).some((p) => books.pods[p].lp.length > 0)
    if (hasLp) {
      const pools = new Set((['pod_a', 'pod_b'] as Pod[]).flatMap((p) => books.pods[p].lp.map((l) => l.pool_id)))
      let price: number | null = null
      try {
        const pool = await saucer.getPoolState()
        price = pool.lp_price_usd
        lastPool = { reserve_usdc: pool.reserve_usdc, reserve_hbar: pool.reserve_hbar, lp_supply: pool.lp_supply, hbar_price_usd: pool.hbar_price_usd, lp_price_usd: pool.lp_price_usd }
      } catch {
        price = null
      }
      for (const id of pools) marks.set(`lp:${id}`, price)
    }
    return marks
  }

  const hashscan = (txId: string) => {
    const [account, ts] = txId.split('@')
    return `https://hashscan.io/${network}/transaction/${account}-${(ts ?? '').replace('.', '-')}`
  }

  // Two tool calls at once must not both settle the same bet: run one settlement pass at a time.
  let settling: Promise<void> = Promise.resolve()
  function settleOpenPositions(): Promise<void> {
    const run = settling.then(settleOnce, settleOnce)
    settling = run.catch(() => undefined)
    return run
  }

  async function settleOnce(): Promise<void> {
    const books = replay(bookEvents(), config)
    const cache = new Map<string, Awaited<ReturnType<PolymarketClient['getSettlement']>>>()
    let settledAny = false
    for (const pod of ['pod_a', 'pod_b'] as Pod[]) {
      for (const pos of books.pods[pod].positions) {
        let s = cache.get(pos.market_id)
        if (!s) {
          try {
            s = await polymarket.getSettlement(pos.market_id)
          } catch {
            continue
          }
          cache.set(pos.market_id, s)
        }
        if (!s.settled) continue
        const won = s.winning_token_id === pos.token_id
        const payout = won ? pos.shares : 0
        const equity = podEquity(books.pods[pod], new Map()) - pos.shares * pos.avgPrice + payout
        await record({ pod, type: 'fill', data: { kind: 'settlement', token_id: pos.token_id, market_id: pos.market_id, shares: pos.shares, payout_usd: payout, won, equity_usd: equity } })
        settledAny = true
      }
    }
    // the page draws its P&L curve from marks, so post one right after a settlement: otherwise the result is on the chain but not on the curve
    if (settledAny) {
      const events = bookEvents()
      const books2 = replay(events, config)
      await postMarkIfChanged(events, books2, await allMarks(books2))
    }
  }

  async function writeStateChange(pod: Pod, before: string, equityAfter: number): Promise<void> {
    const books = replay(bookEvents(), config)
    const after = podStatus(books.pods[pod], equityAfter, books.fundHalted, config)
    if (after !== before) {
      const dd = drawdownPct(equityAfter, Math.max(books.pods[pod].peakEquityUsd, equityAfter))
      await record({ pod, type: 'state_change', data: { status: after, previous: before, drawdown_pct: dd, equity_usd: equityAfter } })
    }
  }

  const deny = async (tool: string, reason: string) => {
    await record({ pod: ownPod(role), type: 'deny', data: { tool, reason } })
    return failure('ROLE_DENIED', reason)
  }

  const veto = async (pod: Pod | null, reason: string, data: Record<string, unknown>) => {
    await record({ pod, type: 'veto', data: { reason, ...data } })
    return failure('VETOED', reason)
  }

  /** Dollars at work across both pods: open Polymarket cost plus open liquidity cost. */
  const exposureUsd = (books: ReturnType<typeof replay>) =>
    (['pod_a', 'pod_b'] as Pod[]).reduce(
      (sum, p) => sum + books.pods[p].positions.reduce((a, x) => a + x.shares * x.avgPrice, 0) + books.pods[p].lp.reduce((a, x) => a + x.costUsd, 0),
      0,
    )

  async function dispatch(name: ToolName, input: any) {
    const ok = (extra: Record<string, unknown>) => reply({ ok: true, mode, ...extra })
    switch (name) {
      case 'polymarket_list_markets': {
        if (mode === 'live' && config.live) {
          // Only show markets the fund would let you buy: they must end early enough to settle before the deadline.
          const now = Date.now()
          const latestEnd = Date.parse(config.live.deadlineIso) - config.live.settleBufferHours * 3_600_000
          const hours = Math.floor((latestEnd - now) / 3_600_000)
          const liveInfo = { fund_deadline: config.live.deadlineIso, latest_market_end: new Date(latestEnd).toISOString(), now: new Date(now).toISOString() }
          if (hours < 1) return ok({ markets: [], ...liveInfo, note: 'too close to the deadline: no market can settle in time' })
          const upDown = input.market_type === 'up_down'
          const within = Math.min(input.ending_within_hours ?? (upDown ? 1 : 168), hours, 168)
          // Keep only what the fund would let you buy: not decided (price near 0 or 1), deep enough, not about to close, and for
          // Up/Down never a 5-minute window. The filter runs inside the fetch so the soonest-ending junk cannot crowd out good markets.
          const keep = (m: MarketSummary): boolean =>
            upDown
              ? m.liquidity_usd >= 500 && Date.parse(m.end_date ?? '') > now + 180_000 && (updownWindowMinutes(m.question) ?? 15) >= 15
              : m.yes_price >= 0.03 && m.yes_price <= 0.97 && m.liquidity_usd >= 5000 && Date.parse(m.end_date ?? '') > now + 3_600_000
          const markets = await polymarket.listMarkets({ query: input.query, limit: input.limit, endingWithinHours: within, kind: input.market_type, accept: keep })
          return ok({ ...liveInfo, markets })
        }
        return ok({ markets: await polymarket.listMarkets({ query: input.query, limit: input.limit, endingWithinHours: input.ending_within_hours, kind: input.market_type }) })
      }

      case 'crypto_price_context': {
        const clock = deps.now ?? Date.now
        const start = Date.parse(input.window_start)
        const end = Date.parse(input.window_end)
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return failure('BAD_INPUT', 'window_start and window_end must be ISO times, start before end')
        const nowMs = clock()
        if (nowMs >= end) return failure('BAD_INPUT', 'this window has already ended')
        const asset = input.asset as (typeof CRYPTO_ASSETS)[number]
        const exchangeSpot = await cryptoPrice.spot(asset)
        // a server that has just started has no Chainlink price for a few seconds: wait briefly for the first one
        if (chainlink && chainlink.spot(asset) === undefined) await chainlink.ready?.(asset, 8000)
        const chainSpot = chainlink?.spot(asset)
        const spot = chainSpot ?? exchangeSpot
        const header = { asset, window_start: input.window_start, window_end: input.window_end, seconds_left: Math.round((end - nowMs) / 1000), source: chainSpot ? `Chainlink ${asset}/USD (the price Polymarket settles on)` : `Coinbase ${asset}-USD (Chainlink not available right now)` }
        if (nowMs < start) return ok({ ...header, spot, note: 'the window has not started, so there is no start price yet: treat it as 50 / 50' })
        const candles = await cryptoPrice.candles(asset, start - 75 * 60_000, nowMs)
        const first = candles.find((c) => c.t * 1000 >= start - 30_000)
        if (!first || first.t * 1000 - start > 60_000) return failure('UPSTREAM_ERROR', 'no price candle at the start of the window yet')
        const chainStart = chainlink?.twapAt(asset, start) ?? (end - start === 900_000 ? await deps.priceToBeat?.(asset, start) : undefined)
        // the start line is Chainlink's 60-second price at the window start; both ends must come from the same source, or the gap is wrong
        const sameSource = chainSpot !== undefined && chainStart !== undefined
        const startPrice = sameSource ? (chainStart as number) : first.open
        const livePrice = sameSource ? (chainSpot as number) : exchangeSpot
        const done = candles.filter((c) => c.t * 1000 + 60_000 <= nowMs).slice(-60)
        const odds = upDownOdds({ spot: livePrice, startPrice, secondsLeft: (end - nowMs) / 1000, closes: done.map((c) => c.close) })
        return ok({ ...header, source: sameSource ? header.source : `Coinbase ${asset}-USD (the Chainlink start price is not known yet, so both ends use Coinbase)`, ...odds })
      }

      case 'polymarket_get_orderbook':
        return ok({ ...(await polymarket.getOrderbook(input.token_id)) })

      case 'polymarket_place_order': {
        const pod = ownPod(role) as Pod
        const book = await polymarket.getOrderbook(input.token_id)
        const quote = quoteOrder(book, input.side, input.size_usd, mode !== 'live')
        const books = replay(bookEvents(), config)
        const b = books.pods[pod]
        const held = b.positions.find((p) => p.token_id === input.token_id)
        const marks = await allMarks(books)
        marks.set(input.token_id, book.mid)
        const equity = podEquity(b, marks)
        const statusBefore = podStatus(b, equity, books.fundHalted, config)
        const risk = checkOrder(
          {
            side: input.side, sizeUsd: input.size_usd, shares: quote.shares, heldShares: held?.shares ?? 0, cashUsd: b.cashUsd,
            allocationUsd: b.allocationUsd, equityUsd: equity, peakEquityUsd: Math.max(b.peakEquityUsd, equity), podHalted: b.halted, fundHalted: books.fundHalted,
          },
          config,
        )
        if (!risk.ok) return veto(pod, risk.reason, { token_id: input.token_id, side: input.side, size_usd: input.size_usd, rationale: input.rationale })
        assertDepth(book, input.side, quote.shares)
        const market = await polymarket.getMarketByToken(input.token_id)
        let liveFill: LiveFill | undefined
        if (mode === 'live') {
          if (!config.live || !deps.polymarketLive) return failure('BAD_INPUT', 'live Polymarket is not configured')
          if (input.side === 'buy') {
            const end = (await polymarket.getMarketEnd(input.token_id)) ?? null
            const gate = checkLiveGate({ kind: 'buy', sizeUsd: input.size_usd, confidence: input.confidence, rationale: input.rationale, exposureUsd: exposureUsd(books), marketEndIso: end, entryPrice: quote.price, heldShares: held?.shares ?? 0, operatorNote: input.operator_note, fallback: input.fallback, recentBuys: bookEvents().filter((e) => e.pod === pod && e.type === 'fill' && (e.data as { kind?: string; side?: string }).kind === 'prediction_trade' && (e.data as { side?: string }).side === 'buy' && Date.parse(e.ts) > (deps.now ?? Date.now)() - 14 * 60_000).length, secondsLeft: end ? (Date.parse(end) - (deps.now ?? Date.now)()) / 1000 : undefined, now: new Date() }, config.live)
            if (!gate.ok) return veto(pod, gate.reason, { token_id: input.token_id, side: input.side, size_usd: input.size_usd, confidence: input.confidence, rationale: input.rationale })
            const balanceUsd = await deps.balances?.polymarketUsd().catch(() => null) ?? null
            const floor = checkBalanceFloor({ balanceUsd, sizeUsd: input.size_usd, minBalanceUsd: config.live.minBalanceUsd, wallet: 'Polymarket wallet' })
            if (!floor.ok) return veto(pod, floor.reason, { token_id: input.token_id, side: input.side, size_usd: input.size_usd, balance_usd: balanceUsd })
          }
          await intent(pod, name, { token_id: input.token_id, side: input.side, size_usd: input.size_usd, confidence: input.confidence })
          const maxSlip = 0.03
          liveFill =
            input.side === 'buy'
              ? await deps.polymarketLive.buy({ tokenId: input.token_id, usd: input.size_usd, maxPrice: Math.min(0.99, round(quote.price + maxSlip)) })
              : await deps.polymarketLive.sell({ tokenId: input.token_id, shares: quote.shares, minPrice: Math.max(0.01, round(quote.price - maxSlip)) })
        }
        // In live mode the books record what the exchange really filled, not our pre-trade quote.
        const real = liveFill && liveFill.shares > 0 && liveFill.usd > 0 ? { price: liveFill.usd / liveFill.shares, shares: liveFill.shares, costUsd: liveFill.usd } : { price: quote.price, shares: quote.shares, costUsd: quote.costUsd }
        const mark = book.mid ?? real.price
        const equityAfter = equity + (input.side === 'buy' ? real.shares * mark - real.costUsd : real.costUsd - real.shares * mark)
        const fill = await record({
          pod, type: 'fill',
          data: { kind: 'prediction_trade', side: input.side, token_id: input.token_id, market_id: market.market_id, question: market.question, outcome: market.outcome, price: round(real.price), shares: round(real.shares), cost_usd: round(real.costUsd), equity_usd: equityAfter, rationale: labelled(input.rationale, input.operator_note), ...(input.operator_note ? { operator_directed: true, operator_note: input.operator_note } : {}), ...(liveFill ? { confidence: input.confidence, polymarket_order_id: liveFill.orderId, polygon_tx_hashes: liveFill.txHashes, polygonscan_urls: liveFill.txHashes.map((h) => `https://polygonscan.com/tx/${h}`) } : {}) },
        })
        let finalEquity = equityAfter
        if (config.feeBps > 0) {
          const fee = feeUsd(real.costUsd, config.feeBps)
          finalEquity = equityAfter - fee
          await record({ pod, type: 'cost', data: { kind: 'fee', amount_usd: fee, equity_usd: finalEquity } })
        }
        if (mode === 'live' && liveFill && market.fee_rate && market.fee_rate > 0) {
          // Polymarket charges takers shares x rate x price x (1 - price). Estimated from the market's published schedule.
          const fee = round(real.shares * market.fee_rate * real.price * (1 - real.price))
          finalEquity -= fee
          await record({ pod, type: 'cost', data: { kind: 'taker_fee', amount_usd: fee, rate: market.fee_rate, shares: round(real.shares), price: round(real.price), estimated: true, equity_usd: finalEquity } })
        }
        await writeStateChange(pod, statusBefore, finalEquity)
        return ok({ hedera: hederaRef(fill), order_id: liveFill?.orderId ?? fill.id, status: 'filled', simulated: mode !== 'live', ...(liveFill ? { polygonscan_urls: liveFill.txHashes.map((h) => `https://polygonscan.com/tx/${h}`) } : {}), pod, token_id: input.token_id, side: input.side, price: quote.price, shares: quote.shares, cost_usd: quote.costUsd, filled_at: fill.ts })
      }

      case 'saucerswap_get_pool_state':
        return ok({ ...(await saucer.getPoolState()) })

      case 'saucerswap_add_liquidity': {
        const pod = ownPod(role) as Pod
        const books = replay(bookEvents(), config)
        const b = books.pods[pod]
        const marks = await allMarks(books)
        const equity = podEquity(b, marks)
        const statusBefore = podStatus(b, equity, books.fundHalted, config)
        const risk = checkOrder(
          {
            side: 'buy', sizeUsd: input.budget_usd, shares: 0, heldShares: 0, cashUsd: b.cashUsd, allocationUsd: b.allocationUsd,
            equityUsd: equity, peakEquityUsd: Math.max(b.peakEquityUsd, equity), podHalted: b.halted, fundHalted: books.fundHalted,
          },
          config,
        )
        if (!risk.ok) return veto(pod, risk.reason, { tool: name, budget_usd: input.budget_usd, rationale: input.rationale })
        const state = await saucer.getPoolState()
        if (mode === 'live' && config.live) {
          const gate = checkLiveGate({ kind: 'lp_add', sizeUsd: input.budget_usd, confidence: input.confidence, rationale: input.rationale, exposureUsd: exposureUsd(books), operatorNote: input.operator_note, now: new Date() }, config.live)
          if (!gate.ok) return veto(pod, gate.reason, { tool: name, budget_usd: input.budget_usd, confidence: input.confidence, rationale: input.rationale })
          const balanceUsd = await deps.balances?.hederaUsd().catch(() => null) ?? null
          const floor = checkBalanceFloor({ balanceUsd, sizeUsd: input.budget_usd, minBalanceUsd: config.live.minBalanceUsd, wallet: 'Hedera wallet' })
          if (!floor.ok) return veto(pod, floor.reason, { tool: name, budget_usd: input.budget_usd, balance_usd: balanceUsd })
        }
        await intent(pod, name, { budget_usd: input.budget_usd })
        const result = await saucer.addLiquidity(input.budget_usd)
        const costUsd = result.hbar_spent * state.hbar_price_usd
        const equityAfterFill = equity - costUsd + result.lp_tokens * state.lp_price_usd
        const lpFill = await record({
          pod, type: 'fill',
          data: { kind: 'lp_add', pool_id: state.pool_contract_id, lp_tokens: result.lp_tokens, cost_usd: costUsd, usdc_amount: result.usdc_amount, hbar_amount: result.hbar_amount, tx_ids: result.tx_ids, equity_usd: equityAfterFill, rationale: labelled(input.rationale, input.operator_note), ...(input.operator_note ? { operator_directed: true, operator_note: input.operator_note } : {}) },
        })
        const gasUsd = result.fee_hbar * state.hbar_price_usd
        const finalEquity = equityAfterFill - gasUsd
        await record({ pod, type: 'cost', data: { kind: 'gas', amount_usd: gasUsd, fee_hbar: result.fee_hbar, tx_ids: result.tx_ids, equity_usd: finalEquity } })
        await writeStateChange(pod, statusBefore, finalEquity)
        return ok({ hedera: hederaRef(lpFill), simulated: false, network: `hedera-${network}`, pod, pool_contract_id: state.pool_contract_id, lp_tokens: result.lp_tokens, usdc_amount: result.usdc_amount, hbar_amount: result.hbar_amount, cost_usd: costUsd, fee_hbar: result.fee_hbar, tx_ids: result.tx_ids, hashscan_urls: result.tx_ids.map(hashscan) })
      }

      case 'saucerswap_remove_liquidity': {
        const pod = ownPod(role) as Pod
        const books = replay(bookEvents(), config)
        const b = books.pods[pod]
        const state = await saucer.getPoolState()
        const held = b.lp.find((l) => l.pool_id === state.pool_contract_id)
        const marks = await allMarks(books)
        const equity = podEquity(b, marks)
        const statusBefore = podStatus(b, equity, books.fundHalted, config)
        const risk = checkOrder(
          {
            side: 'sell', sizeUsd: 0, shares: input.lp_tokens, heldShares: held?.lpTokens ?? 0, cashUsd: b.cashUsd, allocationUsd: b.allocationUsd,
            equityUsd: equity, peakEquityUsd: Math.max(b.peakEquityUsd, equity), podHalted: b.halted, fundHalted: books.fundHalted,
          },
          config,
        )
        if (!risk.ok) return veto(pod, risk.reason, { tool: name, lp_tokens: input.lp_tokens, rationale: input.rationale })
        await intent(pod, name, { lp_tokens: input.lp_tokens })
        const result = await saucer.removeLiquidity(input.lp_tokens)
        const proceedsUsd = result.usdc_out * state.usdc_price_usd + result.hbar_out * state.hbar_price_usd
        const equityAfterFill = equity - input.lp_tokens * state.lp_price_usd + proceedsUsd
        const lpFill = await record({
          pod, type: 'fill',
          data: { kind: 'lp_remove', pool_id: state.pool_contract_id, lp_tokens: input.lp_tokens, proceeds_usd: proceedsUsd, usdc_amount: result.usdc_out, hbar_amount: result.hbar_out, tx_ids: result.tx_ids, equity_usd: equityAfterFill, rationale: input.rationale },
        })
        const gasUsd = result.fee_hbar * state.hbar_price_usd
        const finalEquity = equityAfterFill - gasUsd
        await record({ pod, type: 'cost', data: { kind: 'gas', amount_usd: gasUsd, fee_hbar: result.fee_hbar, tx_ids: result.tx_ids, equity_usd: finalEquity } })
        await writeStateChange(pod, statusBefore, finalEquity)
        return ok({ hedera: hederaRef(lpFill), simulated: false, network: `hedera-${network}`, pod, pool_contract_id: state.pool_contract_id, lp_tokens: input.lp_tokens, usdc_out: result.usdc_out, hbar_out: result.hbar_out, proceeds_usd: proceedsUsd, fee_hbar: result.fee_hbar, tx_ids: result.tx_ids, hashscan_urls: result.tx_ids.map(hashscan) })
      }

      case 'pyth_pay_price_update': {
        if (mode === 'live') return failure('BAD_INPUT', 'the Pyth update is a testnet tool and is switched off in live mode')
        const pod: Pod = 'pod_b'
        await intent(pod, name, {})
        const result = await pyth.payUpdate()
        const books = replay(bookEvents(), config)
        const equityAfter = podEquity(books.pods[pod], await allMarks(books)) - result.cost_usd
        await record({ pod, type: 'cost', data: { kind: 'oracle', amount_usd: result.cost_usd, tx_hash: result.tx_hash, fee_hbar: result.fee_hbar, price_usd: result.price_usd, equity_usd: equityAfter, rationale: input.rationale } })
        return ok({ ...result })
      }

      case 'fund_get_positions': {
        const pods: Pod[] = input.pod ? [input.pod] : role === 'tywin' ? ['pod_a', 'pod_b'] : [ownPod(role) as Pod]
        for (const p of pods) if (!canSeePod(role, p)) return deny(name, `${role} may not see ${p}`)
        const events = bookEvents()
        const books = replay(events, config)
        const marks = await allMarks(books)
        await postMarkIfChanged(events, books, marks)
        const wallets =
          mode === 'live' && config.live && deps.balances
            ? await Promise.all([deps.balances.polymarketUsd().catch(() => null), deps.balances.hederaUsd().catch(() => null)]).then(([polymarket, hedera]) => ({
                polymarket_wallet_usd: polymarket === null ? null : round(polymarket),
                hedera_wallet_usd: hedera === null ? null : round(hedera),
                reserve_usd: config.live!.minBalanceUsd,
                note: 'real balances read from the chains; every order must leave each wallet at or above the reserve',
              }))
            : undefined
        return ok({ pods: buildPositions({ events, config, marks, pods }), ...(wallets ? { wallets } : {}) })
      }

      case 'fund_get_results': {
        const pods: Pod[] = input.pod ? [input.pod] : role === 'tywin' ? ['pod_a', 'pod_b'] : [ownPod(role) as Pod]
        for (const p of pods) if (!canSeePod(role, p)) return deny(name, `${role} may not see ${p}`)
        const events = bookEvents()
        const results = pods.map((p) => buildResults(events, p, input.limit ?? 10))
        const links = await hederaLinksFor(results.flatMap((r) => [...r.recent_trades.map((t) => t.ref), ...r.liquidity.recent.map((l) => l.ref)]))
        const withLink = <T extends { ref: string }>(x: T) => ({ ...x, hedera_url: links.get(x.ref) ?? null })
        return ok({
          hedera: hederaRef(),
          note: 'hedera_url on each trade is its exact HashScan transaction; null means it was not found on the topic yet. Quote it as given, never build a link yourself.',
          pods: results.map((r) => ({ ...r, recent_trades: r.recent_trades.map(withLink), liquidity: { ...r.liquidity, recent: r.liquidity.recent.map(withLink) } })),
        })
      }

      case 'fund_record_reflection': {
        const pod = ownPod(role) as Pod
        const view = buildResults(bookEvents(), pod, 30)
        if (!view.needs_reflection.includes(input.ref)) return failure('BAD_INPUT', 'that ref is not a finished trade of yours without a reflection; use a ref from needs_reflection in fund_get_results')
        const won = view.recent_trades.find((t) => t.ref === input.ref)?.status
        await record({ pod, type: 'state_change', data: { kind: 'reflection', ref: input.ref, expected: input.expected, happened: input.happened, why: input.why, next_time: input.next_time, ...(won && won !== 'open' ? { outcome: won } : {}) } })
        return ok({ recorded: true, remaining_to_reflect: view.needs_reflection.length - 1 })
      }

      case 'fund_get_scorecard': {
        const scope: Pod | 'fund' = input.pod ?? (role === 'tywin' ? 'fund' : (ownPod(role) as Pod))
        if (!canSeePod(role, scope)) return deny(name, `${role} may not see ${scope}`)
        const events = bookEvents()
        const books = replay(events, config)
        const marks = await allMarks(books)
        await postMarkIfChanged(events, books, marks)
        return ok({ ...buildScorecard({ events, config, marks, scope, asOf: new Date().toISOString() }) })
      }

      case 'fund_set_allocation': {
        const pod = input.pod as Pod
        if (input.amount_usd > config.fundBankrollUsd) return veto(pod, 'over bankroll', { amount_usd: input.amount_usd })
        const books = replay(bookEvents(), config)
        const other = books.pods[pod === 'pod_a' ? 'pod_b' : 'pod_a']
        if (input.amount_usd + other.allocationUsd > config.fundBankrollUsd + 1e-9) return veto(pod, 'over bankroll', { amount_usd: input.amount_usd })
        const b = books.pods[pod]
        const delta = input.amount_usd - b.allocationUsd
        if (b.cashUsd + delta < -1e-9) return veto(pod, 'cash tied up in positions', { amount_usd: input.amount_usd })
        const equityAfter = podEquity(b, await allMarks(books)) + delta
        await record({ pod, type: 'allocation', data: { amount_usd: input.amount_usd, previous_usd: b.allocationUsd, equity_usd: equityAfter } })
        return ok({ pod, allocation_usd: input.amount_usd, cash_usd: b.cashUsd + delta })
      }

      case 'fund_book_overhead': {
        await record({ pod: null, type: 'cost', data: { kind: 'overhead', amount_usd: input.amount_usd, source: input.source, self_reported: true, ...(input.note ? { note: input.note } : {}) } })
        return ok({ booked_usd: input.amount_usd, source: input.source, self_reported: true })
      }

      case 'fund_set_halt': {
        const data: Record<string, unknown> = { scope: input.scope, on: input.on, reason: input.reason }
        if (!input.on) {
          const books = replay(bookEvents(), config)
          const marks = await allMarks(books)
          data.equity_usd_by_pod = { pod_a: podEquity(books.pods.pod_a, marks), pod_b: podEquity(books.pods.pod_b, marks) }
        }
        await record({ pod: null, type: 'halt', data })
        return ok({ scope: input.scope, halted: input.on })
      }
    }
  }

  const server = new Server({ name: `ai-pod-fund-${mode}`, version: '0.1.0' }, { capabilities: { tools: {} } })

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: toolsFor(role).map((name) => ({
      name,
      description: DESCRIPTIONS[name],
      inputSchema: z.toJSONSchema(SCHEMAS[name], { io: 'input' }) as { type: 'object'; [k: string]: unknown },
    })),
  }))

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params.name as ToolName
    try {
      if (!allowed.has(name)) return await deny(String(name), `${role} may not call ${String(name)}`)
      const parsed = SCHEMAS[name].safeParse(req.params.arguments ?? {})
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        return failure('BAD_INPUT', `${issue?.path.join('.') || 'input'}: ${issue?.message ?? 'invalid'}`)
      }
      await settleOpenPositions()
      return await dispatch(name, parsed.data)
    } catch (err) {
      if (err instanceof ToolError) return failure(err.code, err.message)
      return failure('UPSTREAM_ERROR', `unexpected error: ${(err as Error).message}`)
    }
  })

  return server
}

async function main(): Promise<void> {
  try {
    // real-money keys live in .env.live, apart from the test .env, and only a live server loads them
    process.loadEnvFile(new URL(process.env.MODE === 'live' ? '../.env.live' : '../.env', import.meta.url))
  } catch {
    // no .env file: settings come from the environment
  }
  let config: Config
  try {
    config = loadConfig(process.env)
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n`)
      process.exit(1)
    }
    throw err
  }
  const ledger = new Ledger(config.ledgerPath)
  if (config.hedera) {
    try {
      const sync = await rebuildCacheIfEmpty(ledger, config.mirrorUrl, config.hedera.topicId)
      if (sync.rebuilt) process.stderr.write(`rebuilt the local cache from the topic: ${sync.events} events\n`)
    } catch (err) {
      process.stderr.write(`could not read the topic to rebuild the cache: ${(err as Error).message}\n`)
    }
  }
  const server = createFundServer({
    config,
    ledger,
    polymarket: new PolymarketClient(),
    pyth: new PythClient(config, { apiKey: config.pythApiKey, accountId: config.hedera?.accountId, privateKey: config.hedera?.privateKey }),
    saucer: new SaucerSwapClient(
      config.saucer,
      fetch,
      config.hedera ? createHederaSaucerExecutor(config.hedera, config.saucer, config.mirrorUrl) : undefined,
      config.hedera ? [config.hedera.privateKey] : [],
    ),
    mirror: createHcsMirror(config.hedera),
    polymarketLive: config.polymarketLive ? createPolymarketLive(config.polymarketLive) : undefined,
    chainlink: config.polymarketLive ? startChainlinkFeed(config.polymarketLive, undefined, (m) => process.stderr.write(`${m}\n`)) : undefined,
    priceToBeat: config.polymarketLive ? (asset, startMs) => fetchPriceToBeat(asset, startMs) : undefined,
    // every live role reads the real wallet balances (public addresses only): Tywin reports them and every order is checked against them
    balances:
      config.live && config.hedera && (config.polymarketLive?.walletAddress ?? process.env.POLYMARKET_WALLET_ADDRESS)
        ? {
            polymarketUsd: () => polymarketBalanceUsd((config.polymarketLive?.walletAddress ?? process.env.POLYMARKET_WALLET_ADDRESS)!.trim(), { rpcUrl: process.env.POLYGON_RPC_URL }),
            hederaUsd: () => hederaBalanceUsd(config.hedera!.accountId, { mirrorUrl: config.mirrorUrl }).then((b) => b.totalUsd),
          }
        : undefined,
  })
  await server.connect(new StdioServerTransport())
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    process.stderr.write(`${String(err?.message ?? err)}\n`)
    process.exit(1)
  })
}
