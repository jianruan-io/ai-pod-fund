import { describe, it, expect } from 'vitest'
import { buildResults } from '../../results.js'
import type { LedgerEvent } from '../../types.js'

let n = 0
const ev = (type: LedgerEvent['type'], data: Record<string, unknown>, pod: 'pod_a' | 'pod_b' = 'pod_a'): LedgerEvent => ({ id: `e${n++}`, ts: `2026-12-05T20:${String(n).padStart(2, '0')}:00Z`, role: 'sherlock', mode: 'live', pod, type, data })
const buy = (token: string, price: number, confidence: number) =>
  ev('fill', { kind: 'prediction_trade', side: 'buy', token_id: token, market_id: `m${token}`, question: `Q${token}`, outcome: 'Up', price, shares: 1 / price, cost_usd: 1, confidence })
const settle = (token: string, won: boolean, price: number) => ev('fill', { kind: 'settlement', token_id: token, market_id: `m${token}`, shares: 1 / price, payout_usd: won ? 1 / price : 0, won })

describe('buildResults', () => {
  it('says there is nothing to learn from before anything settles', () => {
    const r = buildResults([buy('1', 0.8, 0.8)], 'pod_a')
    expect(r.settled).toBe(0)
    expect(r.open).toBe(1)
    expect(r.win_rate).toBeNull()
    expect(r.lessons[0]).toMatch(/nothing to learn/)
  })

  it('counts wins and losses, net profit before fees, and win rate by price paid', () => {
    const r = buildResults([buy('1', 0.8, 0.9), settle('1', true, 0.8), buy('2', 0.9, 0.9), settle('2', false, 0.9), buy('3', 0.9, 0.9), settle('3', false, 0.9)], 'pod_a')
    expect(r.settled).toBe(3)
    expect(r.wins).toBe(1)
    expect(r.losses).toBe(2)
    expect(r.win_rate).toBeCloseTo(0.333, 3)
    expect(r.net_profit_usd).toBeCloseTo(0.25 - 1 - 1, 2)
    expect(r.by_price.find((b) => b.range === '0.90 and up')).toMatchObject({ trades: 2, wins: 0, profit_usd: -2 })
  })

  it('warns when stated confidence is far above the real win rate and names the losing price range', () => {
    const r = buildResults([buy('1', 0.9, 0.95), settle('1', false, 0.9), buy('2', 0.9, 0.95), settle('2', false, 0.9), buy('3', 0.9, 0.95), settle('3', true, 0.9)], 'pod_a')
    expect(r.lessons.join(' ')).toMatch(/too confident/)
    expect(r.lessons.join(' ')).toMatch(/0\.90 and up/)
  })

  it('flags three losses in a row and never mixes in the other pod', () => {
    const lost = [buy('1', 0.7, 0.8), settle('1', false, 0.7), buy('2', 0.7, 0.8), settle('2', false, 0.7), buy('3', 0.7, 0.8), settle('3', false, 0.7)]
    expect(buildResults(lost, 'pod_a').lessons.join(' ')).toMatch(/last 3 settled trades all lost/)
    expect(buildResults(lost, 'pod_b').settled).toBe(0)
  })

  it('sums liquidity added, removed and gas for the pool pod', () => {
    const r = buildResults(
      [ev('fill', { kind: 'lp_add', pool_id: 'p', cost_usd: 1 }, 'pod_b'), ev('cost', { kind: 'gas', amount_usd: 0.4 }, 'pod_b'), ev('fill', { kind: 'lp_remove', pool_id: 'p', proceeds_usd: 0.9 }, 'pod_b')],
      'pod_b',
    )
    expect(r.liquidity).toMatchObject({ added_usd: 1, removed_usd: 0.9, gas_usd: 0.4 })
    expect(r.lessons.join(' ')).toMatch(/Liquidity so far/)
  })
})

describe('reflections', () => {
  const reflect = (ref: string) => ev('state_change', { kind: 'reflection', ref, expected: 'x', happened: 'y', why: 'z', next_time: 'skip prices above 0.90 with under 5 minutes left' })

  it('lists finished trades that still need a reflection, with what happened in plain words', () => {
    const t = buy('1', 0.9, 0.9)
    const r = buildResults([t, settle('1', false, 0.9)], 'pod_a')
    expect(r.needs_reflection).toEqual([t.id])
    expect(r.recent_trades[0]!.what_happened).toMatch(/You bet UP at 0.9 saying 90% to win. It LOST/)
    expect(r.lessons.join(' ')).toMatch(/not reflected/)
  })

  it('shows the reflection on the trade and hands the lesson back next time', () => {
    const t = buy('1', 0.9, 0.9)
    const r = buildResults([t, settle('1', false, 0.9), reflect(t.id)], 'pod_a')
    expect(r.needs_reflection).toEqual([])
    expect(r.recent_trades[0]!.reflection?.next_time).toMatch(/skip prices above 0.90/)
    expect(r.my_past_lessons[0]).toMatchObject({ ref: t.id, was_right: false })
  })
})
