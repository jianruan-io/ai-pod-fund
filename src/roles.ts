import type { Pod, Role, ToolName } from './types.js'

const BOOKS: ToolName[] = ['fund_get_positions', 'fund_get_scorecard', 'fund_get_results']

const TOOLS: Record<Role, ToolName[]> = {
  tywin: ['polymarket_list_markets', ...BOOKS, 'fund_set_allocation', 'fund_set_halt', 'fund_book_overhead'],
  sherlock: ['polymarket_list_markets', 'polymarket_get_orderbook', 'polymarket_place_order', 'crypto_price_context', ...BOOKS, 'fund_record_reflection'],
  mike: ['saucerswap_get_pool_state', 'saucerswap_add_liquidity', 'saucerswap_remove_liquidity', 'pyth_pay_price_update', ...BOOKS, 'fund_record_reflection'],
}

const OWN_POD: Record<Role, Pod | null> = { tywin: null, sherlock: 'pod_a', mike: 'pod_b' }

export function toolsFor(role: Role): ToolName[] {
  return TOOLS[role]
}

export function ownPod(role: Role): Pod | null {
  return OWN_POD[role]
}

export function canSeePod(role: Role, pod: Pod | 'fund'): boolean {
  if (role === 'tywin') return true
  return pod !== 'fund' && OWN_POD[role] === pod
}
