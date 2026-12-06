import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Ledger, replay } from '../../ledger.js'
import { buildConfig, buildEvent } from '../__fixtures__/builders.js'

describe('ledger', () => {
  let dir: string
  let path: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ledger-'))
    path = join(dir, 'paper.jsonl')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  describe('append and readAll', () => {
    it('returns events in the order they were written with the same content', () => {
      const ledger = new Ledger(path)
      ledger.append({ role: 'sherlock', mode: 'paper', pod: 'pod_a', type: 'deny', data: { tool: 'x' } })
      ledger.append({ role: 'tywin', mode: 'paper', pod: null, type: 'halt', data: { scope: 'fund', on: true, reason: 'r' } })
      const events = ledger.readAll()
      expect(events.map((e) => e.type)).toEqual(['deny', 'halt'])
      expect(events[0]?.data).toEqual({ tool: 'x' })
      expect(events[0]?.id).toMatch(/^[0-9a-f-]{36}$/)
    })

    it('writes exactly one line per event', () => {
      const ledger = new Ledger(path)
      ledger.append({ role: 'sherlock', mode: 'paper', pod: 'pod_a', type: 'deny', data: {} })
      ledger.append({ role: 'sherlock', mode: 'paper', pod: 'pod_a', type: 'deny', data: {} })
      expect(readFileSync(path, 'utf8').trim().split('\n')).toHaveLength(2)
    })

    it('rejects an unknown event type and writes nothing', () => {
      const ledger = new Ledger(path)
      expect(() =>
        ledger.append({ role: 'sherlock', mode: 'paper', pod: 'pod_a', type: 'bogus' as never, data: {} }),
      ).toThrow()
      expect(ledger.readAll()).toEqual([])
    })

    it('keeps whole lines when two ledgers append to one file', () => {
      const a = new Ledger(path)
      const b = new Ledger(path)
      for (let i = 0; i < 20; i++) {
        a.append({ role: 'sherlock', mode: 'paper', pod: 'pod_a', type: 'deny', data: { i } })
        b.append({ role: 'mike', mode: 'paper', pod: 'pod_b', type: 'deny', data: { i } })
      }
      expect(new Ledger(path).readAll()).toHaveLength(40)
    })

    it('reads nothing from a file that does not exist yet', () => {
      expect(new Ledger(join(dir, 'live.jsonl')).readAll()).toEqual([])
    })

    it('never reads another mode file', () => {
      const paper = new Ledger(join(dir, 'paper.jsonl'))
      const live = new Ledger(join(dir, 'live.jsonl'))
      paper.append({ role: 'sherlock', mode: 'paper', pod: 'pod_a', type: 'deny', data: {} })
      expect(live.readAll()).toEqual([])
    })

    it('stops at a torn last line instead of crashing', () => {
      const ledger = new Ledger(path)
      ledger.append({ role: 'sherlock', mode: 'paper', pod: 'pod_a', type: 'deny', data: {} })
      appendFileSync(path, '{"id":"half')
      expect(ledger.readAll()).toHaveLength(1)
    })
  })

  describe('replay', () => {
    const cfg = buildConfig()

    it('starts each pod with its starting cash and no positions', () => {
      const books = replay([], cfg)
      expect(books.pods.pod_a.cashUsd).toBe(1000)
      expect(books.pods.pod_b.allocationUsd).toBe(1000)
      expect(books.pods.pod_a.positions).toEqual([])
    })

    it('rebuilds cash and a position from a buy', () => {
      const books = replay(
        [buildEvent({ type: 'fill', data: { kind: 'prediction_trade', side: 'buy', token_id: 'T1', market_id: 'M1', question: 'Q?', outcome: 'Yes', price: 0.4, shares: 125, cost_usd: 50, equity_usd: 1000 } })],
        cfg,
      )
      expect(books.pods.pod_a.cashUsd).toBe(950)
      expect(books.pods.pod_a.positions).toEqual([
        expect.objectContaining({ token_id: 'T1', shares: 125, avgPrice: 0.4, outcome: 'Yes' }),
      ])
    })

    it('rebuilds a partial sell with realized profit and keeps the position open', () => {
      const books = replay(
        [
          buildEvent({ type: 'fill', data: { kind: 'prediction_trade', side: 'buy', token_id: 'T1', market_id: 'M1', question: 'Q?', outcome: 'Yes', price: 0.4, shares: 125, cost_usd: 50, equity_usd: 1000 } }),
          buildEvent({ type: 'fill', data: { kind: 'prediction_trade', side: 'sell', token_id: 'T1', market_id: 'M1', question: 'Q?', outcome: 'Yes', price: 0.48, shares: 25, cost_usd: 12, equity_usd: 1002 } }),
        ],
        cfg,
      )
      expect(books.pods.pod_a.cashUsd).toBe(962)
      expect(books.pods.pod_a.positions[0]?.shares).toBe(100)
      expect(books.pods.pod_a.closed).toEqual([])
    })

    it('closes a position that is fully sold and records its realized profit', () => {
      const books = replay(
        [
          buildEvent({ type: 'fill', data: { kind: 'prediction_trade', side: 'buy', token_id: 'T1', market_id: 'M1', question: 'Q?', outcome: 'Yes', price: 0.4, shares: 100, cost_usd: 40, equity_usd: 1000 } }),
          buildEvent({ type: 'fill', data: { kind: 'prediction_trade', side: 'sell', token_id: 'T1', market_id: 'M1', question: 'Q?', outcome: 'Yes', price: 0.5, shares: 100, cost_usd: 50, equity_usd: 1010 } }),
        ],
        cfg,
      )
      expect(books.pods.pod_a.positions).toEqual([])
      expect(books.pods.pod_a.closed[0]?.realizedPnlUsd).toBeCloseTo(10, 6)
    })

    it('pays out a settlement and closes the position', () => {
      const books = replay(
        [
          buildEvent({ type: 'fill', data: { kind: 'prediction_trade', side: 'buy', token_id: 'T2', market_id: 'M2', question: 'Q2?', outcome: 'Yes', price: 0.5, shares: 100, cost_usd: 50, equity_usd: 1000 } }),
          buildEvent({ type: 'fill', data: { kind: 'settlement', token_id: 'T2', market_id: 'M2', shares: 100, payout_usd: 100, equity_usd: 1050 } }),
        ],
        cfg,
      )
      expect(books.pods.pod_a.cashUsd).toBe(1050)
      expect(books.pods.pod_a.positions).toEqual([])
      expect(books.pods.pod_a.closed[0]?.realizedPnlUsd).toBe(50)
    })

    it('pays a settlement once even if the same settlement is written twice', () => {
      const buy = buildEvent({ type: 'fill', data: { kind: 'prediction_trade', side: 'buy', token_id: 'T2', market_id: 'M2', question: 'Q2?', outcome: 'Yes', price: 0.5, shares: 100, cost_usd: 50, equity_usd: 1000 } })
      const settle = () => buildEvent({ type: 'fill', data: { kind: 'settlement', token_id: 'T2', market_id: 'M2', shares: 100, payout_usd: 100, equity_usd: 1050 } })
      const books = replay([buy, settle(), settle()], cfg)
      expect(books.pods.pod_a.cashUsd).toBe(1050)
      expect(books.pods.pod_a.closed).toHaveLength(1)
    })

    it('does not let an impossible reported equity set the peak', () => {
      const buy = buildEvent({ type: 'fill', data: { kind: 'prediction_trade', side: 'buy', token_id: 'T2', market_id: 'M2', question: 'Q2?', outcome: 'Yes', price: 0.5, shares: 100, cost_usd: 50, equity_usd: 5000 } })
      const books = replay([buy], cfg)
      expect(books.pods.pod_a.peakEquityUsd).toBeCloseTo(1050, 6)
    })

    it('lowers cash by a cost and totals costs', () => {
      const books = replay([buildEvent({ type: 'cost', data: { kind: 'fee', amount_usd: 0.1, equity_usd: 999.9 } })], cfg)
      expect(books.pods.pod_a.cashUsd).toBeCloseTo(999.9, 6)
      expect(books.pods.pod_a.costsUsd).toBeCloseTo(0.1, 6)
    })

    it('moves cash and net deposits together on an allocation change', () => {
      const books = replay([buildEvent({ type: 'allocation', data: { amount_usd: 1100, previous_usd: 1000 } })], cfg)
      expect(books.pods.pod_a.allocationUsd).toBe(1100)
      expect(books.pods.pod_a.netDepositsUsd).toBe(1100)
      expect(books.pods.pod_a.cashUsd).toBe(1100)
    })

    it('tracks the peak from equity snapshots', () => {
      const books = replay(
        [
          buildEvent({ type: 'fill', data: { kind: 'prediction_trade', side: 'buy', token_id: 'T1', market_id: 'M1', question: 'Q?', outcome: 'Yes', price: 0.4, shares: 125, cost_usd: 50, equity_usd: 1070 } }),
          buildEvent({ type: 'cost', data: { kind: 'fee', amount_usd: 1, equity_usd: 1050 } }),
        ],
        cfg,
      )
      expect(books.pods.pod_a.peakEquityUsd).toBe(1070)
    })

    it('sets and clears a pod halt, resetting the peak on clear', () => {
      const on = replay([buildEvent({ type: 'halt', pod: null, role: 'tywin', data: { scope: 'pod_a', on: true, reason: 'x' } })], cfg)
      expect(on.pods.pod_a.halted).toBe(true)
      const off = replay(
        [
          buildEvent({ type: 'cost', data: { kind: 'fee', amount_usd: 1, equity_usd: 1100 } }),
          buildEvent({ type: 'halt', pod: null, role: 'tywin', data: { scope: 'pod_a', on: true, reason: 'x' } }),
          buildEvent({ type: 'halt', pod: null, role: 'tywin', data: { scope: 'pod_a', on: false, reason: 'y', equity_usd_by_pod: { pod_a: 900, pod_b: 1000 } } }),
        ],
        cfg,
      )
      expect(off.pods.pod_a.halted).toBe(false)
      expect(off.pods.pod_a.peakEquityUsd).toBe(900)
    })

    it('sets a fund halt', () => {
      const books = replay([buildEvent({ type: 'halt', pod: null, role: 'tywin', data: { scope: 'fund', on: true, reason: 'x' } })], cfg)
      expect(books.fundHalted).toBe(true)
    })

    it('ignores deny and veto events', () => {
      const books = replay([buildEvent({ type: 'deny', data: {} }), buildEvent({ type: 'veto', data: { reason: 'order cap' } })], cfg)
      expect(books.pods.pod_a.cashUsd).toBe(1000)
    })
  })
})

