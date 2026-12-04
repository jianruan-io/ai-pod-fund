const EPS = 1e-9

export interface RiskLimits {
  halveAtPct: number
  haltAtPct: number
  orderCapPct: number
}

export interface RiskInput {
  side: 'buy' | 'sell'
  sizeUsd: number
  shares: number
  heldShares: number
  cashUsd: number
  allocationUsd: number
  equityUsd: number
  peakEquityUsd: number
  podHalted: boolean
  fundHalted: boolean
}

export type RiskReason = 'halted' | 'drawdown halt' | 'order cap' | 'insufficient cash' | 'no short selling'
export type RiskResult = { ok: true; effectiveAllocationUsd: number } | { ok: false; reason: RiskReason }

export function drawdownPct(equityUsd: number, peakEquityUsd: number): number {
  if (peakEquityUsd <= 0) return 0
  return Math.max(0, ((peakEquityUsd - equityUsd) / peakEquityUsd) * 100)
}

export function checkOrder(input: RiskInput, limits: RiskLimits): RiskResult {
  if (input.side === 'sell') {
    if (input.shares > input.heldShares + EPS) return { ok: false, reason: 'no short selling' }
    return { ok: true, effectiveAllocationUsd: input.allocationUsd }
  }
  if (input.podHalted || input.fundHalted) return { ok: false, reason: 'halted' }
  const dd = drawdownPct(input.equityUsd, input.peakEquityUsd)
  if (dd >= limits.haltAtPct - EPS) return { ok: false, reason: 'drawdown halt' }
  const effective = dd >= limits.halveAtPct - EPS ? input.allocationUsd / 2 : input.allocationUsd
  if (input.sizeUsd > (effective * limits.orderCapPct) / 100 + EPS) return { ok: false, reason: 'order cap' }
  if (input.sizeUsd > input.cashUsd + EPS) return { ok: false, reason: 'insufficient cash' }
  return { ok: true, effectiveAllocationUsd: effective }
}
