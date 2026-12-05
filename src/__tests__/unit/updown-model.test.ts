import { describe, expect, it } from 'vitest'
import { normalCdf, upDownOdds } from '../../updown-model.js'
import { assetFromQuestion, windowStartIso } from '../../updown.js'

// 60 one-minute closes that wobble about 0.05% a minute around 1000
const wobble = Array.from({ length: 60 }, (_, i) => 1000 * (1 + (i % 2 === 0 ? 0.0005 : -0.0005)))

describe('normalCdf', () => {
  it('is 0.5 at zero and symmetric', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6)
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 3)
    expect(normalCdf(-1.96)).toBeCloseTo(0.025, 3)
  })
})

describe('upDownOdds', () => {
  it('says about 50 / 50 when the price sits on the start price', () => {
    const o = upDownOdds({ spot: 1000, startPrice: 1000, secondsLeft: 300, closes: wobble })
    expect(o.p_up).toBeCloseTo(0.5, 2)
  })
  it('favors Up when the price is well above the start with little time left', () => {
    const o = upDownOdds({ spot: 1004, startPrice: 1000, secondsLeft: 120, closes: wobble })
    expect(o.p_up).toBeGreaterThan(0.95)
    expect(o.p_down).toBeLessThan(0.05)
  })
  it('favors Down when the price is below the start', () => {
    const o = upDownOdds({ spot: 996, startPrice: 1000, secondsLeft: 120, closes: wobble })
    expect(o.p_down).toBeGreaterThan(0.95)
  })
  it('gives a small gap with a lot of time left only a mild lean', () => {
    const o = upDownOdds({ spot: 1000.5, startPrice: 1000, secondsLeft: 840, closes: wobble })
    expect(o.p_up).toBeGreaterThan(0.5)
    expect(o.p_up).toBeLessThan(0.75)
  })
  it('never hands out a confidence above 0.97 and cuts 2 points from the model chance', () => {
    const o = upDownOdds({ spot: 1100, startPrice: 1000, secondsLeft: 30, closes: wobble })
    expect(o.confidence_up).toBe(0.97)
    const mid = upDownOdds({ spot: 1001, startPrice: 1000, secondsLeft: 300, closes: wobble })
    expect(mid.confidence_up).toBeCloseTo(mid.p_up - 0.02, 2)
  })
  it('marks the estimate low reliability when it has few prices', () => {
    const o = upDownOdds({ spot: 1001, startPrice: 1000, secondsLeft: 300, closes: wobble.slice(0, 8) })
    expect(o.reliability).toBe('low')
  })
})

describe('Up/Down question helpers', () => {
  it('reads the coin and the window start', () => {
    expect(assetFromQuestion('Bitcoin Up or Down - December 5, 2:00PM-2:15PM ET')).toBe('BTC')
    expect(assetFromQuestion('Ethereum Up or Down - December 5, 2:00PM-2:15PM ET')).toBe('ETH')
    expect(assetFromQuestion('Will it rain?')).toBeNull()
    expect(windowStartIso('2026-12-05T19:15:00Z', 'Bitcoin Up or Down - December 5, 2:00PM-2:15PM ET')).toBe('2026-12-05T19:00:00.000Z')
  })
})
