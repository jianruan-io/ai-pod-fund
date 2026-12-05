/** The odds that a crypto price ends a window above where it started, from the live move and recent volatility. */

export interface UpDownInput {
  spot: number
  /** price at the start of the window: "Up" wins if the end price is at or above it */
  startPrice: number
  secondsLeft: number
  /** one-minute closing prices, oldest first (at least 10 for the estimate to count) */
  closes: number[]
}

export interface UpDownOdds {
  start_price: number
  spot: number
  move_pct: number
  minutes_left: number
  sigma_per_minute_pct: number
  /** how many one-minute moves the price needs to cover to flip, in standard deviations */
  z: number
  p_up: number
  p_down: number
  /** the number to pass as `confidence`: the model's chance, less a safety cut, never above 0.97 */
  confidence_up: number
  confidence_down: number
  reliability: 'good' | 'low'
  notes: string[]
}

const SAFETY_CUT = 0.02
const CONFIDENCE_CAP = 0.97
const MIN_SIGMA = 0.0002

/** Standard normal CDF (Abramowitz and Stegun 7.1.26). */
export function normalCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x))
  const d = 0.3989423 * Math.exp((-x * x) / 2)
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))))
  return x > 0 ? 1 - p : p
}

export function sigmaPerMinute(closes: number[]): number {
  const r: number[] = []
  for (let i = 1; i < closes.length; i++) if (closes[i - 1]! > 0 && closes[i]! > 0) r.push(Math.log(closes[i]! / closes[i - 1]!))
  if (r.length < 2) return MIN_SIGMA
  const mean = r.reduce((a, b) => a + b, 0) / r.length
  const v = r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1)
  return Math.max(Math.sqrt(v), MIN_SIGMA)
}

export function upDownOdds(i: UpDownInput): UpDownOdds {
  const notes: string[] = []
  const sigma = sigmaPerMinute(i.closes)
  // never less than 20 seconds left, so the last seconds do not claim certainty
  const minutesLeft = Math.max(i.secondsLeft, 20) / 60
  const gap = Math.log(i.spot / i.startPrice)
  const z = gap / (sigma * Math.sqrt(minutesLeft))
  const pUp = Math.min(Math.max(normalCdf(z), 0.001), 0.999)
  const pDown = 1 - pUp
  let reliability: 'good' | 'low' = 'good'
  if (i.closes.length < 20) {
    reliability = 'low'
    notes.push(`only ${i.closes.length} one-minute prices, so the volatility is a rough guess`)
  }
  if (i.secondsLeft < 20) notes.push('under 20 seconds left, treated as 20')
  notes.push('Polymarket settles on Chainlink prices and this uses Coinbase, so expect a small difference near a tie')
  const conf = (p: number) => Math.round(Math.min(Math.max(p - SAFETY_CUT, 0), CONFIDENCE_CAP) * 1000) / 1000
  return {
    start_price: i.startPrice,
    spot: i.spot,
    move_pct: Math.round((i.spot / i.startPrice - 1) * 1e6) / 1e4,
    minutes_left: Math.round(minutesLeft * 100) / 100,
    sigma_per_minute_pct: Math.round(sigma * 1e6) / 1e4,
    z: Math.round(z * 100) / 100,
    p_up: Math.round(pUp * 1000) / 1000,
    p_down: Math.round(pDown * 1000) / 1000,
    confidence_up: conf(pUp),
    confidence_down: conf(pDown),
    reliability,
    notes,
  }
}
