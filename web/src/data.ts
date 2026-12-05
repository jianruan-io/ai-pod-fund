// Everything the page shows is computed here from the public Hedera topic, with the same code the fund server uses.
import { loadConfig } from '../../src/config.js'
import type { Sha256 } from '../../src/core/chain.js'
import { fetchTopicMessages } from '../../src/core/mirror.js'
import { verifyChains, type VerifyResult } from '../../src/core/verify.js'
import { buildPositions, buildScorecard, type Marks, type Scorecard } from '../../src/scorecard.js'
import type { LedgerEvent, Pod } from '../../src/types.js'

export type Network = 'testnet' | 'mainnet'

export interface BlotterRow {
  ts: string
  consensus_timestamp: string
  seq: number
  role: string
  pod: Pod | null
  type: string
  label: string
  usd: number | null
  /** what actually moved, in the asset's own units (USDC, HBAR, shares) */
  native: string
  /** the same movement as signed lines, one per asset: what left (−) and what came in (+) */
  legs: string[]
  /** true when the entry has Hedera transactions behind it, false when it is a paper fill */
  onchain: boolean
  hashscan: string
  txLinks: string[]
}

export interface Bridge {
  /** gain or loss on positions and pool, fees included, before costs */
  result_usd: number
  costs_usd: number
  net_usd: number
}

export interface BooksView {
  topicId: string
  network: Network
  mode: string
  asOf: string
  messages: number
  verify: VerifyResult
  fund: Scorecard
  pods: Record<Pod, Scorecard>
  bridge: Record<Pod | 'fund', Bridge>
  positions: ReturnType<typeof buildPositions>
  nav: Array<{ ts: string; pod_a: number; pod_b: number; fund: number }>
  blotter: BlotterRow[]
}

export interface LoadArgs {
  /** starting dollars per pod; the live fund starts each pod at what its wallet holds above the reserve */
  podStartUsd?: { pod_a: number; pod_b: number }
  /** messages stamped before this moment are pre-launch and are left out of the books (they still count in the chain check) */
  startAt?: string
  mirrorUrl: string
  topicId: string
  network: Network
  fetchFn?: typeof fetch
  sha256: Sha256
}

const round = (n: number) => Number(n.toFixed(8))
const usd = (v: unknown) => (typeof v === 'number' ? v : null)

function label(e: LedgerEvent): string {
  const d = e.data as Record<string, any>
  switch (e.type) {
    case 'fill':
      if (d.kind === 'prediction_trade') return `${String(d.side).replace(/^./, (c) => c.toUpperCase())} ${d.outcome} @ ${d.price} · ${d.question ?? d.market_id}`
      if (d.kind === 'lp_add') return 'Add liquidity · USDC/HBAR pool'
      if (d.kind === 'lp_remove') return 'Remove liquidity · USDC/HBAR pool'
      if (d.kind === 'settlement') return `Market settled · ${d.won ? 'won' : 'lost'}`
      return String(d.kind ?? 'fill')
    case 'cost':
      return String(d.kind).replace(/^./, (c) => c.toUpperCase())
    case 'allocation':
      return `allocation $${d.previous_usd} → $${d.amount_usd}`
    case 'halt':
      return `${d.on ? 'halt' : 'resume'} ${d.scope} · ${d.reason ?? ''}`
    case 'veto':
      return `vetoed · ${d.reason ?? ''}`
    case 'deny':
      return `denied · ${d.reason ?? d.message ?? ''}`
    default:
      return e.type
  }
}

const n = (v: unknown, dp = 4) => (typeof v === 'number' ? Number(v.toFixed(dp)).toLocaleString('en-US', { maximumFractionDigits: dp }) : '')

function native(e: LedgerEvent): string {
  const d = e.data as Record<string, any>
  if (e.type === 'cost') return typeof d.fee_hbar === 'number' ? `${n(d.fee_hbar, 6)} HBAR` : 'USD'
  if (e.type !== 'fill') return ''
  if (d.kind === 'lp_add' || d.kind === 'lp_remove') return `${n(d.usdc_amount)} USDC + ${n(d.hbar_amount)} HBAR`
  if (d.kind === 'prediction_trade') return `${n(d.shares, 2)} shares`
  if (d.kind === 'settlement') return `${n(d.shares, 2)} shares`
  return ''
}

const sg = (v: number, unit: string, dp = 4) => `${v < 0 ? '−' : '+'}${n(Math.abs(v), dp)} ${unit}`

