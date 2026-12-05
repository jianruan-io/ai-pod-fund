// Real-money guard rails. Pure functions, so they are easy to test and cannot touch the network.
export interface LiveSettings {
  /** hard stop: every position must be closed or resolved by this moment (ISO 8601 with offset) */
  deadlineIso: string
  /** most dollars that may be at work across both pods at once */
  maxTotalUsd: number
  /** most dollars for one order */
  maxOrderUsd: number
  /** the agent's own confidence, 0 to 1, must be at least this to put a real dollar at risk */
  minConfidence: number
  /** no new buys or liquidity adds this many hours before the deadline, so everything can be unwound */
  unwindHours: number
  /** a market must end this many hours before the deadline, so it can resolve and show P&L in time */
  settleBufferHours: number
  /** confidence must beat the price by at least this much, to cover the spread and fees */
  minEdge: number
  /** Polymarket buys must be priced inside this band: heavy favorites only, never long shots */
  minEntryPrice: number
  maxEntryPrice: number
  /** shortest rationale that counts as a real reason */
  minRationaleChars: number
  /** every wallet must keep at least this many dollars after an order: a reserve that no agent may spend */
  minBalanceUsd: number
  /** events stamped before this moment are pre-launch and are left out of the books (they stay in the chain) */
  startAtIso?: string
}

export interface LiveOrder {
  kind: 'buy' | 'lp_add'
  sizeUsd: number
  confidence: number | undefined
  rationale: string | undefined
  /** dollars already at work (open cost basis) across both pods */
  exposureUsd: number
  /** when the market resolves; required for Polymarket buys */
  marketEndIso?: string | null
  /** price per share the buy would pay; required for Polymarket buys */
  entryPrice?: number
  /** shares of this outcome already held: no adding to a position */
  heldShares?: number
  now: Date
}

export type LiveGate = { ok: true } | { ok: false; reason: string }

const EPS = 1e-9

export function checkLiveGate(order: LiveOrder, live: LiveSettings): LiveGate {
  if (typeof order.confidence !== 'number' || !(order.confidence >= 0 && order.confidence <= 1)) {
    return { ok: false, reason: 'live orders need a confidence between 0 and 1' }
  }
  if (order.confidence < live.minConfidence - EPS) {
    return { ok: false, reason: `confidence ${order.confidence} is below the live minimum ${live.minConfidence}` }
  }
  if ((order.rationale ?? '').trim().length < live.minRationaleChars) {
    return { ok: false, reason: `live orders need a rationale of at least ${live.minRationaleChars} characters` }
  }
  if (order.sizeUsd > live.maxOrderUsd + EPS) {
    return { ok: false, reason: `live order cap is $${live.maxOrderUsd}` }
  }
  if (order.exposureUsd + order.sizeUsd > live.maxTotalUsd + EPS) {
    return { ok: false, reason: `live total cap is $${live.maxTotalUsd} at work` }
  }
  const deadline = Date.parse(live.deadlineIso)
  const cutoff = deadline - live.unwindHours * 3_600_000
  if (order.now.getTime() > cutoff) {
    return { ok: false, reason: `too close to the deadline: no new positions in the last ${live.unwindHours} hours` }
  }
  if (order.kind === 'buy') {
    const end = order.marketEndIso ? Date.parse(order.marketEndIso) : NaN
    if (!Number.isFinite(end)) return { ok: false, reason: 'market has no end date, so it cannot be shown to settle in time' }
    const p = order.entryPrice
    if (typeof p !== 'number' || p < live.minEntryPrice - EPS || p > live.maxEntryPrice + EPS) {
      return { ok: false, reason: `thesis: buy only heavy favorites priced ${live.minEntryPrice} to ${live.maxEntryPrice} (this one is ${p ?? 'unknown'})` }
    }
    if (order.confidence < p + live.minEdge - EPS) {
      return { ok: false, reason: `no edge: confidence ${order.confidence} must beat the price ${p} by at least ${live.minEdge} to cover costs` }
    }
    if ((order.heldShares ?? 0) > 0) return { ok: false, reason: 'thesis: one position per outcome, no adding to it' }
    const latest = deadline - live.settleBufferHours * 3_600_000
    if (end > deadline) return { ok: false, reason: 'market resolves after the deadline' }
    if (end > latest) return { ok: false, reason: `market must end at least ${live.settleBufferHours} hours before the deadline so it can settle in time` }
  }
  return { ok: true }
}

/** Real wallet balance must stay at or above the reserve after the order (plus a margin for fees). */
export function checkBalanceFloor(a: { balanceUsd: number | null; sizeUsd: number; minBalanceUsd: number; wallet: string }): LiveGate {
  if (a.balanceUsd === null || !Number.isFinite(a.balanceUsd)) {
    return { ok: false, reason: `could not read the real ${a.wallet} balance, so no live order is allowed` }
  }
  const need = a.sizeUsd * 1.05
  if (a.balanceUsd - need < a.minBalanceUsd - EPS) {
    const usable = Math.max(0, a.balanceUsd - a.minBalanceUsd)
    return { ok: false, reason: `the ${a.wallet} holds $${a.balanceUsd.toFixed(2)} and must keep $${a.minBalanceUsd}: at most $${usable.toFixed(2)} is usable, and this order needs about $${need.toFixed(2)}` }
  }
  return { ok: true }
}
