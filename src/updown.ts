/** Helpers for Polymarket's short crypto "Up or Down" markets, read from the market question. */

/** Minutes covered by a question such as "Bitcoin Up or Down - December 5, 1:50PM-1:55PM ET"; null when it has no time range. */
export function updownWindowMinutes(question: string): number | null {
  const m = /(\d{1,2}):(\d{2})\s?(AM|PM)\s?-\s?(\d{1,2}):(\d{2})\s?(AM|PM)/i.exec(question)
  if (!m) return null
  const mins = (h: string, mm: string, ap: string) => ((Number(h) % 12) + (ap.toUpperCase() === 'PM' ? 12 : 0)) * 60 + Number(mm)
  return (mins(m[4]!, m[5]!, m[6]!) - mins(m[1]!, m[2]!, m[3]!) + 1440) % 1440
}

export type CryptoAsset = 'BTC' | 'ETH' | 'SOL' | 'XRP' | 'DOGE' | 'BNB'
export const CRYPTO_ASSETS: CryptoAsset[] = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB']

const NAMES: Array<[RegExp, CryptoAsset]> = [
  [/^\s*bitcoin\b/i, 'BTC'],
  [/^\s*ethereum\b/i, 'ETH'],
  [/^\s*solana\b/i, 'SOL'],
  [/^\s*xrp\b/i, 'XRP'],
  [/^\s*dogecoin\b/i, 'DOGE'],
  [/^\s*(bnb|binance)\b/i, 'BNB'],
]

/** The coin an Up/Down question is about, or null when it is not one we have a price feed for. */
export function assetFromQuestion(question: string): CryptoAsset | null {
  for (const [re, asset] of NAMES) if (re.test(question)) return asset
  return null
}

/** Start of the window: the market's end minus the length read from its question. */
export function windowStartIso(endIso: string | null, question: string): string | null {
  const minutes = updownWindowMinutes(question)
  const end = Date.parse(endIso ?? '')
  if (minutes === null || !Number.isFinite(end)) return null
  return new Date(end - minutes * 60_000).toISOString()
}
