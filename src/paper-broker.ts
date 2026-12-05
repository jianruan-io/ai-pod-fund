import { ToolError } from './errors.js'
import type { Orderbook } from './types.js'

export interface Quote {
  price: number
  shares: number
  costUsd: number
}

const floor6 = (x: number) => Math.floor(Math.round(x * 1e9) / 1e3) / 1e6
const round6 = (x: number) => Math.round(x * 1e6) / 1e6

/** `enforceMin` is the paper broker's own 5-share minimum. Live orders pass false: Polymarket takes a dollar market buy of any size and refuses it itself if it cannot fill. */
export function quoteOrder(book: Orderbook, side: 'buy' | 'sell', sizeUsd: number, enforceMin = true): Quote {
  const price = side === 'buy' ? book.best_ask : book.best_bid
  if (price === null) throw new ToolError('THIN_BOOK', `no ${side === 'buy' ? 'ask' : 'bid'} on the book`)
  const shares = floor6(sizeUsd / price)
  if (enforceMin && shares < book.min_order_shares) {
    throw new ToolError('BAD_INPUT', `size_usd is below the minimum order of ${book.min_order_shares} shares`)
  }
  return { price, shares, costUsd: round6(shares * price) }
}

export function assertDepth(book: Orderbook, side: 'buy' | 'sell', shares: number): void {
  const level = side === 'buy' ? book.asks[0] : book.bids[0]
  if (!level || shares > level.size) throw new ToolError('THIN_BOOK', 'the best price level is too small for this order')
}

export function fillOrder(book: Orderbook, side: 'buy' | 'sell', sizeUsd: number): Quote {
  const quote = quoteOrder(book, side, sizeUsd)
  assertDepth(book, side, quote.shares)
  return quote
}

export function feeUsd(costUsd: number, feeBps: number): number {
  return (costUsd * feeBps) / 10000
}
