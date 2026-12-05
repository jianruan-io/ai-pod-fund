import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { encodeEvent, nextLink } from '../../core/chain.js'
import { verifyChains } from '../../core/verify.js'
import { buildEvent } from '../__fixtures__/builders.js'
import type { LedgerEvent, Role } from '../../types.js'

const sha256 = async (t: string) => createHash('sha256').update(t).digest('hex')

/** Build a correctly chained list of events for one or more roles, in the order given. */
async function chained(order: Role[]): Promise<LedgerEvent[]> {
  const out: LedgerEvent[] = []
  for (const role of order) {
    const link = await nextLink(out, role, sha256)
    out.push(buildEvent({ type: 'deny', role, ...link }))
  }
  return out
}
const texts = (events: LedgerEvent[]) => events.map(encodeEvent)

describe('chain', () => {
  describe('nextLink', () => {
    it('starts a role at counter 1 with an empty previous hash', async () => {
      expect(await nextLink([], 'mike', sha256)).toEqual({ seq: 1, prev: '' })
    })

    it('continues with counter + 1 and the hash of the previous posted message', async () => {
      const [first] = await chained(['mike'])
      const link = await nextLink([first!], 'mike', sha256)
      expect(link).toEqual({ seq: 2, prev: await sha256(encodeEvent(first!)) })
    })

    it('keeps separate counters and hash chains for different roles', async () => {
      const events = await chained(['mike', 'sherlock', 'mike'])
      expect(events.map((e) => [e.role, e.seq])).toEqual([['mike', 1], ['sherlock', 1], ['mike', 2]])
    })

    it('ignores older events that carry no chain fields', async () => {
      const legacy = buildEvent({ type: 'deny', role: 'mike' })
      expect(await nextLink([legacy], 'mike', sha256)).toEqual({ seq: 1, prev: '' })
    })
  })

  describe('encodeEvent', () => {
    it('drops rationale and question when the message would pass 1000 bytes, and stays under the limit', () => {
      const big = buildEvent({ type: 'fill', data: { kind: 'prediction_trade', rationale: 'x'.repeat(2000), question: 'q'.repeat(500), cost_usd: 10 } })
      const text = encodeEvent(big)
      expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(1000)
      expect(text).not.toContain('rationale')
      expect(text).toContain('"cost_usd":10')
    })
  })
})

describe('verifyChains', () => {
  it('verifies an unbroken chain for each role', async () => {
    const events = await chained(['mike', 'sherlock', 'mike', 'sherlock', 'mike'])
    const result = await verifyChains(texts(events), sha256)
    expect(result).toMatchObject({ ok: true, issues: [], checked: 5, legacy: 0 })
  })

  it('reports a missing message as a gap with the role and the missing counter', async () => {
    const events = await chained(['mike', 'mike', 'mike'])
    const result = await verifyChains(texts([events[0]!, events[2]!]), sha256)
    expect(result.ok).toBe(false)
    expect(result.issues).toContainEqual(expect.objectContaining({ kind: 'gap', role: 'mike', seq: 2 }))
  })

  it('reports an edited message as a bad link on the message after it', async () => {
    const events = await chained(['mike', 'mike'])
    const edited = { ...events[0]!, data: { changed: true } }
    const result = await verifyChains(texts([edited, events[1]!]), sha256)
    expect(result.issues).toContainEqual(expect.objectContaining({ kind: 'bad_link', role: 'mike', seq: 2 }))
  })

  it('reports a repeated counter as a duplicate', async () => {
    const events = await chained(['mike', 'mike'])
    const result = await verifyChains(texts([events[0]!, events[1]!, events[1]!]), sha256)
    expect(result.issues).toContainEqual(expect.objectContaining({ kind: 'duplicate', role: 'mike', seq: 2 }))
  })

  it('verifies an empty list and a single message', async () => {
    expect((await verifyChains([], sha256)).ok).toBe(true)
    const [one] = await chained(['tywin'])
    expect((await verifyChains(texts([one!]), sha256)).ok).toBe(true)
  })

  it('counts older events without chain fields as legacy and does not fail on them', async () => {
    const legacy = buildEvent({ type: 'deny', role: 'mike' })
    const events = await chained(['mike'])
    const result = await verifyChains(texts([legacy, ...events]), sha256)
    expect(result).toMatchObject({ ok: true, legacy: 1, checked: 1 })
  })

  it('skips text that is not one of our events and counts it', async () => {
    const events = await chained(['mike'])
    const result = await verifyChains(['not json', ...texts(events)], sha256)
    expect(result).toMatchObject({ ok: true, skipped: 1 })
  })
})
