export type Role = 'tywin' | 'sherlock' | 'mike'
export type Pod = 'pod_a' | 'pod_b'
export type Mode = 'paper' | 'live'

export type ToolName =
  | 'polymarket_list_markets'
  | 'polymarket_get_orderbook'
  | 'polymarket_place_order'
  | 'crypto_price_context'
  | 'saucerswap_get_pool_state'
  | 'saucerswap_add_liquidity'
  | 'saucerswap_remove_liquidity'
  | 'pyth_pay_price_update'
  | 'fund_get_positions'
  | 'fund_get_scorecard'
  | 'fund_get_results'
  | 'fund_record_reflection'
  | 'fund_set_allocation'
  | 'fund_set_halt'
  | 'fund_book_overhead'

export type ErrorCode = 'ROLE_DENIED' | 'VETOED' | 'THIN_BOOK' | 'NOT_FOUND' | 'BAD_INPUT' | 'UPSTREAM_ERROR'

export const EVENT_TYPES = ['deny', 'veto', 'fill', 'cost', 'allocation', 'halt', 'state_change', 'mark'] as const
export type EventType = (typeof EVENT_TYPES)[number]

export interface NewEvent {
  role: Role
  mode: Mode
  pod: Pod | null
  type: EventType
  data: Record<string, unknown>
}

export interface LedgerEvent extends NewEvent {
  id: string
  ts: string
  /** per-role counter, starting at 1; absent on older events */
  seq?: number
  /** sha256 of the role's previous posted message, empty for the first */
  prev?: string
}

export interface BookLevel {
  price: number
  size: number
}

export interface Orderbook {
  token_id: string
  best_bid: number | null
  best_ask: number | null
  mid: number | null
  tick_size: number
  min_order_shares: number
  bids: BookLevel[]
  asks: BookLevel[]
}

export interface MarketSummary {
  market_id: string
  condition_id: string
  question: string
  end_date: string | null
  volume_usd: number
  liquidity_usd: number
  yes_token_id: string
  no_token_id: string
  yes_price: number
  tick_size: number
  min_order_shares: number
  /** only on short crypto Up/Down markets: yes_* fields then mean the first outcome (Up), no_* the second (Down) */
  kind?: 'up_down'
  outcome_labels?: [string, string]
  /** taker fee rate for this market (fee = shares x rate x price x (1 - price)) */
  fee_rate?: number
  /** only on Up/Down markets: the coin, and when the window started (so crypto_price_context can be asked about it) */
  asset?: string
  window_start?: string
}
