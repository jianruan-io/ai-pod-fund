// Feedback loop for the agents: what happened to their past trades, and what that says about their own judgement.
// Pure functions over the ledger events, so the numbers are exactly what the chain holds. Nothing is estimated.
import type { LedgerEvent, Pod } from './types.js'

export interface Reflection {
  expected: string
  happened: string
  why: string
  next_time: string
}

export interface TradeResult {
  /** pass this to fund_record_reflection */
  ref: string
  at: string
  market: string
  side: string
  price_paid: number
  cost_usd: number
  stated_confidence: number | null
  /** what the agent wrote when it placed the trade: its reasoning at the time */
  reasoning_at_the_time: string
  operator_directed: boolean
  status: 'open' | 'won' | 'lost'
  /** plain words: what you bet, and what really happened */
  what_happened: string | null
  reflection: Reflection | null
  /** payout minus cost, before fees; null while open */
  profit_usd: number | null
}

export interface LiquidityResult {
  ref: string
  at: string
  kind: 'added' | 'removed'
  usd: number
  pool_id: string
  reflection: Reflection | null
}

export interface ResultsView {
  pod: Pod
  settled: number
  open: number
  wins: number
  losses: number
  win_rate: number | null
  net_profit_usd: number
  fees_and_gas_usd: number
  average_price_paid: number | null
  average_stated_confidence: number | null
  /** win rate by the price paid, so the agent sees which price range actually pays */
  by_price: { range: string; trades: number; wins: number; profit_usd: number }[]
  recent_trades: TradeResult[]
  liquidity: { added_usd: number; removed_usd: number; gas_usd: number; recent: LiquidityResult[] }
  /** settled trades and liquidity exits with no reflection yet: write one (fund_record_reflection) before choosing the next trade */
  needs_reflection: string[]
  /** what the agent itself concluded after earlier trades, newest first: read these before acting */
  my_past_lessons: { ref: string; next_time: string; was_right: boolean | null }[]
  /** plain-English reading of the numbers above, computed here, never guessed */
  lessons: string[]
}

const r2 = (x: number) => Math.round(x * 100) / 100
const r3 = (x: number) => Math.round(x * 1000) / 1000
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null)

const RANGES: [string, number, number][] = [
  ['under 0.60', 0, 0.6],
  ['0.60 to 0.79', 0.6, 0.8],
  ['0.80 to 0.89', 0.8, 0.9],
  ['0.90 and up', 0.9, 1.01],
]