describe('ledger dust', () => {
  it('treats a remainder below 0.00001 shares as a closed position', () => {
    const books = replay(
      [
        buildEvent({ type: 'fill', data: { kind: 'prediction_trade', side: 'buy', token_id: 'T1', market_id: 'M1', question: 'Q?', outcome: 'Yes', price: 0.4, shares: 100, cost_usd: 40, equity_usd: 1000 } }),
        buildEvent({ type: 'fill', data: { kind: 'prediction_trade', side: 'sell', token_id: 'T1', market_id: 'M1', question: 'Q?', outcome: 'Yes', price: 0.5, shares: 99.999999, cost_usd: 49.99, equity_usd: 1010 } }),
      ],
      buildConfig(),
    )
    expect(books.pods.pod_a.positions).toEqual([])
    expect(books.pods.pod_a.closed).toHaveLength(1)
  })

  describe('replay of liquidity events', () => {
    const lpAdd = (lp: number, cost: number, equity: number) =>
      buildEvent({ pod: 'pod_b', role: 'mike', type: 'fill', data: { kind: 'lp_add', pool_id: '0.0.2661044', lp_tokens: lp, cost_usd: cost, usdc_amount: 40, hbar_amount: 900, equity_usd: equity } })
    const lpRemove = (lp: number, proceeds: number, equity: number) =>
      buildEvent({ pod: 'pod_b', role: 'mike', type: 'fill', data: { kind: 'lp_remove', pool_id: '0.0.2661044', lp_tokens: lp, proceeds_usd: proceeds, usdc_amount: 20, hbar_amount: 450, equity_usd: equity } })

    it('turns an add into LP tokens held and cash spent', () => {
      const books = replay([lpAdd(12.5, 50, 1000)], buildConfig())
      expect(books.pods.pod_b.cashUsd).toBe(950)
      expect(books.pods.pod_b.lp).toEqual([{ pool_id: '0.0.2661044', lpTokens: 12.5, costUsd: 50 }])
      expect(books.pods.pod_b.trades).toBe(1)
    })

    it('turns a partial remove into fewer LP tokens, cash returned and the cost basis reduced in proportion', () => {
      const books = replay([lpAdd(12.5, 50, 1000), lpRemove(5, 22, 1002)], buildConfig())
      expect(books.pods.pod_b.cashUsd).toBeCloseTo(972, 9)
      expect(books.pods.pod_b.lp[0]).toMatchObject({ lpTokens: 7.5 })
      expect(books.pods.pod_b.lp[0]!.costUsd).toBeCloseTo(30, 9)
    })

    it('records realized P&L and closes the position when everything is removed', () => {
      const books = replay([lpAdd(12.5, 50, 1000), lpRemove(12.5, 53, 1003)], buildConfig())
      expect(books.pods.pod_b.lp).toEqual([])
      expect(books.pods.pod_b.closed).toEqual([{ token_id: 'lp:0.0.2661044', realizedPnlUsd: 3 }])
    })

    it('counts a gas cost event as a cost', () => {
      const gas = buildEvent({ pod: 'pod_b', role: 'mike', type: 'cost', data: { kind: 'gas', amount_usd: 0.05, equity_usd: 999.95 } })
      const books = replay([gas], buildConfig())
      expect(books.pods.pod_b.costsUsd).toBe(0.05)
      expect(books.pods.pod_b.cashUsd).toBeCloseTo(999.95, 9)
    })
  })
})
