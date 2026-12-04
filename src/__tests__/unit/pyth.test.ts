import { describe, it, expect, beforeEach } from 'vitest'
import { createMock, type DeepMocked } from '@golevelup/ts-vitest'
import { PythClient, type EvmClient } from '../../venues/pyth.js'
import { buildConfig } from '../__fixtures__/builders.js'

const HASH = '0xabc123'

function fakeFetch(opts: { hermesStatus?: number; mirrorAmount?: number } = {}) {
  const calls: Array<{ url: string; headers?: Record<string, string> }> = []
  const fn = async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers })
    if (url.includes('/v2/updates/price/latest')) {
      if (opts.hermesStatus && opts.hermesStatus !== 200) return new Response('unauthorized', { status: opts.hermesStatus })
      return new Response(JSON.stringify({ binary: { encoding: 'hex', data: ['aabbcc'] } }), { status: 200 })
    }
    if (url.includes('/api/v1/contracts/results/')) {
      return new Response(JSON.stringify({ amount: opts.mirrorAmount ?? 100000 }), { status: 200 })
    }
    return new Response('nope', { status: 404 })
  }
  return { fn: fn as unknown as typeof fetch, calls }
}

const secrets = { apiKey: 'pyth-secret-key', accountId: '0.0.1234', privateKey: 'ecdsa-secret-key' }

describe('PythClient', () => {
  let evm: DeepMocked<EvmClient>
  const order: string[] = []

  beforeEach(() => {
    order.length = 0
    evm = createMock<EvmClient>()
    evm.getUpdateFee.mockImplementation(async () => { order.push('fee'); return 1n })
    evm.sendUpdate.mockImplementation(async () => { order.push('send'); return { hash: HASH, status: 1 } })
    evm.getPrice.mockImplementation(async () => { order.push('price'); return { price: 4584133n, expo: -8, publishTime: 1795910400 } })
  })

  describe('payUpdate', () => {
    it('runs the steps in order and returns the posted price and paid fee', async () => {
      const { fn, calls } = fakeFetch()
      const result = await new PythClient(buildConfig(), secrets, { fetchFn: fn, evm }).payUpdate()
      expect(order).toEqual(['fee', 'send', 'price'])
      expect(calls.map((c) => c.url)[0]).toContain('/v2/updates/price/latest')
      expect(calls.map((c) => c.url)[0]).toContain('encoding=hex')
      expect(calls.map((c) => c.url)[1]).toContain(`/api/v1/contracts/results/${HASH}`)
      expect(result.tx_hash).toBe(HASH)
      expect(result.hashscan_url).toBe(`https://hashscan.io/testnet/transaction/${HASH}`)
      expect(result.fee_hbar).toBeCloseTo(0.001, 9)
      expect(result.price_usd).toBeCloseTo(0.04584133, 10)
      expect(result.publish_time).toBe(1795910400)
    })

    it('prices the cost in dollars as fee in HBAR times the posted price', async () => {
      const { fn } = fakeFetch()
      const result = await new PythClient(buildConfig(), secrets, { fetchFn: fn, evm }).payUpdate()
      expect(result.cost_usd).toBeCloseTo(0.001 * 0.04584133, 12)
    })

    it('sends the Hermes API key as a bearer header', async () => {
      const { fn, calls } = fakeFetch()
      await new PythClient(buildConfig(), secrets, { fetchFn: fn, evm }).payUpdate()
      expect(calls[0]?.headers?.Authorization).toBe(`Bearer ${secrets.apiKey}`)
    })

    it('fails with UPSTREAM_ERROR "not configured" and sends nothing when the API key is missing', async () => {
      const { fn } = fakeFetch()
      const client = new PythClient(buildConfig(), { ...secrets, apiKey: undefined }, { fetchFn: fn, evm })
      await expect(client.payUpdate()).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', message: expect.stringContaining('not configured') })
      expect(evm.sendUpdate).not.toHaveBeenCalled()
    })

    it('fails with UPSTREAM_ERROR when the testnet key is missing', async () => {
      const { fn } = fakeFetch()
      const client = new PythClient(buildConfig(), { ...secrets, privateKey: undefined }, { fetchFn: fn, evm })
      await expect(client.payUpdate()).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' })
    })

    it('fails with UPSTREAM_ERROR and sends nothing when Hermes answers 401', async () => {
      const { fn } = fakeFetch({ hermesStatus: 401 })
      await expect(new PythClient(buildConfig(), secrets, { fetchFn: fn, evm }).payUpdate()).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' })
      expect(evm.sendUpdate).not.toHaveBeenCalled()
    })

    it('fails with UPSTREAM_ERROR when the transaction reverts', async () => {
      evm.sendUpdate.mockResolvedValue({ hash: HASH, status: 0 })
      const { fn } = fakeFetch()
      await expect(new PythClient(buildConfig(), secrets, { fetchFn: fn, evm }).payUpdate()).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' })
    })

    it('never puts a key in an error message', async () => {
      evm.sendUpdate.mockRejectedValue(new Error(`boom ${secrets.privateKey} ${secrets.apiKey}`))
      const { fn } = fakeFetch()
      const err = await new PythClient(buildConfig(), secrets, { fetchFn: fn, evm }).payUpdate().catch((e) => e)
      expect(String(err.message)).not.toContain(secrets.privateKey)
      expect(String(err.message)).not.toContain(secrets.apiKey)
    })
  })
})