export function buildResults(events: LedgerEvent[], pod: Pod, limit = 10): ResultsView {
  const reflections = new Map<string, Reflection & { ts: string }>()
  for (const e of events) {
    const d = e.data as Record<string, unknown>
    if (e.pod === pod && e.type === 'state_change' && d.kind === 'reflection' && typeof d.ref === 'string') {
      reflections.set(d.ref, { expected: String(d.expected ?? ''), happened: String(d.happened ?? ''), why: String(d.why ?? ''), next_time: String(d.next_time ?? ''), ts: e.ts })
    }
  }
  const reflectionOf = (ref: string): Reflection | null => {
    const x = reflections.get(ref)
    return x ? { expected: x.expected, happened: x.happened, why: x.why, next_time: x.next_time } : null
  }
  const trades: (TradeResult & { token: string; market_id: string })[] = []
  const liquidity: LiquidityResult[] = []
  let fees = 0
  let gas = 0
  let added = 0
  let removed = 0
  for (const e of events) {
    if (e.pod !== pod) continue
    const d = e.data as Record<string, unknown>
    if (e.type === 'cost') {
      const amount = num(d.amount_usd) ?? 0
      fees += amount
      if (d.kind === 'gas') gas += amount
      continue
    }
    if (e.type !== 'fill') continue
    if (d.kind === 'prediction_trade' && d.side === 'buy') {
      trades.push({
        ref: e.id,
        at: e.ts,
        market: String(d.question ?? ''),
        side: String(d.outcome ?? ''),
        price_paid: r3(num(d.price) ?? 0),
        cost_usd: r2(num(d.cost_usd) ?? 0),
        stated_confidence: num(d.confidence),
        reasoning_at_the_time: String(d.rationale ?? ''),
        operator_directed: d.operator_directed === true,
        status: 'open',
        what_happened: null,
        reflection: reflectionOf(e.id),
        profit_usd: null,
        token: String(d.token_id ?? ''),
        market_id: String(d.market_id ?? ''),
      })
    } else if (d.kind === 'settlement') {
      const t = [...trades].reverse().find((x) => x.status === 'open' && x.token === String(d.token_id ?? '') && x.market_id === String(d.market_id ?? ''))
      if (t) {
        const payout = num(d.payout_usd) ?? 0
        t.status = d.won === true ? 'won' : 'lost'
        t.profit_usd = r2(payout - t.cost_usd)
        t.what_happened = `You bet ${t.side.toUpperCase()} at ${t.price_paid}${t.stated_confidence !== null ? ` saying ${Math.round(t.stated_confidence * 100)}% to win` : ''}. It ${d.won === true ? 'WON' : 'LOST'}: ${d.won === true ? 'paid' : 'cost'} $${Math.abs(t.profit_usd).toFixed(2)}.`
      }
    } else if (d.kind === 'lp_add') {
      const usd = num(d.cost_usd) ?? 0
      added += usd
      liquidity.push({ ref: e.id, at: e.ts, kind: 'added', usd: r2(usd), pool_id: String(d.pool_id ?? ''), reflection: null })
    } else if (d.kind === 'lp_remove') {
      const usd = num(d.proceeds_usd) ?? 0
      removed += usd
      liquidity.push({ ref: e.id, at: e.ts, kind: 'removed', usd: r2(usd), pool_id: String(d.pool_id ?? ''), reflection: reflectionOf(e.id) })
    }
  }

  const done = trades.filter((t) => t.status !== 'open')
  const wins = done.filter((t) => t.status === 'won').length
  const losses = done.length - wins
  const net = done.reduce((s, t) => s + (t.profit_usd ?? 0), 0)
  const avg = (xs: number[]) => (xs.length ? r3(xs.reduce((a, b) => a + b, 0) / xs.length) : null)
  const confs = done.map((t) => t.stated_confidence).filter((x): x is number => x !== null)
  const by_price = RANGES.map(([range, lo, hi]) => {
    const inRange = done.filter((t) => t.price_paid >= lo && t.price_paid < hi)
    return { range, trades: inRange.length, wins: inRange.filter((t) => t.status === 'won').length, profit_usd: r2(inRange.reduce((s, t) => s + (t.profit_usd ?? 0), 0)) }
  }).filter((b) => b.trades > 0)

  const lessons: string[] = []
  if (done.length === 0) lessons.push('No trade has settled yet, so there is nothing to learn from. Keep each trade small and say your honest numbers.')
  else {
    const rate = wins / done.length
    lessons.push(`${wins} of ${done.length} settled trades won (${Math.round(rate * 100)}%), net ${net >= 0 ? '+' : '-'}$${Math.abs(r2(net)).toFixed(2)} before fees.`)
    const avgConf = avg(confs)
    if (avgConf !== null && done.length >= 3) {
      if (avgConf - rate > 0.1) lessons.push(`You were too confident: you said about ${Math.round(avgConf * 100)}% but won ${Math.round(rate * 100)}%. Lower your confidence numbers and avoid the price ranges below that lost money.`)
      else if (rate - avgConf > 0.1) lessons.push(`You were too cautious: you said about ${Math.round(avgConf * 100)}% but won ${Math.round(rate * 100)}%.`)
    }
    const bad = by_price.filter((b) => b.trades >= 2 && b.profit_usd < 0)
    if (bad.length) lessons.push(`Price ranges that lost money so far: ${bad.map((b) => `${b.range} (${b.wins}/${b.trades} won, ${b.profit_usd < 0 ? '-' : '+'}$${Math.abs(b.profit_usd).toFixed(2)})`).join(', ')}. Prefer the others unless the numbers clearly say otherwise.`)
    const good = by_price.filter((b) => b.trades >= 2 && b.profit_usd > 0)
    if (good.length) lessons.push(`Price ranges that paid: ${good.map((b) => `${b.range} (${b.wins}/${b.trades} won, +$${b.profit_usd.toFixed(2)})`).join(', ')}.`)
    const recent = done.slice(-3)
    if (recent.length === 3 && recent.every((t) => t.status === 'lost')) lessons.push('Your last 3 settled trades all lost. Do not size up. Look at what they had in common (coin, time left, price) and pick differently.')
  }
  if (liquidity.length) lessons.push(`Liquidity so far: $${r2(added)} added, $${r2(removed)} taken out, $${r2(gas)} spent on gas. Fees only come back if the pool is busy enough, so compare the fees earned with the gas before adding again.`)

  const needs = [...done.filter((t) => !t.reflection).map((t) => t.ref), ...liquidity.filter((l) => l.kind === 'removed' && !l.reflection).map((l) => l.ref)]
  if (needs.length) lessons.push(`You have ${needs.length} finished trade${needs.length === 1 ? '' : 's'} you have not reflected on yet. Write one reflection each with fund_record_reflection BEFORE you choose the next trade: what you expected, what happened, why, and what you will do differently.`)
  const past = [...reflections.entries()].sort((a, b) => b[1].ts.localeCompare(a[1].ts)).slice(0, 5)
  const outcomeOf = (ref: string): boolean | null => {
    const t = trades.find((x) => x.ref === ref)
    return t && t.status !== 'open' ? t.status === 'won' : null
  }

  return {
    pod,
    settled: done.length,
    open: trades.length - done.length,
    wins,
    losses,
    win_rate: done.length ? r3(wins / done.length) : null,
    net_profit_usd: r2(net),
    fees_and_gas_usd: r2(fees),
    average_price_paid: avg(done.map((t) => t.price_paid)),
    average_stated_confidence: avg(confs),
    by_price,
    recent_trades: trades.slice(-limit).reverse().map(({ token: _t, market_id: _m, ...t }) => t),
    liquidity: { added_usd: r2(added), removed_usd: r2(removed), gas_usd: r2(gas), recent: liquidity.slice(-limit).reverse() },
    needs_reflection: needs,
    my_past_lessons: past.map(([ref, x]) => ({ ref, next_time: x.next_time, was_right: outcomeOf(ref) })),
    lessons,
  }
}
