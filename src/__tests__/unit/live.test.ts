import { describe, it, expect } from 'vitest'
import { checkBalanceFloor, checkLiveGate, type LiveOrder, type LiveSettings } from '../../live.js'

const live: LiveSettings = { deadlineIso: '2026-12-06T16:00:00Z', maxTotalUsd: 10, maxOrderUsd: 2, minConfidence: 0.8, unwindHours: 3, settleBufferHours: 6, minEdge: 0.03, minEntryPrice: 0.85, maxEntryPrice: 0.96, minRationaleChars: 40, minBalanceUsd: 5 }
const base: LiveOrder = {
  kind: 'buy', sizeUsd: 2, confidence: 0.95, rationale: 'The market ends today and the price has not caught up with the news.',
  exposureUsd: 0, entryPrice: 0.9, heldShares: 0, marketEndIso: '2026-12-06T10:00:00Z', now: new Date('2026-12-05T10:00:00Z'),
}

describe('operator-directed orders', () => {
  const note = 'Operator: place one $1 trade now so we have a real order on chain.'
  const on = { ...live, operatorDemo: true }
  const noEdge = { ...base, confidence: 0.92, entryPrice: 0.85, operatorNote: note }
  it('are refused while the switch is off', () => {
    const r = checkLiveGate(noEdge, live)
    expect(r.ok).toBe(false)
    expect((r as { reason: string }).reason).toMatch(/switched off/)
  })
  it('skip the minimum-confidence and heavy-favorite rules when the switch is on, but not the edge or the late-favorite band', () => {
    expect(checkLiveGate(noEdge, on)).toEqual({ ok: true })
  })
  it('still obey the order cap, the total cap, the deadline and one position per outcome', () => {
    expect(checkLiveGate({ ...noEdge, sizeUsd: 2.5 }, on).ok).toBe(false)
    expect(checkLiveGate({ ...noEdge, exposureUsd: 9.5 }, on).ok).toBe(false)
    expect(checkLiveGate({ ...noEdge, now: new Date('2026-12-06T14:00:00Z') }, on).ok).toBe(false)
    expect(checkLiveGate({ ...noEdge, heldShares: 5 }, on).ok).toBe(false)
  })
  it('need a real quote of the operator and a sane price', () => {
    expect(checkLiveGate({ ...noEdge, operatorNote: 'ok go' }, on).ok).toBe(false)
    expect(checkLiveGate({ ...noEdge, entryPrice: 0.01 }, on).ok).toBe(false)
    expect(checkLiveGate({ ...noEdge, entryPrice: 0.99 }, on).ok).toBe(false)
  })
  it('only buy favorites priced 0.70 to 0.90, and only with a chance 3 points above the price', () => {
    expect(checkLiveGate({ ...noEdge, entryPrice: 0.72, confidence: 0.76 }, on)).toEqual({ ok: true })
    expect(checkLiveGate({ ...noEdge, entryPrice: 0.65, confidence: 0.9 }, on).ok).toBe(false)
    expect(checkLiveGate({ ...noEdge, entryPrice: 0.5, confidence: 0.9 }, on).ok).toBe(false)
    expect(checkLiveGate({ ...noEdge, entryPrice: 0.93, confidence: 0.97 }, on).ok).toBe(false)
    expect(checkLiveGate({ ...noEdge, entryPrice: 0.85, confidence: 0.86 }, on)).toMatchObject({ ok: false, reason: expect.stringMatching(/no edge/) })
    expect(checkLiveGate({ ...noEdge, entryPrice: 0.85, confidence: undefined }, on).ok).toBe(false)
    expect(checkLiveGate({ ...noEdge, entryPrice: 0.85, confidence: 0.9 }, on)).toEqual({ ok: true })
  })
})

