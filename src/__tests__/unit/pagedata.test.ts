import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { loadBooks } from '../../../web/src/data.js'
import { buildScorecard } from '../../scorecard.js'
import { encodeEvent, nextLink } from '../../core/chain.js'
import { buildConfig, buildEvent } from '../__fixtures__/builders.js'
import type { LedgerEvent, NewEvent } from '../../types.js'

const sha256 = async (t: string) => createHash('sha256').update(t).digest('hex')
const MIRROR = 'https://mirror.test'

/** A chained event list as the server would post it. */
async function post(list: Array<Partial<NewEvent> & Pick<NewEvent, 'type'>>): Promise<LedgerEvent[]> {
  const out: LedgerEvent[] = []
  for (const e of list) {
    const role = e.role ?? 'sherlock'
    out.push(buildEvent({ ...e, role, ...(await nextLink(out, role, sha256)) }))
  }
  return out
}

function fakeMirror(texts: string[]) {
  return (async () =>
    new Response(
      JSON.stringify({
        messages: texts.map((t, i) => ({ message: Buffer.from(t).toString('base64'), sequence_number: i + 1, consensus_timestamp: `1796000000.00000000${i}` })),
        links: { next: null },
      }),
      { status: 200 },
    )) as unknown as typeof fetch
}

const trade = { type: 'fill' as const, pod: 'pod_a' as const, data: { kind: 'prediction_trade', side: 'buy', token_id: '111', market_id: 'M1', question: 'Will it rain?', outcome: 'Yes', price: 0.4, shares: 125, cost_usd: 50, equity_usd: 1000 } }
const gas = { type: 'cost' as const, pod: 'pod_a' as const, data: { kind: 'gas', amount_usd: 1, equity_usd: 999 } }
const mark = { type: 'mark' as const, pod: null, role: 'tywin' as const, data: { marks: { '111': 0.5 }, equity_usd: { pod_a: 1011.5, pod_b: 1000 } } }

describe('page data', () => {
  describe('loadBooks', () => {
    it('returns NAV, P&L, the revenue minus cost bridge and the blotter from the topic messages', async () => {
      const events = await post([trade, gas, mark])
      const view = await loadBooks({ mirrorUrl: MIRROR, topicId: '0.0.9', network: 'testnet', fetchFn: fakeMirror(events.map(encodeEvent)), sha256 })
      // 125 shares bought at 0.4 for $50, marked at 0.5 = +$12.5 before costs; $1 gas
      expect(view.pods.pod_a).toMatchObject({ net_pnl_usd: 11.5, costs_usd: 1 })
      expect(view.bridge.pod_a).toEqual({ result_usd: 12.5, costs_usd: 1, net_usd: 11.5 })
      expect(view.fund.net_pnl_usd).toBeCloseTo(11.5, 9)
      expect(view.fund.equity_usd).toBeCloseTo(2011.5, 9)
      expect(view.verify.ok).toBe(true)
      expect(view.blotter.map((r) => r.type)).toEqual(['fill', 'cost'])
    })

    it('links every blotter row to HashScan by the message consensus timestamp', async () => {
      const events = await post([trade, gas])
      const view = await loadBooks({ mirrorUrl: MIRROR, topicId: '0.0.9', network: 'testnet', fetchFn: fakeMirror(events.map(encodeEvent)), sha256 })
      expect(view.blotter[0]!.hashscan).toBe('https://hashscan.io/testnet/transaction/1796000000.000000000')
      expect(view.blotter.every((r) => r.hashscan.startsWith('https://hashscan.io/testnet/'))).toBe(true)
    })

    it('adds a link for each real transaction an event names', async () => {
      const events = await post([{ type: 'fill', pod: 'pod_b', role: 'mike', data: { kind: 'lp_add', pool_id: '0.0.1', lp_tokens: 1, cost_usd: 1, tx_ids: ['0.0.5@1796.123456789'], equity_usd: 1000 } }])
      const view = await loadBooks({ mirrorUrl: MIRROR, topicId: '0.0.9', network: 'testnet', fetchFn: fakeMirror(events.map(encodeEvent)), sha256 })
      expect(view.blotter[0]!.txLinks).toEqual(['https://hashscan.io/testnet/transaction/0.0.5-1796-123456789'])
    })

    it('shows the NAV over time from the mark events', async () => {
      const events = await post([trade, mark, { ...mark, data: { marks: { '111': 0.6 }, equity_usd: { pod_a: 1024, pod_b: 1000 } } }])
      const view = await loadBooks({ mirrorUrl: MIRROR, topicId: '0.0.9', network: 'testnet', fetchFn: fakeMirror(events.map(encodeEvent)), sha256 })
      expect(view.nav.map((p) => p.fund)).toEqual([2000, 2011.5, 2024])
    })

    it('sets a visible warning when a chain has a gap', async () => {
      const events = await post([trade, gas, { ...gas, data: { kind: 'gas', amount_usd: 2, equity_usd: 997 } }])
      const view = await loadBooks({ mirrorUrl: MIRROR, topicId: '0.0.9', network: 'testnet', fetchFn: fakeMirror([events[0]!, events[2]!].map(encodeEvent)), sha256 })
      expect(view.verify.ok).toBe(false)
      expect(view.verify.issues[0]).toMatchObject({ kind: 'gap', role: 'sherlock', seq: 2 })
    })

    it('computes the same net P&L as the server scorecard on the same events and marks', async () => {
      const events = await post([trade, gas, mark])
      const view = await loadBooks({ mirrorUrl: MIRROR, topicId: '0.0.9', network: 'testnet', fetchFn: fakeMirror(events.map(encodeEvent)), sha256 })
      const server = buildScorecard({ events, config: buildConfig(), marks: new Map([['111', 0.5]]), scope: 'fund', asOf: 'x' })
      expect(view.fund.net_pnl_usd).toBeCloseTo(server.net_pnl_usd, 9)
    })

    it('returns empty books for an empty topic', async () => {
      const view = await loadBooks({ mirrorUrl: MIRROR, topicId: '0.0.9', network: 'testnet', fetchFn: fakeMirror([]), sha256 })
      expect(view.fund.net_pnl_usd).toBe(0)
      expect(view.blotter).toEqual([])
    })
  })
})
