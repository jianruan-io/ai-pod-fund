import type { Config } from './config.js'
import { drawdownPct } from './risk.js'
import { replay, type PodBooks } from './core/replay.js'
import type { LedgerEvent, Mode, Pod } from './types.js'

export type Marks = Map<string, number | null>
export type Status = 'active' | 'halved' | 'halted'

export interface Scorecard {
  mode: Mode
  pod: Pod | 'fund'
  allocation_usd: number
  equity_usd: number
  net_pnl_usd: number
  return_pct: number
  current_drawdown_pct: number
  max_drawdown_pct: number
  win_rate: number | null
  trades: number
  costs_usd: number
  /** fund scope only: self-reported inference overhead, not part of net P&L */
  overhead_usd?: number
  status: Status
  as_of: string
}

export interface LiquidityView {
  pool_id: string
  lp_tokens: number
  cost_usd: number
  lp_price_usd: number
  value_usd: number
  unrealized_pnl_usd: number
  mark_stale?: true
}

export interface PositionView {
  token_id: string
  market_id: string
  question: string
  outcome: string
  shares: number
  avg_price: number
  mark_price: number
  value_usd: number
  unrealized_pnl_usd: number
  mark_stale?: true
}

const EPS = 1e-9

function markOf(marks: Marks, token: string, avg: number): { price: number; stale: boolean } {
  const m = marks.get(token)
  return m === null || m === undefined ? { price: avg, stale: true } : { price: m, stale: false }
}

function lpValue(marks: Marks, l: { pool_id: string; lpTokens: number; costUsd: number }): { price: number; stale: boolean } {
  const m = marks.get(`lp:${l.pool_id}`)
  if (m === null || m === undefined) return { price: l.lpTokens > 0 ? l.costUsd / l.lpTokens : 0, stale: true }
  return { price: m, stale: false }
}

export function podEquity(pod: PodBooks, marks: Marks): number {
  return (
    pod.cashUsd +
    pod.positions.reduce((sum, p) => sum + p.shares * markOf(marks, p.token_id, p.avgPrice).price, 0) +
    pod.lp.reduce((sum, l) => sum + l.lpTokens * lpValue(marks, l).price, 0)
  )
}

export function podStatus(pod: PodBooks, equity: number, fundHalted: boolean, config: Pick<Config, 'halveAtPct' | 'haltAtPct'>): Status {
  const dd = drawdownPct(equity, Math.max(pod.peakEquityUsd, equity))
  if (fundHalted || pod.halted || dd >= config.haltAtPct - EPS) return 'halted'
  if (dd >= config.halveAtPct - EPS) return 'halved'
  return 'active'
}

export function buildPositions(args: { events: LedgerEvent[]; config: Config; marks: Marks; pods: Pod[] }) {
  const books = replay(args.events, args.config)
  return args.pods.map((pod) => ({
    pod,
    cash_usd: books.pods[pod].cashUsd,
    liquidity: books.pods[pod].lp.map((l): LiquidityView => {
      const mark = lpValue(args.marks, l)
      return {
        pool_id: l.pool_id, lp_tokens: l.lpTokens, cost_usd: l.costUsd, lp_price_usd: mark.price,
        value_usd: l.lpTokens * mark.price, unrealized_pnl_usd: l.lpTokens * mark.price - l.costUsd, ...(mark.stale ? { mark_stale: true as const } : {}),
      }
    }),
    positions: books.pods[pod].positions.map((p): PositionView => {
      const mark = markOf(args.marks, p.token_id, p.avgPrice)
      return {
        token_id: p.token_id, market_id: p.market_id, question: p.question, outcome: p.outcome, shares: p.shares,
        avg_price: p.avgPrice, mark_price: mark.price, value_usd: p.shares * mark.price,
        unrealized_pnl_usd: p.shares * (mark.price - p.avgPrice), ...(mark.stale ? { mark_stale: true as const } : {}),
      }
    }),
  }))
}

export function buildScorecard(args: { events: LedgerEvent[]; config: Config; marks: Marks; scope: Pod | 'fund'; asOf: string }): Scorecard {
  const { config } = args
  const books = replay(args.events, config)
  const pods: Pod[] = args.scope === 'fund' ? ['pod_a', 'pod_b'] : [args.scope]
  let equity = 0, deposits = 0, allocation = 0, peak = 0, maxDd = 0, trades = 0, costs = 0, closed = 0, wins = 0
  let rank = 0
  const order: Status[] = ['active', 'halved', 'halted']
  for (const p of pods) {
    const b = books.pods[p]
    const eq = podEquity(b, args.marks)
    equity += eq
    deposits += b.netDepositsUsd
    allocation += b.allocationUsd
    peak += Math.max(b.peakEquityUsd, eq)
    maxDd = Math.max(maxDd, b.maxDrawdownPct, drawdownPct(eq, Math.max(b.peakEquityUsd, eq)))
    trades += b.trades
    costs += b.costsUsd
    closed += b.closed.length
    wins += b.closed.filter((c) => c.realizedPnlUsd > 0).length
    rank = Math.max(rank, order.indexOf(podStatus(b, eq, books.fundHalted, config)))
  }
  const status: Status = books.fundHalted ? 'halted' : (order[rank] as Status)
  const netPnl = equity - deposits
  return {
    mode: config.mode,
    pod: args.scope,
    allocation_usd: allocation,
    equity_usd: equity,
    net_pnl_usd: netPnl,
    return_pct: deposits > 0 ? (netPnl / deposits) * 100 : 0,
    current_drawdown_pct: drawdownPct(equity, peak),
    max_drawdown_pct: maxDd,
    win_rate: closed === 0 ? null : wins / closed,
    trades,
    costs_usd: costs,
    ...(args.scope === 'fund' && books.overheadUsd > 0 ? { overhead_usd: books.overheadUsd } : {}),
    status,
    as_of: args.asOf,
  }
}
