import { describe, it, expect } from 'vitest'
import { checkOrder, drawdownPct, type RiskInput } from '../../risk.js'

const limits = { halveAtPct: 5, haltAtPct: 7.5, orderCapPct: 10 }

function buildInput(overrides: Partial<RiskInput> = {}): RiskInput {
  return {
    side: 'buy', sizeUsd: 50, shares: 125, heldShares: 0, cashUsd: 1000, allocationUsd: 1000,
    equityUsd: 1000, peakEquityUsd: 1000, podHalted: false, fundHalted: false, ...overrides,
  }
}

describe('risk', () => {
  describe('drawdownPct', () => {
    it('measures the fall from peak in percent', () => {
      expect(drawdownPct(950, 1000)).toBeCloseTo(5, 6)
    })

    it('is zero when equity is at or above peak', () => {
      expect(drawdownPct(1100, 1000)).toBe(0)
    })
  })

  describe('checkOrder buy', () => {
    it('approves a $50 buy in a healthy pod', () => {
      expect(checkOrder(buildInput(), limits)).toEqual({ ok: true, effectiveAllocationUsd: 1000 })
    })

    it('approves a buy exactly at the order cap', () => {
      expect(checkOrder(buildInput({ sizeUsd: 100 }), limits).ok).toBe(true)
    })

    it('vetoes a buy a cent over the order cap', () => {
      expect(checkOrder(buildInput({ sizeUsd: 100.01 }), limits)).toEqual({ ok: false, reason: 'order cap' })
    })

    it('halves the cap at 5% drawdown so a $60 buy is vetoed', () => {
      const r = checkOrder(buildInput({ sizeUsd: 60, equityUsd: 950 }), limits)
      expect(r).toEqual({ ok: false, reason: 'order cap' })
    })

    it('still approves a $50 buy at 5% drawdown', () => {
      const r = checkOrder(buildInput({ sizeUsd: 50, equityUsd: 950 }), limits)
      expect(r).toEqual({ ok: true, effectiveAllocationUsd: 500 })
    })

    it('vetoes every buy at 7.5% drawdown', () => {
      expect(checkOrder(buildInput({ equityUsd: 925 }), limits)).toEqual({ ok: false, reason: 'drawdown halt' })
    })

    it('does not halt at 7.49% drawdown', () => {
      expect(checkOrder(buildInput({ equityUsd: 925.1, sizeUsd: 10 }), limits).ok).toBe(true)
    })

    it('vetoes a buy in a manually halted pod', () => {
      expect(checkOrder(buildInput({ podHalted: true }), limits)).toEqual({ ok: false, reason: 'halted' })
    })

    it('vetoes a buy while the whole fund is halted', () => {
      expect(checkOrder(buildInput({ fundHalted: true }), limits)).toEqual({ ok: false, reason: 'halted' })
    })

    it('vetoes a buy larger than cash', () => {
      expect(checkOrder(buildInput({ cashUsd: 30 }), limits)).toEqual({ ok: false, reason: 'insufficient cash' })
    })

    it('reports halted before drawdown, cap and cash', () => {
      const r = checkOrder(buildInput({ podHalted: true, equityUsd: 900, sizeUsd: 500, cashUsd: 1 }), limits)
      expect(r).toEqual({ ok: false, reason: 'halted' })
    })
  })

  describe('checkOrder sell', () => {
    it('approves selling held shares even when the pod is halted', () => {
      const r = checkOrder(buildInput({ side: 'sell', shares: 50, heldShares: 100, podHalted: true, equityUsd: 900 }), limits)
      expect(r.ok).toBe(true)
    })

    it('vetoes selling more shares than held', () => {
      const r = checkOrder(buildInput({ side: 'sell', shares: 150, heldShares: 100 }), limits)
      expect(r).toEqual({ ok: false, reason: 'no short selling' })
    })
  })
})
