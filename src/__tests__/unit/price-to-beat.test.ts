import { describe, expect, it } from 'vitest'
import { fetchPriceToBeat } from '../../venues/chainlink-feed.js'

const reply = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch

describe('fetchPriceToBeat', () => {
  it('reads the start line from the event for that 15-minute window', async () => {
    let url = ''
    const f = (async (u: string) => { url = u; return { ok: true, json: async () => [{ eventMetadata: { priceToBeat: 1359.06 } }] } }) as unknown as typeof fetch
    expect(await fetchPriceToBeat('ETH', Date.parse('2026-12-06T02:15:00Z'), f)).toBe(1359.06)
    expect(url).toContain('slug=eth-updown-15m-1796523300')
  })
  it('is undefined when the event, the field or the request is missing or bad', async () => {
    expect(await fetchPriceToBeat('BTC', 0, reply([]))).toBeUndefined()
    expect(await fetchPriceToBeat('BTC', 0, reply([{ eventMetadata: {} }]))).toBeUndefined()
    expect(await fetchPriceToBeat('BTC', 0, reply([{ eventMetadata: { priceToBeat: -5 } }]))).toBeUndefined()
    expect(await fetchPriceToBeat('BTC', 0, reply([], false))).toBeUndefined()
    expect(await fetchPriceToBeat('BTC', 0, (async () => { throw new Error('x') }) as unknown as typeof fetch)).toBeUndefined()
  })
})
