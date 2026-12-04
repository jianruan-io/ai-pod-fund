import { describe, it, expect } from 'vitest'
import { buildScorecard, buildPositions } from '../../scorecard.js'
import { buildConfig, buildEvent } from '../__fixtures__/builders.js'
import type { LedgerEvent } from '../../types.js'

const cfg = buildConfig()
const trade = (side: 'buy' | 'sell', token: string, price: number, shares: number, cost: number, equity: number): LedgerEvent =>
  buildEvent({ type: 'fill', data: { kind: 'prediction_trade', side, token_id: token, market_id: `M-${token}`, question: `Question ${token}?`, outcome: 'Yes', price, shares, cost_usd: cost, equity_usd: equity } })

// Snapshots are the equity stored on each event. pod_a story: buy 125 T1 @0.40; allocation +100; sell 25 @0.48; fee 0.10; buy 100 T2 @0.50; T2 settles as a win.
const fixtureLedger: LedgerEvent[] = [
  trade('buy', 'T1', 0.4, 125, 50, 1000),
  buildEvent({ type: 'allocation', role: 'tywin', data: { amount_usd: 1100, previous_usd: 1000, equity_usd: 1100 } }),
  trade('sell', 'T1', 0.48, 25, 12, 1102),
  buildEvent({ type: 'cost', data: { kind: 'fee', amount_usd: 0.1, equity_usd: 1050 } }),
  trade('buy', 'T2', 0.5, 100, 50, 1050),
  buildEvent({ type: 'fill', data: { kind: 'settlement', token_id: 'T2', market_id: 'M-T2', shares: 100, payout_usd: 100, equity_usd: 1150 } }),
]
const marks = new Map<string, number | null>([['T1', 0.46]])

describe('scorecard', () => {
  describe('buildScorecard for one pod', () => {
    const card = buildScorecard({ events: fixtureLedger, config: cfg, marks, scope: 'pod_a', asOf: '2026-12-05T12:00:00.000Z' })

    it('values equity as cash plus open shares at the live midpoint', () => {
      expect(card.equity_usd).toBeCloseTo(1157.9, 6)
    })

    it('computes net P&L against starting amount plus allocation changes', () => {
      expect(card.allocation_usd).toBe(1100)
      expect(card.net_pnl_usd).toBeCloseTo(57.9, 6)
    })

    it('computes return percent as net P&L over net deposits times 100', () => {
      expect(card.return_pct).toBeCloseTo((57.9 / 1100) * 100, 6)
    })

    it('computes current and max drawdown from the equity snapshots', () => {
      expect(card.current_drawdown_pct).toBeCloseTo(((1157.9 - 1157.9) / 1157.9) * 100, 6)
      expect(card.max_drawdown_pct).toBeCloseTo(((1102 - 1050) / 1102) * 100, 4)
    })

    it('counts win rate over closed positions with positive realized P&L', () => {
      expect(card.win_rate).toBe(1)
    })

    it('counts every fill as a trade and totals costs', () => {
      expect(card.trades).toBe(4)
      expect(card.costs_usd).toBeCloseTo(0.1, 6)
    })

    it('reports status active', () => {
      expect(card.status).toBe('active')
      expect(card.mode).toBe('paper')
    })
  })

  describe('win rate', () => {
    it('is null when nothing is closed', () => {
      const card = buildScorecard({ events: [trade('buy', 'T1', 0.4, 125, 50, 1000)], config: cfg, marks, scope: 'pod_a', asOf: 'x' })
      expect(card.win_rate).toBeNull()
    })

    it('counts a losing closed position as a loss', () => {
      const events = [
        trade('buy', 'T1', 0.5, 100, 50, 1000),
        buildEvent({ type: 'fill', data: { kind: 'settlement', token_id: 'T1', market_id: 'M-T1', shares: 100, payout_usd: 0, equity_usd: 950 } }),
      ]
      const card = buildScorecard({ events, config: cfg, marks: new Map(), scope: 'pod_a', asOf: 'x' })
      expect(card.win_rate).toBe(0)
      expect(card.net_pnl_usd).toBeCloseTo(-50, 6)
    })
  })

  describe('allocation change', () => {
    it('moves cash and net deposits together and never shows as profit or loss', () => {
      const events = [buildEvent({ type: 'allocation', role: 'tywin', data: { amount_usd: 1500, previous_usd: 1000 } })]
      const card = buildScorecard({ events, config: cfg, marks: new Map(), scope: 'pod_a', asOf: 'x' })
      expect(card.net_pnl_usd).toBe(0)
      expect(card.equity_usd).toBe(1500)
    })
  })

  describe('status', () => {
    const base = (mark: number, extra: LedgerEvent[] = []) =>
      buildScorecard({
        events: [trade('buy', 'T1', 0.5, 200, 100, 1000), ...extra],
        config: cfg, marks: new Map([['T1', mark]]), scope: 'pod_a', asOf: 'x',
      })

    it('is active with no drawdown', () => {
      expect(base(0.5).status).toBe('active')
    })

    it('is halved at 5% drawdown', () => {
      expect(base(0.25).status).toBe('halved')
    })

    it('is halted at 7.5% drawdown', () => {
      expect(base(0.125).status).toBe('halted')
    })

    it('is halted after a manual halt', () => {
      const halt = buildEvent({ type: 'halt', pod: null, role: 'tywin', data: { scope: 'pod_a', on: true, reason: 'x' } })
      expect(base(0.5, [halt]).status).toBe('halted')
    })
  })

  describe('buildScorecard for the fund', () => {
    it('sums both pods', () => {
      const card = buildScorecard({ events: fixtureLedger, config: cfg, marks, scope: 'fund', asOf: 'x' })
      expect(card.pod).toBe('fund')
      expect(card.equity_usd).toBeCloseTo(1157.9 + 1000, 6)
      expect(card.net_pnl_usd).toBeCloseTo(57.9, 6)
      expect(card.allocation_usd).toBe(2100)
      expect(card.return_pct).toBeCloseTo((57.9 / 2100) * 100, 6)
      expect(card.trades).toBe(4)
    })
  })

  describe('buildPositions', () => {
    it('marks an open position at the midpoint and computes unrealized P&L', () => {
      const [pod] = buildPositions({ events: fixtureLedger, config: cfg, marks, pods: ['pod_a'] })
      expect(pod?.cash_usd).toBeCloseTo(1111.9, 6)
      expect(pod?.positions).toHaveLength(1)
      expect(pod?.positions[0]).toMatchObject({ token_id: 'T1', shares: 100, avg_price: 0.4, mark_price: 0.46 })
      expect(pod?.positions[0]?.value_usd).toBeCloseTo(46, 6)
      expect(pod?.positions[0]?.unrealized_pnl_usd).toBeCloseTo(6, 6)
    })

    it('falls back to the average price and flags the mark stale when there is no midpoint', () => {
      const [pod] = buildPositions({ events: fixtureLedger, config: cfg, marks: new Map([['T1', null]]), pods: ['pod_a'] })
      expect(pod?.positions[0]).toMatchObject({ mark_price: 0.4, mark_stale: true })
    })
  })
})