function legs(e: LedgerEvent): string[] {
  const d = e.data as Record<string, any>
  if (e.type === 'cost') return typeof d.fee_hbar === 'number' ? [sg(-d.fee_hbar, 'HBAR', 6)] : []
  if (e.type !== 'fill') return []
  if (d.kind === 'lp_add') return [sg(-d.usdc_amount, 'USDC'), sg(-d.hbar_amount, 'HBAR'), sg(d.lp_tokens, 'LP', 6)]
  if (d.kind === 'lp_remove') return [sg(d.usdc_amount, 'USDC'), sg(d.hbar_amount, 'HBAR'), sg(-d.lp_tokens, 'LP', 6)]
  if (d.kind === 'prediction_trade') return [sg(d.side === 'sell' ? -d.shares : d.shares, `${d.outcome} shares`, 2)]
  if (d.kind === 'settlement') return [sg(-d.shares, 'shares', 2)]
  return []
}

function amount(e: LedgerEvent): number | null {
  const d = e.data as Record<string, unknown>
  if (e.type === 'cost') return usd(d.amount_usd)
  if (e.type === 'fill') return usd(d.cost_usd) ?? usd(d.proceeds_usd) ?? usd(d.payout_usd)
  if (e.type === 'allocation') return usd(d.amount_usd)
  return null
}

export async function loadBooks({ mirrorUrl, topicId, network, fetchFn, sha256, podStartUsd, startAt }: LoadArgs): Promise<BooksView> {
  const config = loadConfig({ ROLE: 'tywin', MODE: 'paper', ...(podStartUsd ? { POD_A_START_USD: String(podStartUsd.pod_a), POD_B_START_USD: String(podStartUsd.pod_b) } : {}) })
  const messages = await fetchTopicMessages(mirrorUrl, topicId, fetchFn)
  const verify = await verifyChains(messages.map((m) => m.text), sha256)

  const events: LedgerEvent[] = []
  const blotter: BlotterRow[] = []
  const nav: BooksView['nav'] = []
  const base = `https://hashscan.io/${network}`
  const startFund = config.podStartUsd.pod_a + config.podStartUsd.pod_b

  for (const m of messages) {
    let e: LedgerEvent
    try {
      e = JSON.parse(m.text) as LedgerEvent
    } catch {
      continue
    }
    if (typeof e?.id !== 'string' || typeof e.type !== 'string') continue
    if (startAt && e.ts < startAt) continue
    events.push(e)
    if (nav.length === 0) nav.push({ ts: e.ts, pod_a: config.podStartUsd.pod_a, pod_b: config.podStartUsd.pod_b, fund: startFund })
    const d = e.data as Record<string, any>
    if (e.type === 'mark') {
      const eq = d.equity_usd as { pod_a: number; pod_b: number }
      nav.push({ ts: e.ts, pod_a: eq.pod_a, pod_b: eq.pod_b, fund: round(eq.pod_a + eq.pod_b) })
      continue
    }
    if (e.type === 'state_change' && d.kind === 'intent') continue
    if (!['fill', 'cost', 'allocation', 'halt', 'veto', 'deny'].includes(e.type)) continue
    const txIds: string[] = Array.isArray(d.tx_ids) ? d.tx_ids : []
    blotter.push({
      ts: e.ts,
      consensus_timestamp: m.consensus_timestamp,
      seq: m.sequence_number,
      role: e.role,
      pod: e.pod,
      type: e.type,
      label: label(e),
      usd: amount(e),
      native: native(e),
      legs: legs(e),
      onchain: txIds.length > 0,
      hashscan: `${base}/transaction/${m.consensus_timestamp}`,
      txLinks: txIds.map((id) => {
        const [account, ts] = id.split('@')
        return `${base}/transaction/${account}-${(ts ?? '').replace('.', '-')}`
      }),
    })
  }

  const lastMark = [...events].reverse().find((e) => e.type === 'mark')
  const marks: Marks = new Map(Object.entries((lastMark?.data as { marks?: Record<string, number | null> } | undefined)?.marks ?? {}))
  const asOf = lastMark?.ts ?? events[events.length - 1]?.ts ?? new Date().toISOString()
  const card = (scope: Pod | 'fund') => buildScorecard({ events, config, marks, scope, asOf })
  const pods = { pod_a: card('pod_a'), pod_b: card('pod_b') }
  const fund = card('fund')
  const bridgeOf = (s: Scorecard): Bridge => ({ result_usd: round(s.net_pnl_usd + s.costs_usd), costs_usd: round(s.costs_usd), net_usd: round(s.net_pnl_usd) })

  return {
    topicId,
    network,
    mode: events[events.length - 1]?.mode ?? 'paper',
    asOf,
    messages: messages.length,
    verify,
    fund,
    pods,
    bridge: { pod_a: bridgeOf(pods.pod_a), pod_b: bridgeOf(pods.pod_b), fund: bridgeOf(fund) },
    positions: buildPositions({ events, config, marks, pods: ['pod_a', 'pod_b'] }),
    nav,
    blotter,
  }
}
