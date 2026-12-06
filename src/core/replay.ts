import type { Config } from '../config.js'
import type { LedgerEvent, Pod } from '../types.js'

export interface Position {
  token_id: string
  market_id: string
  question: string
  outcome: string
  shares: number
  avgPrice: number
  realizedUsd: number
}

export interface LpPosition {
  pool_id: string
  lpTokens: number
  costUsd: number
}

export interface ClosedPosition {
  token_id: string
  realizedPnlUsd: number
}

export interface PodBooks {
  allocationUsd: number
  netDepositsUsd: number
  cashUsd: number
  positions: Position[]
  lp: LpPosition[]
  closed: ClosedPosition[]
  costsUsd: number
  trades: number
  peakEquityUsd: number
  maxDrawdownPct: number
  halted: boolean
}

export interface Books {
  pods: Record<Pod, PodBooks>
  fundHalted: boolean
  /** fund-level overhead (inference), self-reported; kept out of every pod's equity so trading P&L stays clean */
  overheadUsd: number
}

const DUST = 1e-5

export function replay(events: LedgerEvent[], config: Config): Books {
  const fresh = (pod: Pod): PodBooks => ({
    allocationUsd: config.podStartUsd[pod],
    netDepositsUsd: config.podStartUsd[pod],
    cashUsd: config.podStartUsd[pod],
    positions: [],
    lp: [],
    closed: [],
    costsUsd: 0,
    trades: 0,
    peakEquityUsd: config.podStartUsd[pod],
    maxDrawdownPct: 0,
    halted: false,
  })
  const lpRealized = new Map<string, number>()
  const books: Books = { pods: { pod_a: fresh('pod_a'), pod_b: fresh('pod_b') }, fundHalted: false, overheadUsd: 0 }

  const snapshot = (pod: PodBooks, reported: unknown) => {
    if (typeof reported !== 'number') return
    // A pod holding only prediction shares can never be worth more than its cash plus $1 per share. An equity above that came from a bad
    // earlier calculation (for example a settlement counted twice), so it must not set the peak that drawdown halts are measured from.
    const ceiling = pod.lp.length === 0 ? pod.cashUsd + pod.positions.reduce((sum, p) => sum + p.shares, 0) : Infinity
    const equity = Math.min(reported, ceiling)
    pod.peakEquityUsd = Math.max(pod.peakEquityUsd, equity)
    const dd = pod.peakEquityUsd > 0 ? ((pod.peakEquityUsd - equity) / pod.peakEquityUsd) * 100 : 0
    pod.maxDrawdownPct = Math.max(pod.maxDrawdownPct, dd)
  }

  for (const e of events) {
    const d = e.data as Record<string, any>
    if (e.type === 'halt') {
      const scope = d.scope as string
      const on = d.on === true
      if (scope === 'fund') books.fundHalted = on
      const pods: Pod[] = scope === 'fund' ? ['pod_a', 'pod_b'] : [scope as Pod]
      for (const p of pods) {
        if (scope !== 'fund') books.pods[p].halted = on
        if (!on) {
          const eq = d.equity_usd_by_pod?.[p]
          if (typeof eq === 'number') books.pods[p].peakEquityUsd = eq
          if (scope === 'fund') books.pods[p].halted = false
        }
      }
      continue
    }
    if (e.type === 'cost' && !e.pod) {
      if (d.kind === 'overhead' && typeof d.amount_usd === 'number') books.overheadUsd += d.amount_usd
      continue
    }
    if (!e.pod) continue
    const pod = books.pods[e.pod]
    if (e.type === 'fill') {
      pod.trades += 1
      if (d.kind === 'prediction_trade') {
        const idx = pod.positions.findIndex((p) => p.token_id === d.token_id)
        if (d.side === 'buy') {
          pod.cashUsd -= d.cost_usd
          const pos = pod.positions[idx]
          if (pos) {
            const total = pos.shares + d.shares
            pos.avgPrice = (pos.avgPrice * pos.shares + d.price * d.shares) / total
            pos.shares = total
          } else {
            pod.positions.push({ token_id: d.token_id, market_id: d.market_id, question: d.question, outcome: d.outcome, shares: d.shares, avgPrice: d.price, realizedUsd: 0 })
          }
        } else {
          pod.cashUsd += d.cost_usd
          const pos = pod.positions[idx]
          if (pos) {
            pos.realizedUsd += (d.price - pos.avgPrice) * d.shares
            pos.shares -= d.shares
            if (pos.shares < DUST) {
              pod.closed.push({ token_id: pos.token_id, realizedPnlUsd: pos.realizedUsd })
              pod.positions.splice(idx, 1)
            }
          }
        }
      } else if (d.kind === 'lp_add') {
        pod.cashUsd -= d.cost_usd
        const held = pod.lp.find((l) => l.pool_id === d.pool_id)
        if (held) {
          held.lpTokens += d.lp_tokens
          held.costUsd += d.cost_usd
        } else {
          pod.lp.push({ pool_id: d.pool_id, lpTokens: d.lp_tokens, costUsd: d.cost_usd })
        }
      } else if (d.kind === 'lp_remove') {
        pod.cashUsd += d.proceeds_usd
        const idx = pod.lp.findIndex((l) => l.pool_id === d.pool_id)
        const held = pod.lp[idx]
        if (held) {
          const basis = held.lpTokens > 0 ? held.costUsd * (d.lp_tokens / held.lpTokens) : 0
          const key = `${e.pod}:${d.pool_id}`
          lpRealized.set(key, (lpRealized.get(key) ?? 0) + d.proceeds_usd - basis)
          held.lpTokens -= d.lp_tokens
          held.costUsd -= basis
          if (held.lpTokens < DUST) {
            pod.closed.push({ token_id: `lp:${d.pool_id}`, realizedPnlUsd: lpRealized.get(key) ?? 0 })
            lpRealized.delete(key)
            pod.lp.splice(idx, 1)
          }
        }
      } else if (d.kind === 'settlement') {
        const idx = pod.positions.findIndex((p) => p.token_id === d.token_id)
        const pos = pod.positions[idx]
        // A settlement pays only an open position. Two agents can both write the same settlement; the second one is ignored, so cash is never paid twice.
        if (pos) {
          pod.cashUsd += d.payout_usd
          pod.closed.push({ token_id: pos.token_id, realizedPnlUsd: pos.realizedUsd + d.payout_usd - pos.shares * pos.avgPrice })
          pod.positions.splice(idx, 1)
        }
      }
      snapshot(pod, d.equity_usd)
    } else if (e.type === 'cost') {
      pod.cashUsd -= d.amount_usd
      pod.costsUsd += d.amount_usd
      snapshot(pod, d.equity_usd)
    } else if (e.type === 'allocation') {
      const delta = d.amount_usd - d.previous_usd
      pod.allocationUsd = d.amount_usd
      pod.netDepositsUsd += delta
      pod.cashUsd += delta
      pod.peakEquityUsd += delta
      snapshot(pod, d.equity_usd)
    } else if (e.type === 'state_change') {
      snapshot(pod, d.equity_usd)
    }
  }
  return books
}
