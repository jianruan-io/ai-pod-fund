import type { Pod, Role, ToolName } from './types.js'

const COMMON: ToolName[] = ['polymarket_list_markets', 'fund_get_positions', 'fund_get_scorecard']
const TRADER: ToolName[] = [...COMMON, 'polymarket_get_orderbook', 'polymarket_place_order']

const TOOLS: Record<Role, ToolName[]> = {
  tywin: [...COMMON, 'fund_set_allocation', 'fund_set_halt'],
  sherlock: TRADER,
  mike: [...TRADER, 'pyth_pay_price_update'],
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