describe('the last-look fallback', () => {
  const note = 'Operator: place one $1 trade now so we have a real order on chain.'
  const on = { ...live, operatorDemo: true }
  const fb = { ...base, entryPrice: 0.66, confidence: 0.66, operatorNote: note, fallback: true, recentBuys: 0, secondsLeft: 300 }
  it('lets one buy through with no edge when the pod has not bet in this window and it is the last look', () => {
    expect(checkLiveGate(fb, on)).toEqual({ ok: true })
    expect(checkLiveGate({ ...fb, entryPrice: 0.9, confidence: 0.9 }, on)).toEqual({ ok: true })
  })
  it('is refused after a bet in this window, before the last look, or in the final two minutes', () => {
    expect(checkLiveGate({ ...fb, recentBuys: 1 }, on).ok).toBe(false)
    expect(checkLiveGate({ ...fb, secondsLeft: 500 }, on).ok).toBe(false)
    expect(checkLiveGate({ ...fb, secondsLeft: 60 }, on).ok).toBe(false)
    expect(checkLiveGate({ ...fb, secondsLeft: undefined }, on).ok).toBe(false)
  })
  it('still needs a price of 0.60 to 0.90 and a chance at least equal to the price', () => {
    expect(checkLiveGate({ ...fb, entryPrice: 0.55, confidence: 0.7 }, on).ok).toBe(false)
    expect(checkLiveGate({ ...fb, entryPrice: 0.93, confidence: 0.97 }, on).ok).toBe(false)
    expect(checkLiveGate({ ...fb, entryPrice: 0.7, confidence: 0.69 }, on).ok).toBe(false)
    expect(checkLiveGate({ ...fb, confidence: undefined }, on).ok).toBe(false)
  })
  it('does not loosen an ordinary operator-directed buy', () => {
    expect(checkLiveGate({ ...fb, fallback: false, entryPrice: 0.65, confidence: 0.9 }, on).ok).toBe(false)
    expect(checkLiveGate({ ...fb, fallback: false, entryPrice: 0.75, confidence: 0.76 }, on).ok).toBe(false)
  })
})

describe('live gate', () => {
  it('lets a confident, explained, small buy on a market that resolves in time', () => {
    expect(checkLiveGate(base, live)).toEqual({ ok: true })
  })
  it.each([
    ['no confidence', { confidence: undefined }, /confidence between 0 and 1/],
    ['low confidence', { confidence: 0.79 }, /below the live minimum/],
    ['thin rationale', { rationale: 'sure' }, /rationale/],
    ['over the order cap', { sizeUsd: 2.5 }, /order cap/],
    ['over the total cap', { exposureUsd: 9.5 }, /total cap/],
    ['inside the unwind window', { now: new Date('2026-12-06T14:00:00Z') }, /deadline/],
    ['confidence not above price plus costs', { entryPrice: 0.9, confidence: 0.92 }, /no edge/],
    ['a long shot', { entryPrice: 0.4 }, /heavy favorites/],
    ['a price above the band', { entryPrice: 0.98 }, /heavy favorites/],
    ['adding to a held position', { heldShares: 5 }, /one position/],
    ['market with no end date', { marketEndIso: null }, /no end date/],
    ['market too close to the deadline to settle', { marketEndIso: '2026-12-06T12:00:00Z' }, /settle in time/],
    ['market that resolves after the deadline', { marketEndIso: '2026-12-07T00:00:00Z' }, /after the deadline/],
  ] as const)('refuses %s', (_n, patch, reason) => {
    const r = checkLiveGate({ ...base, ...patch }, live)
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.reason).toMatch(reason)
  })
  it('does not need a market end for liquidity, but still needs confidence', () => {
    expect(checkLiveGate({ ...base, kind: 'lp_add', marketEndIso: undefined }, live)).toEqual({ ok: true })
    expect(checkLiveGate({ ...base, kind: 'lp_add', confidence: 0.5 }, live).ok).toBe(false)
  })
})

describe('checkBalanceFloor', () => {
  const base = { sizeUsd: 1, minBalanceUsd: 5, wallet: 'wallet' }
  it('allows an order that leaves the wallet above the reserve', () => {
    expect(checkBalanceFloor({ ...base, balanceUsd: 10 })).toEqual({ ok: true })
  })
  it('refuses an order that would drop the wallet under the reserve, with the usable amount', () => {
    const r = checkBalanceFloor({ ...base, balanceUsd: 5.5 })
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.reason).toMatch(/at most \$0\.50 is usable/)
  })
  it('counts a fee margin on the order', () => {
    expect(checkBalanceFloor({ ...base, sizeUsd: 4, balanceUsd: 9.1 }).ok).toBe(false)
  })
  it('fails closed when the balance is unknown', () => {
    expect(checkBalanceFloor({ ...base, balanceUsd: null }).ok).toBe(false)
  })
})
