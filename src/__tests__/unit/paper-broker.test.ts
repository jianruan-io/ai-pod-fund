import { describe, it, expect } from 'vitest'
import { fillOrder, feeUsd, quoteOrder } from '../../paper-broker.js'
import { buildBook } from '../__fixtures__/builders.js'

describe('paper-broker', () => {
  describe('quoteOrder minimum size', () => {
    it('refuses a paper order under the minimum number of shares', () => {
      expect(() => quoteOrder(buildBook({ min_order_shares: 5 }), 'buy', 1)).toThrow(/minimum order of 5 shares/)
    })
    it('lets a live order through under the paper minimum', () => {
      const q = quoteOrder(buildBook({ min_order_shares: 5 }), 'buy', 1, false)
      expect(q.shares).toBeCloseTo(2.5, 6)
    })
  })

  describe('fillOrder', () => {
    it('fills a $50 buy at the best ask for 125 shares', () => {
      const fill = fillOrder(buildBook(), 'buy', 50)
      expect(fill.price).toBe(0.4)
      expect(fill.shares).toBe(125)
      expect(fill.costUsd).toBeCloseTo(50, 6)
    })

    it('fills a sell at the best bid', () => {
      const fill = fillOrder(buildBook(), 'sell', 19)
      expect(fill.price).toBe(0.38)
      expect(fill.shares).toBe(50)
      expect(fill.costUsd).toBeCloseTo(19, 6)
    })

    it('rounds shares down to 6 decimals', () => {
      const fill = fillOrder(buildBook({ best_ask: 0.3, asks: [{ price: 0.3, size: 1000 }] }), 'buy', 10)
      expect(fill.shares).toBe(33.333333)
    })

    it('rejects a buy when the ask side is empty as THIN_BOOK', () => {
      expect(() => fillOrder(buildBook({ best_ask: null, asks: [] }), 'buy', 50)).toThrowError(expect.objectContaining({ code: 'THIN_BOOK' }))
    })

    it('rejects an order larger than the best level as THIN_BOOK', () => {
      expect(() => fillOrder(buildBook(), 'buy', 500)).toThrowError(expect.objectContaining({ code: 'THIN_BOOK' }))
    })

    it('rejects an order below the minimum shares as BAD_INPUT', () => {
      expect(() => fillOrder(buildBook(), 'buy', 1)).toThrowError(expect.objectContaining({ code: 'BAD_INPUT' }))
    })
  })

  describe('feeUsd', () => {
    it('charges 100 basis points on a $50 fill as $0.50', () => {
      expect(feeUsd(50, 100)).toBeCloseTo(0.5, 9)
    })

    it('charges nothing at zero basis points', () => {
      expect(feeUsd(50, 0)).toBe(0)
    })
  })
})
